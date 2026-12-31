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
"""``alphaavatar host``, ``alphaavatar start`` on a running Host, and ``alphaavatar stop``.

``host start`` runs the Host management service in the foreground, with no Avatar until one is
asked for; Ctrl+C or SIGTERM stops it, and its Avatar with it. ``start`` reuses the Host that
runs for the home: it asks it for the Avatar, follows it in the foreground, and on Ctrl+C or
SIGTERM stops that Avatar, never the Host. ``stop`` stops the Avatar; ``host stop`` the Host.
The other commands talk to the running Host through its local socket.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.cli.enums import ReportStatus
from alphaavatar.host.cli.render import Report

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from alphaavatar.host.service.management.client import HostClient
    from alphaavatar.host.workspace.schemas import ApplicationPaths

# Exit codes beside start's: no Host runs for the home, or another already does.
NO_HOST = 1
HOST_RUNNING = 3


class _Interrupted(Exception):
    """Ctrl+C or SIGTERM while following an Avatar."""


def _home() -> ApplicationPaths:
    """The application home, chosen as start chooses it, the process environment left as it
    was: the Host's own start reads the .env file again."""
    from alphaavatar.host.configs import application_paths
    from alphaavatar.host.configs.credentials.sources import load_env_file

    saved = dict(os.environ)
    try:
        load_env_file()  # ALPHAAVATAR_HOME may come from the .env file.
        return application_paths()
    finally:
        os.environ.clear()
        os.environ.update(saved)


def _client(report: Report) -> HostClient | None:
    """A client of the running Host, or None, said so."""
    from alphaavatar.host.service.management.client import HostClient

    client = HostClient.for_home(_home())
    if client is None:
        report.status(ReportStatus.ERROR, "No Host runs for this application home")
        report.write()
        report.command("alphaavatar host start")
        report.write()
    return client


def _refused(report: Report, answer: dict[str, Any]) -> None:
    error = answer.get("error", {})
    report.status(ReportStatus.ERROR, error.get("message", "The Host refused the request"))
    report.write()


def _failure(report: Report, failure: dict[str, Any] | None) -> None:
    """A run's failure: its stage and diagnostic, and for a configuration, the next step."""
    if not failure:
        return

    report.status(ReportStatus.ERROR, f"Cannot {failure['stage']}")
    report.write()
    report.verbatim(failure.get("message", ""))
    if action := (failure.get("problems") or {}).get("action"):
        report.write()
        report.wrapped(action, indent=2)
    report.write()


def _phases(report: Report) -> Callable[[dict[str, Any]], None]:
    """What shows an operation's phase as it changes, until it ends."""
    from alphaavatar.host.service.management.client import ENDED

    def changed(operation: dict[str, Any]) -> None:
        if operation["state"] not in ENDED:
            report.pending(f"{operation['phase'].capitalize()}…")

    return changed


def _interrupt(signum: int, frame: Any) -> None:
    raise _Interrupted


def _stop_run(client: HostClient, report: Report, run_id: str) -> int:
    """Stop the run this command started, if it is still the Avatar: never the next one."""
    status, answer = client.call("POST", "/api/avatar/stop", {"run": run_id})
    if status == 202:
        report.pending("Stopping…")
        operation = client.settle(answer["operation"])
        if operation["state"] == "succeeded":
            report.status(ReportStatus.OK, "Avatar stopped; the Host keeps running")
            report.write()
            return 0

        report.status(
            ReportStatus.ERROR, (operation.get("error") or {}).get("message", "Not stopped")
        )
        report.write()
        return 1
    if answer.get("error", {}).get("code") in ("avatar_changed", "avatar_not_running"):
        report.status(
            ReportStatus.OK, "The Avatar this command started no longer runs; nothing stopped"
        )
        report.write()
        return 0

    _refused(report, answer)
    return 1


def _ended(client: HostClient, report: Report, operation: dict[str, Any], run_id: str) -> int:
    """start's exit code for its operation, ended: its run's failure said, if it failed."""
    if operation["state"] != "failed":
        return 0

    _, avatar = client.call("GET", "/api/avatar")
    run = avatar.get("run") or {}
    failure = run.get("failure") if run.get("id") == run_id else None
    if failure is None:
        report.status(
            ReportStatus.ERROR, (operation.get("error") or {}).get("message", "Not started")
        )
        report.write()
        return 1

    _failure(report, failure)
    return 2 if failure.get("code") == "configuration" else 1


def attach(client: HostClient, target: str | None, overrides: Sequence[str]) -> int:
    """``start`` on a running Host: the Avatar started there and followed until it ends; Ctrl+C
    or SIGTERM stops that run, never another, and the Host keeps running."""
    from alphaavatar.host.configs.loading.selection import is_file_argument
    from alphaavatar.host.service.management.client import HostIncompatible

    report = Report()
    report.title("Start")
    if target is not None and is_file_argument(target):  # The Host reads from its own directory.
        target = str(Path(target).expanduser().absolute())
    try:
        status, answer = client.call(
            "POST", "/api/avatar/start", {"target": target, "overrides": list(overrides)}
        )
    except HostIncompatible as error:
        report.status(ReportStatus.ERROR, str(error))
        report.write()
        return 1
    if status != 202:
        _refused(report, answer)
        return 1

    operation = answer["operation"]
    run_id = operation["target"]["run"]
    previous = {s: signal.signal(s, _interrupt) for s in (signal.SIGINT, signal.SIGTERM)}
    try:
        # Started, or canceled once interrupted: then its end, whichever it is, is waited for.
        try:
            report.pending("Starting on the running Host…")
            operation = client.settle(operation, on_change=_phases(report))
        except _Interrupted:
            for signum in previous:
                signal.signal(signum, signal.SIG_IGN)  # The cancel and its end, uninterrupted
            status, answer = client.call("POST", f"/api/operations/{operation['id']}/cancel")
            if status not in (202, 409):  # 409: it ended meanwhile
                _refused(report, answer)
                return 1

            _, current = client.call("GET", f"/api/operations/{operation['id']}")
            operation = client.settle(current["operation"])
            if operation["state"] == "succeeded":  # Ready before the cancel arrived
                return _stop_run(client, report, run_id)
            if operation["state"] == "canceled":
                report.status(ReportStatus.OK, "Start canceled")
                report.write()
                return 0
            return _ended(client, report, operation, run_id)
        if operation["state"] != "succeeded":
            return _ended(client, report, operation, run_id)

        run = operation["result"]
        name = (run.get("source") or {}).get("bundle") or (run.get("source") or {}).get("file")
        report.status(ReportStatus.OK, f"Avatar {run.get('avatar_id')} running ({name})")
        report.write()
        report.wrapped("Ctrl+C stops this Avatar; the Host keeps running.", indent=2)
        report.write()

        # Followed until its run ends or another replaces it, or this command is interrupted.
        try:
            while True:
                time.sleep(1.0)
                _, now = client.call("GET", "/api/avatar")
                current = now.get("run") or {}
                if current.get("id") != run_id or now["state"] != "running":
                    break
        except _Interrupted:
            for signum in previous:
                signal.signal(signum, signal.SIG_IGN)
            return _stop_run(client, report, run_id)
        failed = current.get("failure") if current.get("id") == run_id else None
        _failure(report, failed)
        return 1 if failed else 0
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)


def stop() -> int:
    """``alphaavatar stop``: the running Host's Avatar, until it has released what it owns."""
    report = Report()
    report.title("Stop")
    if (client := _client(report)) is None:
        return NO_HOST

    status, answer = client.call("POST", "/api/avatar/stop")
    if status != 202:
        _refused(report, answer)
        return 1

    report.pending("Stopping…")
    operation = client.settle(answer["operation"])
    if operation["state"] != "succeeded":
        report.status(
            ReportStatus.ERROR, (operation.get("error") or {}).get("message", "Not stopped")
        )
        report.write()
        return 1

    report.status(ReportStatus.OK, "Avatar stopped; the Host keeps running")
    report.write()
    return 0


"""Host commands"""


def serve(
    bind: str | None,
    port: int | None,
    local_port: int | None = None,
    url: str | None = None,
    artifacts: str | None = None,
) -> int:
    """``alphaavatar host start``: the management service in the foreground, no Avatar yet;
    ``artifacts``, where this build's own wheels are for what Setup installs, a directory taken
    from where the command runs."""
    import asyncio

    from alphaavatar.core.log.diagnostics import format_error
    from alphaavatar.host.log.runtime import HostLog
    from alphaavatar.host.service.application.signals import shutdown_signals
    from alphaavatar.host.service.management.client import running_host
    from alphaavatar.host.service.management.config import management_config
    from alphaavatar.host.service.management.errors import ManagementError
    from alphaavatar.host.service.management.service import HostRunning, HostService

    environ = dict(os.environ)  # Before the .env file and any credentials fill it.
    paths = _home()
    if (found := running_host(paths)) is not None:  # Said before any banner.
        where = found.get("url") or found.get("local") or found.get("socket")
        print(
            f"A Host already runs for this application home (pid {found['pid']}); it answers at {where}",
            file=sys.stderr,
        )
        return HOST_RUNNING

    logs = HostLog(devmode=False)
    try:
        logs.activate()
        try:
            from alphaavatar.host.tools.setup.environment import Sources

            artifacts = Sources(artifacts).absolute().location
            config = management_config(
                paths, bind=bind, port=port, local_port=local_port, url=url, artifacts=artifacts
            )
            service = HostService(paths, config, environ=environ, logs=logs)
        except ManagementError as error:
            print(f"Cannot start the Host: {error.message}", file=sys.stderr)
            return 2

        async def run() -> int:
            with shutdown_signals(service.request_stop):
                return await service.run()

        try:
            code = asyncio.run(run())
        except HostRunning as error:
            found = error.found or {}
            print(
                f"{error}; it answers at {found.get('url') or found.get('socket')}", file=sys.stderr
            )
            return HOST_RUNNING
        except ManagementError as error:  # Its settings or its files, as it starts: said as is.
            print(f"Cannot start the Host: {error.message}", file=sys.stderr)
            return 2
        except OSError as error:
            print(f"Cannot start the Host:\n{format_error(error)}", file=sys.stderr)
            return 2
        except Exception as error:
            print(f"The Host failed:\n{format_error(error)}", file=sys.stderr)
            return 1
    finally:
        logs.close()

    # Stopped to start again (``host.restart``): this process becomes the Host started as it was,
    # its arguments and environment, with the Python of the packages current holds.
    if (python := service.restart_with) is not None:
        try:
            os.execve(python, [python, "-m", "alphaavatar.host.main", *sys.argv[1:]], environ)
        except OSError as error:
            print(f"Cannot start the Host again:\n{format_error(error)}", file=sys.stderr)
            return 1
    return code


def locate() -> int:
    """``alphaavatar host locate``: JSON for a tool that manages the Host (the macOS Host
    application): the application home, chosen as ``host start`` chooses it; this CLI's own
    release version and protocol revision, which every request to a Host carries; and the Host
    running for it, as its run file names it (its socket, local entry, process, version), or
    null. Nothing is asked of the Host. Exits 0 with that JSON whenever whether a Host runs is
    known. A Host holding the home's lock while its run file cannot be read, as one starting
    or stopping does, raises ``HostUnavailable`` (no JSON, exit 1, said on stderr): not "no
    Host", but a question to ask again shortly."""
    from alphaavatar.host.service.management.api.contract import protocol
    from alphaavatar.host.service.management.client import running_host
    from alphaavatar.host.version import __version__

    paths = _home()
    found = running_host(paths, wait=0)
    running = None
    if found is not None:
        keys = ("pid", "socket", "local", "url", "listen", "host_id", "version", "started_at")
        running = {key: found.get(key) for key in keys}
    client = {"version": __version__, "protocol": protocol()}
    print(json.dumps({"home": str(paths.root), "client": client, "running": running}, indent=2))
    return 0


def status(*, as_json: bool) -> int:
    """``alphaavatar host status``: the running Host, its Avatar and, failed, why."""
    report = Report()
    if (client := _client(report)) is None:
        return NO_HOST

    _, found = client.call("GET", "/api/host/status")
    if as_json:
        print(json.dumps(found, indent=2, ensure_ascii=False))
        return 0

    report.title("Host")
    avatar = found["avatar"]
    run = avatar.get("run") or {}
    report.status(ReportStatus.OK, f"Host {found['host_id'][:8]} runs (pid {found['pid']})")
    report.write()
    build = found.get("build") or {}
    facts = {
        "version": found["version"],
        "protocol": found["protocol"],
        "build": build.get("id") or "source checkout",
        "home": found["home"],
        "this computer": found["management"]["local"] or "unavailable",
        "network": found["url"] or "unknown: set management.url",
        "listening": found["management"]["listen"] or "no network entry",
        "fingerprint": found["fingerprint"],
        "avatar": avatar["state"] + (f"  ({run.get('avatar_id')})" if run.get("avatar_id") else ""),
    }
    if avatar.get("restart_required"):
        facts["restart"] = "required: " + ", ".join(avatar["changed_files"])
    if found["operations"]:
        facts["running"] = ", ".join(f"{o['kind']} ({o['phase']})" for o in found["operations"])
    column = report.column(list(facts))
    for label, value in facts.items():
        report.row(label, value, column=column)
    report.write()
    _failure(report, run.get("failure") if avatar["state"] == "failed" else None)
    return 0


def shutdown() -> int:
    """``alphaavatar host stop``: the Host and its Avatar, until its lock is released. A Host of
    another version (one still running from before an upgrade) refuses this CLI's request: it
    is stopped by its process instead (SIGTERM), as a signal stops it whichever version it is."""
    from alphaavatar.host.service.management.client import (
        HostClient,
        HostIncompatible,
        HostUnavailable,
        running_host,
    )

    report = Report()
    report.title("Host stop")
    paths = _home()
    if (found := running_host(paths)) is None:
        report.status(ReportStatus.ERROR, "No Host runs for this application home")
        report.write()
        report.command("alphaavatar host start")
        report.write()
        return NO_HOST

    try:
        HostClient(str(found["socket"])).call("POST", "/api/host/stop")
    except HostIncompatible as error:
        said = f"{error.host[0]}" if error.host is not None else "of a version it does not say"
        report.status(ReportStatus.WARN, f"The running Host is {said}: stopping its process")
        report.write()
        os.kill(found["pid"], signal.SIGTERM)
    report.pending("Stopping the Host…")
    deadline = time.monotonic() + 120
    while True:
        try:
            if running_host(paths, wait=0) is None:
                break
        except HostUnavailable:
            pass  # Its lock still held as it closes, its run file gone: still stopping.
        if time.monotonic() > deadline:
            report.status(ReportStatus.ERROR, "The Host has not stopped yet")
            report.write()
            return 1

        time.sleep(0.2)
    report.status(ReportStatus.OK, "Host stopped")
    report.write()
    return 0


def restart(*, stop_avatar: bool) -> int:
    """``alphaavatar host restart``: the running Host started again as it was started, with the
    packages current holds (what an installation added since); its Avatar stopped, its sessions
    ending, only with ``stop_avatar``. Waits until the Host answers again, a new start."""
    from alphaavatar.host.service.management.client import HostUnavailable, running_host

    report = Report()
    report.title("Host restart")
    paths = _home()
    if (client := _client(report)) is None:
        return NO_HOST

    before = (running_host(paths) or {}).get("started_at")
    status, answer = client.call("POST", "/api/host/restart", {"stop_avatar": stop_avatar})
    if status != 202:
        _refused(report, answer)
        if answer.get("error", {}).get("code") == "avatar_running":
            report.command("alphaavatar host restart --stop-avatar")
            report.write()
        return 1

    report.pending("Restarting the Host…")
    try:
        operation = client.settle(answer["operation"])
    except HostUnavailable:
        operation = {"state": "succeeded"}  # Closed as it restarts: its start again tells.
    if operation["state"] != "succeeded":
        error = operation.get("error") or {}
        report.status(ReportStatus.ERROR, error.get("message", "Not restarted"))
        report.write()
        return 1

    deadline = time.monotonic() + 120
    while True:
        try:
            found = running_host(paths, wait=0)
        except HostUnavailable:
            found = None  # Its lock still held as it closes: still restarting.
        if found is not None and found.get("started_at") != before:
            break
        if time.monotonic() > deadline:
            report.status(ReportStatus.ERROR, "The Host has not started again yet")
            report.write()
            report.command("alphaavatar host status")
            report.write()
            return 1

        time.sleep(0.2)
    report.status(ReportStatus.OK, f"Host started again (pid {found['pid']})")
    report.write()
    return 0


def _invitation(report: Report, link: str) -> None:
    """The invitation as a QR code a phone's camera opens, and as its link."""
    import io

    import segno

    drawn = io.StringIO()
    segno.make(link, error="m").terminal(out=drawn, compact=True, border=2)
    report.write()
    for line in drawn.getvalue().splitlines():
        report.write(line)
    report.write()
    report.wrapped(link, indent=2)


def _comparison(code: str) -> str:
    """A comparison code as both sides show it: ``123 456``."""
    return f"{code[:3]} {code[3:]}"


def _shown(report: Report, request: dict[str, Any]) -> None:
    """A request as it is decided: who asks, how, the code to compare and what it asks for."""
    how = "on this computer, without a code" if request["kind"] == "local" else "with the code"
    report.row("device", f"{request['device_name']}  ({how})")
    report.row("code", _comparison(request["comparison_code"]) + "  (compare with the device)")
    report.row("scopes", ", ".join(request["scopes"]))


def _decide(client: HostClient, request: dict[str, Any], approve: bool) -> tuple[int, Any]:
    """Approve ``request`` as it was shown (its comparison code, credential hash and scopes,
    which the Host compares), or reject it."""
    if not approve:
        return client.call("POST", f"/api/pairing/requests/{request['id']}/reject")
    named = {key: request[key] for key in ("comparison_code", "credential_sha256", "scopes")}
    return client.call("POST", f"/api/pairing/requests/{request['id']}/approve", named)


def pair(*, approve: str | None, reject: str | None, url: str | None = None) -> int:
    """``alphaavatar host pair``: a pairing code and its invitation, then each request decided
    at the terminal; or one request decided by its ID, shown first."""
    report = Report()
    report.title("Host pair")
    if (client := _client(report)) is None:
        return NO_HOST
    if approve or reject:
        _, pairing = client.call("GET", "/api/pairing")
        wanted = approve or reject
        found = [r for r in pairing.get("requests", []) if r["id"] == wanted]
        if not found or found[0]["state"] != "pending":
            state = found[0]["state"] if found else "unknown here"
            report.status(ReportStatus.ERROR, f"No pending request {wanted}: it is {state}")
            report.write()
            return 1

        _shown(report, found[0])
        status, answer = _decide(client, found[0], approve=approve is not None)
        if status != 200:
            _refused(report, answer)
            return 1

        report.status(ReportStatus.OK, "Approved" if approve else "Rejected")
        report.write()
        return 0

    status, code = client.call("POST", "/api/pairing/codes", {"url": url} if url else None)
    if status != 201:
        _refused(report, code)
        return 1

    from alphaavatar.host.service.management.security.tls import pin_for_people

    pin = code.get("tls_spki")
    facts = {
        "address": code.get("invitation_url") or code["url"] or "unknown",
        "code": code["code"],
        "identity": code["host_fingerprint"],
        "tls key": pin_for_people(pin) if pin else "none: a certificate authority or proxy vouches",
        "expires": code["expires_at"],
    }
    column = report.column(list(facts))
    for label, value in facts.items():
        report.row(label, value, column=column)
    if code.get("invitation"):
        _invitation(report, code["invitation"])
        report.wrapped(
            "Scan it with the phone's camera, or open the link on the device. It holds the "
            "address, this code and the Host's identity key, which the device checks every "
            "connection by; no credential: the device makes its own.",
            indent=2,
        )
    else:
        report.wrapped(
            f"No invitation: {code.get('invitation_problem')}. A device can still pair with "
            "the address and code entered by hand.",
            indent=2,
        )
    report.write()
    if not sys.stdin.isatty():
        report.wrapped(
            "Decide a request with alphaavatar host pair --approve ID (or --reject).", indent=2
        )
        report.write()
        return 0

    report.pending("Waiting for a device to send the code…")
    seen: set[str] = set()
    try:
        while True:
            _, pairing = client.call("GET", "/api/pairing")
            current = pairing.get("code") or {}
            if current.get("generation") != code["generation"] or current["state"] != "active":
                report.status(ReportStatus.ERROR, f"The code is {current.get('state', 'gone')}")
                report.write()
                return 1

            for request in pairing["requests"]:
                if request["id"] in seen or request["state"] != "pending":
                    continue

                seen.add(request["id"])
                report.write()
                _shown(report, request)
                yes = report.ask("Approve this device? [y/N]: ").strip().lower().startswith("y")
                status, answer = _decide(client, request, approve=yes)
                if status != 200:
                    _refused(report, answer)
                    return 1

                report.status(
                    ReportStatus.OK if yes else ReportStatus.ERROR,
                    "Device paired" if yes else "Rejected",
                )
                report.write()
                return 0 if yes else 1
            time.sleep(1.0)
    except (KeyboardInterrupt, EOFError):
        return 130


def devices(*, revoke: str | None) -> int:
    """``alphaavatar host devices``: the paired devices, or one revoked."""
    report = Report()
    report.title("Host devices")
    if (client := _client(report)) is None:
        return NO_HOST
    if revoke is not None:
        status, answer = client.call("DELETE", f"/api/devices/{revoke}")
        if status != 200:
            _refused(report, answer)
            return 1

        report.status(ReportStatus.OK, f"Revoked {answer['device']['name']}")
        report.write()
        return 0

    _, found = client.call("GET", "/api/devices")
    if not found["devices"]:
        report.row("No device is paired")
    for device in found["devices"]:
        unconfirmed = "  (unconfirmed)" if device.get("confirmed_at") is None else ""
        report.row(
            device["id"],
            f"{device['name']}  {', '.join(device['scopes'])}  {device['fingerprint']}{unconfirmed}",
        )
    report.write()
    return 0


def relay(path: Path) -> int:
    """``alphaavatar host relay``: the relay service in the foreground, as its operator's settings
    file says (``components.remote.relay.config``), until SIGINT or SIGTERM: 0 then; 2 when its
    settings or TLS files are refused; 1 when it cannot listen. Run on a server devices and Hosts
    both reach; a Host links to it when its settings name it and remote access allows it."""
    import asyncio
    import ssl

    from alphaavatar.host.service.application.signals import shutdown_signals
    from alphaavatar.host.service.management.components.remote.relay import (
        RelayServer,
        context_of,
        relay_server_config,
    )

    try:
        config = relay_server_config(path)
        context = None
        if config.tls is not None:
            context = context_of(config.tls.certificate, config.tls.key)
    except (ValueError, OSError, ssl.SSLError) as error:
        print(f"Cannot start the relay: {error}", file=sys.stderr)
        return 2

    async def run() -> int:
        relay = RelayServer(config, context=context)
        stopped = asyncio.Event()
        try:
            await relay.start()
        except OSError as error:
            print(
                f"The relay cannot listen on {config.listen}:{config.port}: {error}",
                file=sys.stderr,
            )
            return 1

        try:
            print(f"Relay for {config.url}, listening on {config.listen}:{relay.port}", flush=True)
            with shutdown_signals(stopped.set):
                await stopped.wait()
        finally:
            await relay.close()
        return 0

    return asyncio.run(run())
