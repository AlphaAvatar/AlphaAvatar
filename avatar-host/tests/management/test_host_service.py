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
"""One Host per home, over its two channels: the local user's socket and paired devices."""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys
import threading
import time
from collections.abc import AsyncIterator
from pathlib import Path

import aiohttp
import pytest
from management_doubles import StandIn, configured

from alphaavatar.host.configs.bundles import ConfigReferenceError
from alphaavatar.host.service.management.api.contract import (
    PROTOCOL_HEADER,
    VERSION_HEADER,
    protocol,
)
from alphaavatar.host.service.management.client import RUN_FILE, running_host
from alphaavatar.host.service.management.components.avatar import AvatarLoadError
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.service import HostRunning, HostService
from alphaavatar.host.version import __version__
from alphaavatar.host.workspace import ApplicationPaths

KEY = "device-key-of-sixteen-or-more"


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def host(paths, *, bound=False, load=None, origins=(), runtimes=None) -> HostService:
    pending = list(runtimes) if runtimes is not None else None
    return HostService(
        paths,
        ManagementConfig(port=0, origins=list(origins)),
        environ={},
        bound=bound,
        load=load or (lambda target, overrides: configured(paths, target or "demo")),
        launch=lambda config: pending.pop(0) if pending else StandIn(),
    )


@contextlib.asynccontextmanager
async def serving(service: HostService, owned: set) -> AsyncIterator[asyncio.Task[int]]:
    """The Host running, its two addresses this test's to reach."""
    running = asyncio.create_task(service.run())
    while service.listen is None and not running.done():
        await asyncio.sleep(0.01)
    if service.listen is not None:
        owned.add(service.socket_path)
        owned.add(("127.0.0.1", int(service.listen.rsplit(":", 1)[1])))
    try:
        yield running
    finally:
        service.request_stop()
        await running


class Channels:
    """The Host's local socket and its network listener, as clients reach them."""

    def __init__(self, service: HostService) -> None:
        self.service = service
        self.local = aiohttp.ClientSession(
            connector=aiohttp.UnixConnector(path=service.socket_path)
        )
        self.network = aiohttp.ClientSession()

    async def call(self, channel: str, method: str, path: str, *, body=None, headers=None):
        """One request, carrying this Host's version and protocol unless ``headers`` says
        otherwise (a header given as None is left out)."""
        session = self.local if channel == "local" else self.network
        base = "http://localhost" if channel == "local" else self.service.listen
        sent = {VERSION_HEADER: __version__, PROTOCOL_HEADER: protocol(), **(headers or {})}
        sent = {name: value for name, value in sent.items() if value is not None}
        async with session.request(method, base + path, json=body, headers=sent) as response:
            return response.status, await response.json()

    async def settle(self, operation: dict) -> dict:
        while operation["state"] not in ("succeeded", "failed", "canceled"):
            path = f"/api/operations/{operation['id']}?wait=5&after={operation['revision']}"
            operation = (await self.call("local", "GET", path))[1]["operation"]
        return operation

    async def close(self) -> None:
        await self.local.close()
        await self.network.close()


@pytest.fixture
async def channels(paths, owned_addresses, socket_root) -> AsyncIterator[Channels]:
    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            yield reached
        finally:
            await reached.close()


async def test_with_no_configuration_the_host_answers_its_user_and_shows_strangers_only_itself(
    channels, paths
):
    status, identity = await channels.call("network", "GET", "/api/host")
    assert status == 200 and identity["version"] == __version__ and "home" not in identity
    assert (await channels.call("network", "GET", "/api/configs"))[0] == 401
    status, listed = await channels.call("local", "GET", "/api/configs")
    assert status == 200 and listed["bundles"] == [] and listed["default_bundle"] is None
    status, found = await channels.call("local", "GET", "/api/host/status")
    assert found["avatar"]["state"] == "stopped" and found["home"] == str(paths.root)
    assert running_host(paths)["socket"] == channels.service.socket_path


async def test_a_pairing_code_comes_with_its_invitation_and_nothing_that_outlives_it(channels):
    from urllib.parse import parse_qs, urlsplit

    status, code = await channels.call("local", "POST", "/api/pairing/codes")
    assert status == 201 and code["invitation_url"] == channels.service.listen
    link = urlsplit(code["invitation"])
    fields = {key: values[0] for key, values in parse_qs(link.query).items()}
    assert (link.scheme, link.netloc) == ("alphaavatar", "pair")
    assert fields == {
        "v": "1",
        "url": channels.service.listen,
        "code": code["code"],
        "expires": code["expires_at"],
        "host": channels.service.devices.host_id,
        "fp": code["host_fingerprint"],
    }  # On loopback it serves no certificate: no pin. Never a token.


async def test_an_invitation_names_a_remote_https_address_and_refuses_plain_http_off_loopback(
    channels,
):
    from urllib.parse import parse_qs, urlsplit

    status, code = await channels.call(
        "local", "POST", "/api/pairing/codes", body={"url": "https://host.example:8443/"}
    )
    assert status == 201
    assert parse_qs(urlsplit(code["invitation"]).query)["url"] == ["https://host.example:8443"]

    for refused in ("http://192.168.1.20:8091", "https://user:secret@host.example", "ftp://x"):
        status, answer = await channels.call(
            "local", "POST", "/api/pairing/codes", body={"url": refused}
        )
        assert status == 400 and answer["error"]["code"] == "invalid_request"
    # A refused address leaves the code as it was.
    assert channels.service.pairing.view(OWNER)["code"]["state"] == "active"


async def test_on_every_address_an_invitation_names_this_machine_on_its_network(
    paths, owned_addresses, socket_root, monkeypatch
):
    from alphaavatar.host.service.management.access import invitation

    monkeypatch.setattr(invitation, "lan_address", lambda family: "192.168.1.20")
    service = HostService(paths, ManagementConfig(bind="0.0.0.0", port=0), environ={})
    async with serving(service, owned_addresses):
        owned_addresses.add(("127.0.0.1", int(service.listen.rsplit(":", 1)[1])))
        code, made = await service.pairing.new_code(OWNER)
        invited = service.invite(code, made.to_dict()["expires_at"], None)
        port = service.listen.rsplit(":", 1)[1]
        assert invited["invitation_url"] == f"https://192.168.1.20:{port}"
        assert f"spki={service.identity()['tls_spki']}" in invited["invitation"]

        monkeypatch.setattr(invitation, "lan_address", lambda family: None)
        assert service.invite(code, made.to_dict()["expires_at"], None)["invitation"] is None


async def test_on_every_ipv6_address_an_invitation_names_this_machine_by_ipv6_never_ipv4(
    paths, owned_addresses, socket_root, monkeypatch
):
    import socket

    from alphaavatar.host.service.management.access import invitation

    asked = []

    def lan(family):
        asked.append(family)
        return "2001:db8::5" if family == socket.AF_INET6 else "192.168.1.20"

    monkeypatch.setattr(invitation, "lan_address", lan)
    service = HostService(paths, ManagementConfig(bind="::", port=0), environ={})
    async with serving(service, owned_addresses):
        port = service.listen.rsplit(":", 1)[1]
        code, made = await service.pairing.new_code(OWNER)
        invited = service.invite(code, made.to_dict()["expires_at"], None)
        assert invited["invitation_url"] == f"https://[2001:db8::5]:{port}"
        assert asked == [socket.AF_INET6]

        # No IPv6 address a device reaches: no invitation, and why; never an IPv4 one.
        monkeypatch.setattr(invitation, "lan_address", lambda family: None)
        refused = service.invite(code, made.to_dict()["expires_at"], None)
        assert refused["invitation"] is None and "IPv6" in refused["invitation_problem"]


async def test_a_paired_device_holds_its_scopes_and_loses_them_when_revoked(channels):
    status, code = await channels.call("local", "POST", "/api/pairing/codes")
    assert status == 201 and code["host_fingerprint"] == channels.service.fingerprint
    asked = {"code": code["code"], "device_name": "Phone", "device_key": KEY, "scopes": ["manage"]}
    status, request = await channels.call("network", "POST", "/api/pairing/requests", body=asked)
    assert status == 201 and request["state"] == "pending"
    assert (
        await channels.call("network", "POST", f"/api/pairing/requests/{request['id']}/approve")
    )[0] == 401
    assert (await channels.call("local", "POST", f"/api/pairing/requests/{request['id']}/approve"))[
        0
    ] == 200

    polled = await channels.call(
        "network", "GET", f"/api/pairing/requests/{request['id']}", headers={"X-Device-Key": KEY}
    )
    bearer = {"Authorization": f"Bearer {polled[1]['token']}"}
    assert (await channels.call("network", "GET", "/api/configs", headers=bearer))[0] == 200
    status, refused = await channels.call("network", "POST", "/api/pairing/codes", headers=bearer)
    assert status == 403 and refused["error"]["code"] == "forbidden"  # manage is not pair
    assert (await channels.call("network", "POST", "/api/host/stop", headers=bearer))[0] == 403

    device = polled[1]["device_id"]
    assert (await channels.call("local", "DELETE", f"/api/devices/{device}"))[0] == 200
    assert (await channels.call("network", "GET", "/api/configs", headers=bearer))[0] == 401


async def test_conflicts_and_bad_requests_answer_with_their_code(channels):
    status, started = await channels.call(
        "local", "POST", "/api/avatar/start", body={"target": "demo"}
    )
    assert status == 202
    assert (await channels.settle(started["operation"]))["state"] == "succeeded"
    status, refused = await channels.call("local", "POST", "/api/avatar/start", body={})
    assert status == 409 and refused["error"]["code"] == "avatar_running"
    status, refused = await channels.call(
        "local", "POST", "/api/avatar/start", body={"overrides": ["x"]}
    )
    assert status == 400 and refused["error"]["code"] == "invalid_request"
    status, stopped = await channels.call("local", "POST", "/api/avatar/stop")
    assert (await channels.settle(stopped["operation"]))["state"] == "succeeded"
    status, refused = await channels.call("local", "POST", "/api/avatar/stop")
    assert status == 409 and refused["error"]["code"] == "avatar_not_running"
    assert (await channels.call("local", "GET", "/api/operations/unknown"))[0] == 404

    from alphaavatar.host.service.management.components.configuration import files as home

    broken = channels.service.paths.configs.bundles_dir / "broken.yaml"
    broken.write_text("private_key: |-\n  synthetic-secret\nbroken: [\n")
    status, refused = await channels.call("local", "GET", "/api/configs/bundles/broken")
    assert status == 422 and refused["error"]["code"] == "config_not_yaml"
    assert "synthetic-secret" not in str(refused)
    assert refused["error"]["details"] == {"revision": home.revision(broken.read_bytes())}


async def test_the_api_answers_while_a_start_loads(paths, owned_addresses, socket_root):
    release = threading.Event()

    def slow(target, overrides):
        release.wait(10)
        return configured(paths)

    service = host(paths, load=slow)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            await reached.call("local", "POST", "/api/avatar/start", body={})
            began = time.monotonic()
            status, avatar = await reached.call("local", "GET", "/api/avatar")
            assert status == 200 and avatar["state"] == "starting"
            assert time.monotonic() - began < 0.5
        finally:
            release.set()
            await reached.close()


async def test_one_host_runs_per_home(paths, owned_addresses, socket_root):
    first = host(paths)
    async with serving(first, owned_addresses):
        with pytest.raises(HostRunning) as refused:
            await host(paths).run()
        assert refused.value.found["pid"] > 0
    assert not (paths.run_dir / RUN_FILE).exists() and running_host(paths) is None
    async with serving(host(paths), owned_addresses) as running:  # The home free again.
        assert not running.done()


async def test_a_host_start_began_ends_with_its_avatar_and_answers_starts_code(paths, socket_root):
    def broken(target, overrides):
        error = ConfigReferenceError("Bundle 'demo' does not exist")
        raise AvatarLoadError("select application configuration", error, None)

    assert await host(paths, bound=True, load=broken).run(("demo", [])) == 2
    failing = [StandIn(fail_after=0.1)]
    assert await host(paths, bound=True, runtimes=failing).run(("demo", [])) == 1

    service = host(paths, bound=True)
    running = asyncio.create_task(service.run(("demo", [])))
    while service.avatar.run is None or service.avatar.run.state != "running":
        await asyncio.sleep(0.01)
    service.avatar.stop(OWNER)  # As a device would: the Avatar stops, and this Host with it.
    assert await asyncio.wait_for(running, 10) == 0
    assert running_host(paths) is None


async def test_a_browser_origin_is_answered_only_when_listed(paths, owned_addresses, socket_root):
    service = host(paths, origins=["https://app.example"])
    async with serving(service, owned_addresses):
        async with aiohttp.ClientSession() as session:
            headers = {"Origin": "https://app.example", "Access-Control-Request-Method": "GET"}
            async with session.options(
                service.listen + "/api/configs", headers=headers
            ) as preflight:
                assert preflight.status == 204
                assert preflight.headers["Access-Control-Allow-Origin"] == "https://app.example"
            other = {"Origin": "https://elsewhere.example"}
            async with session.get(service.listen + "/api/host", headers=other) as response:
                assert "Access-Control-Allow-Origin" not in response.headers


async def test_off_loopback_it_serves_its_own_certificate_whose_pin_it_tells(
    paths, owned_addresses, socket_root
):
    import ssl

    from alphaavatar.host.service.management.security.tls import spki_pin

    service = HostService(paths, ManagementConfig(bind="0.0.0.0", port=0), environ={})
    async with serving(service, owned_addresses):
        assert service.listen.startswith("https://0.0.0.0:")
        port = int(service.listen.rsplit(":", 1)[1])
        owned_addresses.add(("127.0.0.1", port))
        identity = service.identity()
        assert identity["tls"] is True and identity["tls_spki"]

        # The certificate a device meets in the handshake is the one whose pin the Host tells,
        # and the one its fingerprint comes from.
        trusting_nothing = ssl.create_default_context()
        trusting_nothing.check_hostname = False
        trusting_nothing.verify_mode = ssl.CERT_NONE
        reader, writer = await asyncio.open_connection("127.0.0.1", port, ssl=trusting_nothing)
        served = writer.get_extra_info("ssl_object").getpeercert(binary_form=True)
        writer.close()
        await writer.wait_closed()
        assert spki_pin(served) == identity["tls_spki"]
        assert (paths.settings_dir / "management.key").stat().st_mode & 0o077 == 0


def test_loopback_needs_no_certificate():
    assert ManagementConfig(bind="::1").loopback
    assert not ManagementConfig(bind="0.0.0.0", tls={"certificate": "c", "key": "k"}).loopback


async def test_a_relative_file_or_another_run_is_refused_by_its_code(channels):
    status, refused = await channels.call(
        "local", "POST", "/api/avatar/start", body={"target": "./avatar.yaml"}
    )
    assert status == 400 and "absolute path" in refused["error"]["message"]
    for path in ("/api/configs/check", "/api/doctor"):
        assert (await channels.call("local", "POST", path, body={"target": "a.yaml"}))[0] == 400

    status, started = await channels.call("local", "POST", "/api/avatar/start", body={})
    run = started["operation"]["target"]["run"]
    await channels.settle(started["operation"])
    status, refused = await channels.call(
        "local", "POST", "/api/avatar/stop", body={"run": "other"}
    )
    assert status == 409 and refused["error"]["code"] == "avatar_changed"
    status, stopped = await channels.call("local", "POST", "/api/avatar/stop", body={"run": run})
    assert (await channels.settle(stopped["operation"]))["state"] == "succeeded"


async def test_a_run_file_a_killed_host_left_is_never_taken_for_the_next(
    paths, owned_addresses, socket_root
):
    import fcntl
    import json
    import os
    import subprocess
    import sys

    from alphaavatar.host.service.management.client import HostUnavailable

    gone = subprocess.run(
        [sys.executable, "-c", "import os; print(os.getpid())"], capture_output=True, text=True
    )
    stale = {"pid": int(gone.stdout), "socket": str(paths.root / "gone.sock")}
    paths.run_dir.mkdir(parents=True)
    (paths.run_dir / RUN_FILE).write_text(json.dumps(stale))

    # A Host starting holds the lock, but has not named its socket yet.
    descriptor = os.open(paths.run_dir / "host.lock", os.O_RDWR | os.O_CREAT, 0o600)
    fcntl.flock(descriptor, fcntl.LOCK_EX)
    try:
        with pytest.raises(HostUnavailable):
            running_host(paths, wait=0.3)
    finally:
        os.close(descriptor)

    service = host(paths)
    async with serving(service, owned_addresses):
        assert running_host(paths)["socket"] == service.socket_path  # Its own, the old gone


async def test_clients_are_told_the_url_that_reaches_the_host_not_where_it_listens(
    paths, tmp_path, owned_addresses, socket_root
):
    import subprocess

    named = HostService(
        paths, ManagementConfig(port=0, url="https://host.example:8443"), environ={}
    )
    async with serving(named, owned_addresses):
        assert named.identity()["url"] == "https://host.example:8443"
        assert named.listen.startswith("http://127.0.0.1:")

    certificate, key = tmp_path / "host.crt", tmp_path / "host.key"
    made = subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=host",
            "-keyout",
            str(key),
            "-out",
            str(certificate),
        ],
        capture_output=True,
        check=False,
    )
    if made.returncode != 0:
        pytest.skip("openssl cannot make a test certificate here")
    tls = {"certificate": str(certificate), "key": str(key)}
    every = HostService(paths, ManagementConfig(bind="0.0.0.0", port=0, tls=tls), environ={})
    running = asyncio.create_task(every.run())
    try:
        while every.listen is None and not running.done():
            await asyncio.sleep(0.01)
        assert every.listen.startswith("https://0.0.0.0:")
        assert every.identity()["url"] is None  # No client reaches 0.0.0.0: unknown
        code, _ = await every.pairing.new_code(OWNER)
        assert code
    finally:
        every.request_stop()
        await running


async def test_a_check_says_its_files_changed_when_a_profile_changes_as_it_runs(
    paths, tmp_path, monkeypatch
):
    from alphaavatar.host.service.management.components.configuration import commands, files as home

    home.create_bundle(paths, "demo", "demo")
    profile = paths.configs.profiles_dir / "demo/plugins/foundation/voice.yaml"
    file = tmp_path / "avatar.yaml"
    file.write_text("avatar:\n  id: demo\nprofiles:\n  voice: demo/plugins/foundation/voice\n")

    async def checked(target, overrides, **_):
        profile.write_text(profile.read_text() + "# saved as the check ran\n")
        return {"exit_code": 0, "check": {"valid": True}}

    monkeypatch.setattr(commands, "check_configuration", checked)
    service = host(paths)
    operation = await service.operations.settled(service.configuration.check(OWNER, str(file), []))
    assert operation.result["files_changed"] is True and operation.result["files"] is None

    async def unchanged(target, overrides, **_):
        return {"exit_code": 0, "check": {"valid": True}}

    monkeypatch.setattr(commands, "check_configuration", unchanged)
    operation = await service.operations.settled(service.configuration.check(OWNER, str(file), []))
    assert operation.result["files_changed"] is False
    assert set(operation.result["files"]) == {str(file), "profiles/demo/plugins/foundation/voice"}


async def test_while_a_check_runs_the_api_answers_and_stopping_the_host_reaps_its_process(
    paths, tmp_path, owned_addresses, socket_root, monkeypatch
):
    from alphaavatar.host.service.management.components.configuration import commands

    # A check whose child process runs until stopped, writing its PID first.
    pid_file = tmp_path / "child.pid"
    script = (
        f"import os, time\nopen({str(pid_file)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)\n"
    )

    async def checked(target, overrides, *, environ, scrub, progress):
        finished = await commands.run_command(
            [sys.executable, "-c", script], environ=environ, scrub=scrub, progress=progress, grace=5
        )
        return {"exit_code": finished.code, "check": {}}

    monkeypatch.setattr(commands, "check_configuration", checked)
    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            status, _ = await reached.call("local", "POST", "/api/configs/check", body={})
            assert status == 202
            for _ in range(200):
                if pid_file.exists() and pid_file.read_text():
                    break
                await asyncio.sleep(0.05)
            pid = int(pid_file.read_text())

            # The management API answers while the check's process runs.
            began = time.monotonic()
            status, answered = await reached.call("local", "GET", "/api/host/status")
            assert status == 200 and time.monotonic() - began < 1.0
            assert [operation["kind"] for operation in answered["operations"]] == ["config.check"]
        finally:
            await reached.close()

    # The Host stopped: the process its check ran is gone, reaped.
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)


async def test_hello_answers_anyone_with_no_headers_and_says_no_secret(channels):
    for channel in ("local", "network"):
        none = {VERSION_HEADER: None, PROTOCOL_HEADER: None}
        status, hello = await channels.call(channel, "GET", "/hello", headers=none)
        assert status == 200
        assert hello == {
            "product": "alphaavatar",
            "version": __version__,
            "protocol": protocol(),
            "build": None,  # A source checkout: no Linux package build
        }


async def test_a_request_of_another_version_or_none_is_refused_before_anything_runs(
    channels, monkeypatch
):
    service = channels.service
    authorized = []
    real = service.devices.authorize
    monkeypatch.setattr(
        service.devices, "authorize", lambda token: authorized.append(token) or real(token)
    )

    # No version headers: refused on both channels, the CLI's local one too.
    none = {VERSION_HEADER: None, PROTOCOL_HEADER: None}
    for channel in ("local", "network"):
        status, refused = await channels.call(channel, "GET", "/api/host", headers=none)
        assert status == 400 and refused["error"]["code"] == "version_required"

    # Another release version, either way, or the same one of another protocol revision: 426,
    # with both, before the token is even looked at.
    cases = [
        ({VERSION_HEADER: "0.0.1"}, "older than this Host"),
        ({VERSION_HEADER: "99.0.0"}, "upgrade the Host"),
        ({PROTOCOL_HEADER: "0000000000000000"}, "builds of different sources"),
        ({VERSION_HEADER: "0.7"}, "not a release"),
    ]
    for changed, said in cases:
        for channel in ("local", "network"):
            headers = {**changed, "Authorization": "Bearer not-a-device-token"}
            status, refused = await channels.call(
                channel, "GET", "/api/host/status", headers=headers
            )
            assert status == 426, (changed, channel)
            error = refused["error"]
            assert error["code"] == "version_mismatch" and said in error["message"]
            assert error["details"]["host"] == {"version": __version__, "protocol": protocol()}
    assert authorized == []

    # The 426 names the protocol to change to, as HTTP asks.
    async with aiohttp.ClientSession() as session:
        url = service.listen + "/api/host"
        sent = {VERSION_HEADER: "0.0.1", PROTOCOL_HEADER: protocol()}
        async with session.get(url, headers=sent) as response:
            assert response.status == 426
            assert response.headers["Upgrade"] == f"AlphaAvatar/{__version__}"


async def test_a_refused_request_changes_nothing(channels):
    service = channels.service
    other = {PROTOCOL_HEADER: "0000000000000000"}
    code, _ = await service.pairing.new_code(OWNER)

    status, _ = await channels.call("local", "POST", "/api/avatar/start", body={}, headers=other)
    assert status == 426
    status, _ = await channels.call(
        "local", "PATCH", "/api/credentials", body={"set": {"SYNTHETIC_KEY": "x"}}, headers=other
    )
    assert status == 426
    body = {"code": code, "device_name": "Phone", "device_key": "device-key-of-sixteen-or-more"}
    status, _ = await channels.call(
        "network", "POST", "/api/pairing/requests", body=body, headers=other
    )
    assert status == 426

    assert service.operations.recent() == [] and service.avatar.run is None
    status, found = await channels.call("local", "GET", "/api/credentials")
    assert status == 200 and not any(
        item["name"] == "SYNTHETIC_KEY" for item in found["credentials"]
    )
    assert service.pairing.view(OWNER)["requests"] == []


async def test_a_request_is_read_by_its_model_and_its_answer_checked_by_its_own(channels):
    for body, field in (
        ({"overrides": ["x"]}, "overrides"),
        ({"target": 7}, "target"),
        ({"unknown": True}, "unknown"),
    ):
        status, refused = await channels.call("local", "POST", "/api/avatar/start", body=body)
        assert status == 400 and refused["error"]["code"] == "invalid_request"
        assert [p["field"] for p in refused["error"]["details"]["problems"]] == [field]
    status, refused = await channels.call("local", "GET", "/api/operations/x?wait=61")
    assert status == 400 and refused["error"]["details"]["problems"][0]["field"] == "wait"
    status, refused = await channels.call("network", "GET", "/api/pairing/requests/x")
    assert status == 400 and "X-Device-Key" in refused["error"]["message"]


async def test_a_browser_may_send_the_version_headers_its_preflight_names(
    paths, owned_addresses, socket_root
):
    service = host(paths, origins=["https://app.example"])
    async with serving(service, owned_addresses):
        async with aiohttp.ClientSession() as session:
            url = service.listen + "/api/host"
            asked = {
                "Origin": "https://app.example",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "alphaavatar-version, alphaavatar-protocol",
            }
            async with session.options(url, headers=asked) as preflight:
                assert preflight.status == 204
                allowed = preflight.headers["Access-Control-Allow-Headers"].lower()
                assert "alphaavatar-version" in allowed and "alphaavatar-protocol" in allowed

            sent = {
                "Origin": "https://app.example",
                VERSION_HEADER: __version__,
                PROTOCOL_HEADER: protocol(),
            }
            async with session.get(url, headers=sent) as response:
                assert response.status == 200
                assert response.headers["Access-Control-Allow-Origin"] == "https://app.example"
            async with session.get(
                service.listen + "/hello", headers={"Origin": "https://app.example"}
            ) as response:
                assert response.status == 200
                assert response.headers["Access-Control-Allow-Origin"] == "https://app.example"

            # An origin not listed: no preflight answer, and no business handler runs for it.
            elsewhere = {**asked, "Origin": "https://elsewhere.example"}
            async with session.options(url, headers=elsewhere) as preflight:
                assert preflight.status != 204
                assert "Access-Control-Allow-Origin" not in preflight.headers


async def test_the_cli_sends_its_version_and_says_what_to_do_when_the_host_is_another(
    channels, monkeypatch
):
    from alphaavatar.host.service.management import client as cli_client

    found = cli_client.HostClient(channels.service.socket_path)
    status, identity = await asyncio.to_thread(found.call, "GET", "/api/host")
    assert status == 200 and identity["version"] == __version__

    for version, said in (("99.0.0", "older than this CLI"), ("0.0.1", "newer than this CLI")):
        monkeypatch.setattr(cli_client, "__version__", version)
        with pytest.raises(cli_client.HostIncompatible) as refused:
            await asyncio.to_thread(found.call, "GET", "/api/host")
        assert said in str(refused.value)
        assert refused.value.host == (__version__, protocol())
    monkeypatch.setattr(cli_client, "__version__", __version__)
    monkeypatch.setattr(cli_client, "protocol", lambda: "0000000000000000")
    with pytest.raises(cli_client.HostIncompatible, match="built from different sources"):
        await asyncio.to_thread(found.call, "GET", "/api/host")


async def test_an_answer_its_model_does_not_describe_is_never_sent(channels, monkeypatch):
    real = channels.service.identity
    monkeypatch.setattr(channels.service, "identity", lambda: {**real(), "home": "/private"})
    status, refused = await channels.call("network", "GET", "/api/host")
    assert status == 500 and refused["error"]["code"] == "internal"
    assert "/private" not in str(refused)
