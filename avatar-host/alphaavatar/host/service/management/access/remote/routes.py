# Copyright 2026 AlphaAvatar project
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
"""The routes from outside the Host's network, kept while remote access is enabled: no relay,
tunnel or discovery service, only routes in the Host's signed document, which a device tries
as it tries any other.

Enabled, it listens on the network entry (opening one of its own, with the Host's own
certificate, when none is set; one set on loopback is a proxy's to expose, not the Host's), asks
the gateway to let connections in (``mapping.Mapper``), renews what it granted halfway
through, reads the network again every few minutes to follow a changed address, and tries
again later and later when nothing could be published. Disabled or stopping, it removes its
mappings and closes what it opened.

How it stands (``Status``) is what the Host can tell, never "reachable": only a device that
reached a route from another network can say so. A reading that failed is unknown, never
unavailable.
"""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import logging
import socket
import time
from dataclasses import replace
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from ...security.access import permit
from ...security.enums import Action
from ..invitation import address_url, lan_address
from .enums import Reason, RemoteState, RouteSource
from .mapping import Mapper
from .network import reach_of
from .schemas import Entry, Listening, Status

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from ...config import ManagementConfig
    from ...security.schemas import Principal
    from ...security.tls import ServedCertificate
    from ..listeners import Listeners
    from .schemas import Outcome

logger = logging.getLogger(__name__)

RECHECK = 300.0  # The network read again this often while enabled: a changed address followed
RETRY = (30.0, 60.0, 120.0, 300.0, 900.0)  # After readings that published nothing, or failed
UNREAD = "The remote access setting cannot be read"


class RemoteRoutes:
    """Remote access as the network allows it: the entry, the mappings, the routes, its status."""

    def __init__(
        self,
        listeners: Listeners,
        config: ManagementConfig,
        certificate: Callable[[], Awaitable[ServedCertificate]],
        configured: Callable[[], list[Entry]],
        *,
        mapper: Mapper | None = None,
    ) -> None:
        # What it uses: the listeners and their settings, the certificate an entry of its own
        # serves, the routes the Host's settings keep open, and the mapper.
        self._listeners, self._config = listeners, config
        self._certificate = certificate
        self._configured = configured
        self._mapper = mapper or Mapper()

        # The setting it keeps (whether enabled, its revision), how it stands, and the entry
        # while it listens.
        self._enabled = False
        self._revision = 0
        self._status = Status(RemoteState.OFF, 0)
        self._listening: Listening | None = None
        self._automatic: tuple[str, ...] = ()

        # What runs: keeping the network while enabled.
        self._keeping: asyncio.Task[None] | None = None
        self._closed = False

    @staticmethod
    def _retry(failures: int) -> float:
        return RETRY[min(failures, len(RETRY)) - 1]

    """Entry"""

    async def _open(self) -> Listening | None:
        """The entry listening: the one set, as it listens, or one opened for remote access;
        None when it cannot."""
        config = self._config
        if config.bind is None:
            opened = await self._listeners.open_remote(await self._certificate())
            return Listening(opened[0], True, opened[1], own=True) if opened else None

        listen = self._listeners.listen
        port = urlsplit(listen).port if listen is not None else None
        if config.loopback or port is None:
            return None

        try:
            ipv6 = ipaddress.ip_address(config.bind).version == 6
        except ValueError:
            ipv6 = False  # A name: taken for IPv4, as it is reached on this network
        return Listening(port, not ipv6, ipv6, own=False)

    def _own_url(self) -> list[Entry]:
        """``management.url`` for an entry remote access opened, where it says clients reach
        the Host (a public IP, an EIP, a name, a forwarder in front): open and closed with that
        entry. For an entry set, it is one of the Host's configured routes already."""
        url = self._config.url
        if url is None or self._listening is None or not self._listening.own:
            return []
        return [Entry(url, RouteSource.CONFIGURED, reach_of(url), switched=True)]

    def _outside(self, automatic: tuple[str, ...]) -> tuple[str, ...]:
        """The routes it publishes from outside: those of the Host's settings and of its own
        entry that the internet may reach (a public address, a name), then ``automatic``."""
        configured = [entry for entry in [*self._configured(), *self._own_url()] if entry.outside]
        return tuple(dict.fromkeys([*(entry.address for entry in configured), *automatic]))

    """Keeping"""

    def _wait(self, outcome: Outcome, failures: int) -> float:
        """Until the next reading: halfway through the soonest lease, at most ``RECHECK``;
        after readings that published nothing, later each time."""
        if failures:
            return self._retry(failures)

        renewals = [lease.renew_at - time.time() for lease in outcome.leases if lease.lifetime > 0]
        return max(1.0, min([RECHECK, *renewals]))

    async def _consume_network(self) -> None:
        """While enabled: the entry listening, the mappings asked for and renewed, the routes
        published as they are now; a reading that fails is unknown, tried again later."""
        listening = await self._open()
        if listening is None:
            # No entry of its own: a configured one (a proxy's address, say) is all there is.
            routes, at = self._outside(()), time.time()
            state = RemoteState.CANDIDATE if routes else RemoteState.UNAVAILABLE
            reason = Reason.LISTENER_UNAVAILABLE
            self._status = Status(state, self._revision, reason, routes=routes, checked_at=at)
            return
        self._listening = listening

        failures = 0
        while True:
            try:
                outcome = await self._mapper.establish(
                    listening.port, ipv4=listening.ipv4, ipv6=listening.ipv6
                )
            except Exception as error:  # Not read: unknown, never "unavailable"
                failures += 1
                logger.warning("Remote access could not read the network: %s", error)
                problem = str(error) or type(error).__name__
                self._status = replace(
                    self._status, state=RemoteState.UNKNOWN, problem=problem, checked_at=time.time()
                )
                await asyncio.sleep(self._retry(failures))
                continue

            # A configured public address (an EIP, a name) is a candidate even when no gateway
            # maps anything: what backs off is asking gateways again.
            failures = 0 if outcome.routes else failures + 1
            self._automatic = outcome.routes
            routes = self._outside(outcome.routes)
            self._status = Status(
                RemoteState.CANDIDATE if routes else RemoteState.UNAVAILABLE,
                self._revision,
                reason=outcome.reason,
                routes=routes,
                facts=outcome.facts,
                leases=outcome.leases,
                checked_at=time.time(),
                problem=outcome.problem,
            )
            await asyncio.sleep(self._wait(outcome, failures))

    def _keeping_done(self, task: asyncio.Task[None]) -> None:
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.error("Remote access stopped keeping the network: %s", error, exc_info=error)
            problem = str(error) or type(error).__name__
            self._status = replace(self._status, state=RemoteState.UNKNOWN, problem=problem)

    async def _end(self) -> None:
        """Stop keeping: the reading stopped, the mappings removed, an entry it opened closed."""
        keeping, self._keeping = self._keeping, None
        if keeping is not None:
            keeping.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await keeping

        await self._mapper.close()
        self._listening, self._automatic = None, ()
        await self._listeners.close_remote()

    async def apply(self, enabled: bool | None, revision: int) -> None:
        """Keep remote access as the setting at ``revision`` says: enabled, disabled, or
        (None) unknown, its setting unreadable, so kept as off and said to be unknown. Called
        for each change, in the order the setting was written."""
        if self._closed:
            return

        self._revision = revision
        if not enabled:
            await self._end()
            self._enabled = False
            state = RemoteState.UNKNOWN if enabled is None else RemoteState.OFF
            self._status = Status(state, revision, problem=UNREAD if enabled is None else None)
            return

        self._enabled = True
        if self._keeping is not None and not self._keeping.done():
            self._status = replace(self._status, revision=revision)  # Kept as it is
            return

        self._status = Status(RemoteState.CHECKING, revision)
        self._keeping = asyncio.create_task(self._consume_network(), name="remote_access")
        self._keeping.add_done_callback(self._keeping_done)

    """Status"""

    def status(self, principal: Principal) -> Status:
        """How remote access stands, as the Host can tell it: apart from the setting."""
        permit(principal, Action.REMOTE_READ)
        return self._status

    def entries(self) -> list[Entry]:
        """The routes it publishes while enabled and listening, each opened and closed with
        remote access: those of an entry it opened (``management.url``, then this machine's on
        its own network), then those a gateway mapped or this machine's IPv6 address
        (candidates until a device reaches one). Reads this machine's address: a call for a
        thread."""
        if not self._enabled or self._listening is None:
            return []

        found = self._own_url()
        if self._listening.own and (here := lan_address(socket.AF_INET)) is not None:
            route = address_url("https", here, self._listening.port)
            found.append(Entry(route, RouteSource.AUTOMATIC, reach_of(route), switched=True))
        automatic = [
            Entry(route, RouteSource.AUTOMATIC, reach_of(route), switched=True)
            for route in self._automatic
        ]
        return [*found, *automatic]

    """Lifecycle"""

    async def aclose(self) -> None:
        """Stop keeping remote access: its mappings removed, what it opened closed."""
        if self._closed:
            return
        self._closed = True
        await self._end()
