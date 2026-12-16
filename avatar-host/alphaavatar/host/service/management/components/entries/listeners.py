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
"""How the management service is reached: its local socket, in a private directory, for the
Host's own user; its local entry, ``http://127.0.0.1:<local_port>``, for this computer's browser
(and a first device's request); and its network entry, when set, over TLS off loopback, for
paired devices and for anyone asking who the Host is. Remote access, when no network entry is set,
opens one of its own (``open_remote``): on every address, IPv4 and IPv6, or on loopback alone for
its relay link, the network's channel all the same; and closes it when it is turned off. They
serve what they are given (one application per channel); which calls are allowed is the API's
and the security policy's, not theirs."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import ssl
import time
from typing import TYPE_CHECKING

from aiohttp import web
from aiohttp.abc import AbstractAccessLogger

from alphaavatar.core.cleanup import wait_for_cleanup
from alphaavatar.core.ipc import private_socket_path

from ...security.enums import Channel

if TYPE_CHECKING:
    from collections.abc import Callable

    from ...config import ManagementConfig
    from ...security.tls import ServedCertificate

logger = logging.getLogger(__name__)

# Diagnosis on demand: the network entry's requests, one line each (``_Accessed``).
ACCESS_LOG_ENV = "ALPHAAVATAR_HOST_ACCESS_LOG"


class _Accessed(AbstractAccessLogger):
    """One line per request the network entry answered, with ``ALPHAAVATAR_HOST_ACCESS_LOG=1``:
    when it began (``at``, the wall clock in ms since the epoch, as the App's and the CI's
    diagnostics are timed), its method and path (never its query), its status, how long it took
    and who asked."""

    def log(
        self, request: web.BaseRequest, response: web.StreamResponse, time_taken: float
    ) -> None:
        began = round((time.time() - time_taken) * 1000)
        self.logger.info(
            "access at=%d %s %s %d ms=%.1f from=%s",
            began,
            request.method,
            request.path,
            response.status,
            time_taken * 1000,
            request.remote,
        )


def _url(bind: str, port: int, tls: bool) -> str:
    host = f"[{bind}]" if ":" in bind else bind
    return f"{'https' if tls else 'http'}://{host}:{port}"


def _context(served: ServedCertificate) -> ssl.SSLContext:
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.load_cert_chain(served.certificate, served.key)
    return context


def _access_log() -> logging.Logger | None:
    return (
        logging.getLogger(f"{__name__}.access") if os.environ.get(ACCESS_LOG_ENV) == "1" else None
    )


class Listeners:
    """The local socket, the local entry and the network entry of one Host, and the addresses
    they are reached at: ``socket_path``; ``local``, the local entry's one origin; ``listen``,
    the network entry's own; ``url``, the one clients use there, which may be another or
    unknown."""

    def __init__(self, config: ManagementConfig, *, bound: bool) -> None:
        # The management settings, and whether the Host is ``start``'s (which keeps starting
        # without a network listener it cannot open).
        self._config, self._bound = config, bound

        # What runs: each listener's runner, and the socket's private directory; what serves
        # each channel, once started.
        self._runners: list[web.AppRunner] = []
        self._socket_dir: str | None = None
        self._application: Callable[[Channel], web.Application] | None = None

        # Remote access's own network entry: its runner from the moment it is made, its port
        # and whether it listens on IPv6 once it listens, whether on every address, and one
        # open or close at a time.
        self._remote: web.AppRunner | None = None
        self.remote: tuple[int, bool] | None = None
        self._wide = False
        self._remote_lock = asyncio.Lock()

        # Where they are reached.
        self.socket_path: str | None = None
        self.local: str | None = None
        self.listen: str | None = None
        self.url: str | None = None

    async def _site(self, site: web.BaseSite, what: str) -> bool:
        """Start ``site``; one a ``start`` Host cannot open is left out, as it was before the
        Host had it, while ``host start`` stops."""
        try:
            await site.start()
        except OSError as error:
            if not self._bound:
                raise

            logger.warning("Host management %s is unavailable: %s", what, error.strerror or error)
            return False
        return True

    async def start(
        self, application: Callable[[Channel], web.Application], served: ServedCertificate | None
    ) -> None:
        """Listen: the local socket, the local entry, then the network entry when set (with
        ``served`` when there is a certificate). What started is closed by ``close``, however
        far this got."""
        # The local socket: the Host's own user, every scope.
        self._application = application
        self._socket_dir, self.socket_path = private_socket_path("alphaavatar-host-", "host.sock")
        local = web.AppRunner(application(Channel.LOCAL), access_log=None, shutdown_timeout=5.0)
        self._runners.append(local)
        await local.setup()
        await web.UnixSite(local, self.socket_path).start()

        # The local entry: this computer's browser, over loopback, one origin.
        config = self._config
        here = web.AppRunner(application(Channel.LOOPBACK), access_log=None, shutdown_timeout=5.0)
        self._runners.append(here)
        await here.setup()
        site = web.TCPSite(here, "127.0.0.1", config.local_port)
        if await self._site(site, f"on this computer port={config.local_port}"):
            self.local = _url("127.0.0.1", here.addresses[0][1], False)

        # The network entry: identity and pairing for anyone, the rest for paired devices.
        if config.bind is None:
            return
        context = _context(served) if served is not None else None
        network = web.AppRunner(
            application(Channel.NETWORK),
            access_log=_access_log(),
            access_log_class=_Accessed,
            shutdown_timeout=5.0,
        )
        self._runners.append(network)
        await network.setup()
        site = web.TCPSite(network, config.bind, config.port, ssl_context=context)
        if not await self._site(site, f"over the network {config.bind}:{config.port}"):
            return
        port = network.addresses[0][1]
        self.listen = _url(config.bind, port, context is not None)
        if config.url is not None:
            self.url = config.url
        elif not config.every_address:
            self.url = self.listen

    async def _start_remote(
        self, runner: web.AppRunner, context: ssl.SSLContext, *, wide: bool
    ) -> tuple[int, bool] | None:
        """Start ``runner``'s sites: every IPv4 address at ``port``, then every IPv6 address at
        the same port where this machine has IPv6; not ``wide``, IPv4 loopback alone. None when
        IPv4 cannot listen."""
        await runner.setup()
        try:
            address = "0.0.0.0" if wide else "127.0.0.1"
            await web.TCPSite(runner, address, self._config.port, ssl_context=context).start()
        except OSError as error:
            logger.warning(
                "Remote access cannot listen on port %s: %s",
                self._config.port,
                error.strerror or error,
            )
            return None

        port = runner.addresses[0][1]
        if not wide:
            return port, False
        try:
            await web.TCPSite(runner, "::", port, ssl_context=context).start()
        except OSError as error:  # No IPv6 here, or its port taken: IPv4 alone
            logger.info("Remote access listens on IPv4 only: %s", error.strerror or error)
            return port, False
        return port, True

    async def _close_remote_locked(self) -> None:
        """Close the remote entry's runner, whatever of it started; finished even when the
        caller is canceled meanwhile (its cancellation then propagates)."""
        runner, self._remote, self.remote = self._remote, None, None
        if runner is None:
            return

        async def cleanup() -> None:
            with contextlib.suppress(Exception):
                await runner.cleanup()

        await wait_for_cleanup(asyncio.ensure_future(cleanup()))

    async def open_remote(
        self, served: ServedCertificate, *, wide: bool = True
    ) -> tuple[int, bool] | None:
        """Remote access's network entry, when none is set (``_start_remote``), on every address
        or (not ``wide``) on loopback alone: its port and whether IPv6 listens; None when it
        cannot listen (the port taken, say), nothing left open. Open already as wide: the same;
        open otherwise, closed first (its connections ended). The runner is owned from the
        moment it is made, so that ``close_remote``, or a failure or cancellation while its sites
        start, closes whatever of it already listens; one open or close at a time."""
        if self._application is None:
            raise RuntimeError("The listeners open remote access's entry once they started")

        async with self._remote_lock:
            if self.remote is not None and self._wide == wide:
                return self.remote
            await self._close_remote_locked()

            runner = web.AppRunner(
                self._application(Channel.NETWORK),
                access_log=_access_log(),
                access_log_class=_Accessed,
                shutdown_timeout=5.0,
            )
            self._remote = runner
            try:
                started = await self._start_remote(runner, _context(served), wide=wide)
            except BaseException:
                await self._close_remote_locked()
                raise
            if started is None:
                await self._close_remote_locked()
                return None

            self.remote, self._wide = started, wide
            return started

    async def close_remote(self) -> None:
        """Close remote access's network entry, if open, once an opening under way has ended:
        when it returns, nothing of it listens and its connections ended."""
        async with self._remote_lock:
            await self._close_remote_locked()

    async def close(self) -> None:
        """Stop listening, the network entry first (remote access's, then the one set), then
        the local entry and the socket, and remove the socket's directory."""
        await self.close_remote()
        for runner in reversed(self._runners):
            with contextlib.suppress(Exception):
                await runner.cleanup()
        self._runners.clear()
        if self._socket_dir is not None:
            shutil.rmtree(self._socket_dir, ignore_errors=True)
            self._socket_dir = None
