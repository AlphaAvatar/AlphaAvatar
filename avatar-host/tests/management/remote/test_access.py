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
import sys
import threading
import time
from collections.abc import AsyncIterator

import aiohttp
import pytest
from gateway_doubles import Networks, PortGateway, closed_port, port_gateway

from alphaavatar.host.service.management.api.contract import (
    PROTOCOL_HEADER,
    VERSION_HEADER,
    protocol,
)
from alphaavatar.host.service.management.client import RUN_FILE
from alphaavatar.host.service.management.components.remote import (
    RemoteAccess,
    RemoteRoutes,
    nearby,
    routes as remote_routes,
    setting as remote_setting,
)
from alphaavatar.host.service.management.components.remote.enums import (
    Family,
    NearbyReason,
    NearbyState,
    Protocol,
    Reason,
    RelayState,
    RemoteState,
    RequestState,
    RouteSource,
)
from alphaavatar.host.service.management.components.remote.mapping import Mapper, datagram
from alphaavatar.host.service.management.components.remote.nearby import Announcer
from alphaavatar.host.service.management.components.remote.schemas import (
    Access,
    Lease,
    Local,
    Outcome,
    Ports,
    RelayStatus,
    Wanted,
)
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.security.enums import PrincipalKind, Scope
from alphaavatar.host.service.management.security.limits import RateLimit
from alphaavatar.host.service.management.security.schemas import Principal
from alphaavatar.host.service.management.service import HostService
from alphaavatar.host.version import __version__
from alphaavatar.host.workspace.schemas import ApplicationPaths

OUTSIDE = "8.8.4.4"
# A change's body: from outside only (the other access, on this network and by a relay, not).
OUTSIDE_ONLY = {"nearby": False, "outside": True, "relay": False}
NONE_ALLOWED = {"nearby": False, "outside": False, "relay": False}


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

    async def __call__(self, access: Access | None, revision: int) -> None:
        if self.gate is not None:
            await self.gate.wait()
        self.calls.append((access.outside if access is not None else None, revision))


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

    async def open_remote(self, served, *, wide: bool = True) -> tuple[int, bool] | None:
        self.events.append("open" if wide else "open loopback")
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


def nothing() -> list:
    """No route the Host's settings keep open."""
    return []


def addresses(keeper: RemoteRoutes) -> list[str]:
    return [entry.address for entry in keeper.entries()]


"""The setting"""


async def test_a_change_is_written_once_by_revision_and_applied(tmp_path):
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()

    setting = await remote.change(
        OWNER, access=Access(outside=True), base_revision=0, request_id=request_id(1)
    )
    assert (setting.access.outside, setting.revision, setting.request_id) == (
        True,
        1,
        request_id(1),
    )
    stored = tmp_path / "remote.json"
    assert stored.stat().st_mode & 0o077 == 0
    assert json.loads(stored.read_text())["changes"][0]["request_id"] == request_id(1)

    # The same request again writes nothing; another change under its ID is refused.
    again = await remote.change(
        OWNER, access=Access(outside=True), base_revision=0, request_id=request_id(1)
    )
    assert again.revision == 1
    with pytest.raises(ManagementError) as caught:
        await remote.change(
            OWNER, access=Access(outside=False), base_revision=0, request_id=request_id(1)
        )
    assert caught.value.code == "request_conflict"

    # One made on a revision no longer held is refused, and writes nothing.
    with pytest.raises(ManagementError) as caught:
        await remote.change(
            OWNER, access=Access(outside=False), base_revision=0, request_id=request_id(2)
        )
    assert caught.value.code == "revision_conflict"
    assert remote.setting(OWNER).revision == 1

    await remote.aclose()
    assert applied.calls == [(False, 0), (True, 1)]


async def read_back(remote: RemoteAccess, request: str, base: int):
    """What became of ``request``, as its read-back answers it (the setting answered beside)."""
    _, found = await remote.request(OWNER, request, base)
    return found


async def test_a_request_is_read_back_as_applied_not_applied_or_unknown(tmp_path):
    remote = RemoteAccess(tmp_path, Applied())
    await remote.load()
    await remote.change(
        OWNER, access=Access(outside=True), base_revision=0, request_id=request_id(1)
    )

    applied = await read_back(remote, request_id(1), 0)
    assert (applied.state, applied.revision, applied.access) == (
        RequestState.APPLIED,
        1,
        Access(outside=True),
    )
    # Based on revision 0, long gone: not applied, and nothing written for it.
    assert (await read_back(remote, request_id(90), 0)).state == RequestState.NOT_APPLIED
    assert remote.setting(OWNER).revision == 1

    # Past the changes kept: one based on a revision before them cannot be told.
    for n in range(2, remote_setting.KEPT + 3):
        await remote.change(
            OWNER, access=Access(outside=n % 2 == 1), base_revision=n - 1, request_id=request_id(n)
        )
    assert (await read_back(remote, request_id(1), 0)).state == RequestState.UNKNOWN
    assert (await read_back(remote, request_id(99), 0)).state == RequestState.UNKNOWN
    await remote.aclose()


async def test_a_caller_canceled_once_its_write_began_still_has_it_written_and_applied(
    tmp_path, monkeypatch
):
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    writing, release = threading.Event(), threading.Event()
    write = remote._write

    def slow(*stored) -> None:
        writing.set()
        release.wait(5)
        write(*stored)

    monkeypatch.setattr(remote, "_write", slow)
    change = asyncio.create_task(
        remote.change(OWNER, access=Access(outside=True), base_revision=0, request_id=request_id(1))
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
    await remote.change(
        OWNER, access=Access(outside=True), base_revision=0, request_id=request_id(1)
    )
    await remote.change(
        OWNER, access=Access(outside=False), base_revision=1, request_id=request_id(2)
    )
    await remote.change(
        OWNER, access=Access(outside=True), base_revision=2, request_id=request_id(3)
    )
    applied.gate.set()
    await remote.aclose()
    assert applied.calls == [(False, 0), (True, 1), (False, 2), (True, 3)]


async def test_a_setting_that_cannot_be_read_is_unknown_and_never_written_over(tmp_path):
    stored = tmp_path / "remote.json"
    stored.write_text("{not json")
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    with pytest.raises(ManagementError) as caught:
        remote.setting(OWNER)
    assert caught.value.code == "unreadable"
    with pytest.raises(ManagementError) as caught:
        await remote.request(OWNER, request_id(1), 0)
    assert caught.value.code == "unreadable"
    with pytest.raises(ManagementError):
        await remote.change(
            OWNER, access=Access(outside=False), base_revision=0, request_id=request_id(1)
        )
    await remote.aclose()
    assert stored.read_text() == "{not json"
    assert applied.calls == [(None, 0)]  # Kept as off, said to be unknown


"""The routes from outside"""


async def test_enabled_it_opens_its_entry_publishes_candidates_and_disabled_it_removes_them(
    monkeypatch,
):
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    listeners, mapper = FakeListeners(), FakeMapper(found())
    keeper = RemoteRoutes(
        listeners, ManagementConfig(local_port=0), certificate, nothing, mapper=mapper
    )

    await keeper.apply(Wanted(outside=True), 1)
    assert keeper.status(OWNER).state == RemoteState.CHECKING
    await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
    assert mapper.read == [(40000, True, True)]
    assert addresses(keeper) == ["https://192.0.2.10:40000", f"https://{OUTSIDE}:40000"]
    status = keeper.status(OWNER)
    assert status.revision == 1 and status.checked_at is not None  # Never "reachable"

    await keeper.apply(Wanted(), 2)
    assert keeper.status(OWNER).state == RemoteState.OFF and addresses(keeper) == []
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
        keeper = RemoteRoutes(listeners, config, certificate, nothing, mapper=mapper)
        await keeper.apply(Wanted(outside=True), 1)
        await until(lambda keeper=keeper: keeper.status(OWNER).state == RemoteState.UNAVAILABLE)
        assert keeper.status(OWNER).reason == Reason.LISTENER_UNAVAILABLE
        assert mapper.read == [] and addresses(keeper) == []
        await keeper.aclose()


async def test_an_entry_set_is_kept_as_it_listens_without_opening_another():
    listeners = FakeListeners(listen="https://[::]:8092")
    mapper = FakeMapper(found(8092))
    config = ManagementConfig(local_port=0, bind="::", port=8092)
    keeper = RemoteRoutes(listeners, config, certificate, nothing, mapper=mapper)
    await keeper.apply(Wanted(outside=True), 1)
    await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
    assert mapper.read == [(8092, False, True)]  # "::" listens on IPv6 alone
    assert addresses(keeper) == [f"https://{OUTSIDE}:8092"]  # Its own routes are the Host's
    await keeper.apply(Wanted(), 2)
    assert listeners.events == ["close"]  # Closing one it did not open is the listeners' no-op
    await keeper.aclose()


async def test_a_failed_reading_is_unknown_then_read_again_and_a_lease_is_renewed_halfway(
    monkeypatch,
):
    monkeypatch.setattr(remote_routes, "RETRY", (0.05,))
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: None)
    mapper = FakeMapper(OSError("route table unreadable"), found(lifetime=2))
    keeper = RemoteRoutes(
        FakeListeners(), ManagementConfig(local_port=0), certificate, nothing, mapper=mapper
    )
    await keeper.apply(Wanted(outside=True), 1)
    await until(lambda: keeper.status(OWNER).state == RemoteState.UNKNOWN)
    assert keeper.status(OWNER).problem == "route table unreadable"
    assert addresses(keeper) == []

    await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
    await until(lambda: len(mapper.read) >= 3, timeout=3.0)  # Renewed a second in, not later
    await keeper.aclose()
    assert mapper.closed == 1


async def test_a_setting_that_cannot_be_read_leaves_the_routes_off_and_unknown():
    keeper = RemoteRoutes(
        FakeListeners(),
        ManagementConfig(local_port=0),
        certificate,
        nothing,
        mapper=FakeMapper(found()),
    )
    await keeper.apply(None, 0)
    status = keeper.status(OWNER)
    assert status.state == RemoteState.UNKNOWN and status.problem == remote_routes.UNREAD
    await keeper.aclose()


"""The Host"""


@contextlib.asynccontextmanager
async def running(service: HostService, owned: set) -> AsyncIterator[aiohttp.ClientSession]:
    """The Host running, once it has started as clients find it (its run file written: every
    entry it opens listening), and its local socket reached."""
    run = asyncio.create_task(service.run())
    await until(lambda: (service.paths.host.run_dir / RUN_FILE).exists() or run.done(), 30.0)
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
        service.listeners, service.config, service.own_tls, service._configured, mapper=mapper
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
            {**OUTSIDE_ONLY, "base_revision": 0, "request_id": request_id(1)},
        )
        assert status == 200 and changed["setting"]["revision"] == 1
        assert changed["request"] == {
            "request_id": request_id(1),
            "state": "applied",
            "revision": 1,
            "access": OUTSIDE_ONLY,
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
            {**NONE_ALLOWED, "base_revision": 1, "request_id": request_id(2)},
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
            {**OUTSIDE_ONLY, "base_revision": 2, "request_id": request_id(3)},
        )
        await until(lambda: service.listeners.remote is not None)
        closed_before = mapper.closed
    assert mapper.closed > closed_before
    stored = json.loads((paths.host.settings_dir / "remote.json").read_text())
    assert stored["changes"][-1]["outside"] is True


async def test_a_host_started_with_remote_access_enabled_keeps_it_again(
    tmp_path, owned_addresses, socket_root, monkeypatch
):
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: None)
    paths = ApplicationPaths.from_root(tmp_path / "home")
    paths.host.settings_dir.mkdir(parents=True)
    change = {
        "request_id": request_id(1),
        "revision": 1,
        "nearby": False,
        "outside": True,
        "relay": False,
        "at": time.time(),
        "sealed": False,
    }
    (paths.host.settings_dir / "remote.json").write_text(
        json.dumps({"version": 4, "changes": [change]})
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
        assert setting["setting"]["outside"] is True and setting["request"] is None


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


"""Review of 074984cd"""


async def test_closing_while_ipv4_listens_and_ipv6_still_starts_leaves_nothing_listening(
    tmp_path, owned_addresses, socket_root, monkeypatch
):
    """R01: the remote entry's runner is owned from the moment it is made: an opening canceled
    while its IPv4 site listens and its IPv6 site still starts (remote access turned off then)
    closes what listens, and closing returns only once nothing does."""
    from aiohttp import web

    from alphaavatar.host.service.management.components.entries.listeners import Listeners
    from alphaavatar.host.service.management.security.tls import own_certificate

    started, release = asyncio.Event(), asyncio.Event()
    start = web.TCPSite.start

    async def gated(site: web.TCPSite) -> None:
        if site._host == "::":  # IPv4 listens by now
            started.set()
            await release.wait()
        await start(site)

    monkeypatch.setattr(web.TCPSite, "start", gated)
    import socket

    with socket.socket() as probe:  # A free port, known before anything listens on it
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    owned_addresses.add(("127.0.0.1", port))
    listeners = Listeners(ManagementConfig(local_port=0, port=port), bound=False)
    await listeners.start(lambda channel: web.Application(), None)
    owned_addresses.add(listeners.socket_path)
    served = await asyncio.to_thread(own_certificate, tmp_path)
    try:
        opening = asyncio.create_task(listeners.open_remote(served))
        await asyncio.wait_for(started.wait(), 5)

        opening.cancel()
        await listeners.close_remote()
        with contextlib.suppress(asyncio.CancelledError):
            await opening
        assert listeners._remote is None and listeners.remote is None
        with pytest.raises(OSError):
            _, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.close()
    finally:
        release.set()
        await listeners.close()


async def test_an_invitation_names_the_routes_the_signed_document_lists_with_their_sources(
    tmp_path, owned_addresses, socket_root, monkeypatch
):
    """R02: with no entry set, remote access's own entry and its routes from outside are in the
    invitation as in the document; with a LAN entry set, the routes from outside follow it."""
    from alphaavatar.host.service.management.components.pairing import invitation

    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    monkeypatch.setattr(invitation, "lan_address", lambda family=None: "192.0.2.10")
    paths = ApplicationPaths.from_root(tmp_path / "home")
    service = doubled(paths, FakeMapper(found))
    async with running(service, owned_addresses) as local:
        _, code = await call(local, "POST", "/api/pairing/codes", {})
        assert code["invitation"] is None and code["routes"] == []  # Nothing listens yet

        change = {**OUTSIDE_ONLY, "base_revision": 0, "request_id": request_id(1)}
        await call(local, "PUT", "/api/remote/setting", change)
        await until(lambda: service.remote_routes.status(OWNER).state == RemoteState.CANDIDATE)
        port = service.listeners.remote[0]
        _, code = await call(local, "POST", "/api/pairing/codes", {"replaces": code["generation"]})
        _, identity = await call(local, "GET", "/api/host/identity")
        document = json.loads(identity["document"])["routes"]
        lan, outside = f"https://192.0.2.10:{port}", f"https://{OUTSIDE}:{port}"
        assert code["routes"] == [
            {"address": lan, "source": "automatic"},
            {"address": outside, "source": "automatic"},
        ]
        assert {route["address"] for route in code["routes"]} == set(document)
        assert code["invitation_url"] == lan and code["tls_spki"] == service.tls_spki

    configured = HostService(
        ApplicationPaths.from_root(tmp_path / "lan"),
        ManagementConfig(local_port=0, bind="0.0.0.0", port=0),
        environ={},
    )
    configured.remote_routes = RemoteRoutes(
        configured.listeners,
        configured.config,
        configured.own_tls,
        configured._configured,
        mapper=FakeMapper(found),
    )
    configured.remote = RemoteAccess(
        configured.paths.host.settings_dir, configured.remote_routes.apply
    )
    async with running(configured, owned_addresses) as local:
        change = {**OUTSIDE_ONLY, "base_revision": 0, "request_id": request_id(1)}
        await call(local, "PUT", "/api/remote/setting", change)
        await until(lambda: configured.remote_routes.status(OWNER).state == RemoteState.CANDIDATE)
        port = int(configured.listen.rsplit(":", 1)[1])
        _, code = await call(local, "POST", "/api/pairing/codes", {})
        assert code["routes"] == [
            {"address": f"https://192.0.2.10:{port}", "source": "configured"},
            {"address": f"https://{OUTSIDE}:{port}", "source": "automatic"},
        ]
        _, status = await call(local, "GET", "/api/remote/status")
        assert [(e["source"], e["switched"]) for e in status["entries"]] == [
            ("configured", False),
            ("automatic", True),
        ]


async def test_a_change_being_written_is_read_back_once_written_and_not_applied_stays_so(
    tmp_path, monkeypatch
):
    """R03: reading a change back while it is being written waits for it (applied, never "not
    applied" first), and answers the setting as it is after it."""
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    writing, release = threading.Event(), threading.Event()
    write = remote._write

    def slow(*stored) -> None:
        writing.set()
        release.wait(5)
        write(*stored)

    monkeypatch.setattr(remote, "_write", slow)
    change = asyncio.create_task(
        remote.change(OWNER, access=Access(outside=True), base_revision=0, request_id=request_id(1))
    )
    await asyncio.to_thread(writing.wait, 5)
    reading = asyncio.create_task(remote.request(OWNER, request_id(1), 0))
    await asyncio.sleep(0.05)
    assert not reading.done()  # Waits for the write under way
    release.set()
    await change
    setting, found = await reading
    assert found.state == RequestState.APPLIED
    assert (setting.access.outside, setting.revision) == (True, 1)
    await remote.aclose()


async def test_not_applied_stays_final_past_any_number_of_read_backs_and_restarts(tmp_path):
    """F3: a request said not applied while it could still be written is sealed by a change of
    no effect over its base; seventy read-backs later and after a restart it still never
    writes, and its read-back still says so. Reading back needs what changing does: the Host's
    own user alone, a device refused whatever it holds."""
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    late = request_id(0)
    setting, found = await remote.request(OWNER, late, 0)
    assert found.state == RequestState.NOT_APPLIED
    assert (setting.access.outside, setting.revision, setting.request_id) == (False, 1, None)

    pairing = Principal(PrincipalKind.DEVICE, "device-pair", (Scope.PAIR,))
    managing = Principal(PrincipalKind.DEVICE, "device-manage", (Scope.MANAGE,))
    for device in (managing, pairing):
        with pytest.raises(ManagementError) as caught:
            await remote.request(device, request_id(500), 1)
        assert caught.value.code == "forbidden"
    for n in range(1, 71):
        await remote.request(OWNER, request_id(n), remote.setting(OWNER).revision)
    await remote.aclose()

    again = RemoteAccess(tmp_path, Applied())
    await again.load()
    with pytest.raises(ManagementError) as caught:
        await again.change(pairing, access=Access(outside=True), base_revision=0, request_id=late)
    assert caught.value.code == "forbidden"
    with pytest.raises(ManagementError) as caught:
        await again.change(OWNER, access=Access(outside=True), base_revision=0, request_id=late)
    assert caught.value.code == "revision_conflict"
    assert again.setting(OWNER).access.outside is False
    assert (await read_back(again, late, 0)).state in (
        RequestState.NOT_APPLIED,
        RequestState.UNKNOWN,
    )
    await again.aclose()
    assert all(enabled is False for enabled, _ in applied.calls)


async def test_a_store_of_the_version_before_is_read_as_outside_alone_and_kept_by_request(tmp_path):
    """A setting written before devices on the network and the relay (version 3, its one switch
    ``enabled``) was unreadable after the upgrade: remote access off and unknown, every change
    refused. It is read as from outside alone, its requests read back by their IDs, and written
    in this version with the next change."""
    path = tmp_path / "remote.json"
    before = {
        "version": 3,
        "changes": [
            {
                "request_id": request_id(1),
                "revision": 1,
                "enabled": True,
                "at": 1.0,
                "sealed": False,
            }
        ],
    }
    path.write_text(json.dumps(before))
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    setting = remote.setting(OWNER)
    assert (setting.access, setting.revision) == (Access(outside=True), 1)
    found = await read_back(remote, request_id(1), 0)
    assert (found.state, found.revision, found.access) == (
        RequestState.APPLIED,
        1,
        Access(outside=True),
    )
    assert json.loads(path.read_text()) == before  # Only read: kept as it was

    await remote.change(
        OWNER, access=Access(nearby=True, outside=True), base_revision=1, request_id=request_id(2)
    )
    await remote.aclose()
    stored = json.loads(path.read_text())
    assert stored["version"] == 4
    assert [(change["request_id"], change["outside"]) for change in stored["changes"]] == [
        (request_id(1), True),
        (request_id(2), True),
    ]
    assert applied.calls == [(True, 1), (True, 2)]


@pytest.mark.parametrize(
    "stored",
    [
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "r" * 22,
                    "revision": 1,
                    "nearby": False,
                    "outside": "false",
                    "relay": False,
                    "at": 1.0,
                    "sealed": False,
                }
            ],
        },
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "r" * 22,
                    "revision": True,
                    "nearby": False,
                    "outside": True,
                    "relay": False,
                    "at": 1.0,
                    "sealed": False,
                }
            ],
        },
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "r" * 22,
                    "revision": 1,
                    "nearby": False,
                    "outside": True,
                    "relay": False,
                    "at": 1765800000000,
                    "sealed": False,
                }
            ],
        },
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "r" * 22,
                    "revision": 1,
                    "nearby": False,
                    "outside": True,
                    "relay": False,
                    "at": 10**400,
                    "sealed": False,
                }
            ],
        },
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "r" * 22,
                    "revision": 1,
                    "nearby": False,
                    "outside": True,
                    "relay": False,
                    "at": -1,
                    "sealed": False,
                }
            ],
        },
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "short",
                    "revision": 1,
                    "nearby": False,
                    "outside": True,
                    "relay": False,
                    "at": 1.0,
                    "sealed": False,
                }
            ],
        },
        {
            "version": 4,
            "changes": [
                {
                    "request_id": "r" * 22,
                    "revision": 1,
                    "nearby": False,
                    "outside": True,
                    "relay": False,
                    "at": 1.0,
                    "sealed": False,
                    "more": 1,
                }
            ],
        },
        {"version": "4", "changes": []},
        {"version": 3, "changes": [], "sealed": []},
    ],
)
async def test_a_store_whose_fields_are_not_of_their_types_is_unknown_never_enabled(
    tmp_path, stored
):
    """R04: valid JSON with a field of another type (the text "false", a boolean revision), or
    of another version, is no setting: remote access kept closed and unknown, the file kept."""
    path = tmp_path / "remote.json"
    path.write_text(json.dumps(stored))
    applied = Applied()
    remote = RemoteAccess(tmp_path, applied)
    await remote.load()
    with pytest.raises(ManagementError) as caught:
        remote.setting(OWNER)
    assert caught.value.code == "unreadable"
    await remote.aclose()
    assert applied.calls == [(None, 0)]
    assert json.loads(path.read_text()) == stored


async def test_a_configured_public_address_is_a_route_from_outside_with_or_without_a_gateway(
    tmp_path, owned_addresses, socket_root, monkeypatch
):
    """A server at a public IP or EIP (``management.url``): with an entry set, a candidate route
    from outside even when no gateway maps anything, and open whatever remote access is; with
    none set, published with remote access's own entry and closed with it."""
    from alphaavatar.host.service.management.components.pairing import invitation

    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "172.30.18.129")
    monkeypatch.setattr(invitation, "lan_address", lambda family=None: "172.30.18.129")
    eip = "https://47.100.1.2:8092"
    nothing_mapped = Outcome((), (), (), Reason.GATEWAY_UNSUPPORTED)

    service = HostService(
        ApplicationPaths.from_root(tmp_path / "set"),
        ManagementConfig(local_port=0, bind="0.0.0.0", port=0, url=eip),
        environ={},
    )
    service.remote_routes = RemoteRoutes(
        service.listeners,
        service.config,
        service.own_tls,
        service._configured,
        mapper=FakeMapper(nothing_mapped),
    )
    service.remote = RemoteAccess(service.paths.host.settings_dir, service.remote_routes.apply)
    async with running(service, owned_addresses) as local:
        _, status = await call(local, "GET", "/api/remote/status")
        assert status["state"] == "off"
        lan = f"https://172.30.18.129:{int(service.listen.rsplit(':', 1)[1])}"
        assert status["entries"] == [  # Kept open by the settings, whatever remote access is
            {"address": eip, "source": "configured", "reach": "public", "switched": False},
            {"address": lan, "source": "configured", "reach": "private", "switched": False},
        ]
        change = {**OUTSIDE_ONLY, "base_revision": 0, "request_id": request_id(1)}
        await call(local, "PUT", "/api/remote/setting", change)
        await until(lambda: service.remote_routes.status(OWNER).state != RemoteState.CHECKING)
        _, status = await call(local, "GET", "/api/remote/status")
        assert (status["state"], status["reason"], status["routes"]) == (
            "candidate",
            "gateway_unsupported",
            [eip],
        )
        _, code = await call(local, "POST", "/api/pairing/codes", {})
        assert code["routes"][0] == {"address": eip, "source": "configured"}

    own = HostService(
        ApplicationPaths.from_root(tmp_path / "own"),
        ManagementConfig(local_port=0, port=0, url=eip),
        environ={},
    )
    own.remote_routes = RemoteRoutes(
        own.listeners, own.config, own.own_tls, own._configured, mapper=FakeMapper(nothing_mapped)
    )
    own.remote = RemoteAccess(own.paths.host.settings_dir, own.remote_routes.apply)
    async with running(own, owned_addresses) as local:
        _, identity = await call(local, "GET", "/api/host/identity")
        assert eip not in json.loads(identity["document"])["routes"]  # Nothing listens for it
        change = {**OUTSIDE_ONLY, "base_revision": 0, "request_id": request_id(1)}
        await call(local, "PUT", "/api/remote/setting", change)
        await until(lambda: own.remote_routes.status(OWNER).state == RemoteState.CANDIDATE)
        owned_addresses.add(("127.0.0.1", own.listeners.remote[0]))
        _, identity = await call(local, "GET", "/api/host/identity")
        assert eip in json.loads(identity["document"])["routes"]  # The document's set of routes
        _, status = await call(local, "GET", "/api/remote/status")
        assert status["entries"][0] == {
            "address": eip,
            "source": "configured",
            "reach": "public",
            "switched": True,
        }

        change = {**NONE_ALLOWED, "base_revision": 1, "request_id": request_id(2)}
        await call(local, "PUT", "/api/remote/setting", change)
        await until(lambda: own.remote_routes.status(OWNER).state == RemoteState.OFF)
        _, identity = await call(local, "GET", "/api/host/identity")
        assert eip not in json.loads(identity["document"])["routes"]


async def test_a_read_back_through_the_api_answers_the_setting_after_its_answer(
    tmp_path, owned_addresses, socket_root
):
    """F4: a change being written, its read-back sent meanwhile through the API: the answer
    waits for the write and names the setting as it is after it, never the one before."""
    paths = ApplicationPaths.from_root(tmp_path / "home")
    service = doubled(paths, FakeMapper(Outcome((), (), (), Reason.GATEWAY_UNSUPPORTED)))
    writing, release = threading.Event(), threading.Event()
    write = service.remote._write

    def slow(*stored) -> None:
        writing.set()
        release.wait(5)
        write(*stored)

    service.remote._write = slow
    async with running(service, owned_addresses) as local:
        body = {**OUTSIDE_ONLY, "base_revision": 0, "request_id": request_id(1)}
        sending = asyncio.create_task(call(local, "PUT", "/api/remote/setting", body))
        await asyncio.to_thread(writing.wait, 5)
        path = f"/api/remote/setting?request_id={request_id(1)}&base_revision=0"
        reading = asyncio.create_task(call(local, "GET", path))
        await asyncio.sleep(0.05)
        assert not reading.done()
        release.set()
        status, answer = await reading
        await sending

    assert status == 200
    assert answer["request"] == {
        "request_id": request_id(1),
        "state": "applied",
        "revision": 1,
        "access": OUTSIDE_ONLY,
    }
    assert (answer["setting"]["outside"], answer["setting"]["revision"]) == (True, 1)


"""Review of 544df8a2"""


async def test_turned_off_while_a_removal_waits_it_stays_owed_and_goes_later(
    owned_addresses, monkeypatch
):
    """H4: a reading finds the mapping's outside address private (another NAT beyond: it reaches
    nothing) and asks the gateway to remove it; remote access is turned off while that removal
    waits for an answer, the reading canceled with it. The mapping stays owed: the close asks
    again (unanswered still: kept), and a later one, the gateway answering again, removes it
    by its nonce."""
    monkeypatch.setattr(datagram, "FIRST_WAIT", 0.1)
    gateway = PortGateway(owned_addresses, natpmp=False, external=OUTSIDE)
    running = await port_gateway(owned_addresses, gateway)
    nowhere = ("127.0.0.1", await closed_port(owned_addresses))
    here = Local("127.0.0.1", "127.0.0.1", None, None, "02:00:00:00:00:0a")

    async def read() -> Local:
        return here

    ports = Ports(pcp=running.port, natpmp=running.port, ssdp=nowhere, ssdp_wait=0.01)
    mapper = Mapper(ports=ports, local=read, lifetime=2)  # Read again a second later
    keeper = RemoteRoutes(
        FakeListeners(), ManagementConfig(local_port=0), certificate, nothing, mapper=mapper
    )
    try:
        await keeper.apply(Wanted(outside=True), 1)
        await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
        nonce = gateway.nonces[40000]

        gateway.external = "10.0.0.1"  # The next renewal's answer: an address behind a NAT
        gateway.deaf = lambda asked: asked.lifetime == 0  # Removals heard, never answered
        await until(lambda: any(asked.lifetime == 0 for asked in gateway.asked))
        await keeper.apply(Wanted(), 2)  # While that removal waits
        assert gateway.nonces == {40000: nonce}  # Still mapped, and still owed
        assert [lease.handle for lease in mapper.held] == [nonce.hex()]

        gateway.deaf = None
        await keeper.aclose()
        assert gateway.nonces == {} and mapper.held == ()
        assert gateway.asked[-1].lifetime == 0 and gateway.asked[-1].nonce == nonce
    finally:
        await keeper.aclose()
        await running.close()


"""Review of 0276128b"""


async def test_a_lease_left_on_another_network_never_times_this_one_s_readings(
    owned_addresses, monkeypatch
):
    """J2: network A grants a lease of 2 seconds; this machine moves to B, which grants one of
    two hours. A's lease, owed now (removed once back on A), is past its renewal time: the next
    reading on B is timed by B's lease (at most ``RECHECK``), never by A's, which would read
    again each second while B is well."""
    monkeypatch.setattr(remote_routes, "RECHECK", 30.0)
    waits: list[float] = []
    timed = RemoteRoutes._wait

    def wait(keeper: RemoteRoutes, outcome: Outcome, failures: int) -> float:
        waits.append(timed(keeper, outcome, failures))
        return waits[-1]

    monkeypatch.setattr(RemoteRoutes, "_wait", wait)
    a = PortGateway(owned_addresses, natpmp=False, external=OUTSIDE, lifetime=2)
    b = PortGateway(owned_addresses, natpmp=False, external="9.9.9.9")
    networks = Networks({"a": a, "b": b}, on="a")
    running = await port_gateway(owned_addresses, networks)
    nowhere = ("127.0.0.1", await closed_port(owned_addresses))
    here = [Local("127.0.0.1", "127.0.0.1", None, None, "02:00:00:00:00:0a")]

    async def read() -> Local:
        return here[-1]

    ports = Ports(pcp=running.port, natpmp=running.port, ssdp=nowhere, ssdp_wait=0.01)
    keeper = RemoteRoutes(
        FakeListeners(),
        ManagementConfig(local_port=0),
        certificate,
        nothing,
        mapper=Mapper(ports=ports, local=read),
    )
    try:
        await keeper.apply(Wanted(outside=True), 1)
        await until(lambda: len(waits) == 1)
        assert waits[0] == 1.0  # A's lease: renewed halfway, a second on

        networks.on = "b"
        here.append(Local("127.0.0.1", "127.0.0.1", None, None, "02:00:00:00:00:0b"))
        await until(lambda: len(waits) == 2)
        assert keeper.status(OWNER).routes == ("https://9.9.9.9:40000",)
        assert waits[1] == 30.0 and [m.external_port for m in keeper.status(OWNER).leases] == [
            40000
        ]
        assert 40000 in a.nonces  # A's, owed: never asked about on B
    finally:
        await keeper.aclose()
        await running.close()


"""Nearby: on the Host's own network (KD-63)"""

HOST_ID = "a" * 32


class Responder:
    """A stand-in for the system's responder: a process that stays up (or, ``exits``, stops at
    once), recording what it was asked to announce."""

    def __init__(self, *, exits: bool = False, none: bool = False) -> None:
        self.asked: list[tuple[str, int, list[str]]] = []
        self.exits, self.none = exits, none

    def __call__(self, name: str, port: int, record: list[str]) -> list[str] | None:
        self.asked.append((name, port, record))
        if self.none:
            return None
        code = "raise SystemExit(3)" if self.exits else "import time; time.sleep(60)"
        return [sys.executable, "-c", code]


async def test_the_host_is_announced_by_a_process_of_its_own_until_withdrawn():
    responder = Responder()
    announcer = Announcer(lambda: HOST_ID, name=lambda: "studio", command=responder)
    await announcer.announce(8092)
    await until(lambda: announcer.status.state == NearbyState.ANNOUNCED)
    assert responder.asked == [("studio", 8092, [f"id={HOST_ID}"])]
    assert announcer.status.name == "studio"
    process = announcer._process
    assert process is not None and process.returncode is None

    await announcer.announce(8092)  # Already so: nothing changes
    assert len(responder.asked) == 1

    await announcer.withdraw()
    assert process.returncode is not None and announcer.status.state == NearbyState.OFF


async def test_no_responder_is_said_and_one_that_stops_is_started_again_later(monkeypatch):
    absent = Announcer(lambda: HOST_ID, name=lambda: "studio", command=Responder(none=True))
    await absent.announce(8092)
    await until(lambda: absent.status.reason == NearbyReason.NO_RESPONDER)
    assert absent.status.state == NearbyState.UNANNOUNCED
    await absent.withdraw()

    monkeypatch.setattr(nearby, "RETRY", (0.05,))
    stopping = Responder(exits=True)
    failing = Announcer(lambda: HOST_ID, name=lambda: "studio", command=stopping)
    await failing.announce(8092)
    await until(lambda: len(stopping.asked) >= 2)  # Started again after it stopped
    assert failing.status.reason == NearbyReason.RESPONDER_FAILED
    await failing.withdraw()
    asked = len(stopping.asked)
    await asyncio.sleep(0.2)
    assert len(stopping.asked) == asked  # Withdrawn: never started again


async def test_a_withdrawal_its_caller_cancels_still_ends_the_responder():
    announcer = Announcer(lambda: HOST_ID, name=lambda: "studio", command=Responder())
    await announcer.announce(8092)
    await until(lambda: announcer.status.state == NearbyState.ANNOUNCED)
    process = announcer._process

    withdrawing = asyncio.create_task(announcer.withdraw())
    await asyncio.sleep(0)
    withdrawing.cancel()
    try:
        await withdrawing
    except asyncio.CancelledError:
        pass
    assert process is not None and process.returncode is not None


async def test_nearby_alone_opens_and_announces_the_entry_and_asks_no_gateway(monkeypatch):
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    listeners, mapper, responder = FakeListeners(), FakeMapper(found()), Responder()
    announcer = Announcer(lambda: HOST_ID, name=lambda: "studio", command=responder)
    keeper = RemoteRoutes(
        listeners,
        ManagementConfig(local_port=0),
        certificate,
        nothing,
        mapper=mapper,
        announcer=announcer,
    )
    try:
        await keeper.apply(Wanted(nearby=True), 1)
        await until(lambda: keeper.status(OWNER).nearby.state == NearbyState.ANNOUNCED)
        status = keeper.status(OWNER)
        assert status.state == RemoteState.OFF and mapper.read == []  # No gateway asked
        assert responder.asked[0][1] == 40000
        entries = keeper.entries()
        assert [(entry.address, entry.source) for entry in entries] == [
            ("https://192.0.2.10:40000", RouteSource.AUTOMATIC)
        ]

        # Outside too, then outside off again: the entry and its announcement kept throughout.
        await keeper.apply(Wanted(nearby=True, outside=True), 2)
        await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
        closed = mapper.closed
        await keeper.apply(Wanted(nearby=True), 3)
        assert keeper.status(OWNER).state == RemoteState.OFF and mapper.closed == closed + 1
        assert listeners.events == ["open"] and len(responder.asked) == 1
        assert keeper.status(OWNER).nearby.state == NearbyState.ANNOUNCED

        await keeper.apply(Wanted(), 4)
        assert listeners.events == ["open", "close"] and keeper.entries() == []
        assert keeper.status(OWNER).nearby.state == NearbyState.OFF
    finally:
        await keeper.aclose()


async def test_nearby_with_no_entry_to_open_is_unavailable():
    keeper = RemoteRoutes(
        FakeListeners(opened=None),
        ManagementConfig(local_port=0),
        certificate,
        nothing,
        mapper=FakeMapper(found()),
        announcer=Announcer(lambda: HOST_ID, command=Responder()),
    )
    await keeper.apply(Wanted(nearby=True), 1)
    status = keeper.status(OWNER)
    assert status.nearby.state == NearbyState.UNAVAILABLE and status.state == RemoteState.OFF
    await keeper.aclose()


class FakeRelay:
    """A stand-in for the relay link: linked at once, recording where its streams go and each
    refresh of the Host's document."""

    ROUTE = f"https://relay.example.org/v1/hosts/{HOST_ID}"

    def __init__(self) -> None:
        self.targets: list[tuple[str, int]] = []
        self.refreshed = 0
        self.linked = False

    @property
    def route(self) -> str | None:
        return self.ROUTE if self.linked else None

    @property
    def status(self) -> RelayStatus:
        state = RelayState.LINKED if self.linked else RelayState.OFF
        return RelayStatus(state, "https://relay.example.org", self.route)

    async def open(self, target: tuple[str, int]) -> None:
        self.targets.append(target)
        self.linked = True

    async def close(self) -> None:
        self.linked = False

    def refresh(self) -> None:
        self.refreshed += 1


async def test_the_relay_alone_listens_on_loopback_and_publishes_no_direct_route(monkeypatch):
    # KD-63 K1: relay alone, the entry of its own listened on every address and its LAN address
    # and management.url were published, as if devices on the network were allowed.
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    listeners, relay = FakeListeners(), FakeRelay()
    config = ManagementConfig(local_port=0, url="https://203.0.113.10:8092")
    keeper = RemoteRoutes(listeners, config, certificate, nothing, relay=lambda: relay)
    lan, url = "https://192.0.2.10:40000", "https://203.0.113.10:8092"
    try:
        await keeper.apply(Wanted(relay=True), 1)
        assert listeners.events == ["open loopback"] and relay.targets == [("127.0.0.1", 40000)]
        assert [entry.address for entry in keeper.entries()] == [FakeRelay.ROUTE]
        status = keeper.status(OWNER)
        assert status.relay.state == RelayState.LINKED and status.nearby.state == NearbyState.OFF

        # Devices on the network allowed too: the entry opened again on every address, its
        # direct routes published; then the relay alone again: loopback, the relay's route only.
        await keeper.apply(Wanted(nearby=True, relay=True), 2)
        assert listeners.events == ["open loopback", "close", "open"]
        assert [entry.address for entry in keeper.entries()] == [url, lan, FakeRelay.ROUTE]
        assert relay.targets[-1] == ("127.0.0.1", 40000)

        await keeper.apply(Wanted(relay=True), 3)
        assert listeners.events[-2:] == ["close", "open loopback"]
        assert [entry.address for entry in keeper.entries()] == [FakeRelay.ROUTE]
        assert relay.refreshed == 3  # The relay's copy of the document after each change
    finally:
        await keeper.aclose()


async def test_the_relay_alone_with_no_relay_service_set_opens_nothing(monkeypatch):
    # KD-63 K1: with no relay service set, relay alone still opened the entry on every address
    # and published the LAN address: a relay that cannot be used opened direct ways instead.
    monkeypatch.setattr(remote_routes, "lan_address", lambda family=None: "192.0.2.10")
    listeners = FakeListeners()
    keeper = RemoteRoutes(
        listeners, ManagementConfig(local_port=0), certificate, nothing, relay=lambda: None
    )
    try:
        await keeper.apply(Wanted(relay=True), 1)
        assert "open" not in listeners.events and keeper.entries() == []  # Never opened
        status = keeper.status(OWNER)
        assert status.relay.state == RelayState.UNCONFIGURED and status.state == RemoteState.OFF
    finally:
        await keeper.aclose()


async def test_the_entry_of_its_own_listens_on_loopback_alone_for_the_relay(
    tmp_path, owned_addresses, socket_root
):
    import socket

    from aiohttp import web

    from alphaavatar.host.service.management.components.entries.listeners import Listeners
    from alphaavatar.host.service.management.security.tls import own_certificate

    with socket.socket() as probe:  # A free port, known before anything listens on it
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    owned_addresses.add(("127.0.0.1", port))
    listeners = Listeners(ManagementConfig(local_port=0, port=port), bound=False)
    await listeners.start(lambda channel: web.Application(), None)
    owned_addresses.add(listeners.socket_path)
    served = await asyncio.to_thread(own_certificate, tmp_path)
    try:
        assert await listeners.open_remote(served, wide=False) == (port, False)
        assert listeners._remote is not None
        assert [address[0] for address in listeners._remote.addresses] == ["127.0.0.1"]

        await listeners.open_remote(served, wide=True)  # Every address now: opened again
        assert "0.0.0.0" in [address[0] for address in listeners._remote.addresses]
    finally:
        await listeners.close()


class HeldRelay(FakeRelay):
    """A relay link whose closing waits until released (or fails, as told): it stays linked
    until its close is done, as the real link does."""

    def __init__(self) -> None:
        super().__init__()
        self.release = asyncio.Event()
        self.fail: Exception | None = None

    async def close(self) -> None:
        await self.release.wait()
        if self.fail is not None:
            raise self.fail
        self.linked = False


async def test_a_setting_saved_is_said_applied_only_once_its_relay_closed_a_reading_meanwhile_keeping_the_revision_before(
    monkeypatch,
):
    # Review of 9ce9d6b1, P2: the relay turned off, outside kept: a network reading while the
    # relay was still closing said the new revision with the relay off (the setting's word),
    # though it was still linked. Readings come often here, so that one lands during the close.
    monkeypatch.setattr(RemoteRoutes, "_wait", lambda self, outcome, failures: 0.02)
    mapper = FakeMapper(found())
    relay = HeldRelay()
    keeper = RemoteRoutes(
        FakeListeners(),
        ManagementConfig(local_port=0),
        certificate,
        nothing,
        mapper=mapper,
        relay=lambda: relay,
    )
    try:
        relay.release.set()
        await keeper.apply(Wanted(outside=True, relay=True), 1)
        await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)
        assert (
            keeper.status(OWNER).revision == 1
            and keeper.status(OWNER).relay.state == RelayState.LINKED
        )

        # Turned off; its close held: readings meanwhile keep revision 1, the relay as it runs.
        relay.release.clear()
        applying = asyncio.create_task(keeper.apply(Wanted(outside=True), 2))
        reads = len(mapper.read)
        await until(lambda: len(mapper.read) > reads)  # A network reading during the close
        status = keeper.status(OWNER)
        assert status.revision == 1 and status.relay.state == RelayState.LINKED

        # Its close done: the revision applied, the relay off as it runs.
        relay.release.set()
        await applying
        status = keeper.status(OWNER)
        assert status.revision == 2 and status.relay.state == RelayState.OFF
    finally:
        relay.release.set()
        await keeper.aclose()


async def test_a_setting_whose_application_fails_partway_keeps_the_revision_before_and_a_later_one_applies():
    mapper = FakeMapper(found())
    relay = HeldRelay()
    keeper = RemoteRoutes(
        FakeListeners(),
        ManagementConfig(local_port=0),
        certificate,
        nothing,
        mapper=mapper,
        relay=lambda: relay,
    )
    try:
        relay.release.set()
        await keeper.apply(Wanted(outside=True, relay=True), 1)
        await until(lambda: keeper.status(OWNER).state == RemoteState.CANDIDATE)

        relay.fail = RuntimeError("the relay did not close")
        with pytest.raises(RuntimeError):
            await keeper.apply(Wanted(outside=True), 2)
        status = keeper.status(OWNER)
        assert (
            status.revision == 1 and status.relay.state == RelayState.LINKED
        )  # Never said applied

        relay.fail = None
        await keeper.apply(Wanted(outside=True), 3)  # Applied again: closed now
        status = keeper.status(OWNER)
        assert status.revision == 3 and status.relay.state == RelayState.OFF
    finally:
        relay.release.set()
        await keeper.aclose()
