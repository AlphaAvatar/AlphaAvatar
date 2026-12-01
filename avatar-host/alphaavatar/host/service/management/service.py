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
"""One Host for an application home: its management service first, outermost, and the Avatar
it runs on request inside it.

The service starts without any Avatar configuration and stays while Avatars start, fail and
stop: configuration, credentials, Doctor and the Avatar's own lifecycle are reached through it.
One runs per home, under the home's lock. A Host that ``alphaavatar host start`` began runs
until it is stopped; one that ``alphaavatar start`` began (``bound``) ends with its Avatar, as
start always has, and answers with start's exit code.
"""

from __future__ import annotations

import asyncio
import contextlib
import errno
import fcntl
import json
import logging
import os
import shutil
import socket
import ssl
import sys
import time
from functools import partial
from typing import TYPE_CHECKING, Any

from aiohttp import web

from alphaavatar.agents.utils.files.atomic import write_text_atomic
from alphaavatar.core.ipc import private_socket_path
from alphaavatar.host.version import __version__

from . import commands, home, invitation, tls
from .avatar import AvatarService, Runtime
from .client import LOCK_FILE, RUN_FILE, running_host
from .config import ManagementConfig
from .devices import Devices
from .enums import AvatarState
from .operations import ManagementError, Operations, Progress
from .schemas import Operation, stamp
from .server import ManagementAPI

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from alphaavatar.host.configs import ApplicationConfig, ConfigSource
    from alphaavatar.host.log.log_config import LogConfig
    from alphaavatar.host.log.runtime import HostLog
    from alphaavatar.host.workspace import ApplicationPaths

logger = logging.getLogger(__name__)

API_VERSION = 1


class HostRunning(Exception):
    """Another Host runs for this application home: its run file, as far as it is known."""

    def __init__(self, found: dict[str, Any] | None) -> None:
        pid = (found or {}).get("pid", "unknown")
        super().__init__(f"A Host already runs for this application home (pid {pid})")
        self.found = found


def _build() -> dict[str, Any] | None:
    """The Linux package build this Host runs from, as its manifest names it; None outside one."""
    from alphaavatar.host.tools.setup.environment import Installation, SetupError

    try:
        manifest = Installation.running().manifest
    except (SetupError, OSError, ValueError, KeyError):
        return None
    return {"id": manifest.get("id"), "release": manifest.get("release")}


def _url(bind: str, port: int, tls: bool) -> str:
    host = f"[{bind}]" if ":" in bind else bind
    return f"{'https' if tls else 'http'}://{host}:{port}"


def management_config(paths: ApplicationPaths, **changes: Any) -> ManagementConfig:
    """The ``management`` settings of the home, with ``changes`` (such as the CLI's ``bind``
    and ``port``) over them."""
    from pydantic import ValidationError

    from alphaavatar.host.configs.bundles import ConfigReferenceError, read_settings

    try:
        settings = read_settings(paths).get("management") or {}
    except ConfigReferenceError as error:
        raise ManagementError("invalid_settings", str(error)) from None
    if not isinstance(settings, dict):
        raise ManagementError("invalid_settings", "management in the settings is a mapping")

    try:
        return ManagementConfig.model_validate(
            settings | {k: v for k, v in changes.items() if v is not None}
        )
    except ValidationError as error:
        problems = "; ".join(
            f"{'.'.join(map(str, item['loc'])) or 'management'}: {item['msg']}"
            for item in error.errors()
        )
        raise ManagementError("invalid_settings", f"management settings: {problems}") from None


class HostService:
    """One Host of an application home: the management service, and the Avatar it runs."""

    def __init__(
        self,
        paths: ApplicationPaths,
        config: ManagementConfig,
        *,
        environ: Mapping[str, str],
        logs: HostLog | None = None,
        idle_log: LogConfig | None = None,
        devmode: bool = False,
        bound: bool = False,
        load: Callable[[str | None, Sequence[str]], tuple[ApplicationConfig, ConfigSource]]
        | None = None,
        launch: Callable[[ApplicationConfig], Runtime] | None = None,
    ) -> None:
        # The home, its management settings, and the environment every child and start begins
        # with: the Host's own, before any Avatar's credentials.
        self.paths, self.config = paths, config
        self.environ = dict(environ)
        self._bound = bound

        # What it is made of: its operations, its Avatar, the devices it authorizes.
        self.operations = Operations()
        self.avatar = AvatarService(
            paths,
            self.operations,
            environ=self.environ,
            logs=logs,
            idle_log=idle_log,
            devmode=devmode,
            load=load,
            launch=launch,
        )
        # The certificate the network listener serves: a configured one, read now; the Host's
        # own, made when it starts; none on loopback.
        self._served = tls.configured_certificate(config.tls) if config.tls is not None else None
        self.devices = Devices(paths, certificate=self._served and self._served.der)

        # Its listeners: the local socket, in a private directory; the network listener's own
        # address, and the URL clients reach it by, which may be another or unknown.
        self._runners: list[web.AppRunner] = []
        self._socket_dir: str | None = None
        self.socket_path: str | None = None
        self.listen: str | None = None
        self.url: str | None = None

        # Lifecycle: the home's lock, when it started, and its stop request.
        self._lock: int | None = None
        self.started_at: float | None = None
        self._stop = asyncio.Event()

    """Host"""

    def identity(self) -> dict[str, Any]:
        """Who this Host is, as anyone reaching it may know: never its home or machine."""
        pairing = self.devices.pairing()["code"]
        return {
            "host_id": self.devices.host_id,
            "api": API_VERSION,
            "version": __version__,
            "url": self.url,
            "tls": self._served is not None,
            "fingerprint": self.devices.host_fingerprint,
            # The public key of the certificate it serves itself, which a device may pin; none
            # when it serves none (on loopback, or behind a TLS proxy).
            "tls_spki": self._served.spki if self._served is not None else None,
            "pairing": {"active": pairing is not None and pairing["state"] == "active"},
        }

    def invite(self, code: str, expires: str, url: str | None) -> dict[str, Any]:
        """The invitation for a pairing code, at ``url`` or the address a device reaches: the
        Host's URL, or on every address this machine's on its network, of the family it listens
        on (``::`` IPv6, else IPv4). None, and why, when no address is known."""
        address = url
        if address is None and self.url is not None:
            address = self.url
        if address is None and self.config.every_address and self.listen is not None:
            family = socket.AF_INET6 if self.config.bind == "::" else socket.AF_INET
            here = invitation.lan_address(family)
            port = self.listen.rsplit(":", 1)[1]
            if here is None:
                version = "IPv6" if family == socket.AF_INET6 else "IPv4"
                return {
                    "invitation": None,
                    "invitation_problem": f"No {version} address of this machine that a device on "
                    "its network reaches is known: pass the address with --url",
                }
            address = invitation.address_url(
                "https" if self._served is not None else "http", here, port
            )
        if address is None:
            return {
                "invitation": None,
                "invitation_problem": "No address a device reaches is known",
            }

        try:
            checked = invitation.checked_url(address)
        except ManagementError as error:
            if url is not None:
                raise
            return {"invitation": None, "invitation_problem": str(error)}
        identity = self.identity()
        link = invitation.invitation(
            url=checked,
            code=code,
            expires=expires,
            host_id=identity["host_id"],
            fingerprint=identity["fingerprint"],
            spki=identity["tls_spki"],
        )
        return {"invitation": link, "invitation_url": checked, "invitation_problem": None}

    async def status(self) -> dict[str, Any]:
        """This Host, its Avatar and its running operations, for its user and its managers."""
        running = [
            {key: value for key, value in operation.to_dict().items() if key != "result"}
            for operation in self.operations.recent()
            if not operation.terminal
        ]
        return {
            **self.identity(),
            "pid": os.getpid(),
            "home": str(self.paths.root),
            "started_at": stamp(self.started_at),
            "bound": self._bound,
            "build": await asyncio.to_thread(_build),
            "management": {
                "listen": self.listen,
                "bind": self.config.bind,
                "port": self.config.port,
                "origins": self.config.origins,
            },
            "avatar": await self.avatar.describe(),
            "operations": running,
        }

    def request_stop(self) -> None:
        self._stop.set()

    async def scrubber(self) -> Callable[[str], str]:
        """What masks the credentials this Host knows of now, read off the event loop."""
        return await asyncio.to_thread(partial(home.scrubber, self.paths, self.environ))

    """Operations"""

    async def _snapshotted(
        self, target: str | None, overrides: Sequence[str], run: Callable[[], Any]
    ) -> dict[str, Any]:
        """What ``run`` (a command that loads the configuration in a process of its own)
        returns, with the revision of each file it read: as they were before it ran, and
        after; unknown (``files`` null, ``files_changed``) when they changed meanwhile, as the
        command may have read either."""
        before = await asyncio.to_thread(home.snapshot, self.paths, target, overrides)

        async def files() -> dict[str, Any]:
            after = await asyncio.to_thread(home.snapshot, self.paths, target, overrides)
            return {"files": before if after == before else None, "files_changed": after != before}

        try:
            result = await run()
        except ManagementError as error:
            if isinstance(error.result, dict) and "report" in error.result:
                error.result = error.result | await files()  # A canceled Doctor's report
            raise
        return result | await files()

    async def _checked(
        self, target: str | None, overrides: Sequence[str], progress: Progress
    ) -> dict[str, Any]:
        scrub = await self.scrubber()
        check = partial(
            commands.check_configuration,
            target,
            overrides,
            environ=self.environ,
            scrub=scrub,
            progress=progress,
        )
        return await self._snapshotted(target, overrides, check)

    async def _diagnosed(
        self, target: str | None, overrides: Sequence[str], progress: Progress, **options: Any
    ) -> dict[str, Any]:
        scrub = await self.scrubber()
        diagnose = partial(
            commands.diagnose,
            target,
            overrides,
            environ=self.environ,
            scrub=scrub,
            progress=progress,
            **options,
        )
        return await self._snapshotted(target, overrides, diagnose)

    def check_config(
        self, target: str | None, overrides: Sequence[str], *, key: str | None = None
    ) -> Operation:
        """``config check`` of a configuration, as an operation: its answer is the result."""
        work = partial(self._checked, target, list(overrides))
        request = {"target": target, "override_keys": [o.partition("=")[0] for o in overrides]}
        return self.operations.start("config.check", work, target=request, key=key)

    def diagnose(
        self,
        target: str | None,
        overrides: Sequence[str],
        *,
        metrics: bool,
        rounds: int,
        authorize: bool,
        key: str | None = None,
    ) -> Operation:
        """Doctor on a configuration, as an operation whose result is its report; one at a
        time, as each starts a runtime of its own."""
        if key is not None and (known := self.operations.keyed("doctor", key)):
            return known
        if (running := self.operations.running("doctor")) is not None:
            raise ManagementError(
                "operation_in_progress", "Doctor is running", result={"operation": running.id}
            )

        work = partial(
            self._diagnosed,
            target,
            list(overrides),
            metrics=metrics,
            rounds=rounds,
            authorize=authorize,
        )
        request = {
            "target": target,
            "override_keys": [o.partition("=")[0] for o in overrides],
            "metrics": metrics,
            "rounds": rounds,
            "authorize": authorize,
        }
        return self.operations.start("doctor", work, target=request, key=key)

    """Lifecycle"""

    def _lock_home(self) -> None:
        """Take the home's lock, waiting a moment for a CLI probing it to let go."""
        self.paths.run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        descriptor = os.open(
            self.paths.run_dir / LOCK_FILE,
            os.O_RDWR | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW,
            0o600,
        )
        deadline = time.monotonic() + 1.0
        while True:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as error:
                if error.errno not in (errno.EWOULDBLOCK, errno.EAGAIN):
                    os.close(descriptor)
                    raise
                if time.monotonic() >= deadline:
                    os.close(descriptor)
                    try:
                        found = running_host(self.paths, wait=2.0)
                    except Exception:  # What it is matters less than that it runs.
                        found = None
                    raise HostRunning(found) from None

                time.sleep(0.05)
        self._lock = descriptor
        with contextlib.suppress(FileNotFoundError):
            (self.paths.run_dir / RUN_FILE).unlink()  # An earlier Host's, killed: it names nothing

    async def _listen(self, api: ManagementAPI) -> None:
        # The local socket: the Host's own user, every scope.
        self._socket_dir, self.socket_path = private_socket_path("alphaavatar-host-", "host.sock")
        local = web.AppRunner(api.application("local"), access_log=None, shutdown_timeout=5.0)
        self._runners.append(local)
        await local.setup()
        await web.UnixSite(local, self.socket_path).start()

        # The network listener: identity and pairing for anyone, the rest for paired devices.
        context = None
        if self._served is not None:
            context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
            context.load_cert_chain(self._served.certificate, self._served.key)
        network = web.AppRunner(api.application("network"), access_log=None, shutdown_timeout=5.0)
        self._runners.append(network)
        await network.setup()
        try:
            site = web.TCPSite(network, self.config.bind, self.config.port, ssl_context=context)
            await site.start()
        except OSError as error:
            if not self._bound:
                raise

            # A start keeps starting without it, as it did before the Host had one.
            logger.warning(
                "Host management over the network is unavailable bind=%s port=%d: %s",
                self.config.bind,
                self.config.port,
                error.strerror or error,
            )
            return
        port = network.addresses[0][1]
        self.listen = _url(self.config.bind, port, context is not None)
        if self.config.url is not None:
            self.url = self.config.url
        elif not self.config.every_address:
            self.url = self.listen

    def _write_run_file(self) -> None:
        found = {
            "pid": os.getpid(),
            "socket": self.socket_path,
            "url": self.url,
            "listen": self.listen,
            "host_id": self.devices.host_id,
            "version": __version__,
            "started_at": stamp(self.started_at),
            "bound": self._bound,
            "executable": sys.executable,
        }
        write_text_atomic(self.paths.run_dir / RUN_FILE, json.dumps(found, indent=2) + "\n")

    async def _start(self) -> None:
        await asyncio.to_thread(self._lock_home)
        try:
            self.started_at = time.time()
            if self.config.own_tls:
                self._served = await asyncio.to_thread(tls.own_certificate, self.paths.settings_dir)
                self.devices.use_certificate(self._served.der)
            await self.devices.load()
            await self._listen(ManagementAPI(self))
            await asyncio.to_thread(self._write_run_file)
        except BaseException:
            await self._close()
            raise
        logger.info("Host management ready socket=%s url=%s", self.socket_path, self.url or "none")

    async def _close(self) -> None:
        # The Avatar first, then what still runs: a start under way, Doctor, a check.
        await self.avatar.aclose()
        await self.operations.aclose()
        await self.avatar.aclose()

        # The run file first, so that it never names a socket already gone; the lock last.
        if self._lock is not None:
            with contextlib.suppress(OSError):
                (self.paths.run_dir / RUN_FILE).unlink()
        for runner in reversed(self._runners):
            with contextlib.suppress(Exception):
                await runner.cleanup()
        self._runners.clear()
        if self._socket_dir is not None:
            shutil.rmtree(self._socket_dir, ignore_errors=True)
            self._socket_dir = None
        if self._lock is not None:
            os.close(self._lock)  # The lock file stays: see client.lock_file.
            self._lock = None

    def _exit_code(self) -> int:
        """0, stopped; for a Host start began, start's code for how its Avatar ended."""
        run = self.avatar.run
        if not self._bound or run is None or run.state != AvatarState.FAILED:
            return 0

        failure = run.failure or {}
        return 2 if failure.get("code") == "configuration" else 1

    async def run(self, avatar: tuple[str | None, Sequence[str]] | None = None) -> int:
        """Serve until stopped (or, bound, until its Avatar ends), starting ``avatar`` first if
        given; the exit code, as ``_exit_code`` says."""
        await self._start()
        try:
            if avatar is not None:
                self.avatar.start(avatar[0], avatar[1])
            waits = [asyncio.ensure_future(self._stop.wait())]
            if self._bound:
                waits.append(asyncio.ensure_future(self.avatar.ended.wait()))
            try:
                await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for waiting in waits:
                    waiting.cancel()
        finally:
            await self._close()
        return self._exit_code()
