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
"""The local entry, this computer's browser over loopback, as clients reach it: one origin
(``http://127.0.0.1:<port>``) apart from the network entry, answering its own name only; a
change taken from its own page only (``Origin``, ``Sec-Fetch-Site``), and as JSON on every
channel; who calls is the connection's, never a forwarding header's; the App's Web export served
there, nothing outside it; a first device's request there and nowhere else."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import socket
import time
from collections.abc import AsyncIterator
from pathlib import Path
from unittest import mock

import aiohttp
import pytest
from management_doubles import StandIn, configured
from yarl import URL

from alphaavatar.host.service.management.api.contract import (
    PROTOCOL_HEADER,
    VERSION_HEADER,
    protocol,
)
from alphaavatar.host.service.management.components.devices import digest
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.service import HostService
from alphaavatar.host.version import __version__
from alphaavatar.host.workspace.schemas import ApplicationPaths

CREDENTIAL = "synthetic-device-credential-0123456789abcdefghijk"
REQUEST = "Zm9yLXRoZS10ZXN0LTAwMQ"
VERSIONS = {VERSION_HEADER: __version__, PROTOCOL_HEADER: protocol()}


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def host(paths, **config) -> HostService:
    settings = {"local_port": 0, **config}
    return HostService(
        paths,
        ManagementConfig(**settings),
        environ={},
        load=lambda target, overrides: configured(paths, target or "demo"),
        launch=lambda config: StandIn(),
    )


@contextlib.asynccontextmanager
async def serving(service: HostService, owned: set) -> AsyncIterator[HostService]:
    running = asyncio.create_task(service.run())
    # The local entry listens first, then the network entry when one is set: both, before use.
    network = service.config.bind is not None
    while (service.local is None or (network and service.listen is None)) and not running.done():
        await asyncio.sleep(0.01)
    owned.add(service.socket_path)
    owned.add(("127.0.0.1", int(service.local.rsplit(":", 1)[1])))
    if service.listen is not None:
        owned.add(("127.0.0.1", int(service.listen.rsplit(":", 1)[1])))
    try:
        yield service
    finally:
        service.request_stop()
        await running


async def send(url, method="GET", *, json=None, data=None, headers=None, raw=False):
    """One request as given: nothing added but the versions (unless ``raw``)."""
    sent = {**({} if raw else VERSIONS), **(headers or {})}
    async with aiohttp.ClientSession() as session:
        async with session.request(
            method, url, json=json, data=data, headers=sent, allow_redirects=False
        ) as response:
            text = await response.text()
            return response.status, response.headers, text


async def owner(service, method, path, body=None, *, host=None):
    """The Host's own user, through its local socket; ``host``: the Host it names."""
    connector = aiohttp.UnixConnector(path=service.socket_path)
    async with aiohttp.ClientSession(connector=connector) as session:
        sent = {} if body is None and method != "GET" else body
        named = {} if host is None else {"AlphaAvatar-Host": host}
        async with session.request(
            method, "http://localhost" + path, json=sent, headers={**VERSIONS, **named}
        ) as response:
            return response.status, await response.json()


def page_headers(service, **more):
    """A change as the local entry's own page sends it."""
    return {"Origin": service.local, "Sec-Fetch-Site": "same-origin", **more}


def submitted(name="This browser"):
    return {
        "device_name": name,
        "scopes": ["manage", "pair"],
        "credential_sha256": digest(CREDENTIAL),
    }


async def test_a_first_device_asks_through_the_local_entry_and_confirms_and_leaves_there(
    paths, owned_addresses, socket_root
):
    async with serving(host(paths), owned_addresses) as service:
        assert service.local.startswith("http://127.0.0.1:") and service.listen is None
        status, _, text = await send(service.local + "/api/pairing/local")
        assert status == 200 and '"open":true' in text.replace(" ", "")

        url = f"{service.local}/api/pairing/local/{REQUEST}"
        status, _, made = await send(url, "PUT", json=submitted(), headers=page_headers(service))
        assert status == 200
        code = json.loads(made)["comparison_code"]

        # The Host's own user decides it, naming it as shown.
        _, pairing = await owner(service, "GET", "/api/pairing")
        shown = pairing["requests"][0]
        assert pairing["first_authorization"] == "open" and shown["kind"] == "local"
        # Its requests and the Host they are this one's, in the same answer.
        _, status_now = await owner(service, "GET", "/api/host/status")
        assert pairing["host_id"] == status_now["host_id"]
        named = {key: shown[key] for key in ("comparison_code", "credential_sha256", "scopes")}
        status, approved = await owner(
            service, "POST", f"/api/pairing/requests/{REQUEST}/approve", named
        )
        assert status == 200 and approved["device"]["scopes"] == ["manage", "pair"]

        # Its answer lost, the Host's own user reads what became of it by the hash shown; the
        # local entry (anyone on this machine) cannot.
        asked = f"/api/pairing/requests/{REQUEST}/decision?credential_sha256={digest(CREDENTIAL)}"
        status, decided = await owner(service, "GET", asked)
        assert status == 200 and decided["device"]["id"] == approved["device"]["id"]
        assert decided["request"]["state"] == "approved"
        # Named by the Host that answered: never combined with another Host's answer.
        _, status_now = await owner(service, "GET", "/api/host/status")
        assert decided["host_id"] == status_now["host_id"]
        status, _, _ = await send(service.local + asked)
        assert status == 401

        # Its device sees it approved (its credential proves the request is its own), confirms
        # and leaves: each change with {} as JSON, from its own page.
        bearer = {"Authorization": f"Bearer {CREDENTIAL}"}
        status, _, polled = await send(
            f"{service.local}/api/pairing/requests/{REQUEST}", headers=bearer
        )
        assert status == 200 and f'"comparison_code":"{code}"' in polled.replace(" ", "")
        confirm = f"{service.local}/api/devices/self/confirm"
        assert (await send(confirm, "POST", json={}, headers=page_headers(service, **bearer)))[
            0
        ] == 200
        leave = f"{service.local}/api/devices/self"
        assert (await send(leave, "DELETE", json={}, headers=page_headers(service, **bearer)))[
            0
        ] == 200
        assert (await owner(service, "GET", "/api/pairing"))[1]["first_authorization"] == "closed"


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Origin": "http://localhost:1"},
        {"Origin": "https://elsewhere.example"},
        {"Origin": "null"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
    ],
    ids=["no-origin", "other-port", "other-site", "null", "cross-site", "same-site"],
)
async def test_a_change_not_from_the_local_entry_s_own_page_is_refused_before_it_is_read(
    paths, owned_addresses, socket_root, headers
):
    async with serving(host(paths), owned_addresses) as service:
        given = {"Origin": service.local, **headers} if "Sec-Fetch-Site" in headers else headers
        url = f"{service.local}/api/pairing/local/{REQUEST}"
        status, _, answer = await send(url, "PUT", json=submitted(), headers=given)
        assert status == 403 and "origin_refused" in answer
        assert (await owner(service, "GET", "/api/pairing"))[1]["requests"] == []


@pytest.mark.parametrize(
    ("data", "content_type"),
    [
        ("device_name=x", "application/x-www-form-urlencoded"),
        ('{"device_name": "x"}', "text/plain"),
        ("", None),
    ],
    ids=["form", "text", "none"],
)
async def test_every_change_is_json_on_every_channel(
    paths, owned_addresses, socket_root, data, content_type
):
    async with serving(host(paths, bind="127.0.0.1", port=0), owned_addresses) as service:
        typed = {"Content-Type": content_type} if content_type else {}
        url = f"{service.local}/api/pairing/local/{REQUEST}"
        status, _, answer = await send(
            url, "PUT", data=data, headers=page_headers(service, **typed)
        )
        assert status == 415 and "invalid_media_type" in answer
        # The network entry and the Host's own socket too.
        stop = f"{service.listen}/api/host/stop"
        assert (await send(stop, "POST", data=data, headers=typed))[0] == 415
        assert (await owner(service, "GET", "/api/pairing"))[1]["requests"] == []

        # A change of no fields takes {}, nothing else (read after who calls is known: here, a
        # public one, a request's withdrawal by its credential).
        withdraw = f"{service.local}/api/pairing/requests/{REQUEST}"
        bearer = {"Authorization": f"Bearer {CREDENTIAL}"}
        status, _, answer = await send(
            withdraw, "DELETE", json={"extra": 1}, headers=page_headers(service, **bearer)
        )
        assert status == 400 and "invalid_request" in answer


async def test_the_local_entry_answers_its_own_name_only(paths, owned_addresses, socket_root):
    async with serving(host(paths), owned_addresses) as service:
        port = service.local.rsplit(":", 1)[1]
        here = f"http://127.0.0.1:{port}"
        for name in (f"evil.example:{port}", "127.0.0.1", f"[::1]:{port}"):
            status, _, answer = await send(here + "/api/pairing/local", headers={"Host": name})
            assert status == 421 and "misdirected" in answer
        # A page asked under localhost is sent to the one origin; the API is not.
        status, headers, _ = await send(
            here + "/pair?mode=manual", headers={"Host": f"localhost:{port}"}
        )
        assert status == 308 and headers["Location"] == f"{here}/pair?mode=manual"
        status, _, _ = await send(
            here + "/api/pairing/local", headers={"Host": f"localhost:{port}"}
        )
        assert status == 421


async def test_a_forwarding_header_never_makes_a_caller_local(paths, owned_addresses, socket_root):
    # The network entry on loopback, as behind a proxy: still no local entry's action there.
    async with serving(host(paths, bind="127.0.0.1", port=0), owned_addresses) as service:
        forged = {
            "X-Forwarded-For": "127.0.0.1",
            "Forwarded": "for=127.0.0.1",
            "X-Real-IP": "127.0.0.1",
        }
        url = f"{service.listen}/api/pairing/local/{REQUEST}"
        status, _, answer = await send(url, "PUT", json=submitted(), headers=forged)
        assert status == 403 and "forbidden" in answer
        status, _, answer = await send(f"{service.listen}/api/pairing/local", headers=forged)
        assert status == 403
        assert (await owner(service, "GET", "/api/pairing"))[1]["requests"] == []


async def test_the_network_entry_notes_each_request_only_when_asked_and_never_its_query(
    paths, owned_addresses, socket_root, caplog
):
    # Diagnosis on demand (ALPHAAVATAR_HOST_ACCESS_LOG=1, as the iOS App workflow runs it): one
    # line per request, timed as the App's diagnostics are, its path without the query.
    accessed = "alphaavatar.host.service.management.components.entries.listeners.access"
    caplog.set_level(logging.INFO, logger=accessed)
    lines = lambda: [r.getMessage() for r in caplog.records if r.name == accessed]  # noqa: E731

    async with serving(host(paths, bind="127.0.0.1", port=0), owned_addresses) as service:
        assert (await send(f"{service.listen}/hello?code=ABCD-EFGH"))[0] == 200
    assert lines() == []

    with mock.patch.dict(os.environ, {"ALPHAAVATAR_HOST_ACCESS_LOG": "1"}):
        async with serving(host(paths, bind="127.0.0.1", port=0), owned_addresses) as service:
            before = time.time() * 1000
            assert (await send(f"{service.listen}/hello?code=ABCD-EFGH"))[0] == 200
            after = time.time() * 1000
            # The local entry is not the network entry: never noted.
            assert (await send(f"{service.local}/hello"))[0] == 200
    [line] = lines()
    found = re.fullmatch(r"access at=(\d+) GET /hello 200 ms=[\d.]+ from=127\.0\.0\.1", line)
    assert found is not None, line
    assert before - 1 <= int(found[1]) <= after + 1
    assert "ABCD" not in line


async def test_the_local_entry_keeps_its_origin_whatever_the_network_entry_is(
    paths, owned_addresses, socket_root
):
    with socket.socket() as probe:  # A free port, held by no one once closed
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    origins = []
    for network in ({}, {"bind": "127.0.0.1", "port": 0}, {}):
        async with serving(host(paths, local_port=port, **network), owned_addresses) as service:
            origins.append(service.local)
            status, _, text = await send(service.local + "/hello", raw=True)
            assert status == 200 and "alphaavatar" in text
    assert origins == [f"http://127.0.0.1:{port}"] * 3


async def test_an_older_page_left_open_meets_the_version_check_there_too(
    paths, owned_addresses, socket_root
):
    async with serving(host(paths), owned_addresses) as service:
        older = {VERSION_HEADER: "0.0.1", PROTOCOL_HEADER: "0" * 16}
        status, _, answer = await send(
            service.local + "/api/pairing/local", headers=older, raw=True
        )
        assert status == 426 and "version_mismatch" in answer


@pytest.fixture
def export(tmp_path: Path) -> Path:
    root = tmp_path / "app"
    (root / "_expo/static/js/web").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><title>App</title>")
    (root / "_expo/static/js/web/entry-0123.js").write_text("console.log(1)")
    (tmp_path / "secret.txt").write_text("outside the export")
    (root / "escape.txt").symlink_to(tmp_path / "secret.txt")
    return root


async def test_the_local_entry_serves_the_app_s_export_and_nothing_outside_it(
    paths, owned_addresses, socket_root, export
):
    async with serving(
        host(paths, app=str(export), bind="127.0.0.1", port=0), owned_addresses
    ) as service:
        for path in ("/", "/pair", "/settings/hosts"):
            status, headers, text = await send(service.local + path, raw=True)
            assert status == 200 and "<title>App</title>" in text
            assert headers["Cache-Control"] == "no-store"
            policy = dict(
                part.strip().split(" ", 1) for part in headers["Content-Security-Policy"].split(";")
            )
            assert policy["frame-ancestors"] == "'none'" and policy["script-src"] == "'self'"
            assert policy["object-src"] == "'none'" and policy["base-uri"] == "'none'"
            # Its own origin, and the Hosts a person adds: HTTPS, or HTTP on loopback only.
            assert policy["connect-src"].split() == [
                "'self'",
                "https:",
                "http://127.0.0.1:*",
                "http://localhost:*",
            ]
            assert headers["X-Content-Type-Options"] == "nosniff"
        status, headers, _ = await send(
            service.local + "/_expo/static/js/web/entry-0123.js", raw=True
        )
        assert status == 200 and "immutable" in headers["Cache-Control"]

        for path in (
            "/missing.js",
            "/escape.txt",
            "/%2e%2e/secret.txt",
            "/a/%2e%2e/%2e%2e/secret.txt",
        ):
            status, _, text = await send(URL(service.local + path, encoded=True), raw=True)
            assert status in (400, 404) and "outside the export" not in text
        status, _, text = await send(service.local + "/api/nothing")  # The API's, never a page
        assert status == 404 and "not_found" in text and "<title>" not in text
        # The network entry serves no page.
        status, _, text = await send(service.listen + "/", raw=True)
        assert status == 404 and "<title>" not in text


async def test_a_host_without_an_export_says_so_on_its_local_entry(
    paths, owned_addresses, socket_root
):
    async with serving(host(paths), owned_addresses) as service:
        status, _, text = await send(service.local + "/", raw=True)
        assert status == 404 and "serves no Web App" in text


@pytest.mark.parametrize(
    ("python", "found"),
    [
        ("tree/python", True),  # The build's tree, as its smoke check runs it
        ("prefix/versions/0.7.0-0123456789ab/python", True),  # Installed (a setup env's base too)
        ("AlphaAvatar.app/Contents/Resources/runtime/python", True),  # The macOS application
        ("uv/cpython-3.13.12-linux-x86_64-gnu", False),  # A source checkout's Python
    ],
    ids=["build-tree", "installed", "macos-app", "source-checkout"],
)
def test_the_package_s_export_is_found_beside_its_own_python_however_it_lies(
    tmp_path, monkeypatch, python, found
):
    import sys

    from alphaavatar.host.service.management import service
    from alphaavatar.host.service.management.components.entries import web_app

    base = tmp_path / python
    base.mkdir(parents=True)
    if found:
        share = base.parent / "share" / "alphaavatar"
        (share / "app").mkdir(parents=True)
        (share / "manifest.json").write_text('{"id": "0.7.0-0123456789ab", "release": null}')
        (share / "app" / "index.html").write_text("<!doctype html>")
    monkeypatch.setattr(sys, "base_prefix", str(base))
    assert web_app.bundled() == ((base.parent / "share/alphaavatar/app") if found else None)
    # The build the Host says it runs, from the same manifest.
    built = {"id": "0.7.0-0123456789ab", "release": None} if found else None
    assert service._build() == built

    if found:  # The package's, without its export: none, never another directory
        (base.parent / "share/alphaavatar/app/index.html").unlink()
        assert web_app.bundled() is None


async def test_the_host_application_reports_its_window_and_closes_a_reopened_one_owner_only(
    paths, owned_addresses, socket_root
):
    async with serving(host(paths), owned_addresses) as service:
        # Its window, as the Host application says: what a first device waiting is told.
        status, state = await owner(service, "PUT", "/api/pairing/local/window", {"shown": False})
        assert status == 200 and state["host_window"] == "closed"
        status, _, text = await send(service.local + "/api/pairing/local")
        assert status == 200 and '"host_window":"closed"' in text.replace(" ", "")
        # The first authorization's window: closing leaves it; the close is found by its ID.
        closing = {"operation": "Y2xvc2Utb3BlcmF0aW9uLQ"}
        status, closed = await owner(service, "POST", "/api/pairing/local/close", closing)
        assert status == 200 and closed["window"]["reopened"] is False
        status, found = await owner(
            service, "GET", "/api/pairing/local/operations/Y2xvc2Utb3BlcmF0aW9uLQ"
        )
        assert status == 200 and (found["kind"], found["state"]) == ("close", "done")
        _, status_now = await owner(service, "GET", "/api/host/status")
        assert found["host_id"] == status_now["host_id"]  # The Host that answered
        # An open or close names its operation; one the Host does not know is not found.
        status, refused = await owner(service, "POST", "/api/pairing/local/close", {})
        assert status in (400, 422) and refused["error"]["code"] == "invalid_request"
        status, unknown = await owner(
            service, "GET", "/api/pairing/local/operations/b3Blbi1vcGVyYXRpb24tMQ"
        )
        assert status == 404 and unknown["error"]["code"] == "not_found"

        # None from the local entry: anyone on this computer reaches it.
        for method, path, body in (
            ("PUT", "/api/pairing/local/window", {"shown": True}),
            ("POST", "/api/pairing/local/close", closing),
            ("POST", "/api/pairing/local/open", closing),
            ("GET", "/api/pairing/local/operations/Y2xvc2Utb3BlcmF0aW9uLQ", None),
        ):
            status, _, _ = await send(
                service.local + path, method, json=body, headers=page_headers(service)
            )
            assert status == 401


async def test_a_request_naming_another_host_is_refused_before_anything_runs(
    paths, owned_addresses, socket_root
):
    """Review of 50ea5e3d, items 1 and 2: whoever reaches a socket another Host answers now
    changes nothing there and is told so, never given this Host's answers as the other's."""
    async with serving(host(paths), owned_addresses) as service:
        _, status_now = await owner(service, "GET", "/api/host/status")
        mine = status_now["host_id"]
        other = "b" * 32
        opening = {"operation": "b3Blbi1vcGVyYXRpb24tMQ"}
        status, refused = await owner(
            service, "POST", "/api/pairing/local/open", opening, host=other
        )
        assert status == 421 and refused["error"]["code"] == "other_host"
        # Nothing was done: the operation is unknown here, and a read naming another Host is
        # refused too (never this Host's "not found" given as the other's).
        status, unknown = await owner(
            service, "GET", "/api/pairing/local/operations/b3Blbi1vcGVyYXRpb24tMQ"
        )
        assert status == 404 and unknown["error"]["code"] == "not_found"
        status, refused = await owner(
            service, "GET", "/api/pairing/local/operations/b3Blbi1vcGVyYXRpb24tMQ", host=other
        )
        assert status == 421 and refused["error"]["code"] == "other_host"
        # Naming this Host, or none, it is answered as ever.
        status, opened = await owner(service, "POST", "/api/pairing/local/open", opening, host=mine)
        assert status == 200 and opened["window"]["ended"] is None
        status, found = await owner(
            service, "GET", "/api/pairing/local/operations/b3Blbi1vcGVyYXRpb24tMQ", host=mine
        )
        assert status == 200 and found["host_id"] == mine and found["state"] == "done"
