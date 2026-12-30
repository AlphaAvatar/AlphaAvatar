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

This module assembles the Host and owns its lifecycle; what it is made of lives beside it:
``components``, by function (operations, the Avatar, configuration, pairing and its invitations,
devices, the entries the Host is reached by, remote access: its setting, the network kept as it
says, the relay), ``security`` (who calls, what each action needs, TLS) and ``api`` (the HTTP
routes).
"""

from __future__ import annotations

import asyncio
import contextlib
import errno
import fcntl
import json
import logging
import os
import sys
import time
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.agents.utils.files.atomic import write_text_atomic
from alphaavatar.host.version import __version__

from . import layout
from .api import ManagementAPI
from .api.contract import protocol
from .client import LOCK_FILE, RUN_FILE, running_host
from .components.avatar import AvatarService
from .components.avatar.enums import AvatarState
from .components.configuration import ConfigurationService
from .components.devices import Devices
from .components.entries import Listeners
from .components.operations import Operations
from .components.operations.enums import OperationState
from .components.pairing import Pairing, invitation
from .components.remote import RemoteAccess, RemoteRoutes
from .components.remote.enums import RouteSource
from .components.remote.nearby import Announcer
from .components.remote.network import reach_of
from .components.remote.relay import RelayLink
from .components.remote.schemas import Entry
from .components.setup import SetupService
from .components.sign_in import CHANGES, SignInService
from .errors import ManagementError
from .security import tls
from .security.access import OWNER, permit
from .security.enums import Action
from .security.identity import Documents, load_identity
from .timestamps import stamp

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from alphaavatar.host.configs import ApplicationConfig, ConfigSource
    from alphaavatar.host.log.log_config import LogConfig
    from alphaavatar.host.log.runtime import HostLog
    from alphaavatar.host.workspace import ApplicationPaths

    from .components.avatar import Runtime
    from .components.operations import Progress
    from .components.operations.schemas import Operation, OperationRequest
    from .config import ManagementConfig
    from .security.schemas import Principal
    from .security.tls import ServedCertificate

logger = logging.getLogger(__name__)

# How long the Python a restart starts with has to answer its version before it is refused.
RESTART_CHECK = 60.0


class HostRunning(Exception):
    """Another Host runs for this application home: its run file, as far as it is known."""

    def __init__(self, found: dict[str, Any] | None) -> None:
        pid = (found or {}).get("pid", "unknown")
        super().__init__(f"A Host already runs for this application home (pid {pid})")
        self.found = found


def _build() -> dict[str, Any] | None:
    """The package build this Host runs from (the Linux base, the macOS Host application), as
    its manifest names it; None outside one."""
    from alphaavatar.host.tools.setup.environment import package_share

    share = package_share()
    try:
        manifest = json.loads((share / "manifest.json").read_text("utf-8")) if share else None
    except (OSError, ValueError):
        return None
    if not isinstance(manifest, dict):
        return None
    return {"id": manifest.get("id"), "release": manifest.get("release")}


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

        # What it is made of: the operations the others run as, its configuration and
        # credentials, Setup's reading of them and the sign-ins that fill them, its Avatar, the
        # devices it authorizes and how new ones pair.
        self.operations = Operations()
        self.configuration = ConfigurationService(
            paths, self.operations, environ=self.environ, changes=CHANGES
        )
        self.setup = SetupService(
            paths,
            self.operations,
            self.configuration,
            environ=self.environ,
            artifacts=config.artifacts,
        )
        self.sign_in = SignInService(paths, self.operations, environ=self.environ)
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
        self.devices = Devices(paths)
        self.pairing = Pairing(self.devices)

        # Its identity, read (or made, once) when it starts, and what it signs with it.
        self._documents: Documents | None = None

        # The certificate the network listener serves: a configured one, read now; the Host's
        # own, made when it starts; none on loopback. And its listeners.
        self._served = tls.configured_certificate(config.tls) if config.tls is not None else None
        self.listeners = Listeners(config, bound=bound)

        # Remote access: its setting, and what it keeps as the setting says (the entry, its
        # announcement on this network, the routes from outside, the relay link).
        announcer = Announcer(lambda: self.host_id)
        self.remote_routes = RemoteRoutes(
            self.listeners,
            config,
            self.own_tls,
            self._configured,
            announcer=announcer,
            relay=self._relay_link,
        )
        self.remote = RemoteAccess(paths.host.settings_dir, self.remote_routes.apply)

        # Lifecycle: the home's lock, when it started and from which build, and its stop request.
        self._lock: int | None = None
        # An earlier layout's lock, held too: no Host of that layout runs beside this one.
        self._earlier_lock: int | None = None
        self.started_at: float | None = None
        self.build: dict[str, Any] | None = None
        self._stop = asyncio.Event()
        # The Python this Host starts again with once stopped for a restart (None: it ends), and
        # the task that stops it once the last restart's operation is written.
        self.restart_with: str | None = None
        self._restarting: asyncio.Task[None] | None = None

    @property
    def socket_path(self) -> str | None:
        return self.listeners.socket_path

    @property
    def local(self) -> str | None:
        """The local entry's one origin, ``http://127.0.0.1:<port>``, once it listens."""
        return self.listeners.local

    @property
    def listen(self) -> str | None:
        return self.listeners.listen

    @property
    def url(self) -> str | None:
        return self.listeners.url

    @property
    def documents(self) -> Documents:
        """What the Host signs with its identity; there once it is prepared."""
        if self._documents is None:
            raise RuntimeError("The Host's identity is read when it starts")
        return self._documents

    @property
    def host_id(self) -> str:
        return self.documents.identity.host_id

    @property
    def fingerprint(self) -> str:
        """Its identity key's fingerprint, to compare by eye: the same on every route, whatever
        TLS key serves it."""
        return self.documents.identity.fingerprint

    @property
    def tls_spki(self) -> str | None:
        """The public key of the certificate the network listener serves itself, which a
        device may pin; none when it serves none (on loopback, or behind a TLS proxy)."""
        return self._served.spki if self._served is not None else None

    def tls_keys(self) -> list[str]:
        """The pins of the TLS keys the Host's identity signs as its own: its listener's
        certificate's, then its proxy's (``management.proxy_certificate``), read now. A call for
        a thread."""
        keys = [self.tls_spki] if self.tls_spki is not None else []
        if self.config.proxy_certificate is not None:
            proxy = tls.certificate_pin(self.config.proxy_certificate)
            if proxy is not None and proxy not in keys:
                keys.append(proxy)
        return keys

    """Host"""

    def hello(self) -> dict[str, Any]:
        """What any client may ask first: the product, its release version and protocol
        revision, which a client compares with its own, and the build, for diagnosis."""
        return {
            "product": "alphaavatar",
            "version": __version__,
            "protocol": protocol(),
            "build": self.build,
        }

    def identity(self) -> dict[str, Any]:
        """Who this Host is, as anyone reaching it may know: never its home or machine."""
        return {
            "host_id": self.host_id,
            "identity_key": self.documents.identity.identity_key,
            "version": __version__,
            "url": self.url,
            "tls": self._served is not None,
            "fingerprint": self.fingerprint,
            "tls_spki": self.tls_spki,
            "pairing": {"active": self.pairing.active()},
        }

    async def own_tls(self) -> ServedCertificate:
        """The certificate the network entry serves: the one configured, else the Host's own,
        made (or renewed) now if it has none yet."""
        if self._served is None:
            settings_dir = self.paths.host.settings_dir
            self._served = await asyncio.to_thread(tls.own_certificate, settings_dir)
        return self._served

    def _relay_link(self) -> RelayLink | None:
        """The link to the relay service the Host's settings name (``management.relay``), made
        once its identity is read; None when none is set."""
        relay = self.config.relay
        if relay is None:
            return None

        identity = self.documents.identity

        async def document() -> tuple[str, str]:
            return await asyncio.to_thread(self.signed_document)

        return RelayLink(
            relay.url,
            token=relay.token,
            ca_file=Path(relay.ca) if relay.ca is not None else None,
            identity_key=identity.identity_key,
            host_id=identity.host_id,
            sign=identity.sign,
            document=document,
            changed=lambda: None,  # Its routes and status are read when asked: nothing kept
        )

    def _configured(self) -> list[Entry]:
        """The routes of the network entry the Host's settings keep open
        (``components.pairing.invitation.routes``: ``management.url``, else where it listens, and this
        machine's address on every address): open whatever remote access is."""
        served = self._served is not None
        found = invitation.routes(
            reached=self.url, listen=self.listen, config=self.config, tls=served
        )
        return [
            Entry(route, RouteSource.CONFIGURED, reach_of(route), switched=False) for route in found
        ]

    def entries(self) -> list[Entry]:
        """Every route a client reaches this Host by, with its source: the configured network
        entry's, then remote access's (``components.remote``), each address once. Never the local
        entry, which only its own page may use (``challenge``). Reads this machine's
        addresses: a call for a thread."""
        configured = self._configured()
        known = {entry.address for entry in configured}
        return [
            *configured,
            *(entry for entry in self.remote_routes.entries() if entry.address not in known),
        ]

    def routes(self) -> list[str]:
        """The URLs of ``entries``, as the Host's signed document and its invitations list
        them."""
        return [entry.address for entry in self.entries()]

    def signed_document(self) -> tuple[str, str]:
        """The Host's document, signed: who it is, the TLS keys it serves and its routes. Its
        file I/O makes it a call for a thread."""
        return self.documents.document(
            tls_spki=self.tls_keys(), routes=self.routes(), version=__version__, protocol=protocol()
        )

    def challenge(
        self, nonce: str, origin: str | None, tls_spki: str | None, *, network: bool, here: bool
    ) -> tuple[str, str]:
        """A client's nonce, signed with the TLS key the client says this connection presented,
        when it is one the Host signs as its own (on the network entry only: the local socket
        and the local entry present none), and the origin it reached, if it is one of this
        Host's routes, or, on the local entry (``here``, its own page's request), that entry's
        own origin: no route of the Host's document, as no other client may use it. A proxy
        presenting a key of its own gets neither signed. A call for a thread: finding its routes
        reads this machine's addresses, and its proxy's certificate."""
        origins = {invitation.origin_of(route) for route in self.routes()}
        if here and self.local is not None:
            origins = {invitation.origin_of(self.local)}
        named = origin.lower() if origin is not None and origin.lower() in origins else None
        key = tls_spki if network and tls_spki is not None and tls_spki in self.tls_keys() else None
        return self.documents.challenge(nonce, tls_spki=key, origin=named)

    def invite(self, code: str, generation: str, expires: str, url: str | None) -> dict[str, Any]:
        """The invitation for a pairing code (``components.pairing.invitation.invite``), naming the routes
        the Host's signed document lists, with their sources."""
        return invitation.invite(
            code,
            generation,
            expires,
            url,
            routes=[(entry.address, entry.source.value) for entry in self.entries()],
            problem=invitation.no_address(self.config, self.listen, self._served is not None),
            identity_key=self.documents.identity.identity_key,
            tls_spki=self.tls_spki,
        )

    async def status(self, principal: Principal) -> dict[str, Any]:
        """This Host, its Avatar and its running operations, for its user and its managers."""
        permit(principal, Action.HOST_STATUS)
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
            "build": self.build,
            "protocol": protocol(),
            "management": {
                "local": self.local,
                "listen": self.listen,
                "bind": self.config.bind,
                "port": self.config.port,
                "origins": self.config.origins,
            },
            "avatar": await self.avatar.view(),
            "operations": running,
        }

    def request_stop(self) -> None:
        """Stop this Host: what a signal asks, as its own process."""
        self._stop.set()

    def stop(self, principal: Principal) -> None:
        """Stop this Host, as its own user asks: the policy keeps it theirs."""
        permit(principal, Action.HOST_STOP)
        self.request_stop()

    def _restart_check(self, stop_avatar: bool) -> None:
        """Refuse a restart while other work of this Host's runs, a restart among it: stopping
        would end it unfinished; and over an Avatar running or starting the caller did not say to
        stop. Checked as the restart is accepted, with nothing accepted between: the Avatar's own
        start or stop is the restart's to end only where the caller said so."""
        run = self.avatar.run
        if run is not None and run.state.active and not stop_avatar:
            raise ManagementError(
                "avatar_running", "The Avatar runs: restarting the Host stops it and its sessions"
            )
        for operation in self.operations.recent():
            if not operation.terminal and not operation.kind.startswith("avatar."):
                message = f"{operation.kind} is under way (operation {operation.id})"
                raise ManagementError(
                    "operation_in_progress", message, result={"operation": operation.id}
                )

    async def _restart(self, interpreter: str, progress: Progress) -> dict[str, Any]:
        """A restart's work: ``interpreter`` checked to start this Host's CLI, nothing stopped
        until then (``restart_unavailable``); then the Avatar stopped, its sessions with it."""
        progress.phase("checking")
        checked = await asyncio.create_subprocess_exec(
            interpreter,
            "-B",
            "-m",
            "alphaavatar.host.main",
            "--version",
            env=self.environ,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            output, _ = await asyncio.wait_for(checked.communicate(), RESTART_CHECK)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                checked.kill()
            await checked.wait()
            output = b""
        if checked.returncode != 0:
            last = output.decode("utf-8", errors="replace").strip().splitlines()[-1:] or [""]
            raise ManagementError(
                "restart_unavailable",
                f"This Host's packages do not start ({interpreter}); it keeps running",
                result={"interpreter": interpreter, "log": last},
            )

        progress.phase("stopping")
        await self.avatar.aclose()
        progress.phase("restarting")
        return {"interpreter": interpreter, "started_at": stamp(self.started_at)}

    async def _restart_after(self, operation: Operation, interpreter: str) -> None:
        """Once the restart's operation is written as succeeded, stop to start again; ended
        otherwise, new work is accepted again."""
        if (await self.operations.settled(operation)).state == OperationState.SUCCEEDED:
            self.restart_with = interpreter
            self.request_stop()
        else:
            self.operations.admit()

    async def restart(
        self, principal: Principal, *, stop_avatar: bool, request: OperationRequest | None = None
    ) -> Operation:
        """Restart this Host as an operation (``host.restart``): checked first to start with
        the packages current holds (an installation's since it began among them), then the
        Avatar stopped, its sessions ending, and the operation written; then the Host closes
        whole and starts again as it was started, its arguments and environment, with current's
        Python (``serve``). Refused for a Host bound to its Avatar (``restart_unavailable``), for
        a running or starting Avatar the caller did not say to stop (``avatar_running``), and
        while other work runs; accepted, no new work is (``host_stopping``) until it ends. The same
        request again answers its operation."""
        from alphaavatar.host.tools.setup.environment import interpreter

        permit(principal, Action.HOST_RESTART)
        if (known := self.operations.repeated(request)) is not None:
            return known
        if self._bound:
            raise ManagementError(
                "restart_unavailable",
                "This Host runs bound to its Avatar (alphaavatar start or dev): it ends with it",
            )
        python = interpreter(any_base=True)
        operation = await self.operations.start(
            "host.restart",
            partial(self._restart, python),
            request=request,
            cancellable=False,
            check=partial(self._restart_check, stop_avatar),
            started=lambda _: self.operations.drain("The Host is restarting"),
        )
        self._restarting = asyncio.create_task(self._restart_after(operation, python))
        return operation

    """Lifecycle"""

    def _take(self, run_dir: Path, *, create: bool) -> int | None:
        """The lock in ``run_dir``, held: waiting a moment for a CLI probing it to let go. One
        not there and not to be made: None. Another Host holds it: ``HostRunning``."""
        flags = os.O_RDWR | os.O_CLOEXEC | os.O_NOFOLLOW | (os.O_CREAT if create else 0)
        if create:
            run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            descriptor = os.open(run_dir / LOCK_FILE, flags, 0o600)
        except FileNotFoundError:
            return None
        deadline = time.monotonic() + 1.0
        while True:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return descriptor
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

    def _lock_home(self) -> None:
        """Take the home's lock (``run/host``), then an earlier layout's (``run``), if its file
        is there, held as long as this Host runs: a Host of that layout running from before an
        upgrade stops this one before anything moves, and none starts beside it."""
        self._lock = self._take(self.paths.host.run_dir, create=True)
        try:
            self._earlier_lock = self._take(self.paths.run_dir, create=False)
        except BaseException:
            if self._lock is not None:
                os.close(self._lock)
            self._lock = None
            raise
        with contextlib.suppress(FileNotFoundError):
            (
                self.paths.host.run_dir / RUN_FILE
            ).unlink()  # An earlier Host's, killed: it names nothing

    def _write_run_file(self) -> None:
        found = {
            "pid": os.getpid(),
            "socket": self.socket_path,
            "local": self.local,
            "url": self.url,
            "listen": self.listen,
            "host_id": self.host_id,
            "version": __version__,
            "started_at": stamp(self.started_at),
            "bound": self._bound,
            "executable": sys.executable,
        }
        write_text_atomic(self.paths.host.run_dir / RUN_FILE, json.dumps(found, indent=2) + "\n")

    async def prepare(self) -> None:
        """Read the Host's identity, made on its first start: before it answers anyone. Never
        made while an earlier one is still to move (``layout``): that would be another Host."""
        if self._documents is None:
            if left := layout.unmoved(self.paths):
                raise ManagementError(
                    "invalid_settings",
                    f"The Host's {', '.join(left)} are still in {self.paths.settings_dir}: "
                    "start the Host to move them",
                )
            settings_dir = self.paths.host.settings_dir
            identity = await asyncio.to_thread(load_identity, settings_dir)
            self._documents = Documents(identity, settings_dir)

    async def _start(self) -> None:
        await asyncio.to_thread(self._lock_home)
        try:
            # An earlier layout's files moved first, under both locks: the same Host starts.
            await asyncio.to_thread(layout.migrate, self.paths)
            self.started_at = time.time()
            self.build = await asyncio.to_thread(_build)
            if self.config.own_tls:
                await self.own_tls()
            await self.prepare()
            await self.devices.load()
            await self.operations.load(self.paths.host.operations_dir)
            await self.sign_in.load()
            await self.listeners.start(ManagementAPI(self).application, self._served)
            await self.remote.load()
            await asyncio.to_thread(self._write_run_file)
        except BaseException:
            await self._close()
            raise
        logger.info(
            "Host management ready socket=%s local=%s url=%s",
            self.socket_path,
            self.local or "none",
            self.url or "none",
        )

    async def _close(self) -> None:
        # The Avatar first, then what still runs: a start under way, Doctor, a check.
        await self.avatar.aclose()
        await self.operations.aclose()
        await self.avatar.aclose()

        # The run file first, so that it never names a socket already gone; remote access's
        # mappings removed before the listeners close; the lock last.
        if self._lock is not None:
            with contextlib.suppress(OSError):
                (self.paths.host.run_dir / RUN_FILE).unlink()
        await self.remote.aclose()
        await self.remote_routes.aclose()
        await self.listeners.close()
        if self._lock is not None:
            os.close(self._lock)  # The lock files stay: see client.lock_file.
            self._lock = None
        if self._earlier_lock is not None:
            os.close(self._earlier_lock)
            self._earlier_lock = None

    def _exit_code(self) -> int:
        """0, stopped; for a Host start began, start's code for how its Avatar ended."""
        run = self.avatar.run
        if not self._bound or run is None or run.state != AvatarState.FAILED:
            return 0

        failure = run.failure or {}
        return 2 if failure.get("code") == "configuration" else 1

    async def run(self, avatar: tuple[str | None, Sequence[str]] | None = None) -> int:
        """Serve until stopped (or, bound, until its Avatar ends), starting ``avatar`` first if
        given, as the Host's own user; the exit code, as ``_exit_code`` says."""
        await self._start()
        try:
            if avatar is not None:
                await self.avatar.start(OWNER, avatar[0], avatar[1])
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
