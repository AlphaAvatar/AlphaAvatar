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
"""Remote access: its setting written by revision and read back by request (never sent again),
applied in the order written whatever happens to the caller; the routes from outside kept as it
says (the entry opened and closed, the mappings asked for and removed, a failed reading unknown);
and the Host publishing them in its signed document. Gateways and the network are doubles."""

from __future__ import annotations

import asyncio
import contextlib
import json
import ssl
import threading
import time
from collections.abc import AsyncIterator

import aiohttp
import pytest

from alphaavatar.host.service.management.access.remote import RemoteRoutes, routes as remote_routes
from alphaavatar.host.service.management.access.remote.enums import (
    Family,
    Protocol,
    Reason,
    RemoteState,
)
from alphaavatar.host.service.management.access.remote.schemas import Lease, Outcome
from alphaavatar.host.service.management.api.contract import (
    PROTOCOL_HEADER,
    VERSION_HEADER,
    protocol,
)
from alphaavatar.host.service.management.components.remote import (
    RemoteAccess,
    remote as remote_setting,
)
from alphaavatar.host.service.management.components.remote.enums import RequestState
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.security.limits import RateLimit
from alphaavatar.host.service.management.service import HostService
from alphaavatar.host.version import __version__
from alphaavatar.host.workspace import ApplicationPaths

OUTSIDE = "8.8.4.4"


def request_id(n: int) -> str:
    return f"request-{n:014d}"


async def until(check, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "not reached in time"
        await asyncio.sleep(0.01)


class Applied:
    """What the setting asked to be kept, in order."""

    def __init__(self) -> None:
        self.calls: list[tuple[bool | None, int]] = []
        self.gate: asyncio.Event | None = None

    async def __call__(self, enabled: bool | None, revision: int) -> None:
        if self.gate is not None:
            await self.gate.wait()
        self.calls.append((enabled, revision))


class FakeMapper:
    """Readings as given, one after another (the last kept): an exception given is raised, a
    function given is called with the entry's port."""

    def __init__(self, *readings) -> None:
        self.readings, self.read, self.closed = list(readings), [], 0

    async def establish(self, port: int, *, ipv4: bool, ipv6: bool) -> Outcome:
        self.read.append((port, ipv4, ipv6))
        found = self.readings.pop(0) if len(self.readings) > 1 else self.readings[0]
        if isinstance(found, Exception):
            raise found
        return found(port) if callable(found) else found

    async def close(self) -> None:
        self.closed += 1


class FakeListeners:
    def __init__(self, opened: tuple[int, bool] | None = (40000, True), listen=None) -> None:
        self.opened, self.listen, self.remote = opened, listen, None
        self.events: list[str] = []

    async def open_remote(self, served) -> tuple[int, bool] | None:
        self.events.append("open")
        self.remote = self.opened
        return self.opened

    async def close_remote(self) -> None:
        self.events.append("close")
        self.remote = None


def found(port: int = 40000, *, lifetime: int = 7200) -> Outcome:
    lease = Lease(
        Protocol.PCP, Family.IPV4, "192.0.2.10", port, OUTSIDE, port, lifetime, time.time()
    )
    return Outcome((), (lease,), (f"https://{OUTSIDE}:{port}",), None)


async def certificate():
    return object()


"""The setting"""


async def test_a_change_is_written_once_by_revision_and_applied(tmp_path):
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()

    setting = await remote.change(OWNER, enabled=True, base_revision=0, request_id=request_id(1))
    assert (setting.enabled, setting.revision, setting.request_id) == (True, 1, request_id(1))
    stored = tmp_path / "remote.json"
    assert stored.stat().st_mode & 0o077 == 0
    assert json.loads(stored.read_text())["changes"][0]["request_id"] == request_id(1)

    # The same request again writes nothing; another change under its ID is refused.
    again = await remote.change(OWNER, enabled=True, base_revision=0, request_id=request_id(1))
    assert again.revision == 1
    with pytest.raises(ManagementError) as caught:
        await remote.change(OWNER, enabled=False, base_revision=0, request_id=request_id(1))
    assert caught.value.code == "request_conflict"

    # One made on a revision no longer held is refused, and writes nothing.
    with pytest.raises(ManagementError) as caught:
        await remote.change(OWNER, enabled=False, base_revision=0, request_id=request_id(2))
    assert caught.value.code == "revision_conflict"
    assert remote.setting(OWNER).revision == 1

    await remote.aclose()
    assert applied.calls == [(False, 0), (True, 1)]


async def test_a_request_is_read_back_as_applied_not_applied_or_unknown(tmp_path):
    remote = RemoteAccess(tmp_path, Applied())
    await remote.load()
    await remote.change(OWNER, enabled=True, base_revision=0, request_id=request_id(1))

    applied = remote.request(OWNER, request_id(1), 0)
    assert (applied.state, applied.revision, applied.enabled) == (RequestState.APPLIED, 1, True)
    assert remote.request(OWNER, request_id(9), 1).state == RequestState.NOT_APPLIED

    # Past the changes kept: one based on a revision before them cannot be told.
    for n in range(2, remote_setting.KEPT + 3):
        await remote.change(
            OWNER, enabled=n % 2 == 1, base_revision=n - 1, request_id=request_id(n)
        )
    assert remote.request(OWNER, request_id(1), 0).state == RequestState.UNKNOWN
    assert remote.request(OWNER, request_id(99), 0).state == RequestState.UNKNOWN
    latest = remote.setting(OWNER).revision
    assert remote.request(OWNER, request_id(99), latest).state == RequestState.NOT_APPLIED
    await remote.aclose()


async def test_a_caller_canceled_once_its_write_began_still_has_it_written_and_applied(
    tmp_path, monkeypatch
):
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    writing, release = threading.Event(), threading.Event()
    write = remote._write

    def slow(changes) -> None:
        writing.set()
        release.wait(5)
        write(changes)

    monkeypatch.setattr(remote, "_write", slow)
    change = asyncio.create_task(
        remote.change(OWNER, enabled=True, base_revision=0, request_id=request_id(1))
    )
    await asyncio.to_thread(writing.wait, 5)
    change.cancel()
    await asyncio.sleep(0.05)
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await change

    assert remote.setting(OWNER).revision == 1
    await remote.aclose()
    assert applied.calls[-1] == (True, 1)


async def test_changes_are_applied_in_the_order_written(tmp_path):
    applied = Applied()
    applied.gate = asyncio.Event()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    await remote.change(OWNER, enabled=True, base_revision=0, request_id=request_id(1))
    await remote.change(OWNER, enabled=False, base_revision=1, request_id=request_id(2))
    await remote.change(OWNER, enabled=True, base_revision=2, request_id=request_id(3))
    applied.gate.set()
    await remote.aclose()
    assert applied.calls == [(False, 0), (True, 1), (False, 2), (True, 3)]


async def test_a_setting_that_cannot_be_read_is_unknown_and_never_written_over(tmp_path):
    stored = tmp_path / "remote.json"
    stored.write_text("{not json")
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    for read in (lambda: remote.setting(OWNER), lambda: remote.request(OWNER, request_id(1), 0)):
        with pytest.raises(ManagementError) as caught:
            read()
        assert caught.value.code == "unreadable"
    with pytest.raises(ManagementError):
        await remote.change(OWNER, enabled=False, base_revision=0, request_id=request_id(1))
    await remote.aclose()
    assert stored.read_text() == "{not json"
    assert applied.calls == [(None, 0)]  # Kept as off, said to be unknown


"""The routes from outside"""


async def test_enabled_it_opens_its_entry_publishes_candidates_and_disabled_it_removes_them(
    monkeypatch,
):
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    listeners, mapper = FakeListeners(), FakeMapper(found())
    keeper = RemoteRoutes(listeners, ManagementConfig(local_port=0), certificate, mapper=mapper)

    await keeper.apply(True, 1)
    assert keeper.status(OWNER).state == RemoteState.CHECKING
    await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
    assert mapper.read == [(40000, True, True)]
    assert keeper.routes() == ["https://192.0.2.10:40000", f"https://{OUTSIDE}:40000"]
    status = keeper.status(OWNER)
    assert status.revision == 1 and status.checked_at is not None  # Never "reachable"

    await keeper.apply(False, 2)
    assert keeper.status(OWNER).state == RemoteState.OFF and keeper.routes() == []
    assert listeners.events == ["open", "close"] and mapper.closed == 1
    await keeper.aclose()


async def test_an_entry_it_cannot_open_or_one_behind_a_proxy_is_unavailable_for_that_reason():
    for listeners, config in (
        (FakeListeners(opened=None), ManagementConfig(local_port=0)),
        (
            FakeListeners(listen="http://127.0.0.1:8092"),
            ManagementConfig(local_port=0, bind="127.0.0.1"),
        ),
    ):
        mapper = FakeMapper(found())
        keeper = RemoteRoutes(listeners, config, certificate, mapper=mapper)
        await keeper.apply(True, 1)
        await until(lambda keeper=keeper: keeper.status(OWNER).state == RemoteState.UNAVAILABLE)
        assert keeper.status(OWNER).reason == Reason.LISTENER_UNAVAILABLE
        assert mapper.read == [] and keeper.routes() == []
        await keeper.aclose()


async def test_an_entry_set_is_kept_as_it_listens_without_opening_another():
    listeners = FakeListeners(listen="https://[::]:8092")
    mapper = FakeMapper(found(8092))
    config = ManagementConfig(local_port=0, bind="::", port=8092)
    keeper = RemoteRoutes(listeners, config, certificate, mapper=mapper)
    await keeper.apply(True, 1)
    await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
    assert mapper.read == [(8092, False, True)]  # "::" listens on IPv6 alone
    assert keeper.routes() == [f"https://{OUTSIDE}:8092"]  # Its own routes are the Host's
    await keeper.apply(False, 2)
    assert listeners.events == ["close"]  # Closing one it did not open is the listeners' no-op
    await keeper.aclose()


async def test_a_failed_reading_is_unknown_then_read_again_and_a_lease_is_renewed_halfway(
    monkeypatch,
):
    monkeypatch.setattr(remote_routes, "RETRY", (0.05,))
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: None)
    mapper = FakeMapper(OSError("route table unreadable"), found(lifetime=2))
    keeper = RemoteRoutes(
        FakeListeners(), ManagementConfig(local_port=0), certificate, mapper=mapper
    )
    await keeper.apply(True, 1)
    await until(lambda: keeper.status(OWNER).state == RemoteState.UNKNOWN)
    assert keeper.status(OWNER).problem == "route table unreadable"
    assert keeper.routes() == []

    await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
    await until(lambda: len(mapper.read) >= 3, timeout=3.0)  # Renewed a second in, not later
    await keeper.aclose()
    assert mapper.closed == 1


async def test_a_setting_that_cannot_be_read_leaves_the_routes_off_and_unknown():
    keeper = RemoteRoutes(
        FakeListeners(), ManagementConfig(local_port=0), certificate, mapper=FakeMapper(found())
    )
    await keeper.apply(None, 0)
    status = keeper.status(OWNER)
    assert status.state == RemoteState.UNKNOWN and status.problem == remote_routes.UNREAD
    await keeper.aclose()


"""The Host"""


@contextlib.asynccontextmanager
async def running(service: HostService, owned: set) -> AsyncIterator[aiohttp.ClientSession]:
    """The Host running without a network entry set, and its local socket reached."""
    run = asyncio.create_task(service.run())
    await until(lambda: service.socket_path is not None or run.done())
    owned.add(service.socket_path)
    session = aiohttp.ClientSession(connector=aiohttp.UnixConnector(path=service.socket_path))
    try:
        yield session
    finally:
        await session.close()
        service.request_stop()
        await run


async def call(session, method: str, path: str, body=None) -> tuple[int, dict]:
    headers = {VERSION_HEADER: __version__, PROTOCOL_HEADER: protocol()}
    if body is None and method != "GET":
        body = {}
    async with session.request(
        method, "http://localhost" + path, json=body, headers=headers
    ) as answer:
        return answer.status, await answer.json()


def doubled(paths: ApplicationPaths, mapper: FakeMapper) -> HostService:
    service = HostService(paths, ManagementConfig(local_port=0, port=0), environ={})
    service.remote_routes = RemoteRoutes(
        service.listeners, service.config, service.own_tls, mapper=mapper
    )
    service.remote = RemoteAccess(paths.host.settings_dir, service.remote_routes.apply)
    return service


async def test_the_host_publishes_its_routes_from_outside_while_enabled_and_closes_them_after(
    tmp_path, owned_addresses, socket_root, monkeypatch
):
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    paths = ApplicationPaths.from_root(tmp_path / "home")
    mapper = FakeMapper(found)
    service = doubled(paths, mapper)
    async with running(service, owned_addresses) as local:
        status, before = await call(local, "GET", "/api/host/identity")
        sequence = json.loads(before["document"])["sequence"]
        assert (await call(local, "GET", "/api/remote/status"))[1]["state"] == "off"

        status, changed = await call(
            local,
            "PUT",
            "/api/remote/setting",
            {"enabled": True, "base_revision": 0, "request_id": request_id(1)},
        )
        assert status == 200 and changed["setting"]["revision"] == 1
        assert changed["request"] == {
            "request_id": request_id(1),
            "state": "applied",
            "revision": 1,
            "enabled": True,
        }
        await until(lambda: service.listeners.remote is not None)
        port, _ = service.listeners.remote
        await until(
            lambda: service.remote_routes.status(OWNER).state == RemoteState.CANDIDATE, timeout=8
        )

        # Its own entry listens, over its own certificate; its document names its routes.
        owned_addresses.add(("127.0.0.1", port))
        trusting_nothing = ssl.create_default_context()
        trusting_nothing.check_hostname, trusting_nothing.verify_mode = False, ssl.CERT_NONE
        async with aiohttp.ClientSession() as network:
            async with network.get(
                f"https://127.0.0.1:{port}/hello", ssl=trusting_nothing
            ) as hello:
                assert hello.status == 200
        _, after = await call(local, "GET", "/api/host/identity")
        document = json.loads(after["document"])
        assert document["routes"] == [
            "https://192.0.2.10:" + str(port),
            f"https://{OUTSIDE}:{port}",
        ]
        assert document["sequence"] > sequence and document["tls_spki"] == [service.tls_spki]
        _, remote = await call(local, "GET", "/api/remote/status")
        assert remote["state"] == "candidate" and remote["routes"] == [f"https://{OUTSIDE}:{port}"]

        # A lost answer read back: applied, nothing sent again.
        _, read = await call(
            local, "GET", f"/api/remote/setting?request_id={request_id(1)}&base_revision=0"
        )
        assert read["request"]["state"] == "applied" and read["setting"]["revision"] == 1

        # Turned off: the entry closed, the mappings removed, the routes gone from the document.
        await call(
            local,
            "PUT",
            "/api/remote/setting",
            {"enabled": False, "base_revision": 1, "request_id": request_id(2)},
        )
        await until(lambda: service.remote_routes.status(OWNER).state == RemoteState.OFF)
        assert service.listeners.remote is None and mapper.closed >= 1
        with pytest.raises(aiohttp.ClientConnectionError):
            async with aiohttp.ClientSession() as network:
                await network.get(f"https://127.0.0.1:{port}/hello", ssl=trusting_nothing)
        _, closed = await call(local, "GET", "/api/host/identity")
        assert json.loads(closed["document"])["routes"] == []

        # Enabled again, then the Host stops: its mappings removed, the setting kept enabled.
        await call(
            local,
            "PUT",
            "/api/remote/setting",
            {"enabled": True, "base_revision": 2, "request_id": request_id(3)},
        )
        await until(lambda: service.listeners.remote is not None)
        closed_before = mapper.closed
    assert mapper.closed > closed_before
    stored = json.loads((paths.host.settings_dir / "remote.json").read_text())
    assert stored["changes"][-1]["enabled"] is True


async def test_a_host_started_with_remote_access_enabled_keeps_it_again(
    tmp_path, owned_addresses, socket_root, monkeypatch
):
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: None)
    paths = ApplicationPaths.from_root(tmp_path / "home")
    paths.host.settings_dir.mkdir(parents=True)
    change = {"request_id": request_id(1), "revision": 1, "enabled": True, "at": time.time()}
    (paths.host.settings_dir / "remote.json").write_text(
        json.dumps({"version": 1, "changes": [change]})
    )
    mapper = FakeMapper(Outcome((), (), (), Reason.CGNAT))
    service = doubled(paths, mapper)
    async with running(service, owned_addresses) as local:
        await until(lambda: service.remote_routes.status(OWNER).state == RemoteState.UNAVAILABLE)
        _, status = await call(local, "GET", "/api/remote/status")
        assert (status["state"], status["reason"], status["revision"]) == (
            "unavailable",
            "cgnat",
            1,
        )
        _, setting = await call(local, "GET", "/api/remote/setting")
        assert setting["setting"]["enabled"] is True and setting["request"] is None


"""The network entry's public routes"""


def test_a_peer_asking_too_often_is_told_when_to_ask_again_and_an_ipv6_network_is_one_peer():
    now = [0.0]
    limit = RateLimit(rate=1.0, burst=2, peers=2, clock=lambda: now[0])
    limit.take("198.51.100.1")
    limit.take("198.51.100.1")
    with pytest.raises(ManagementError) as caught:
        limit.take("198.51.100.1")
    assert caught.value.code == "rate_limited" and caught.value.result == {"retry_after": 1}
    now[0] = 1.0
    limit.take("198.51.100.1")  # One back a second later

    limit.take("2001:db8:1:2::1")
    limit.take("2001:db8:1:2::ffff")  # The same /64
    with pytest.raises(ManagementError):
        limit.take("2001:db8:1:2:aaaa::9")
    limit.take("2001:db8:1:3::1")  # Another network

    # A guess costs what many reads do.
    guessing = RateLimit(rate=1.0, burst=20, clock=lambda: now[0])
    guessing.take("198.51.100.9", 20)
    with pytest.raises(ManagementError) as caught:
        guessing.take("198.51.100.9", 20)
    assert caught.value.result == {"retry_after": 20}


async def test_the_network_entry_limits_what_anyone_asks_and_how_much_they_send(
    tmp_path, owned_addresses, socket_root
):
    paths = ApplicationPaths.from_root(tmp_path / "home")
    service = HostService(
        paths, ManagementConfig(local_port=0, bind="127.0.0.1", port=0), environ={}
    )
    run = asyncio.create_task(service.run())
    await until(lambda: service.listen is not None or run.done())
    port = int(service.listen.rsplit(":", 1)[1])
    owned_addresses.add(("127.0.0.1", port))
    owned_addresses.add(service.socket_path)
    headers = {VERSION_HEADER: __version__, PROTOCOL_HEADER: protocol()}
    try:
        async with aiohttp.ClientSession() as network:
            big = {"nonce": "n" * 22, "origin": "x" * (20 * 1024)}
            url = f"{service.listen}/api/host/challenge"
            async with network.post(url, json=big, headers=headers) as answer:
                assert answer.status == 413
                assert (await answer.json())["error"]["code"] == "too_large"

            # A device checking its Host every second (version, identity, a challenge) never
            # meets the limit: a hundred reads at once pass.
            for _ in range(100):
                async with network.get(f"{service.listen}/hello") as answer:
                    assert answer.status == 200

            # Guessing a pairing code costs far more: refused within a few, told when to ask.
            statuses, refused = [], None
            for n in range(12):
                path = f"/api/pairing/requests/guess-{n:016d}"
                async with network.put(service.listen + path, json={}, headers=headers) as answer:
                    statuses.append(answer.status)
                    if answer.status == 429:
                        refused = await answer.json(), answer.headers["Retry-After"]
            assert 400 in statuses and statuses[-1] == 429
            assert refused[0]["error"]["code"] == "rate_limited" and int(refused[1]) >= 1

        # The local socket is the Host's own user's: never counted.
        connector = aiohttp.UnixConnector(path=service.socket_path)
        async with aiohttp.ClientSession(connector=connector) as local:
            for _ in range(70):
                async with local.get("http://localhost/hello") as answer:
                    assert answer.status == 200
    finally:
        service.request_stop()
        await run
