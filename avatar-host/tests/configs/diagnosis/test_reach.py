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
from __future__ import annotations

import os
import socket
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from unittest import mock

import pytest

from alphaavatar.host.configs.diagnosis.reach import Unreachable, reach


@pytest.fixture
def loopback(owned_addresses, monkeypatch):
    """Connections made to the servers this test owns on this machine alone, as a client makes
    them (no name to resolve); anything else refused as every test refuses it."""

    def connected(address, timeout=None):
        made = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        made.settimeout(timeout)
        try:
            made.connect(address)
        except BaseException:
            made.close()
            raise
        return made

    monkeypatch.setattr(socket, "create_connection", connected)
    return owned_addresses


@contextmanager
def _listening(answer: bytes | None = None) -> Iterator[tuple[int, list[bytes]]]:
    """A server on this machine: it accepts one connection, records what it is sent, and, given
    ``answer``, answers that once it is sent something."""
    server = socket.create_server(("127.0.0.1", 0))
    heard: list[bytes] = []

    def serve() -> None:
        connection, _ = server.accept()
        with connection:
            connection.settimeout(2)
            try:
                if answer is not None:
                    heard.append(connection.recv(1024))
                    connection.sendall(answer)
                else:
                    heard.append(connection.recv(1024))
            except OSError:
                pass

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    try:
        yield server.getsockname()[1], heard
    finally:
        server.close()
        thread.join(timeout=3)


def test_a_server_that_accepts_is_reached_nothing_asked_of_it(loopback):
    with _listening() as (port, heard):
        loopback.add(("127.0.0.1", port))
        reach(f"http://127.0.0.1:{port}/v1", timeout=2)
    assert heard in ([], [b""])  # Connected, then let go: nothing sent


def test_a_server_not_reached_says_why_never_where(loopback, monkeypatch):
    with socket.create_server(("127.0.0.1", 0)) as closed:
        port = closed.getsockname()[1]
    loopback.add(("127.0.0.1", port))
    with pytest.raises(Unreachable) as refused:
        reach(f"https://127.0.0.1:{port}/", timeout=2)
    assert "no connection" in str(refused.value) and str(port) not in str(refused.value)
    with pytest.raises(Unreachable, match="not an address"):
        reach("ftp://example.invalid/", timeout=2)

    def unresolved(*_, **__):
        raise socket.gaierror("name not known")

    monkeypatch.setattr(socket, "getaddrinfo", unresolved)
    with pytest.raises(Unreachable, match="does not resolve"):
        reach("https://family.livekit.invalid", timeout=2)

    # A lookup that does not answer is bounded too: said not resolved in time.
    held = threading.Event()
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_, **__: held.wait(5))
    with pytest.raises(Unreachable, match="did not resolve in time"):
        reach("https://family.livekit.invalid", timeout=0.2)
    held.set()


def test_through_the_proxy_the_environment_names_by_connect_alone(loopback):
    with _listening(b"HTTP/1.1 200 Connection established\r\n\r\n") as (port, heard):
        loopback.add(("127.0.0.1", port))
        proxy = {"http_proxy": f"http://127.0.0.1:{port}", "no_proxy": ""}
        with mock.patch.dict(os.environ, proxy):
            reach("http://models.example.org:8080/v1", timeout=2)
    assert heard == [
        b"CONNECT models.example.org:8080 HTTP/1.1\r\nHost: models.example.org:8080\r\n\r\n"
    ]

    with _listening(b"HTTP/1.1 403 Forbidden\r\n\r\n") as (port, _):
        loopback.add(("127.0.0.1", port))
        proxy = {"http_proxy": f"http://127.0.0.1:{port}", "no_proxy": ""}
        with mock.patch.dict(os.environ, proxy), pytest.raises(Unreachable, match="proxy did not"):
            reach("http://models.example.org:8080/v1", timeout=2)
