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
"""``alphaavatar host``, ``start`` on a running Host and ``stop``, as a person runs them."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

HANG_GUARD = 120

# A Host from before /hello, as an upgrade can leave one running: of the earlier layout, it holds
# the home's lock in run/ (not run/host/) and names its socket in run/host.json, which answers
# every request with a plain 404, as aiohttp answers a route it does not have. It stops on SIGTERM.
OLD_HOST = """
import fcntl, json, os, signal, socket, sys
from pathlib import Path
from alphaavatar.host.workspace.schemas import ApplicationPaths

paths = ApplicationPaths.from_root(Path(sys.argv[1]))
paths.run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
lock = os.open(paths.run_dir / "host.lock", os.O_RDWR | os.O_CREAT, 0o600)
fcntl.flock(lock, fcntl.LOCK_EX)
server = socket.socket(socket.AF_UNIX)
server.bind(sys.argv[2])
server.listen()
(paths.run_dir / "host.json").write_text(json.dumps({"pid": os.getpid(), "socket": sys.argv[2]}))

def stop(*_):
    os.unlink(sys.argv[2])
    sys.exit(0)

signal.signal(signal.SIGTERM, stop)
print("ready", flush=True)
while True:
    connection, _ = server.accept()
    connection.recv(65536)
    body = b"404: Not Found"
    head = b"HTTP/1.1 404 Not Found\\r\\nContent-Type: text/plain\\r\\nConnection: close\\r\\n"
    connection.sendall(head + b"Content-Length: %d\\r\\n\\r\\n" % len(body) + body)
    connection.close()
"""

# The Host's restarts, as its socket lists them, read by a client in a process of its own.
LIST_RESTARTS = """
import json, sys
from alphaavatar.host.service.management.client import HostClient

print(json.dumps(HostClient(sys.argv[1]).call("GET", "/api/operations?kind=host.restart")))
"""


def cli(*arguments: str, environ: dict[str, str], timeout: float = HANG_GUARD):
    return subprocess.run(
        [sys.executable, "-m", "alphaavatar.host.main", *arguments],
        env=environ,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


@pytest.fixture
def environ(tmp_path: Path) -> dict[str, str]:
    # No LiveKit server or credential: the runtime cannot be constructed, as on a new install.
    keep = (
        "PATH",
        "HOME",
        "TMPDIR",
        "ENV_FILE",
        "HF_HOME",
        "HF_HUB_OFFLINE",
        "TRANSFORMERS_OFFLINE",
    )
    environ = {name: os.environ[name] for name in keep if name in os.environ}
    # The local entry on a free port: never the default one a real Host may hold.
    host_settings = tmp_path / "home" / "settings" / "host"
    host_settings.mkdir(parents=True)
    (host_settings / "settings.yaml").write_text("management:\n  local_port: 0\n")
    return environ | {
        "ALPHAAVATAR_HOME": str(tmp_path / "home"),
        "ALPHAAVATAR_MODEL_OFFLINE": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }


@pytest.fixture
def host(environ: dict[str, str], tmp_path: Path) -> Iterator[subprocess.Popen]:
    """``alphaavatar host start`` in the background, on a free port, once it answers."""
    log = tmp_path / "host.log"
    with log.open("w") as stream:
        started = subprocess.Popen(
            [sys.executable, "-m", "alphaavatar.host.main", "host", "start", "--port", "0"],
            env=environ,
            stdout=stream,
            stderr=subprocess.STDOUT,
        )
    deadline = time.monotonic() + HANG_GUARD
    while cli("host", "status", "--json", environ=environ).returncode != 0:
        assert started.poll() is None, log.read_text()
        assert time.monotonic() < deadline
        time.sleep(0.3)
    try:
        yield started
    finally:
        if started.poll() is None:
            cli("host", "stop", environ=environ)
        started.wait(HANG_GUARD)


def test_a_host_without_configuration_runs_once_and_stops_on_request(host, environ):
    status = json.loads(cli("host", "status", "--json", environ=environ).stdout)
    assert status["avatar"]["state"] == "stopped" and status["pid"] == host.pid

    again = cli("host", "start", "--port", "0", environ=environ)
    assert again.returncode == 3 and f"pid {host.pid}" in again.stderr

    stopped = cli("stop", environ=environ)
    assert stopped.returncode == 1 and "No Avatar runs" in stopped.stdout

    assert cli("host", "stop", environ=environ).returncode == 0
    assert host.wait(HANG_GUARD) == 0
    assert cli("host", "status", environ=environ).returncode == 1  # None runs now


def test_host_restart_starts_the_host_again_as_it_was_started_in_its_own_process(host, environ):
    """Restarted, the Host's process is replaced by the Host started as it was: the same process
    and Host, started anew; the restart's operation, written before it closed, read back."""
    before = json.loads(cli("host", "status", "--json", environ=environ).stdout)
    restarted = cli("host", "restart", environ=environ)
    assert restarted.returncode == 0, restarted.stdout + restarted.stderr
    assert f"pid {host.pid}" in restarted.stdout

    after = json.loads(cli("host", "status", "--json", environ=environ).stdout)
    assert after["pid"] == host.pid and host.poll() is None
    assert after["host_id"] == before["host_id"] and after["started_at"] != before["started_at"]
    found = json.loads(cli("host", "locate", environ=environ).stdout)["running"]
    asked = subprocess.run(
        [sys.executable, "-B", "-c", LIST_RESTARTS, found["socket"]],
        env=environ,
        capture_output=True,
        text=True,
        timeout=HANG_GUARD,
        check=True,
    )
    status, listed = json.loads(asked.stdout)
    assert status == 200 and [one["state"] for one in listed["operations"]] == ["succeeded"]


def test_locate_names_the_home_and_the_host_running_for_it_as_its_run_file_does(environ):
    # None running: the home as start would choose it, and no Host. Asking starts nothing.
    found = cli("host", "locate", environ=environ)
    assert found.returncode == 0
    said = json.loads(found.stdout)
    assert said["home"] == environ["ALPHAAVATAR_HOME"] and said["running"] is None
    # What its requests carry: the release version and protocol revision /hello says.
    from alphaavatar.host.service.management.api.contract import protocol
    from alphaavatar.host.version import __version__

    assert said["client"] == {"version": __version__, "protocol": protocol()}


def test_locate_finds_the_running_host_s_socket_and_local_entry(host, environ):
    found = json.loads(cli("host", "locate", environ=environ).stdout)
    running = found["running"]
    status = json.loads(cli("host", "status", "--json", environ=environ).stdout)
    assert running["pid"] == host.pid and running["host_id"] == status["host_id"]
    assert running["local"] == status["management"]["local"]
    assert Path(running["socket"]).is_socket()


def test_a_host_that_cannot_move_its_files_says_where_both_are_and_what_to_do(environ):
    settings = Path(environ["ALPHAAVATAR_HOME"]) / "settings"
    (settings / "host").mkdir(parents=True, exist_ok=True)
    (settings / "identity.key").write_text("synthetic earlier key\n")  # An earlier layout's
    (settings / "host" / "identity.key").write_text("synthetic other key\n")  # Another Host's

    for command in (("host", "start", "--port", "0"), ("start", "absent")):
        started = cli(*command, environ=environ)
        assert started.returncode == 2, started.stdout + started.stderr
        said = started.stderr
        assert (
            str(settings / "identity.key") in said
            and str(settings / "host" / "identity.key") in said
        )
        assert "keep the one this Host is" in said and "Traceback" not in said
    assert (settings / "identity.key").read_text() == "synthetic earlier key\n"  # Neither touched
    assert (settings / "host" / "identity.key").read_text() == "synthetic other key\n"


def test_start_on_a_running_host_says_why_its_avatar_failed_and_the_host_stays(host, environ):
    assert cli("config", "init", "demo", "--avatar-id", "demo", environ=environ).returncode == 0
    started = cli("start", "demo", environ=environ)
    assert started.returncode == 2, started.stdout + started.stderr  # A configuration's.
    # No credential its parts read is set: its reason, shown, naming them.
    assert "Cannot check the credentials" in started.stdout and "LIVEKIT_URL" in started.stdout

    status = json.loads(cli("host", "status", "--json", environ=environ).stdout)
    assert status["pid"] == host.pid and status["avatar"]["state"] == "failed"
    assert status["avatar"]["run"]["failure"]["stage"] == "check the credentials"


def test_start_without_a_host_runs_one_that_ends_with_its_avatar(environ):
    started = cli("start", "absent", environ=environ)
    assert started.returncode == 2  # A configuration that does not load, as before
    assert "Bundle 'absent' does not exist" in started.stderr
    assert cli("host", "status", environ=environ).returncode == 1  # Its Host ended with it


class Following:
    """A running Host as ``attach`` sees it: its start succeeds, then ``replaced`` decides
    whether another run took the Avatar's place when this command is interrupted."""

    def __init__(self, *, replaced: bool) -> None:
        self.calls: list[tuple[str, str, object]] = []
        self.replaced = replaced

    def settle(self, operation, *, on_change=None):
        return operation | {"state": "succeeded", "result": {"id": "run-1", "avatar_id": "demo"}}

    def call(self, method, path, body=None):
        from alphaavatar.host.cli.commands import host

        self.calls.append((method, path, body))
        if method == "POST" and path == "/api/avatar/start":
            operation = {"id": "op", "state": "running", "revision": 1, "target": {"run": "run-1"}}
            return 202, {"operation": operation}
        if method == "GET" and path == "/api/avatar":
            raise host._Interrupted  # Ctrl+C, as the command follows its Avatar
        if method == "POST" and path == "/api/avatar/stop":
            if self.replaced:
                return 409, {"error": {"code": "avatar_changed", "message": "Another run"}}
            return 202, {"operation": {"id": "stop", "state": "running", "revision": 1}}
        raise AssertionError((method, path))


@pytest.mark.parametrize("replaced", [False, True])
def test_start_on_a_host_stops_only_its_own_run_and_sends_an_absolute_file(
    replaced, tmp_path, monkeypatch, capsys
):
    from alphaavatar.host.cli.commands import host

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(time, "sleep", lambda seconds: None)
    client = Following(replaced=replaced)
    assert host.attach(client, "./avatar.yaml", ["host.log.file=false"]) == 0

    started = client.calls[0][2]
    assert started == {
        "target": str(tmp_path / "avatar.yaml"),
        "overrides": ["host.log.file=false"],
    }
    assert ("POST", "/api/avatar/stop", {"run": "run-1"}) in client.calls  # That run, no other
    said = capsys.readouterr().out
    assert ("nothing stopped" in said) is replaced


def test_a_host_of_another_version_is_told_apart_and_host_stop_stops_its_process(environ):
    short = Path(tempfile.mkdtemp(prefix="aa-", dir="/tmp"))  # A socket path's length is bounded
    old = subprocess.Popen(
        [sys.executable, "-c", OLD_HOST, environ["ALPHAAVATAR_HOME"], str(short / "host.sock")],
        env=environ,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert old.stdout.readline().strip() == "ready"

        # Its API refuses this CLI's version: the CLI says so, and what to do.
        status = cli("host", "status", environ=environ)
        assert status.returncode == 1
        assert "does not say its version" in status.stderr
        assert "alphaavatar host stop" in status.stderr

        # host stop still stops it, as a signal stops a Host of any version.
        stopped = cli("host", "stop", environ=environ)
        assert stopped.returncode == 0, stopped.stdout + stopped.stderr
        assert "stopping its process" in stopped.stdout
        assert old.wait(HANG_GUARD) == 0
        assert cli("host", "status", environ=environ).returncode == 1  # None runs now
    finally:
        if old.poll() is None:
            old.kill()
            old.wait()
        old.stdout.close()
        shutil.rmtree(short, ignore_errors=True)


def test_a_host_started_with_its_stop_signals_blocked_still_stops_on_them(environ, tmp_path):
    # As an application's thread may start it (the macOS Host application's): SIGTERM blocked.
    import signal

    def blocked() -> None:
        signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM, signal.SIGINT})

    log = tmp_path / "host.log"
    with log.open("w") as stream:
        started = subprocess.Popen(
            [sys.executable, "-m", "alphaavatar.host.main", "host", "start"],
            env=environ,
            stdout=stream,
            stderr=subprocess.STDOUT,
            preexec_fn=blocked,
        )
    try:
        deadline = time.monotonic() + HANG_GUARD
        while cli("host", "status", "--json", environ=environ).returncode != 0:
            assert started.poll() is None, log.read_text()
            assert time.monotonic() < deadline
            time.sleep(0.3)
        started.send_signal(signal.SIGTERM)
        assert started.wait(HANG_GUARD) == 0
    finally:
        if started.poll() is None:
            started.kill()
            started.wait()
