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
"""Remote access as its setting says (``Wanted``): the Host reached by devices on its network
(``nearby``), from outside it (``outside``), through a relay service (``relay``), each only in
the routes of the Host's signed document, which a device tries as it tries any other.

Any of them allowed, it listens on the network entry (opening one of its own, with the Host's
own certificate, when none is set; one set on loopback is a proxy's to expose, not the Host's).
An entry of its own listens on every address only while devices on the network or outside it
are allowed, and only then are its direct routes published; for the relay alone it listens on
loopback, reached by the relay link only, and with no relay service set it opens nothing: a
relay that cannot be used never opens direct ways instead. An entry set (``bind``) is the
Host's settings', open whatever remote access is. Nearby, the entry is announced on the network (``nearby.Announcer``): a candidate for devices
there, who prove the Host's identity and pair as with any address. Outside, it asks the gateway
to let connections in (``mapping.Mapper``), renews what it granted halfway through, reads the
network again every few minutes to follow a changed address, and tries again later and later
when nothing could be published. Relay, it links to the relay service the Host's settings name
(``relay.RelayLink``): devices reach the entry through it, end to end over TLS. Each turned off,
or stopping, what it opened is closed (mappings removed, the announcement withdrawn, the link
ended), and the entry with the last.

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
from typing import TYPE_CHECKING, Protocol
from urllib.parse import urlsplit

from ...security.access import permit
from ...security.enums import Action
from ..pairing.invitation import address_url, lan_address
from .enums import AddressKind, NearbyState, Reason, RelayState, RemoteState, RouteSource
from .mapping import Mapper
from .network import reach_of
from .schemas import Entry, Listening, NearbyStatus, RelayStatus, Status, Wanted

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from ...config import ManagementConfig
    from ...security.schemas import Principal
    from ...security.tls import ServedCertificate
    from ..entries.listeners import Listeners
    from .nearby import Announcer
    from .relay.link import RelayLink
    from .schemas import Outcome

    class Allowing(Protocol):
        """What a remote access setting allows (its component's ``Access``)."""

        nearby: bool
        outside: bool
        relay: bool


logger = logging.getLogger(__name__)

RECHECK = 300.0  # The network read again this often while outside: a changed address followed
RETRY = (30.0, 60.0, 120.0, 300.0, 900.0)  # After readings that published nothing, or failed
UNREAD = "The remote access setting cannot be read"


class RemoteRoutes:
    """Remote access as the network allows it: the entry, its announcement, the mappings, the
    relay link, the routes, its status."""

    def __init__(
        self,
        listeners: Listeners,
        config: ManagementConfig,
        certificate: Callable[[], Awaitable[ServedCertificate]],
        configured: Callable[[], list[Entry]],
        *,
        mapper: Mapper | None = None,
        announcer: Announcer | None = None,
        relay: Callable[[], RelayLink | None] | None = None,
    ) -> None:
        # What it uses: the listeners and their settings, the certificate an entry of its own
        # serves, the routes the Host's settings keep open, the mapper, what announces the Host
        # on its network, and what makes its link to the relay service its settings name (None:
        # none set), made once the Host knows its identity.
        self._listeners, self._config = listeners, config
        self._certificate = certificate
        self._configured = configured
        self._mapper = mapper or Mapper()
        self._announcer = announcer
        self._relay_of = relay
        self._relay: RelayLink | None = None

        # The setting it keeps (what it allows), the revision of the last setting fully applied
        # (what its status is for: a setting saved is applied after, its services stopped or
        # started in turn), how it stands from outside, and the entry while it listens.
        self._wanted = Wanted()
        self._applied = 0
        self._status = Status(RemoteState.OFF, 0)
        self._listening: Listening | None = None
        self._automatic: tuple[str, ...] = ()

        # What runs: keeping the network while outside.
        self._keeping: asyncio.Task[None] | None = None
        self._closed = False

    @staticmethod
    def _retry(failures: int) -> float:
        return RETRY[min(failures, len(RETRY)) - 1]

    """Entry"""

    async def _open(self, wide: bool) -> Listening | None:
        """The entry listening: the one set, as it listens, or one opened for remote access, on
        every address when ``wide``, else on loopback; None when it cannot."""
        config = self._config
        if config.bind is None:
            opened = await self._listeners.open_remote(await self._certificate(), wide=wide)
            return Listening(opened[0], True, opened[1], own=True, wide=wide) if opened else None

        listen = self._listeners.listen
        port = urlsplit(listen).port if listen is not None else None
        if config.loopback or port is None:
            return None

        try:
            ipv6 = ipaddress.ip_address(config.bind).version == 6
        except ValueError:
            ipv6 = False  # A name: taken for IPv4, as it is reached on this network
        return Listening(port, not ipv6, ipv6, own=False)

    def _local_target(self, listening: Listening) -> tuple[str, int]:
        """Where this machine reaches its own entry: loopback, unless the entry set listens on
        one address only (then that one)."""
        bind = self._config.bind
        if listening.own or bind is None:
            return ("127.0.0.1" if listening.ipv4 else "::1", listening.port)
        try:
            unspecified = ipaddress.ip_address(bind).is_unspecified
        except ValueError:
            unspecified = False  # A name: this machine's own, reached as it is
        if unspecified:
            return ("::1" if listening.ipv6 and not listening.ipv4 else "127.0.0.1", listening.port)
        return (bind, listening.port)

    def _own_url(self) -> list[Entry]:
        """``management.url`` for an entry remote access opened, where it says clients reach
        the Host (a public IP, an EIP, a name, a forwarder in front): open and closed with that
        entry. For an entry set, it is one of the Host's configured routes already."""
        url, listening = self._config.url, self._listening
        if url is None or listening is None or not listening.own or not listening.wide:
            return []
        return [Entry(url, RouteSource.CONFIGURED, reach_of(url), switched=True)]

    def _outside(self, automatic: tuple[str, ...]) -> tuple[str, ...]:
        """The routes it publishes from outside: those of the Host's settings and of its own
        entry that the internet may reach (a public address, a name), then ``automatic``."""
        configured = [entry for entry in [*self._configured(), *self._own_url()] if entry.outside]
        return tuple(dict.fromkeys([*(entry.address for entry in configured), *automatic]))

    """Outside"""

    def _wait(self, outcome: Outcome, failures: int) -> float:
        """Until the next reading: halfway through the soonest lease, at most ``RECHECK``;
        after readings that published nothing, later each time."""
        if failures:
            return self._retry(failures)

        renewals = [lease.renew_at - time.time() for lease in outcome.leases if lease.lifetime > 0]
        return max(1.0, min([RECHECK, *renewals]))

    async def _consume_network(self, listening: Listening) -> None:
        """While outside: the mappings asked for and renewed, the routes published as they are
        now; a reading that fails is unknown, tried again later."""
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
            if outcome.routes != self._automatic and self._relay is not None:
                self._relay.refresh()  # The Host's document changed: the relay keeps it
            self._automatic = outcome.routes
            routes = self._outside(outcome.routes)
            self._status = Status(
                RemoteState.CANDIDATE if routes else RemoteState.UNAVAILABLE,
                self._applied,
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

    async def _stop_outside(self) -> None:
        """Stop keeping the network from outside: the reading stopped, the mappings removed."""
        keeping, self._keeping = self._keeping, None
        if keeping is not None:
            keeping.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await keeping

        await self._mapper.close()
        self._automatic = ()

    def _start_outside(self, listening: Listening) -> None:
        if self._keeping is not None and not self._keeping.done():
            self._status = replace(self._status, revision=self._applied)  # Kept as it is
            return

        self._status = Status(RemoteState.CHECKING, self._applied)
        self._keeping = asyncio.create_task(self._consume_network(listening), name="remote_access")
        self._keeping.add_done_callback(self._keeping_done)

    """Applying"""

    def _link(self) -> RelayLink | None:
        """The link to the relay service, made the first time it is wanted: None when the Host's
        settings name none."""
        if self._relay is None and self._relay_of is not None:
            self._relay = self._relay_of()
        return self._relay

    async def _end(self) -> None:
        """Stop keeping all of it: the reading stopped, the mappings removed, the announcement
        withdrawn, the relay link ended, an entry it opened closed."""
        await self._stop_outside()
        if self._announcer is not None:
            await self._announcer.withdraw()
        if self._relay is not None:
            await self._relay.close()

        self._listening, self._automatic = None, ()
        await self._listeners.close_remote()

    async def _keep(self, wanted: Wanted, listening: Listening) -> None:
        """Keep each part as ``wanted`` says, the entry listening: started, or stopped."""
        if self._announcer is not None and wanted.nearby:
            await self._announcer.announce(listening.port)
        elif self._announcer is not None:
            await self._announcer.withdraw()

        if wanted.relay and (relay := self._link()) is not None:
            await relay.open(self._local_target(listening))
        elif self._relay is not None:
            await self._relay.close()

        if wanted.outside:
            self._start_outside(listening)
        else:
            await self._stop_outside()
            self._status = Status(RemoteState.OFF, self._applied)

    async def _reach(self, wide: bool) -> None:
        """An entry of its own listening otherwise than ``wide`` closed, with what used it as it
        was (the reading from outside, the announcement): opened again as wide, its connections
        ended. One set is left as it is."""
        listening = self._listening
        if listening is None or not listening.own or listening.wide == wide:
            return

        await self._stop_outside()
        if self._announcer is not None:
            await self._announcer.withdraw()
        self._listening = None
        await self._listeners.close_remote()

    async def apply(self, allowed: Allowing | None, revision: int) -> None:
        """Keep remote access as the setting at ``revision`` says (what it ``allowed``), or
        (None) as unknown, its setting unreadable: then kept as off and said to be unknown.
        Called for each change, in the order the setting was written. The relay's copy of the
        Host's document is refreshed after each: its routes may have changed. The status says
        ``revision`` only once all of it is done (a reading meanwhile keeps the revision before):
        a setting saved is not a service stopped or started; one that fails partway stays at the
        revision before."""
        if self._closed:
            return

        wanted = None
        if allowed is not None:
            wanted = Wanted(allowed.nearby, allowed.outside, allowed.relay)
        direct = wanted is not None and (wanted.nearby or wanted.outside)
        if wanted is None or not wanted.any or not (direct or self._link() is not None):
            # Nothing allowed, or the relay alone with none set: nothing opened in its place.
            await self._end()
            self._wanted = wanted or Wanted()
            self._applied = revision
            state = RemoteState.UNKNOWN if wanted is None else RemoteState.OFF
            self._status = Status(state, revision, problem=UNREAD if wanted is None else None)
            return

        self._wanted = wanted
        await self._reach(direct)
        if self._listening is None:
            self._listening = await self._open(direct)
        if self._listening is None:
            # No entry of its own: a configured one (a proxy's address, say) is all there is.
            await self._end()
            self._wanted = wanted
            self._applied = revision
            routes, at = self._outside(()), time.time()
            state = RemoteState.CANDIDATE if routes else RemoteState.UNAVAILABLE
            if not wanted.outside:
                state, routes = RemoteState.OFF, ()
            reason = Reason.LISTENER_UNAVAILABLE if wanted.outside else None
            self._status = Status(state, revision, reason, routes=routes, checked_at=at)
            return

        await self._keep(wanted, self._listening)
        if self._relay is not None and wanted.relay:
            self._relay.refresh()
        self._applied = revision
        self._status = replace(self._status, revision=revision)

    """Status"""

    def _nearby(self) -> NearbyStatus:
        # Not wanted: as the announcement stands (off once withdrawn), never off by the setting
        # alone while it is still being withdrawn.
        if not self._wanted.nearby:
            return self._announcer.status if self._announcer is not None else NearbyStatus()
        if self._listening is None or self._announcer is None:
            return NearbyStatus(NearbyState.UNAVAILABLE)
        return self._announcer.status

    def _relayed(self) -> RelayStatus:
        # Not wanted: as its link stands (off once closed), never off by the setting alone while
        # it is still closing.
        if not self._wanted.relay:
            return self._relay.status if self._relay is not None else RelayStatus()
        if self._link() is None or self._relay is None:
            return RelayStatus(RelayState.UNCONFIGURED)
        if self._listening is None:
            return RelayStatus(RelayState.UNAVAILABLE, self._relay.status.service)
        return self._relay.status

    def status(self, principal: Principal) -> Status:
        """How remote access stands, as the Host can tell it: apart from the setting."""
        permit(principal, Action.REMOTE_READ)
        return replace(self._status, nearby=self._nearby(), relay=self._relayed())

    def entries(self) -> list[Entry]:
        """The routes it publishes while any access is allowed and its entry listens, each
        opened and closed with remote access: those of an entry it opened on every address
        (``management.url``, then this machine's on its own network), the relay's while linked,
        then those a gateway mapped or this machine's IPv6 address (candidates until a device
        reaches one). The relay alone allowed, the relay's only. Reads this machine's address:
        a call for a thread."""
        if not self._wanted.any or self._listening is None:
            return []

        found = self._own_url()
        listening = self._listening
        if listening.own and listening.wide and (here := lan_address(socket.AF_INET)) is not None:
            route = address_url("https", here, listening.port)
            found.append(Entry(route, RouteSource.AUTOMATIC, reach_of(route), switched=True))
        if self._relay is not None and self._wanted.relay and (route := self._relay.route):
            found.append(Entry(route, RouteSource.RELAY, AddressKind.NAMED, switched=True))
        automatic = [
            Entry(route, RouteSource.AUTOMATIC, reach_of(route), switched=True)
            for route in self._automatic
        ]
        return [*found, *automatic]

    """Lifecycle"""

    async def aclose(self) -> None:
        """Stop keeping remote access: its mappings removed, its announcement withdrawn, its
        relay link ended, what it opened closed."""
        if self._closed:
            return
        self._closed = True
        await self._end()
