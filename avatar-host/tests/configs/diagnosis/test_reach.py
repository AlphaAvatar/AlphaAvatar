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
import time
from collections.abc import Iterator
from contextlib import contextmanager
from unittest import mock

import pytest

from alphaavatar.host.configs.diagnosis.reach import Unreachable, Unverifiable, reach


@pytest.fixture
def loopback(owned_addresses, monkeypatch):
    """Connections made to the servers this test owns on this machine alone, as a client makes
    them (no name to resolve); anything else refused as every test refuses it."""

    def connected(address, timeout=None, source_address=None):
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
def _listening(*answer: bytes) -> Iterator[tuple[int, list[bytes]]]:
    """A server on this machine: it accepts one connection, records what it is sent, and, given
    an ``answer``, answers it once it is sent something, piece by piece as given, a moment
    apart (as a proxy's answer may arrive)."""
    server = socket.create_server(("127.0.0.1", 0))
    heard: list[bytes] = []

    def serve() -> None:
        connection, _ = server.accept()
        with connection:
            connection.settimeout(2)
            try:
                heard.append(connection.recv(1024))
                for piece in answer:
                    connection.sendall(piece)
                    time.sleep(0.05)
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

    # a7c08e6e review: an answer arriving in pieces is read to its end, never taken for none.
    with _listening(b"HTTP/1.1 2", b"00 Connection established\r\n", b"\r\n") as (port, _):
        loopback.add(("127.0.0.1", port))
        proxy = {"http_proxy": f"http://127.0.0.1:{port}", "no_proxy": ""}
        with mock.patch.dict(os.environ, proxy):
            reach("http://models.example.org:8080/v1", timeout=2)


@pytest.mark.parametrize(
    ("answer", "said"),
    [
        (b"HTTP/1.1 502 Bad Gateway\r\n\r\n", None),  # The proxy says it: not reached
        (b"HTTP/1.1 504 Gateway Timeout\r\n\r\n", None),
        (b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n", "credentials"),
        (b"HTTP/1.1 403 Forbidden\r\n\r\n", "did not let it through"),
        (b"SSH-2.0-OpenSSH\r\n\r\n", "as an HTTP proxy"),
    ],
)
def test_a7c08e6e_review_a_proxy_says_a_service_is_not_reached_only_where_it_says_so(
    loopback, answer: bytes, said: str | None
):
    with _listening(answer) as (port, _):
        loopback.add(("127.0.0.1", port))
        proxy = {"http_proxy": f"http://127.0.0.1:{port}", "no_proxy": ""}
        expected = Unreachable if said is None else Unverifiable
        with mock.patch.dict(os.environ, proxy), pytest.raises(expected, match=said or "reach it"):
            reach("http://models.example.org:8080/v1", timeout=2)


@pytest.mark.parametrize(
    ("variable", "proxy"),
    [
        ("https_proxy", "http://user:pass@127.0.0.1:3128"),
        ("https_proxy", "https://127.0.0.1:3128"),
        ("https_proxy", "socks5://127.0.0.1:1080"),
        ("all_proxy", "socks5://127.0.0.1:1080"),  # The one clients read where no other is set
    ],
)
def test_a7c08e6e_review_a_proxy_this_check_does_not_go_through_is_unverifiable_never_reached(
    owned_addresses, variable: str, proxy: str
):
    # Nothing is connected to (any connection is refused as every test refuses it), nothing
    # sent, a proxy's credentials above all.
    with mock.patch.dict(os.environ, {variable: proxy, "no_proxy": ""}):
        for name in ("https_proxy", "http_proxy", "all_proxy"):
            if name != variable:
                os.environ.pop(name, None)
                os.environ.pop(name.upper(), None)
        with pytest.raises(Unverifiable):
            reach("https://models.example.org/v1", timeout=2)


def test_a7c08e6e_re_review_a_proxy_resetting_or_unresolved_says_so_never_the_service(
    loopback, monkeypatch
):
    # Reset as it is asked: whether the service answers, it never said.
    server = socket.create_server(("127.0.0.1", 0))
    port = server.getsockname()[1]
    loopback.add(("127.0.0.1", port))

    def reset() -> None:
        connection, _ = server.accept()
        connection.recv(1024)
        connection.setsockopt(
            socket.SOL_SOCKET, socket.SO_LINGER, b"\x01\x00\x00\x00\x00\x00\x00\x00"
        )
        connection.close()

    thread = threading.Thread(target=reset, daemon=True)
    thread.start()
    proxy = {"http_proxy": f"http://127.0.0.1:{port}", "no_proxy": ""}
    try:
        with mock.patch.dict(os.environ, proxy), pytest.raises(Unverifiable, match="proxy"):
            reach("http://models.example.org:8080/v1", timeout=2)
    finally:
        server.close()
        thread.join(timeout=3)

    # Its proxy's name not resolved: said as the proxy's, never the service's.
    def unresolved(*_, **__):
        raise socket.gaierror("name not known")

    monkeypatch.setattr(socket, "getaddrinfo", unresolved)
    proxy = {"http_proxy": "http://proxy.example.invalid:3128", "no_proxy": ""}
    with mock.patch.dict(os.environ, proxy), pytest.raises(Unreachable, match="its proxy's name"):
        reach("http://models.example.org:8080/v1", timeout=2)


def test_a7c08e6e_review_each_address_of_a_name_is_tried_until_one_answers(loopback, monkeypatch):
    with socket.create_server(("127.0.0.1", 0)) as closed:
        refused = closed.getsockname()[1]
    with _listening() as (port, _):
        loopback.update({("127.0.0.1", refused), ("127.0.0.1", port)})
        found = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", refused)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port)),
        ]
        monkeypatch.setattr(socket, "getaddrinfo", lambda *_, **__: found)
        reach("http://models.example.org/v1", timeout=2)

    # None answering: not reached, as the last one said.
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_, **__: found[:1])
    with pytest.raises(Unreachable, match="no connection was made"):
        reach("http://models.example.org/v1", timeout=2)


def test_a7c08e6e_review_the_tools_declare_what_they_reach_each_mcp_server_by_its_name(
    tmp_path, monkeypatch
):
    from alphaavatar.host.configs import create_bundle, load_application, select_configuration
    from alphaavatar.host.configs.diagnosis.reach import services
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    paths = ApplicationPaths.from_root(tmp_path / "home")
    with mock.patch.dict(os.environ, {"ALPHAAVATAR_HOME": str(paths.root)}):
        create_bundle(paths, "alpha", avatar_id="alpha", make_default=True)
        (paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml").write_text(
            "mcp:\n  plugin: default\n  servers:\n"
            "    docs:\n      url: https://mcp.invalid/\n"
            "    code:\n      url: https://code.invalid/mcp\n"
            "deepresearch:\n  plugin: default\n"
        )
        config = load_application(select_configuration(None, ()), ())
        found = {one.address.url: one for one in services(config)}

    # Each server the settings name, a server of one's own (shown by its host, repaired there).
    for url, name in (("https://mcp.invalid/", "docs"), ("https://code.invalid/mcp", "code")):
        assert found[url].address.server and found[url].address.title == name
        # c2c5115c review: by the setting its URL is written at, where it is repaired.
        assert found[url].readers == (f"tools.mcp.servers.{name}.url",)
    # DeepResearch's own service, as its client reaches it.
    from alphaavatar.plugins.deepresearch import TAVILY_ADDRESS

    tavily = found[TAVILY_ADDRESS]
    assert not tavily.address.server  # Its provider's own: nothing in the settings repairs it
    assert all(reader.startswith("tools.deepresearch.") for reader in tavily.readers)


@contextmanager
def _counting(answer: bytes) -> Iterator[tuple[int, list[bytes]]]:
    """A server on this machine taking every connection: each one's first line recorded (empty
    for one that sent nothing), ``answer`` sent once it said something, then closed."""
    server = socket.create_server(("127.0.0.1", 0))
    server.settimeout(0.2)
    heard: list[bytes] = []
    stopping = threading.Event()

    def serve() -> None:
        while not stopping.is_set():
            try:
                connection, _ = server.accept()
            except OSError:
                continue
            with connection:
                connection.settimeout(2)
                said = b""
                try:
                    while b"\r\n\r\n" not in said and (chunk := connection.recv(1024)):
                        said += chunk
                    if said:
                        connection.sendall(answer)
                except OSError:
                    pass
                heard.append(said.split(b"\r\n", 1)[0])

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    try:
        yield server.getsockname()[1], heard
    finally:
        stopping.set()
        thread.join(timeout=3)
        server.close()


def test_c2c5115c_review_no_proxy_by_host_and_port_takes_the_route_the_clients_take(loopback):
    """The check goes directly, or through the proxy, wherever a client reaching the service
    (httpx, as its providers' clients) does in the same environment: NO_PROXY by host and port."""
    import httpx

    ok = b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    with (
        _counting(ok) as (service, reached),
        _counting(b"HTTP/1.1 502 Bad Gateway\r\n\r\n") as (proxy, proxied),
    ):
        loopback.update({("127.0.0.1", service), ("127.0.0.1", proxy)})
        url = f"http://127.0.0.1:{service}/v1"
        cases = [
            (f"127.0.0.1:{service}", True),  # The service's host and port: direct
            (f"127.0.0.1:{service + 1}", False),  # Another port of the same host: proxied
            ("127.0.0.1", True),  # The host, any port
            (f"example.org,127.0.0.1:{service}", True),
        ]
        for entries, direct in cases:
            environment = {"http_proxy": f"http://127.0.0.1:{proxy}", "no_proxy": entries}
            with mock.patch.dict(os.environ, environment):
                for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "all_proxy"):
                    os.environ.pop(name, None)
                reached.clear()
                proxied.clear()
                with httpx.Client(trust_env=True, timeout=2) as client:
                    client.get(url)
                by_client = (len(reached), len(proxied))
                try:
                    reach(url, timeout=2)
                except Unreachable:
                    pass  # Through the proxy, which says it could not reach it
                time.sleep(0.3)  # Each connection recorded
            assert by_client == ((1, 0) if direct else (0, 1)), entries
            assert (len(reached), len(proxied)) == ((2, 0) if direct else (0, 2)), entries


@pytest.mark.parametrize(
    "answer",
    [
        b"HTTP/1.1 200 Connection established\r\n" + b"X-Pad: " + b"a" * 9000 + b"\r\n\r\n",
        b"HTTP/1.1 200 Connection established\r\nX-Pad: unended",  # Then closed
        b"HTTP/1.1 200 Connection established\r\nnot a header\r\n\r\n",
        b"HTTP/1.1 2000 Connection established\r\n\r\n",
    ],
)
def test_c2c5115c_review_a_proxy_answer_not_whole_or_not_http_is_unverifiable_never_through(
    loopback, answer: bytes
):
    with _listening(answer) as (port, _):
        loopback.add(("127.0.0.1", port))
        proxy = {"http_proxy": f"http://127.0.0.1:{port}", "no_proxy": ""}
        with mock.patch.dict(os.environ, proxy), pytest.raises(Unverifiable):
            reach("http://models.example.org:8080/v1", timeout=2)
