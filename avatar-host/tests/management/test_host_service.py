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
import json
import os
import sys
import threading
import time
from collections.abc import AsyncIterator
from pathlib import Path

import aiohttp
import pytest
from management_doubles import StandIn, configured
from opened_files import opened, recorded

# Imported first, as creating a bundle imports them: their import sets variables (Qt's, the
# library path) the environment guard would otherwise see a test change.
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs.files.reading import ConfigReferenceError
from alphaavatar.host.service.management.api.contract import (
    PROTOCOL_HEADER,
    VERSION_HEADER,
    protocol,
)
from alphaavatar.host.service.management.client import ENDED, RUN_FILE, running_host
from alphaavatar.host.service.management.components.avatar import AvatarLoadError
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.service import HostRunning, HostService
from alphaavatar.host.version import __version__
from alphaavatar.host.workspace.schemas import ApplicationPaths

CREDENTIAL = "synthetic-device-credential-0123456789abcdefghijk"
REQUEST = "Zm9yLXRoZS10ZXN0LTAwMQ"
TEXT_KEY, FORM_KEY = (
    "dGV4dC1yZXF1ZXN0LUlELT",
    "Zm9ybS1yZXF1ZXN0LUlELT",
)  # Request IDs: 22 base64url characters


def bearer(credential: str = CREDENTIAL) -> dict[str, str]:
    return {"Authorization": f"Bearer {credential}"}


def submitted(code: str, credential: str = CREDENTIAL, **more) -> dict:
    from alphaavatar.host.service.management.components.devices import digest

    return {"code": code, "device_name": "Phone", "credential_sha256": digest(credential), **more}


def verified(service: HostService, text: str, signature: str) -> dict:
    """A signed text the Host's identity signed, as a client reads it."""
    import json

    from alphaavatar.host.service.management.security.identity import verify

    assert verify(service.documents.identity.spki, signature, text.encode("utf-8"))
    return json.loads(text)


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def host(paths, *, bound=False, load=None, origins=(), runtimes=None) -> HostService:
    pending = list(runtimes) if runtimes is not None else None
    return HostService(
        paths,
        ManagementConfig(local_port=0, bind="127.0.0.1", port=0, origins=list(origins)),
        # A file read asks the modules in a child started from this environment: no bytecode.
        environ={"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"},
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
    if service.local is not None:
        owned.add(("127.0.0.1", int(service.local.rsplit(":", 1)[1])))
    try:
        yield running
    finally:
        service.request_stop()
        await running


class Channels:
    """The Host's local socket, its local entry and its network entry, as clients reach them."""

    def __init__(self, service: HostService) -> None:
        self.service = service
        self.local = aiohttp.ClientSession(
            connector=aiohttp.UnixConnector(path=service.socket_path)
        )
        self.network = aiohttp.ClientSession()

    async def call(self, channel: str, method: str, path: str, *, body=None, headers=None):
        """One request, carrying this Host's version and protocol unless ``headers`` says
        otherwise (a header given as None is left out); a change with no body sends {}, as
        every client does. On the local entry (``loopback``), as its own page sends it."""
        if channel == "local":
            session, base = self.local, "http://localhost"
        else:
            session = self.network
            base = self.service.local if channel == "loopback" else self.service.listen
        sent = {VERSION_HEADER: __version__, PROTOCOL_HEADER: protocol()}
        if channel == "loopback" and method != "GET":
            sent["Origin"] = self.service.local
        sent = {
            name: value for name, value in {**sent, **(headers or {})}.items() if value is not None
        }
        if body is None and method != "GET":
            body = {}
        async with session.request(method, base + path, json=body, headers=sent) as response:
            return response.status, await response.json()

    async def approve(self, request_id: str, channel: str = "local", headers=None):
        """Approve a request as its approver saw it: its comparison code, credential hash and
        scopes, read first."""
        _, pairing = await self.call("local", "GET", "/api/pairing")
        shown = next(r for r in pairing["requests"] if r["id"] == request_id)
        named = {key: shown[key] for key in ("comparison_code", "credential_sha256", "scopes")}
        path = f"/api/pairing/requests/{request_id}/approve"
        return await self.call(channel, "POST", path, body=named, headers=headers)

    async def settle(self, operation: dict) -> dict:
        while operation["state"] not in ENDED:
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
    status, signed = await channels.call("network", "GET", "/api/host/identity")
    document = verified(channels.service, signed["document"], signed["signature"])
    assert status == 200 and document["version"] == __version__ and "home" not in document
    assert document["host_id"] == channels.service.host_id
    # Its network entry only: the local entry is no route another client may use.
    assert document["routes"] == [channels.service.listen] and document["tls_spki"] == []
    assert (await channels.call("network", "GET", "/api/configs"))[0] == 401
    status, listed = await channels.call("local", "GET", "/api/configs")
    assert status == 200 and listed["bundles"] == [] and listed["default_bundle"] is None
    status, found = await channels.call("local", "GET", "/api/host/status")
    assert found["avatar"]["state"] == "stopped" and found["home"] == str(paths.root)
    assert running_host(paths)["socket"] == channels.service.socket_path


async def test_setup_reads_what_parts_offer_and_a_bundle_as_a_form_for_its_managers_alone(
    paths, owned_addresses, socket_root
):
    from alphaavatar.host.configs.template import create_bundle

    create_bundle(paths, "demo", avatar_id="demo")
    # Setup reads the bundle in a child started from this environment: no bytecode written.
    environ = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}
    config = ManagementConfig(local_port=0, bind="127.0.0.1", port=0)
    service = HostService(paths, config, environ=environ)
    async with serving(service, owned_addresses):
        channels = Channels(service)
        try:
            assert (await channels.call("network", "GET", "/api/setup/bundles/demo"))[0] == 401
            status, offered = await channels.call("local", "GET", "/api/setup/parts")
            assert status == 200 and offered["parts"]
            status, form = await channels.call("local", "GET", "/api/setup/bundles/demo")
            assert status == 200 and form["bundle"] == "demo"
            status, refused = await channels.call("local", "GET", "/api/setup/bundles/absent")
            assert status == 404 and refused["error"]["code"] == "not_found"
        finally:
            await channels.close()


async def test_a_pairing_code_comes_with_its_invitation_and_nothing_that_outlives_it(channels):
    from urllib.parse import parse_qs, urlsplit

    status, code = await channels.call("local", "POST", "/api/pairing/codes")
    assert status == 201 and code["invitation_url"] == channels.service.listen
    link = urlsplit(code["invitation"])
    fields = {key: values[0] for key, values in parse_qs(link.query).items()}
    assert (link.scheme, link.netloc) == ("alphaavatar", "pair")
    assert fields == {
        "v": "2",
        "ik": channels.service.documents.identity.identity_key,
        "code": code["code"],
        "g": code["generation"],  # Its generation: a request sent again once it ended is told so
        "expires": code["expires_at"],
        "r": channels.service.listen,
    }  # On loopback it serves no certificate: no pin. Never a credential.
    assert code["host_id"] == channels.service.host_id


async def test_an_invitation_asked_again_by_its_operation_is_answered_the_same(channels):
    """An answer lost: the same operation asked again is the same invitation, never a second
    one that would end the first (review of 69161a32, item 3)."""
    body = {"operation": "Y29kZS1vcGVyYXRpb24tMQ"}
    status, first = await channels.call("local", "POST", "/api/pairing/codes", body=body)
    status_again, again = await channels.call("local", "POST", "/api/pairing/codes", body=body)
    assert (status, status_again) == (201, 201)
    assert (again["code"], again["generation"], again["invitation"]) == (
        first["code"],
        first["generation"],
        first["invitation"],
    )
    assert channels.service.pairing.view(OWNER)["code"]["generation"] == first["generation"]
    status, refused = await channels.call(
        "local", "POST", "/api/pairing/codes", body={"operation": "short"}
    )
    assert status == 400 and refused["error"]["code"] == "invalid_request"

    # Recovered by asking, never by creating again: the same invitation as it is now; one this
    # Host does not know is said so, and makes nothing.
    status, found = await channels.call(
        "local", "GET", "/api/pairing/codes/operations/Y29kZS1vcGVyYXRpb24tMQ"
    )
    assert status == 200 and (found["state"], found["host_id"]) == ("done", first["host_id"])
    assert (found["issued"]["code"], found["issued"]["invitation"]) == (
        first["code"],
        first["invitation"],
    )
    status, unknown = await channels.call(
        "local", "GET", "/api/pairing/codes/operations/dW5rbm93bi1vcGVyYXRpb24"
    )
    assert status == 404 and unknown["error"]["code"] == "not_found"
    assert channels.service.pairing.view(OWNER)["code"]["generation"] == first["generation"]

    # Made only while the code it replaces is still the current one: a late one is refused.
    late = {"operation": "bGF0ZS1vcGVyYXRpb24tMQ", "replaces": None}
    status, refused = await channels.call("local", "POST", "/api/pairing/codes", body=late)
    assert status == 409 and refused["error"]["code"] == "pairing_code_changed"
    knowing = {"operation": "a25vd2luZy1vcGVyYXRpbw", "replaces": first["generation"]}
    status, replaced = await channels.call("local", "POST", "/api/pairing/codes", body=knowing)
    assert status == 201 and replaced["generation"] != first["generation"]


async def test_an_invitation_names_a_remote_https_address_and_refuses_plain_http_off_loopback(
    channels,
):
    from urllib.parse import parse_qs, urlsplit

    status, code = await channels.call(
        "local", "POST", "/api/pairing/codes", body={"url": "https://host.example:8443/"}
    )
    assert status == 201
    # The address asked for first, then the Host's own (on loopback: this machine's only).
    assert parse_qs(urlsplit(code["invitation"]).query)["r"] == [
        "https://host.example:8443",
        channels.service.listen,
    ]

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
    from alphaavatar.host.service.management.components.pairing import invitation

    monkeypatch.setattr(invitation, "lan_address", lambda family: "192.168.1.20")
    service = HostService(paths, ManagementConfig(local_port=0, bind="0.0.0.0", port=0), environ={})
    async with serving(service, owned_addresses):
        owned_addresses.add(("127.0.0.1", int(service.listen.rsplit(":", 1)[1])))
        code, made = await service.pairing.new_code(OWNER)
        invited = service.invite(code, made.generation, made.to_dict()["expires_at"], None)
        port = service.listen.rsplit(":", 1)[1]
        assert invited["invitation_url"] == f"https://192.168.1.20:{port}"
        assert f"spki={service.identity()['tls_spki']}" in invited["invitation"]

        monkeypatch.setattr(invitation, "lan_address", lambda family: None)
        assert (
            service.invite(code, made.generation, made.to_dict()["expires_at"], None)["invitation"]
            is None
        )


async def test_an_invitation_lists_every_route_of_the_host_the_one_asked_for_first(
    paths, owned_addresses, socket_root, monkeypatch
):
    import json
    from urllib.parse import parse_qs, urlsplit

    from alphaavatar.host.service.management.components.pairing import invitation

    monkeypatch.setattr(invitation, "lan_address", lambda family: "192.168.1.20")
    config = ManagementConfig(local_port=0, bind="0.0.0.0", port=0, url="https://host.example:8443")
    service = HostService(paths, config, environ={})
    async with serving(service, owned_addresses):
        owned_addresses.add(("127.0.0.1", int(service.listen.rsplit(":", 1)[1])))
        lan = f"https://192.168.1.20:{service.listen.rsplit(':', 1)[1]}"
        code, made = await service.pairing.new_code(OWNER)
        expires = made.to_dict()["expires_at"]

        def routes(asked):
            invited = service.invite(code, made.generation, expires, asked)
            return parse_qs(urlsplit(invited["invitation"]).query)["r"]

        # Its own routes, as its document lists them (sorted); one asked for first, never twice.
        assert json.loads(service.signed_document()[0])["routes"] == sorted(
            ["https://host.example:8443", lan]
        )
        assert routes(None) == ["https://host.example:8443", lan]
        assert routes("https://other.example") == [
            "https://other.example",
            "https://host.example:8443",
            lan,
        ]
        assert routes(lan) == [lan, "https://host.example:8443"]


async def test_on_every_ipv6_address_an_invitation_names_this_machine_by_ipv6_never_ipv4(
    paths, owned_addresses, socket_root, monkeypatch
):
    import socket

    from alphaavatar.host.service.management.components.pairing import invitation

    asked = []

    def lan(family):
        asked.append(family)
        return "2001:db8::5" if family == socket.AF_INET6 else "192.168.1.20"

    monkeypatch.setattr(invitation, "lan_address", lan)
    service = HostService(paths, ManagementConfig(local_port=0, bind="::", port=0), environ={})
    async with serving(service, owned_addresses):
        port = service.listen.rsplit(":", 1)[1]
        code, made = await service.pairing.new_code(OWNER)
        invited = service.invite(code, made.generation, made.to_dict()["expires_at"], None)
        assert invited["invitation_url"] == f"https://[2001:db8::5]:{port}"
        assert set(asked) == {socket.AF_INET6}

        # No IPv6 address a device reaches: no invitation, and why; never an IPv4 one.
        monkeypatch.setattr(invitation, "lan_address", lambda family: None)
        refused = service.invite(code, made.generation, made.to_dict()["expires_at"], None)
        assert refused["invitation"] is None and "IPv6" in refused["invitation_problem"]


async def test_a_paired_device_holds_its_scopes_and_loses_them_when_revoked(channels):
    status, code = await channels.call("local", "POST", "/api/pairing/codes")
    assert status == 201 and code["host_fingerprint"] == channels.service.fingerprint
    path = f"/api/pairing/requests/{REQUEST}"
    status, request = await channels.call("network", "PUT", path, body=submitted(code["code"]))
    assert status == 200 and request["state"] == "pending" and request["id"] == REQUEST
    assert (await channels.approve(REQUEST, "network"))[0] == 401
    assert (await channels.approve(REQUEST))[0] == 200

    # Nothing secret is handed over: the device holds its credential from the start.
    status, polled = await channels.call("network", "GET", path, headers=bearer())
    assert status == 200 and polled == {
        "id": REQUEST,
        "state": "approved",
        "comparison_code": request["comparison_code"],
        "device_id": polled["device_id"],
    }
    assert (await channels.call("network", "GET", "/api/configs", headers=bearer()))[0] == 200
    status, refused = await channels.call("network", "POST", "/api/pairing/codes", headers=bearer())
    assert status == 403 and refused["error"]["code"] == "forbidden"  # manage is not pair
    assert (await channels.call("network", "POST", "/api/host/stop", headers=bearer()))[0] == 403

    # It confirms it holds it: the request is completed, the device shown confirmed.
    status, confirmed = await channels.call(
        "network", "POST", "/api/devices/self/confirm", headers=bearer()
    )
    assert status == 200 and confirmed["device"]["confirmed_at"] is not None
    assert (await channels.call("network", "GET", path, headers=bearer()))[1][
        "state"
    ] == "completed"

    device = polled["device_id"]
    assert (await channels.call("local", "DELETE", f"/api/devices/{device}"))[0] == 200
    assert (await channels.call("network", "GET", "/api/configs", headers=bearer()))[0] == 401


async def test_a_request_is_withdrawn_by_its_device_until_approved_then_it_revokes_itself(channels):
    _, code = await channels.call("local", "POST", "/api/pairing/codes")
    path = f"/api/pairing/requests/{REQUEST}"
    await channels.call("network", "PUT", path, body=submitted(code["code"]))
    other = "synthetic-device-credential-of-another-device-0000"
    assert (await channels.call("network", "DELETE", path, headers=bearer(other)))[0] == 404
    status, withdrawn = await channels.call("network", "DELETE", path, headers=bearer())
    assert status == 200 and withdrawn["state"] == "withdrawn"
    assert (await channels.approve(REQUEST))[0] == 409

    # Approved first: withdrawal is refused, and the device revokes itself instead.
    _, code = await channels.call("local", "POST", "/api/pairing/codes")
    second = "Zm9yLXRoZS10ZXN0LTAwMg"
    await channels.call(
        "network", "PUT", f"/api/pairing/requests/{second}", body=submitted(code["code"], other)
    )
    await channels.approve(second)
    status, refused = await channels.call(
        "network", "DELETE", f"/api/pairing/requests/{second}", headers=bearer(other)
    )
    assert status == 409 and refused["error"]["code"] == "already_approved"
    assert (await channels.call("network", "DELETE", "/api/devices/self", headers=bearer(other)))[
        0
    ] == 200
    again = await channels.call("network", "DELETE", "/api/devices/self", headers=bearer(other))
    assert again[0] == 401  # Gone: a retry after an answer lost says so
    assert (await channels.call("local", "GET", "/api/devices"))[1]["devices"] == []

    # The Host's own user is no device: its own routes are not theirs.
    assert (await channels.call("local", "POST", "/api/devices/self/confirm"))[0] == 403


async def test_a_repeat_under_a_request_id_finds_it_and_another_is_refused(channels):
    _, code = await channels.call("local", "POST", "/api/pairing/codes")
    path = f"/api/pairing/requests/{REQUEST}"
    first = await channels.call("network", "PUT", path, body=submitted(code["code"]))
    assert await channels.call("network", "PUT", path, body=submitted(code["code"])) == first
    other = submitted(code["code"], "synthetic-device-credential-of-another-device-0000")
    status, refused = await channels.call("network", "PUT", path, body=other)
    assert status == 409 and refused["error"]["code"] == "request_conflict"
    assert len(channels.service.pairing.view(OWNER)["requests"]) == 1


async def test_a_device_approved_before_a_restart_confirms_with_its_credential(
    paths, owned_addresses, socket_root
):
    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            _, code = await reached.call("local", "POST", "/api/pairing/codes")
            path = f"/api/pairing/requests/{REQUEST}"
            await reached.call("network", "PUT", path, body=submitted(code["code"]))
            await reached.approve(REQUEST)
        finally:
            await reached.close()

    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            # The request is gone with the restart; the device is not.
            path = f"/api/pairing/requests/{REQUEST}"
            assert (await reached.call("network", "GET", path, headers=bearer()))[0] == 404
            status, confirmed = await reached.call(
                "network", "POST", "/api/devices/self/confirm", headers=bearer()
            )
            assert status == 200 and confirmed["device"]["confirmed_at"] is not None
        finally:
            await reached.close()


async def test_the_local_entry_s_origin_is_signed_through_the_local_entry_alone(channels):
    nonce = "synthetic-nonce-0123456789abcdef"
    local = channels.service.local
    body = {"nonce": nonce, "origin": local}
    # Its own page's challenge, on the local entry: its origin signed.
    status, answer = await channels.call("loopback", "POST", "/api/host/challenge", body=body)
    assert status == 200
    assert verified(channels.service, answer["challenge"], answer["signature"])["origin"] == local
    # The same origin claimed on the network entry, or the network entry's on the local one: not.
    status, answer = await channels.call("network", "POST", "/api/host/challenge", body=body)
    assert verified(channels.service, answer["challenge"], answer["signature"])["origin"] is None
    other = {"nonce": nonce, "origin": channels.service.listen}
    status, answer = await channels.call("loopback", "POST", "/api/host/challenge", body=other)
    assert verified(channels.service, answer["challenge"], answer["signature"])["origin"] is None


async def test_a_challenge_is_signed_with_the_nonce_and_the_origin_reached(channels):
    nonce = "synthetic-nonce-0123456789abcdef"
    origin = channels.service.listen
    for given, signed_origin in (
        (origin, origin),
        ("https://elsewhere.example", None),
        (None, None),
    ):
        status, answer = await channels.call(
            "network", "POST", "/api/host/challenge", body={"nonce": nonce, "origin": given}
        )
        challenge = verified(channels.service, answer["challenge"], answer["signature"])
        assert status == 200 and challenge["nonce"] == nonce
        assert challenge["origin"] == signed_origin and challenge["tls_spki"] is None
        assert challenge["host_id"] == channels.service.host_id
    status, refused = await channels.call(
        "network", "POST", "/api/host/challenge", body={"nonce": "short"}
    )
    assert status == 400 and refused["error"]["code"] == "invalid_request"


async def test_conflicts_and_bad_requests_answer_with_their_code(channels):
    status, started = await channels.call(
        "local", "POST", "/api/avatar/start", body={"target": "demo"}
    )
    assert status == 202
    assert (await channels.settle(started["operation"]))["state"] == "succeeded"
    status, refused = await channels.call("local", "POST", "/api/avatar/start", body={})
    assert status == 409 and refused["error"]["code"] == "avatar_running"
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


async def test_each_avatars_profiles_keep_their_whole_path_through_the_api(channels):
    # Two Avatars' bundles, each with a voice profile of its own: created, listed, read and saved
    # by its whole path below configs/profiles, never by its last part alone.
    status, created = await channels.call(
        "local", "POST", "/api/configs/bundles", body={"name": "alice", "avatar_id": "alice"}
    )
    assert status == 201 and "alice/plugins/foundation/voice/main" in created["profiles"]
    await channels.call(
        "local", "POST", "/api/configs/bundles", body={"name": "bob", "avatar_id": "bob"}
    )
    status, listed = await channels.call("local", "GET", "/api/configs")
    voices = [file["name"] for file in listed["profiles"] if file["name"].endswith("/voice/main")]
    assert voices == ["alice/plugins/foundation/voice/main", "bob/plugins/foundation/voice/main"]

    profiles = channels.service.paths.configs.profiles_dir
    bob = "/api/configs/profiles/bob/plugins/foundation/voice/main"
    status, read = await channels.call("local", "GET", bob)
    assert status == 200 and read["name"] == "bob/plugins/foundation/voice/main"
    text = read["text"].replace("speaker: ash", "speaker: coral")
    status, saved = await channels.call(
        "local", "PUT", bob, body={"text": text, "base_revision": read["revision"]}
    )
    assert status == 202
    saved = (await channels.settle(saved["operation"]))["result"]
    assert saved["name"] == "bob/plugins/foundation/voice/main"
    assert "speaker: coral" in (profiles / "bob/plugins/foundation/voice/main.yaml").read_text()
    assert "speaker: ash" in (profiles / "alice/plugins/foundation/voice/main.yaml").read_text()
    status, read = await channels.call(
        "local", "GET", "/api/configs/profiles/alice/plugins/foundation/voice/main"
    )
    assert status == 200 and "speaker: ash" in read["text"]
    # The last part alone names no profile of either.
    assert (await channels.call("local", "GET", "/api/configs/profiles/voice"))[0] == 404


async def test_a_text_and_a_form_saved_under_a_request_id_are_written_once_and_read_back(
    paths, owned_addresses, socket_root
):
    """Over the API: a file's text saved under a request ID answers its operation, which records
    the revision it writes; asked again, the same operation, though the file has changed since,
    and for another file another request, refused; over a revision no longer held, it is refused
    before anything is recorded. A form's save is reviewed, then saved under a request ID, its
    operation read back by that ID."""
    # Setup checks a save in a child started from this environment: no bytecode written.
    environ = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}
    service = HostService(
        paths, ManagementConfig(local_port=0, bind="127.0.0.1", port=0), environ=environ
    )
    async with serving(service, owned_addresses):
        channels = Channels(service)
        try:
            body = {"name": "alice", "avatar_id": "alice"}
            assert (await channels.call("local", "POST", "/api/configs/bundles", body=body))[
                0
            ] == 201
            voice = "/api/configs/profiles/alice/plugins/foundation/voice/main"
            _, read = await channels.call("local", "GET", voice)
            text = read["text"].replace("speaker: ash", "speaker: coral")
            saved = {"text": text, "base_revision": read["revision"]}
            asked = {"Idempotency-Key": TEXT_KEY}
            status, started = await channels.call("local", "PUT", voice, body=saved, headers=asked)
            assert status == 202
            done = await channels.settle(started["operation"])
            assert (done["kind"], done["state"]) == ("config.write", "succeeded")
            assert done["target"]["revision"] == done["result"]["revision"]
            status, again = await channels.call("local", "PUT", voice, body=saved, headers=asked)
            assert (status, again["operation"]["id"]) == (202, done["id"])
            # The same request ID and body, for another file: another request.
            loop = "/api/configs/profiles/alice/plugins/foundation/loop/main"
            status, other = await channels.call("local", "PUT", loop, body=saved, headers=asked)
            assert (status, other["error"]["code"]) == (409, "request_conflict")
            status, stale = await channels.call("local", "PUT", voice, body=saved)
            assert (status, stale["error"]["code"]) == (409, "revision_conflict")

            _, form = await channels.call("local", "GET", "/api/setup/bundles/alice")
            revisions = {file["name"]: file["revision"] for file in form["files"]}
            change = {"path": ["voice", "stt", "init_config", "language"], "value": "zh"}
            review_body = {"revisions": revisions, "changes": [change]}
            path = "/api/setup/bundles/alice"
            status, review = await channels.call(
                "local", "POST", f"{path}/review", body=review_body
            )
            assert (status, review["reaches"]) == (200, ["alice"])
            save_body = {**review_body, "reaches": review["reaches"]}
            asked = {"Idempotency-Key": FORM_KEY}
            status, started = await channels.call(
                "local", "POST", f"{path}/save", body=save_body, headers=asked
            )
            assert status == 202
            _, looked = await channels.call("local", "GET", f"/api/operations/requests/{FORM_KEY}")
            assert looked["operation"]["id"] == started["operation"]["id"]
            done = await channels.settle(started["operation"])
            assert (done["kind"], done["state"]) == ("setup.save", "succeeded")
            _, read = await channels.call("local", "GET", voice)
            assert "language: zh" in read["text"] and "speaker: coral" in read["text"]
        finally:
            await channels.close()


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
    assert not (paths.host.run_dir / RUN_FILE).exists() and running_host(paths) is None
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
    await service.avatar.stop(OWNER)  # As a device would: the Avatar stops, and this Host with it.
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
            async with session.get(
                service.listen + "/api/host/identity", headers=other
            ) as response:
                assert "Access-Control-Allow-Origin" not in response.headers


async def test_off_loopback_it_serves_its_own_certificate_whose_pin_it_tells(
    paths, owned_addresses, socket_root, monkeypatch
):
    import ssl

    from alphaavatar.host.service.management.components.pairing import invitation
    from alphaavatar.host.service.management.security.tls import spki_pin

    monkeypatch.setattr(invitation, "lan_address", lambda family=None: "192.0.2.10")

    service = HostService(paths, ManagementConfig(local_port=0, bind="0.0.0.0", port=0), environ={})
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

        # Its document lists that key; a challenge signs the key a client says it saw only when
        # it is that one, and only on the network: the local socket presents none.
        document, _ = await asyncio.to_thread(service.signed_document)
        assert verified(service, document, _)["tls_spki"] == [identity["tls_spki"]]
        for claimed, network, signed_key in (
            (identity["tls_spki"], True, identity["tls_spki"]),
            ("r" * 43, True, None),  # A relay's key: not the Host's
            (None, True, None),
            (identity["tls_spki"], False, None),
        ):
            challenge, signature = await asyncio.to_thread(
                lambda claimed=claimed, network=network: service.challenge(
                    "n" * 22, None, claimed, network=network, here=False
                )
            )
            assert verified(service, challenge, signature)["tls_spki"] == signed_key
        assert (paths.host.settings_dir / "management.key").stat().st_mode & 0o077 == 0


async def test_behind_a_tls_proxy_it_signs_the_proxy_s_key_as_read_from_its_certificate(
    paths, tmp_path
):
    from alphaavatar.host.service.management.security import tls

    proxy = tls.own_certificate(tmp_path / "proxy")  # A certificate a TLS proxy serves
    service = HostService(
        paths,
        ManagementConfig(
            local_port=0, bind="127.0.0.1", port=0, proxy_certificate=str(proxy.certificate)
        ),
        environ={},
    )
    await service.prepare()

    document, signature = await asyncio.to_thread(service.signed_document)
    assert verified(service, document, signature)["tls_spki"] == [proxy.spki]
    for claimed, signed_key in ((proxy.spki, proxy.spki), ("r" * 43, None)):
        challenge, signature = await asyncio.to_thread(
            lambda claimed=claimed: service.challenge(
                "n" * 22, None, claimed, network=True, here=False
            )
        )
        assert verified(service, challenge, signature)["tls_spki"] == signed_key

    # Renewed with another key: the new one is signed, the old no longer. Unreadable: none.
    proxy.certificate.unlink()
    renewed = tls.own_certificate(tmp_path / "renewed")
    proxy.certificate.write_bytes(renewed.certificate.read_bytes())
    document, signature = await asyncio.to_thread(service.signed_document)
    assert verified(service, document, signature)["tls_spki"] == [renewed.spki]
    proxy.certificate.unlink()
    document, signature = await asyncio.to_thread(service.signed_document)
    assert verified(service, document, signature)["tls_spki"] == []


async def test_a_start_carries_what_was_reviewed_and_a_malformed_revision_is_refused(channels):
    """Review of 5cdf947, item 1: the revisions reviewed reach the start whole; one not a
    revision is refused before anything is accepted, and other configurations take none."""
    stale = {"bundles/demo": "sha256:" + "0" * 64}
    status, started = await channels.call(
        "local", "POST", "/api/avatar/start", body={"target": "demo", "reviewed": stale}
    )
    assert status == 202
    failed = await channels.settle(started["operation"])
    assert failed["state"] == "failed" and failed["error"]["code"] == "configuration_changed"
    for given in ({"bundles/demo": "a71c"}, {"": "sha256:" + "0" * 64}, ["bundles/demo"]):
        status, refused = await channels.call(
            "local", "POST", "/api/avatar/start", body={"target": "demo", "reviewed": given}
        )
        assert status == 400 and refused["error"]["code"] == "invalid_request"
    body = {"target": "demo", "reviewed": stale}
    assert (await channels.call("local", "POST", "/api/configs/check", body=body))[0] == 400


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


async def test_a_request_id_answers_its_operation_across_a_restart_and_is_read_back(
    paths, owned_addresses, socket_root
):
    key, other = "U3RhcnQtcmVxdWVzdC0wMQ", "TmV2ZXItc2VudC0wMDAwMA"

    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            before = (await reached.call("local", "GET", "/api/operations"))[1]["journal"]
            reading = f"{before['epoch']}:{before['sequence']}"
            asked = {"Idempotency-Key": key, "AlphaAvatar-Journal": reading}
            status, first = await reached.call(
                "local", "POST", "/api/avatar/start", body={}, headers=asked
            )
            started = first["operation"]
            assert status == 202 and started["key"] == key
            assert started["requested_by"] == {"kind": "owner", "device": None}

            # Asked again: the same operation; for something else under the same ID: refused.
            status, again = await reached.call(
                "local", "POST", "/api/avatar/start", body={}, headers=asked
            )
            assert status == 202 and again["operation"]["id"] == started["id"]
            status, refused = await reached.call(
                "local", "POST", "/api/avatar/start", body={"target": "other"}, headers=asked
            )
            assert status == 409 and refused["error"]["code"] == "request_conflict"
            assert refused["error"]["details"] == {"operation": started["id"]}
            status, refused = await reached.call(
                "local", "POST", "/api/avatar/start", body={}, headers={"Idempotency-Key": "x"}
            )
            assert status == 400 and refused["error"]["code"] == "invalid_request"
            # Asked against another record's reading, a request ID found nowhere is refused.
            elsewhere = {"Idempotency-Key": other, "AlphaAvatar-Journal": f"{'0' * 16}:0"}
            status, refused = await reached.call(
                "local", "POST", "/api/avatar/start", body={}, headers=elsewhere
            )
            assert status == 409 and refused["error"]["code"] == "request_expired"
            assert (await reached.settle(started))["state"] == "succeeded"

            # Read back by its ID; one never sent is none, the record unchanged since before.
            status, looked = await reached.call("local", "GET", f"/api/operations/requests/{key}")
            assert status == 200 and looked["found"] == "operation"
            assert looked["operation"]["id"] == started["id"]
            status, none = await reached.call("local", "GET", f"/api/operations/requests/{other}")
            assert none["found"] == "none" and none["journal"]["epoch"] == before["epoch"]
            assert none["journal"]["forgotten_through"] <= before["sequence"]
            path = f"/api/operations/requests/{key}"
            assert (await reached.call("network", "GET", path))[0] == 401
        finally:
            await reached.close()

    # Another Host process on the same home: the start is still there, ended; asked again it
    # answers that one and starts nothing.
    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        try:
            status, again = await reached.call(
                "local", "POST", "/api/avatar/start", body={}, headers=asked
            )
            assert status == 202 and again["operation"]["id"] == started["id"]
            assert again["operation"]["state"] == "succeeded"
            assert (await reached.call("local", "GET", "/api/avatar"))[1]["state"] == "stopped"
            looked = (await reached.call("local", "GET", f"/api/operations/requests/{key}"))[1]
            assert looked["operation"]["result"]["id"] == started["target"]["run"]
            assert looked["journal"]["epoch"] == before["epoch"]
        finally:
            await reached.close()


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
    paths.host.run_dir.mkdir(parents=True)
    (paths.host.run_dir / RUN_FILE).write_text(json.dumps(stale))

    # A Host starting holds the lock, but has not named its socket yet.
    descriptor = os.open(paths.host.run_dir / "host.lock", os.O_RDWR | os.O_CREAT, 0o600)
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
        paths,
        ManagementConfig(local_port=0, bind="127.0.0.1", port=0, url="https://host.example:8443"),
        environ={},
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
    every = HostService(
        paths, ManagementConfig(local_port=0, bind="0.0.0.0", port=0, tls=tls), environ={}
    )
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
    profile = paths.configs.profiles_dir / "demo/plugins/foundation/voice/main.yaml"
    file = tmp_path / "avatar.yaml"
    file.write_text("avatar:\n  id: demo\nprofiles:\n  voice: demo/plugins/foundation/voice/main\n")

    async def checked(target, overrides, **_):
        profile.write_text(profile.read_text() + "# saved as the check ran\n")
        return {"exit_code": 0, "check": {"valid": True}}

    monkeypatch.setattr(commands, "check_configuration", checked)
    service = host(paths)
    operation = await service.operations.settled(
        await service.configuration.check(OWNER, str(file), [])
    )
    assert operation.result["files_changed"] is True and operation.result["files"] is None

    asked: list[bool] = []

    async def unchanged(target, overrides, *, credentials, **_):
        asked.append(credentials)
        return {"exit_code": 0, "check": {"valid": True}}

    monkeypatch.setattr(commands, "check_configuration", unchanged)
    operation = await service.operations.settled(
        await service.configuration.check(OWNER, str(file), [])
    )
    assert operation.result["files_changed"] is False
    # Its credentials checked only where asked, as its target says.
    assert asked == [False] and operation.target["credentials"] is False
    checked = await service.configuration.check(OWNER, str(file), [], credentials=True)
    assert (await service.operations.settled(checked)).target["credentials"] is True
    assert asked == [False, True]
    assert set(operation.result["files"]) == {
        str(file),
        "profiles/demo/plugins/foundation/voice/main",
    }


async def test_a_check_runs_config_check_by_report_its_credentials_only_where_asked(monkeypatch):
    from types import SimpleNamespace

    from alphaavatar.host.service.management.components.configuration import commands
    from alphaavatar.host.service.management.components.configuration.schemas import Finished

    run: list[tuple[str, ...]] = []

    async def ran(argv, **_):
        run.append(tuple(argv))
        return Finished(0, {"result": {"valid": True}}, ())

    monkeypatch.setattr(commands, "run_command", ran)
    progress = SimpleNamespace(phase=lambda phase: None)
    for credentials in (False, True):
        await commands.check_configuration(
            "demo", [], credentials=credentials, environ={}, scrub=str, progress=progress
        )
    assert [argv[-1] for argv in run] == ["--report", "--credentials"]
    assert "--credentials" not in run[0]


async def test_a_check_refusing_a_profile_linked_outside_answers_no_revision_of_it(paths, tmp_path):
    """Review of 96aee88c: ``config check`` refuses a bundle whose profile a link leads outside
    the home's profiles, as loading does, and its result's files say so (``outside``): the
    Host's revisions, before the check and after, never open where the link leads, nor answer
    what it holds."""
    from alphaavatar.host.service.management.components.configuration import (
        ConfigurationService,
        files as home,
    )
    from alphaavatar.host.service.management.components.operations import Operations
    from alphaavatar.host.service.management.components.sign_in import CHANGES

    home.create_bundle(paths, "demo", "demo")
    voice = paths.configs.profiles_dir / "demo/plugins/foundation/voice/main.yaml"
    outside = tmp_path / "outside.yaml"
    outside.write_bytes(voice.read_bytes())
    voice.unlink()
    voice.symlink_to(outside)
    environ = {  # The check's own process: this home, no .env file, no bytecode written.
        "ALPHAAVATAR_HOME": str(paths.root),
        "ENV_FILE": str(tmp_path / "none.env"),
        "PYTHONDONTWRITEBYTECODE": "1",
        "ALPHAAVATAR_MODEL_OFFLINE": "1",
    }
    operations = Operations()
    configuration = ConfigurationService(paths, operations, environ=environ, changes=CHANGES)

    with recorded() as names:
        operation = await operations.settled(await configuration.check(OWNER, "demo", []))
    result = operation.result
    assert result["exit_code"] == 2 and result["check"]["valid"] is False
    assert result["files"]["profiles/demo/plugins/foundation/voice/main"] == "outside"
    assert not opened(outside, names)
    assert home.revision(outside.read_bytes()) not in json.dumps(result)


async def test_while_a_check_runs_the_api_answers_and_stopping_the_host_reaps_its_process(
    paths, tmp_path, owned_addresses, socket_root, monkeypatch
):
    from alphaavatar.host.service.management.components.configuration import commands

    # A check whose child process runs until stopped, writing its PID first.
    pid_file = tmp_path / "child.pid"
    script = (
        f"import os, time\nopen({str(pid_file)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)\n"
    )

    async def checked(target, overrides, *, credentials, reach, keep, environ, scrub, progress):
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
        url = service.listen + "/api/host/identity"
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
    status, _ = await channels.call(
        "network", "PUT", f"/api/pairing/requests/{REQUEST}", body=submitted(code), headers=other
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
    assert status == 400 and "Authorization" in refused["error"]["message"]


async def test_a_browser_may_send_the_version_headers_its_preflight_names(
    paths, owned_addresses, socket_root
):
    service = host(paths, origins=["https://app.example"])
    async with serving(service, owned_addresses):
        async with aiohttp.ClientSession() as session:
            url = service.listen + "/api/host/identity"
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
    status, signed = await asyncio.to_thread(found.call, "GET", "/api/host/identity")
    assert status == 200 and verified(channels.service, signed["document"], signed["signature"])

    for version, said in (("99.0.0", "older than this CLI"), ("0.0.1", "newer than this CLI")):
        monkeypatch.setattr(cli_client, "__version__", version)
        with pytest.raises(cli_client.HostIncompatible) as refused:
            await asyncio.to_thread(found.call, "GET", "/api/host/identity")
        assert said in str(refused.value)
        assert refused.value.host == (__version__, protocol())
    monkeypatch.setattr(cli_client, "__version__", __version__)
    monkeypatch.setattr(cli_client, "protocol", lambda: "0000000000000000")
    with pytest.raises(cli_client.HostIncompatible, match="built from different sources"):
        await asyncio.to_thread(found.call, "GET", "/api/host/identity")


async def test_an_answer_its_model_does_not_describe_is_never_sent(channels, monkeypatch):
    real = channels.service.identity
    monkeypatch.setattr(channels.service, "identity", lambda: {**real(), "secret": "/private"})
    status, refused = await channels.call("local", "GET", "/api/host/status")
    assert status == 500 and refused["error"]["code"] == "internal"
    assert "/private" not in str(refused)


async def test_a_restart_checks_its_python_stops_the_avatar_only_as_asked_then_stops_to_start_again(
    paths, owned_addresses, socket_root, monkeypatch
):
    """``host.restart`` stops nothing before the Python it starts with answers; a running
    Avatar is stopped only where the caller says so; written as succeeded, the Host closes and
    names that Python for ``host start`` to replace its process with."""
    from alphaavatar.host.tools.setup import environment

    service = HostService(
        paths,
        ManagementConfig(local_port=0, bind="127.0.0.1", port=0),
        environ={"PYTHONDONTWRITEBYTECODE": "1"},
        load=lambda target, overrides: configured(paths, target or "demo"),
        launch=lambda config: StandIn(),
    )
    async with serving(service, owned_addresses) as running:
        reached = Channels(service)
        try:
            status, started = await reached.call(
                "local", "POST", "/api/avatar/start", body={"target": "demo"}
            )
            assert (await reached.settle(started["operation"]))["state"] == "succeeded"
            status, refused = await reached.call("local", "POST", "/api/host/restart")
            assert status == 409 and refused["error"]["code"] == "avatar_running"

            found = environment.interpreter
            monkeypatch.setattr(environment, "interpreter", lambda any_base=False: "/bin/false")
            body, key = {"stop_avatar": True}, {"Idempotency-Key": REQUEST}
            status, asked = await reached.call(
                "local", "POST", "/api/host/restart", body=body, headers=key
            )
            failed = await reached.settle(asked["operation"])
            assert status == 202 and failed["state"] == "failed"
            assert failed["error"]["code"] == "restart_unavailable"
            assert service.avatar.run.state.value == "running" and service.restart_with is None
            assert not running.done()

            monkeypatch.setattr(environment, "interpreter", found)
            status, asked = await reached.call(
                "local",
                "POST",
                "/api/host/restart",
                body=body,
                headers={"Idempotency-Key": TEXT_KEY},
            )
            ended = await reached.settle(asked["operation"])
            assert (
                ended["state"] == "succeeded" and ended["result"]["interpreter"] == sys.executable
            )
            assert await asyncio.wait_for(running, 60) == 0
            assert service.restart_with == sys.executable
            assert service.avatar.run.state.value == "stopped"
        finally:
            await reached.close()


async def test_a_restart_is_refused_bound_to_an_avatar_and_while_other_work_runs(
    paths, owned_addresses, socket_root
):
    bound = host(paths, bound=True)
    async with serving(bound, owned_addresses):
        reached = Channels(bound)
        try:
            status, refused = await reached.call("local", "POST", "/api/host/restart")
            assert status == 409 and refused["error"]["code"] == "restart_unavailable"
        finally:
            await reached.close()

    service = host(paths)
    async with serving(service, owned_addresses):
        reached = Channels(service)
        release = asyncio.Event()

        async def installing(progress):
            await release.wait()
            return {}

        try:
            await service.operations.start("setup.install", installing)
            status, refused = await reached.call("local", "POST", "/api/host/restart")
            assert status == 409 and refused["error"]["code"] == "operation_in_progress"
            assert service.restart_with is None
        finally:
            release.set()
            await reached.close()


def held_python(tmp_path, *, fails: bool = False):
    """A Python the restart's check waits on until ``go`` is called; then it answers as this
    test's Python (or fails, as one that does not start the Host)."""
    marker, script = tmp_path / "go", tmp_path / "python"
    ended = "exit 1" if fails else f'exec "{sys.executable}" "$@"'
    script.write_text(f'#!/bin/sh\nwhile [ ! -e "{marker}" ]; do sleep 0.02; done\n{ended}\n')
    script.chmod(0o755)
    return str(script), marker.touch


async def checking(reached: Channels, operation: dict) -> None:
    """Until the restart's work is in its check: accepted, its Python not yet answered."""
    path = f"/api/operations/{operation['id']}"
    while (read := (await reached.call("local", "GET", path))[1]["operation"])[
        "phase"
    ] != "checking":
        assert read["state"] not in ENDED, read
        await asyncio.sleep(0.02)


async def test_a_restart_accepted_takes_no_new_work_from_another_client_until_it_ends(
    paths, owned_addresses, socket_root, tmp_path, monkeypatch
):
    """Two clients: while one's restart checks its Python, the other's Avatar start, credential
    write and an installation are refused (``host_stopping``), never accepted to be stopped or
    canceled by the restart; a restart that fails takes new work again."""
    from alphaavatar.host.tools.setup import environment

    service = host(paths)
    async with serving(service, owned_addresses) as running:
        reached, other = Channels(service), Channels(service)  # Two clients, each its connection
        try:
            python, go = held_python(tmp_path, fails=True)
            monkeypatch.setattr(environment, "interpreter", lambda any_base=False: python)
            status, asked = await reached.call("local", "POST", "/api/host/restart")
            assert status == 202
            await checking(reached, asked["operation"])

            status, refused = await other.call(
                "local", "POST", "/api/avatar/start", body={"target": "demo"}
            )
            assert status == 503 and refused["error"]["code"] == "host_stopping"
            body = {"set": {"MY_SERVICE_KEY": "synthetic-value-0042"}}
            status, refused = await other.call("local", "PATCH", "/api/credentials", body=body)
            assert status == 503 and refused["error"]["code"] == "host_stopping"

            async def installing(progress):
                return {}

            with pytest.raises(ManagementError) as installing_refused:
                await service.operations.start("setup.install", installing)
            assert installing_refused.value.code == "host_stopping"
            assert service.avatar.run is None

            go()
            failed = await reached.settle(asked["operation"])
            assert failed["state"] == "failed" and failed["error"]["code"] == "restart_unavailable"
            status, started = await other.call(
                "local", "POST", "/api/avatar/start", body={"target": "demo"}
            )
            assert status == 202
            assert (await reached.settle(started["operation"]))["state"] == "succeeded"
            assert not running.done() and service.restart_with is None
        finally:
            await reached.close()
            await other.close()


async def test_a_restart_not_told_to_stop_the_avatar_never_stops_one_started_meanwhile(
    paths, owned_addresses, socket_root, tmp_path, monkeypatch
):
    """One client restarts with no Avatar running and no word to stop one; another starts an
    Avatar while the restart checks its Python: refused, so the restart never stops an Avatar
    its caller did not say to stop. Asked over one already running, the restart is refused."""
    from alphaavatar.host.tools.setup import environment

    service = host(paths)
    async with serving(service, owned_addresses) as running:
        reached, other = Channels(service), Channels(service)  # Two clients, each its connection
        try:
            python, go = held_python(tmp_path)
            monkeypatch.setattr(environment, "interpreter", lambda any_base=False: python)
            status, asked = await reached.call(
                "local", "POST", "/api/host/restart", body={"stop_avatar": False}
            )
            assert status == 202
            await checking(reached, asked["operation"])
            status, refused = await other.call(
                "local", "POST", "/api/avatar/start", body={"target": "demo"}
            )
            assert status == 503 and refused["error"]["code"] == "host_stopping"

            go()
            ended = await reached.settle(asked["operation"])
            assert ended["state"] == "succeeded" and service.avatar.run is None
            assert await asyncio.wait_for(running, 60) == 0
        finally:
            await reached.close()
            await other.close()


async def test_an_avatar_is_not_started_while_the_host_must_restart_for_what_was_installed(
    channels, monkeypatch
):
    """An installation switched current since this Host began: an Avatar start, from any
    client, is refused (``restart_required``, what runs and what current holds) before anything
    loads; outside an installed package, or once nothing differs, it starts."""
    from alphaavatar.host.tools.setup import environment

    switched = {"runs": "envs/aaa", "current": "envs/bbb", "restart_required": True}
    monkeypatch.setattr(environment, "running_state", lambda: switched)
    other = Channels(channels.service)
    try:
        for client in (channels, other):
            status, refused = await client.call(
                "local", "POST", "/api/avatar/start", body={"target": "demo"}
            )
            assert status == 409 and refused["error"]["code"] == "restart_required"
            assert refused["error"]["details"] == switched
    finally:
        await other.close()
    assert channels.service.avatar.run is None

    monkeypatch.setattr(
        environment, "running_state", lambda: {**switched, "restart_required": False}
    )
    status, started = await channels.call(
        "local", "POST", "/api/avatar/start", body={"target": "demo"}
    )
    assert status == 202
    assert (await channels.settle(started["operation"]))["state"] == "succeeded"


async def test_a_bundle_created_only_is_never_made_the_default_where_none_is_set(channels):
    """``create_only``: the bundle and its profiles, no default made even where none is set,
    so enabling it is the caller's next step; without it the first bundle still becomes the
    default, as ``config init`` makes it."""
    from alphaavatar.host.configs.settings import read_settings

    paths = channels.service.paths
    assert read_settings(paths).get("default_bundle") is None
    body = {"name": "alice", "avatar_id": "alice", "create_only": True}
    status, created = await channels.call("local", "POST", "/api/configs/bundles", body=body)
    assert status == 201 and created["default_bundle"] is None
    assert read_settings(paths).get("default_bundle") is None
    assert (await channels.call("local", "GET", "/api/configs"))[1]["default_bundle"] is None

    body = {"name": "bob", "avatar_id": "bob"}
    status, created = await channels.call("local", "POST", "/api/configs/bundles", body=body)
    assert status == 201 and created["default_bundle"] == "bob"
    body = {"name": "carol", "avatar_id": "carol", "create_only": True}
    status, created = await channels.call("local", "POST", "/api/configs/bundles", body=body)
    assert created["default_bundle"] == "bob" and read_settings(paths)["default_bundle"] == "bob"


async def _choose_over_checked(channels, paths, read_settings) -> None:
    body = {"name": "alice", "avatar_id": "alice", "create_only": True}
    assert (await channels.call("local", "POST", "/api/configs/bundles", body=body))[0] == 201
    status, asked = await channels.call(
        "local", "POST", "/api/configs/check", body={"target": "alice"}
    )
    checked = (await channels.settle(asked["operation"]))["result"]["files"]
    assert checked and all(given.startswith("sha256:") for given in checked.values())

    # Another client saves the bundle after the check passed, before it is enabled.
    path = "/api/configs/bundles/alice"
    status, read = await channels.call("local", "GET", path)
    text = read["text"] + "\n# Saved after the check\n"
    status, saved = await channels.call(
        "local", "PUT", path, body={"text": text, "base_revision": read["revision"]}
    )
    assert (await channels.settle(saved["operation"]))["state"] == "succeeded"
    enable = {"bundle": "alice", "reviewed": checked}
    status, refused = await channels.call("local", "PUT", "/api/configs/default", body=enable)
    assert status == 409 and refused["error"]["code"] == "configuration_changed"
    assert refused["error"]["details"] == {"files": ["bundles/alice"]}
    assert read_settings(paths).get("default_bundle") is None

    # A file the check did not read counts too: one the bundle names now that it did not.
    fewer = {key: given for key, given in checked.items() if key != "bundles/alice"}
    status, refused = await channels.call(
        "local", "PUT", "/api/configs/default", body={"bundle": "alice", "reviewed": fewer}
    )
    assert status == 409 and "bundles/alice" in refused["error"]["details"]["files"]
    for given in ({}, {"bundles/alice": ""}):
        status, refused = await channels.call(
            "local", "PUT", "/api/configs/default", body={"bundle": "alice", "reviewed": given}
        )
        assert status == 400 and refused["error"]["code"] == "invalid_request"

    # Checked again over what is saved now: enabled.
    status, asked = await channels.call(
        "local", "POST", "/api/configs/check", body={"target": "alice"}
    )
    again = (await channels.settle(asked["operation"]))["result"]["files"]
    status, chosen = await channels.call(
        "local", "PUT", "/api/configs/default", body={"bundle": "alice", "reviewed": again}
    )
    assert status == 200 and chosen == {"default_bundle": "alice"}
    assert read_settings(paths)["default_bundle"] == "alice"

    # Without a check's files, chosen as `config` chooses one.
    body = {"name": "bob", "avatar_id": "bob", "create_only": True}
    assert (await channels.call("local", "POST", "/api/configs/bundles", body=body))[0] == 201
    status, chosen = await channels.call(
        "local", "PUT", "/api/configs/default", body={"bundle": "bob"}
    )
    assert status == 200 and read_settings(paths)["default_bundle"] == "bob"


async def test_the_default_is_chosen_over_the_files_a_check_read_and_a_save_since_refuses_it(
    paths, owned_addresses, socket_root
):
    """Review of 950460a5, C-R01: a client enabling what its check passed sends the files as that
    check read them; one saved or added since, by any client, refuses it under the lock every
    write takes (``configuration_changed``, the default as it was). Without them, the default is
    chosen as ``config`` chooses one."""
    from alphaavatar.host.configs.settings import read_settings

    # Its checks run `config check` in children: they write no bytecode into the checkout.
    service = HostService(
        paths,
        ManagementConfig(local_port=0, bind="127.0.0.1", port=0),
        environ={"PYTHONDONTWRITEBYTECODE": "1"},
        load=lambda target, overrides: configured(paths, target or "demo"),
        launch=lambda config: StandIn(),
    )
    async with serving(service, owned_addresses):
        channels = Channels(service)
        try:
            await _choose_over_checked(channels, paths, read_settings)
        finally:
            await channels.close()


@pytest.mark.parametrize(
    "name", ["../x", "a b", "-x", "x" * 300], ids=["path", "space", "dash", "long"]
)
async def test_a_default_named_as_no_bundle_may_be_is_refused_as_the_client_s_error(
    channels, paths, name
):
    """Review of 1bae6f9d: a name no bundle may have is the client's error (``invalid_name``,
    400), with a check's files or without, never the Host's (500); the default is unchanged."""
    from alphaavatar.host.configs.settings import read_settings

    for body in ({"bundle": name}, {"bundle": name, "reviewed": {"bundles/x": "sha256:0"}}):
        status, refused = await channels.call("local", "PUT", "/api/configs/default", body=body)
        assert status == 400 and refused["error"]["code"] == "invalid_name"
    assert read_settings(paths).get("default_bundle") is None


def test_a_write_waiting_for_the_configuration_lock_lands_after_the_default_it_was_checked_against(
    paths,
):
    """The comparison and the default are one step under the configuration lock: a save that
    waits for it lands after the default is chosen, never between the comparison and the choice."""
    import threading

    from alphaavatar.agents.utils.files.atomic import locked_directory
    from alphaavatar.host.configs import create_bundle
    from alphaavatar.host.configs.settings import read_settings
    from alphaavatar.host.service.management.components.configuration import files

    create_bundle(paths, "alice", avatar_id="alice", create_only=True)
    checked = files.snapshot(paths, "alice")
    order: list[str] = []
    with locked_directory(paths.configs.root):
        # The enabling waits for the lock a save holds; once let go it compares and commits.
        enabling = threading.Thread(
            target=lambda: order.append(str(files.set_default(paths, "alice", checked)))
        )
        enabling.start()
        enabling.join(0.3)
        assert enabling.is_alive() and read_settings(paths).get("default_bundle") is None
    enabling.join(10)
    assert order == ["{'default_bundle': 'alice'}"]
    assert read_settings(paths)["default_bundle"] == "alice"


async def test_a_sign_in_is_asked_read_and_chosen_through_the_api_its_link_never_written(
    channels, paths, tmp_path
):
    """``credentials.sign_in`` through the API, as the contract answers it: the methods offered,
    the operation, the step read by who asked for it (the link, then the projects), the choice,
    and the end; nothing the sign-in was handed (its link, its session, the key's secret) in the
    Host's record of operations."""
    from fake_lk import FakeLK, StandInCLI

    from alphaavatar.host.configs.credentials.sources import stored_credentials
    from alphaavatar.host.service.management.components.sign_in import SignInService
    from alphaavatar.host.service.sessions.livekit.cloud import LiveKitCloud

    fake = FakeLK(tmp_path / "lk")
    service = channels.service
    method = LiveKitCloud(cli=StandInCLI(fake))  # type: ignore[arg-type]
    service.sign_in = SignInService(paths, service.operations, environ={}, methods=[method])
    status, offered = await channels.call("local", "GET", "/api/credentials/sign-in")
    assert status == 200 and offered["pending"] == []
    assert offered["methods"][0] | {"available": True} == {
        "method": "livekit_cloud",
        "name": "LiveKit Cloud",
        "fills": {
            "url": "LIVEKIT_URL",
            "api_key": "LIVEKIT_API_KEY",
            "api_secret": "LIVEKIT_API_SECRET",
        },
        "key_kind": "personal",
        "version": "3.0.2",
        "available": True,
        "reason": None,
    }

    key = {"Idempotency-Key": FORM_KEY}
    body = {"method": "livekit_cloud"}
    status, asked = await channels.call(
        "local", "POST", "/api/credentials/sign-in", body=body, headers=key
    )
    assert status == 202 and asked["operation"]["kind"] == "credentials.sign_in"
    path = f"/api/credentials/sign-in/{asked['operation']['id']}"

    async def step_until(test):
        for _ in range(500):
            status, step = await channels.call("local", "GET", path)
            assert status == 200
            if test(step):
                return step
            await asyncio.sleep(0.02)
        raise AssertionError(step)

    linked = await step_until(lambda step: step["link"] is not None)
    assert linked["phase"] == "signing_in" and linked["link"].startswith(
        "https://cloud.livekit.io/cli/claim?t="
    )
    fake.approve()
    choosing = await step_until(lambda step: step["projects"] is not None)
    assert choosing["account"]["email"] == "ada@example.org" and choosing["existing"]
    project = choosing["projects"][0]["id"]
    status, refused = await channels.call(
        "local", "POST", path + "/choice", body={"project": "nope"}
    )
    assert status == 400 and refused["error"]["code"] == "invalid_request"
    status, chosen = await channels.call(
        "local", "POST", path + "/choice", body={"project": project}
    )
    assert status == 200 and chosen["chosen"] == project
    ended = await channels.settle(asked["operation"])
    assert ended["state"] == "succeeded" and ended["result"]["cleanup"]["key"] == "kept"
    assert stored_credentials(paths)["LIVEKIT_URL"] == "wss://alpha-demo.livekit.cloud"
    status, missing = await channels.call(
        "local", "GET", "/api/credentials/sign-in/0000000000000000"
    )
    assert status == 404 and missing["error"]["code"] == "not_found"

    journal = b"".join(p.read_bytes() for p in paths.host.operations_dir.rglob("*") if p.is_file())
    for value in fake.seen():
        assert value.encode() not in journal and value not in json.dumps(ended)
    assert linked["link"].encode() not in journal


async def test_credentials_are_written_as_an_operation_read_back_by_names_never_values(
    channels, paths
):
    """A write is recorded before it is made, its target and its repeat compared by names; its
    result the credentials as they then are; a value that cannot be stored refused before."""
    key = {"Idempotency-Key": FORM_KEY}
    body = {"set": {"MY_SERVICE_KEY": "synthetic-value-0042"}}
    status, asked = await channels.call(
        "local", "PATCH", "/api/credentials", body=body, headers=key
    )
    ended = await channels.settle(asked["operation"])
    assert status == 202 and ended["kind"] == "credentials.write" and ended["state"] == "succeeded"
    assert ended["target"] == {"set": ["MY_SERVICE_KEY"], "remove": []}
    assert {"name": "MY_SERVICE_KEY", "source": "stored", "stored": True} in ended["result"][
        "credentials"
    ]
    assert "synthetic-value-0042" not in json.dumps(ended)

    status, again = await channels.call(
        "local", "PATCH", "/api/credentials", body=body, headers=key
    )
    assert status == 202 and again["operation"]["id"] == ended["id"]
    status, found = await channels.call("local", "GET", f"/api/operations/requests/{FORM_KEY}")
    assert found["found"] == "operation" and found["operation"]["state"] == "succeeded"
    journal = b"".join(
        path.read_bytes() for path in paths.host.operations_dir.rglob("*") if path.is_file()
    )
    assert b"synthetic-value-0042" not in journal

    status, refused = await channels.call(
        "local", "PATCH", "/api/credentials", body={"set": {"MY_SERVICE_KEY": "two\nlines"}}
    )
    assert status == 422 and refused["error"]["code"] == "invalid_credentials"
    status, removed = await channels.call(
        "local", "PATCH", "/api/credentials", body={"remove": ["NOT_STORED"]}
    )
    failed = await channels.settle(removed["operation"])
    assert failed["state"] == "failed" and failed["error"]["code"] == "invalid_credentials"


async def test_33403078_review_a_check_keeps_a_parts_earlier_pass_only_over_what_it_reads_unchanged(
    paths, monkeypatch
):
    from alphaavatar.host.service.management.components.configuration import commands, files as home
    from alphaavatar.host.tools.setup import environment

    home.create_bundle(paths, "demo", "demo")
    voice = paths.configs.profiles_dir / "demo/plugins/foundation/voice/main.yaml"
    asked: list[list[str]] = []

    async def checked(target, overrides, *, keep, **_):
        asked.append(list(keep))
        return {"exit_code": 0, "check": {"valid": True}}

    monkeypatch.setattr(commands, "check_configuration", checked)
    monkeypatch.setattr(environment, "running_state", lambda: {"current": "envs/a"})
    service = host(paths)
    first = await service.operations.settled(await service.configuration.check(OWNER, "demo", []))
    assert first.result["environment"] == "envs/a"
    parts = ["part:voice.stt.plugin", "part:memory.plugin"]
    kept = {"files": first.result["files"], "environment": "envs/a", "checks": parts}

    async def keeping(keep):
        operation = await service.configuration.check(OWNER, "demo", [], keep=keep)
        await service.operations.settled(operation)
        return asked[-1]

    # Nothing changed: both kept. The voice profile changed: Memory alone.
    assert await keeping(kept) == parts
    voice.write_text(voice.read_text() + "# changed\n")
    assert await keeping(kept) == ["part:memory.plugin"]
    # Another environment installed since: none kept, whatever the files.
    monkeypatch.setattr(environment, "running_state", lambda: {"current": "envs/b"})
    assert await keeping(kept | {"files": home.snapshot(paths, "demo")}) == []
