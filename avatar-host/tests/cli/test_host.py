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
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

HANG_GUARD = 120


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


def test_start_on_a_running_host_says_why_its_avatar_failed_and_the_host_stays(host, environ):
    assert cli("config", "init", "demo", "--avatar-id", "demo", environ=environ).returncode == 0
    started = cli("start", "demo", environ=environ)
    assert started.returncode == 1, started.stdout + started.stderr
    assert "Cannot construct Host" in started.stdout  # No LiveKit server: its reason, shown

    status = json.loads(cli("host", "status", "--json", environ=environ).stdout)
    assert status["pid"] == host.pid and status["avatar"]["state"] == "failed"
    assert status["avatar"]["run"]["failure"]["stage"] == "construct Host"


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
        if method == "POST" and path == "/v1/avatar/start":
            operation = {"id": "op", "state": "running", "revision": 1, "target": {"run": "run-1"}}
            return 202, {"operation": operation}
        if method == "GET" and path == "/v1/avatar":
            raise host._Interrupted  # Ctrl+C, as the command follows its Avatar
        if method == "POST" and path == "/v1/avatar/stop":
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
    assert ("POST", "/v1/avatar/stop", {"run": "run-1"}) in client.calls  # That run, no other
    said = capsys.readouterr().out
    assert ("nothing stopped" in said) is replaced
