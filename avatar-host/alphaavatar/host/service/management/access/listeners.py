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
Host's own user; and its network listener, over TLS off loopback, for paired devices and for
anyone asking who the Host is. They serve what they are given (one application per channel);
which calls are allowed is the API's and the security policy's, not theirs."""

from __future__ import annotations

import contextlib
import logging
import shutil
import ssl
from typing import TYPE_CHECKING

from aiohttp import web

from alphaavatar.core.ipc import private_socket_path

from ..security.enums import Channel

if TYPE_CHECKING:
    from collections.abc import Callable

    from ..config import ManagementConfig
    from ..security.tls import ServedCertificate

logger = logging.getLogger(__name__)


def _url(bind: str, port: int, tls: bool) -> str:
    host = f"[{bind}]" if ":" in bind else bind
    return f"{'https' if tls else 'http'}://{host}:{port}"


class Listeners:
    """The local socket and the network listener of one Host, and the addresses they are
    reached at: ``socket_path``; ``listen``, the network listener's own; ``url``, the one
    clients use, which may be another or unknown."""

    def __init__(self, config: ManagementConfig, *, bound: bool) -> None:
        # The management settings, and whether the Host is ``start``'s (which keeps starting
        # without a network listener it cannot open).
        self._config, self._bound = config, bound

        # What runs: each listener's runner, and the socket's private directory.
        self._runners: list[web.AppRunner] = []
        self._socket_dir: str | None = None

        # Where they are reached.
        self.socket_path: str | None = None
        self.listen: str | None = None
        self.url: str | None = None

    async def start(
        self, application: Callable[[Channel], web.Application], served: ServedCertificate | None
    ) -> None:
        """Listen: the local socket, then the network listener (with ``served`` when there is
        a certificate). What started is closed by ``close``, however far this got."""
        # The local socket: the Host's own user, every scope.
        self._socket_dir, self.socket_path = private_socket_path("alphaavatar-host-", "host.sock")
        local = web.AppRunner(application(Channel.LOCAL), access_log=None, shutdown_timeout=5.0)
        self._runners.append(local)
        await local.setup()
        await web.UnixSite(local, self.socket_path).start()

        # The network listener: identity and pairing for anyone, the rest for paired devices.
        context = None
        if served is not None:
            context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
            context.load_cert_chain(served.certificate, served.key)
        network = web.AppRunner(application(Channel.NETWORK), access_log=None, shutdown_timeout=5.0)
        self._runners.append(network)
        await network.setup()
        config = self._config
        try:
            site = web.TCPSite(network, config.bind, config.port, ssl_context=context)
            await site.start()
        except OSError as error:
            if not self._bound:
                raise

            # A start keeps starting without it, as it did before the Host had one.
            logger.warning(
                "Host management over the network is unavailable bind=%s port=%d: %s",
                config.bind,
                config.port,
                error.strerror or error,
            )
            return
        port = network.addresses[0][1]
        self.listen = _url(config.bind, port, context is not None)
        if config.url is not None:
            self.url = config.url
        elif not config.every_address:
            self.url = self.listen

    async def close(self) -> None:
        """Stop listening, the network listener first, and remove the socket's directory."""
        for runner in reversed(self._runners):
            with contextlib.suppress(Exception):
                await runner.cleanup()
        self._runners.clear()
        if self._socket_dir is not None:
            shutil.rmtree(self._socket_dir, ignore_errors=True)
            self._socket_dir = None
