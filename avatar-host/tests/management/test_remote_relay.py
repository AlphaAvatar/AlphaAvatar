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
"""The relay end to end on loopback: a relay with TLS (a test authority's certificate), a Host's
link (``RelayLink``) with its identity, the Host's TLS entry (its own certificate, pinned by the
device), and a device that tunnels through the relay with ``CONNECT`` and runs TLS to the Host
inside it. What the relay forwards to the Host is recorded: ciphertext only."""

from __future__ import annotations

import asyncio
import contextlib
import datetime
import errno
import ipaddress
import json
import ssl
import time

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from gateway_doubles import closed_port

from alphaavatar.host.service.management.components.remote.enums import RelayState
from alphaavatar.host.service.management.components.remote.relay import (
    RelayLink,
    RelayServer,
    RelayServerConfig,
    context_of,
    link as relay_link,
    server as relay_server,
)
from alphaavatar.host.service.management.components.remote.relay.protocol import (
    link_text,
    service_url,
)
from alphaavatar.host.service.management.security.identity import (
    Documents,
    Identity,
    b64url,
    verify,
)

SECRET = b"secret-the-relay-never-reads"
NOW = datetime.datetime.now(datetime.UTC)


def _issue(path, name, key, issuer_key, issuer, *, ca, ip=None):
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    built = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer or subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - datetime.timedelta(minutes=5))
        .not_valid_after(NOW + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(issuer_key.public_key()),
            critical=False,
        )
    )
    if ca:
        usage = x509.KeyUsage(
            digital_signature=True,
            content_commitment=False,
            key_encipherment=False,
            data_encipherment=False,
            key_agreement=False,
            key_cert_sign=True,
            crl_sign=True,
            encipher_only=False,
            decipher_only=False,
        )
        built = built.add_extension(usage, critical=True)
    if ip is not None:
        names = x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(ip))])
        built = built.add_extension(names, critical=False)
    certificate = built.sign(issuer_key, hashes.SHA256())
    pem = serialization.Encoding.PEM
    (path / f"{name}.crt").write_bytes(certificate.public_bytes(pem))
    (path / f"{name}.key").write_bytes(
        key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )
    return certificate


def _identity() -> Identity:
    key = ec.generate_private_key(ec.SECP256R1())
    spki = key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return Identity(key, spki)


class _Entry:
    """The Host's TLS network entry: answers one request per connection with the secret, and
    echoes the request's own secret header, as a Host answers a paired device."""

    def __init__(self, context: ssl.SSLContext) -> None:
        self.context = context
        self.server: asyncio.Server | None = None

    async def _serve(self, reader, writer) -> None:
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            echoed = b"echo" if SECRET in head else b"none"
            body = SECRET + b" " + echoed
            writer.write(
                b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: "
                + str(len(body)).encode()
                + b"\r\n\r\n"
                + body
            )
            await writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError, ssl.SSLError):
            pass
        finally:
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()

    async def start(self, owned) -> int:
        self.server = await asyncio.start_server(self._serve, "127.0.0.1", 0, ssl=self.context)
        port = self.server.sockets[0].getsockname()[1]
        owned.add(("127.0.0.1", port))
        return port

    async def close(self) -> None:
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()


class _Recorder:
    """Between the relay's streams and the Host's entry: every byte the relay forwards, kept."""

    def __init__(self, entry_port: int) -> None:
        self.entry_port = entry_port
        self.seen = bytearray()
        self.server: asyncio.Server | None = None
        self.tasks: set[asyncio.Task] = set()

    async def _copy(self, reader, writer, record: bool) -> None:
        try:
            while data := await reader.read(65536):
                if record:
                    self.seen.extend(data)
                writer.write(data)
                await writer.drain()
        except (ConnectionError, OSError):
            pass
        finally:
            writer.close()

    async def _serve(self, reader, writer) -> None:
        entry_reader, entry_writer = await asyncio.open_connection("127.0.0.1", self.entry_port)
        await asyncio.gather(
            self._copy(reader, entry_writer, True), self._copy(entry_reader, writer, True)
        )
        for one in (writer, entry_writer):
            with contextlib.suppress(Exception):
                await one.wait_closed()

    async def start(self, owned) -> int:
        self.server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        port = self.server.sockets[0].getsockname()[1]
        owned.add(("127.0.0.1", port))
        return port

    async def close(self) -> None:
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()


async def _until(check, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "not reached in time"
        await asyncio.sleep(0.01)


class World:
    """A relay, a Host linked to it, the Host's entry behind a recorder, and what a device
    trusts: the relay's authority and the Host's certificate."""

    def __init__(self, tmp_path, owned) -> None:
        self.tmp, self.owned = tmp_path, owned
        authority_key = ec.generate_private_key(ec.SECP256R1())
        authority = _issue(tmp_path, "authority", authority_key, authority_key, None, ca=True)
        relay_key = ec.generate_private_key(ec.SECP256R1())
        _issue(
            tmp_path, "relay", relay_key, authority_key, authority.subject, ca=False, ip="127.0.0.1"
        )
        host_key = ec.generate_private_key(ec.SECP256R1())
        self.host_certificate = _issue(tmp_path, "host", host_key, host_key, None, ca=False)
        self.ca = tmp_path / "authority.crt"
        self.identity = _identity()
        self.documents = Documents(self.identity, tmp_path)
        self.changes = 0
        self.relay: RelayServer | None = None
        self.link: RelayLink | None = None

    def config(self, port: int, **settings) -> RelayServerConfig:
        tls = {"certificate": str(self.tmp / "relay.crt"), "key": str(self.tmp / "relay.key")}
        return RelayServerConfig.model_validate(
            {"url": f"https://127.0.0.1:{port}", "listen": "127.0.0.1", "port": port, "tls": tls}
            | settings
        )

    async def start_relay(self, port: int | None = None, **settings) -> int:
        """A relay at ``port`` (a free one when None). A port picked free may be taken for a
        moment as another connection's own (an ephemeral port): bound again a moment later."""
        for _ in range(50):
            chosen = port or await closed_port(self.owned)
            self.owned.add(("127.0.0.1", chosen))
            config = self.config(chosen, **settings)
            assert config.tls is not None
            context = context_of(config.tls.certificate, config.tls.key)
            self.relay = RelayServer(config, context=context)
            try:
                await self.relay.start()
            except OSError as error:
                if error.errno != errno.EADDRINUSE:
                    raise
                await asyncio.sleep(0.05)
                continue
            self.port = chosen
            return chosen
        raise AssertionError("No port to listen on")

    async def document(self) -> tuple[str, str]:
        pin = b64url(
            self.host_certificate.public_key().public_bytes(
                serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
            )
        )
        return await asyncio.to_thread(
            self.documents.document, tls_spki=[pin], routes=[], version="1", protocol="p"
        )

    def changed(self) -> None:
        self.changes += 1

    def make_link(self, *, token: str | None = None, port: int | None = None) -> RelayLink:
        self.link = RelayLink(
            f"https://127.0.0.1:{port or self.port}",
            token=token,
            ca_file=self.ca,
            identity_key=self.identity.identity_key,
            host_id=self.identity.host_id,
            sign=self.identity.sign,
            document=self.document,
            changed=self.changed,
        )
        return self.link

    def device_context(self) -> ssl.SSLContext:
        return ssl.create_default_context(cafile=str(self.ca))

    async def tunnel(self, host_id: str | None = None):
        """A device's tunnel: its CONNECT answered; open, the streams to run TLS on."""
        host_id = host_id or self.identity.host_id
        reader, writer = await asyncio.open_connection(
            "127.0.0.1", self.port, ssl=self.device_context(), server_hostname="127.0.0.1"
        )
        authority = f"{host_id}.relay.invalid:443"
        writer.write(f"CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n\r\n".encode())
        await writer.drain()
        head = await reader.readuntil(b"\r\n\r\n")
        return int(head.split()[1]), reader, writer

    async def through(self) -> bytes:
        """A request to the Host through the relay, TLS end to end, its key pinned."""
        status, reader, writer = await self.tunnel()
        assert status == 200
        try:
            inner = ssl.create_default_context()
            inner.check_hostname = False
            inner.verify_mode = ssl.CERT_NONE  # Pinned below, as the App pins the Host's key
            await writer.start_tls(inner, server_hostname=f"{self.identity.host_id}.relay.invalid")
            served = writer.get_extra_info("ssl_object").getpeercert(binary_form=True)
            assert served == self.host_certificate.public_bytes(serialization.Encoding.DER)
            writer.write(b"GET /hello HTTP/1.1\r\nHost: host\r\nX-Secret: " + SECRET + b"\r\n\r\n")
            await writer.drain()
            return await reader.read()
        finally:
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()

    async def close(self) -> None:
        if self.link is not None:
            await self.link.close()
        if self.relay is not None:
            await self.relay.close()


@pytest.fixture
async def world(tmp_path, owned_addresses, monkeypatch):
    monkeypatch.setattr(relay_link, "BACKOFF", (0.05, 0.2))
    made = World(tmp_path, owned_addresses)
    entry_context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    entry_context.load_cert_chain(tmp_path / "host.crt", tmp_path / "host.key")
    made.entry = _Entry(entry_context)
    made.recorder = _Recorder(await made.entry.start(owned_addresses))
    made.target = ("127.0.0.1", await made.recorder.start(owned_addresses))
    try:
        yield made
    finally:
        await made.close()
        await made.recorder.close()
        await made.entry.close()


async def _linked(world: World, **settings) -> RelayLink:
    await world.start_relay(**settings)
    link = world.make_link(token=settings.get("tokens", [None])[0])
    await link.open(world.target)
    try:
        await _until(lambda: link.status.state == RelayState.LINKED)
    except AssertionError:
        raise AssertionError(f"Not linked: {link.status}") from None
    return link


async def test_a_device_reaches_its_host_through_the_relay_which_sees_only_ciphertext(world):
    link = await _linked(world)
    assert link.route == f"https://127.0.0.1:{world.port}/v1/hosts/{world.identity.host_id}"
    assert world.changes >= 2  # Linking, then linked: the Host reads its routes again

    answered = await world.through()
    assert answered.endswith(SECRET + b" echo")  # The device's secret reached the Host
    assert world.recorder.seen and SECRET not in world.recorder.seen  # Ciphertext only

    # Its document, as the Host published it, for a device to verify with the identity it saved.
    async def read_document():
        reader, writer = await asyncio.open_connection(
            "127.0.0.1", world.port, ssl=world.device_context(), server_hostname="127.0.0.1"
        )
        path = f"/v1/hosts/{world.identity.host_id}/document"
        writer.write(f"GET {path} HTTP/1.1\r\nHost: relay\r\n\r\n".encode())
        answer = await reader.read()
        writer.close()
        await writer.wait_closed()
        return answer

    await _until(lambda: world.identity.host_id in world.relay._documents)
    answer = await read_document()
    assert answer.startswith(b"HTTP/1.1 200")
    body = json.loads(answer.split(b"\r\n\r\n", 1)[1])
    assert verify(world.identity.spki, body["signature"], body["document"].encode())
    assert json.loads(body["document"])["host_id"] == world.identity.host_id


class _Raw:
    """A link made by hand, to see what the relay refuses."""

    def __init__(self, world: World) -> None:
        self.world = world

    async def open(self, host_id: str):
        reader, writer = await asyncio.open_connection(
            "127.0.0.1",
            self.world.port,
            ssl=self.world.device_context(),
            server_hostname="127.0.0.1",
        )
        writer.write(
            f"GET /v1/hosts/{host_id}/link HTTP/1.1\r\nHost: relay\r\nConnection: Upgrade\r\n"
            "Upgrade: alphaavatar-relay-link/1\r\n\r\n".encode()
        )
        await writer.drain()
        head = await reader.readuntil(b"\r\n\r\n")
        assert head.startswith(b"HTTP/1.1 101")
        challenge = json.loads(await reader.readline())["challenge"]
        return reader, writer, challenge

    async def answer(self, writer, reader, message) -> dict:
        writer.write(json.dumps(message).encode() + b"\n")
        await writer.drain()
        return json.loads(await reader.readline())


async def test_a_link_is_refused_for_another_key_a_signature_not_for_this_relay_or_no_token(world):
    token = "operator-token-0123456789"
    await world.start_relay(tokens=[token])
    raw, identity, other = _Raw(world), world.identity, _identity()
    service = service_url(f"https://127.0.0.1:{world.port}")

    def proof(signer, challenge, *, service=service, host_id=identity.host_id, given=token):
        text = link_text(host_id=host_id, service=service, challenge=challenge)
        return {"identity_key": signer.identity_key, "signature": signer.sign(text), "token": given}

    cases = [
        ("host_id", lambda c: proof(other, c)),  # Another key for this host_id
        ("signature", lambda c: proof(identity, c, service="https://elsewhere.example")),
        ("token", lambda c: proof(identity, c, given="wrong-token-0123456789")),
        ("token", lambda c: proof(identity, c, given=None)),
    ]
    for code, made in cases:
        reader, writer, challenge = await raw.open(identity.host_id)
        answered = await raw.answer(writer, reader, made(challenge))
        assert answered["refused"] == code, answered
        assert await reader.read() == b""
        writer.close()
        await writer.wait_closed()
    assert identity.host_id not in world.relay._links

    reader, writer, challenge = await raw.open(identity.host_id)
    assert "linked" in await raw.answer(writer, reader, proof(identity, challenge))
    writer.close()
    await writer.wait_closed()


async def test_a_device_asking_for_a_host_not_linked_or_nothing_the_relay_knows_is_told_so(world):
    await world.start_relay()
    status, _, writer = await world.tunnel("a" * 32)
    assert status == 404
    writer.close()
    await writer.wait_closed()

    for asked in (
        "CONNECT example.org:443 HTTP/1.1",
        "GET /elsewhere HTTP/1.1",
        f"GET /v1/hosts/{'a' * 32}/document HTTP/1.1",
    ):
        reader, writer = await asyncio.open_connection(
            "127.0.0.1", world.port, ssl=world.device_context(), server_hostname="127.0.0.1"
        )
        writer.write(asked.encode() + b"\r\nHost: relay\r\n\r\n")
        answer = await reader.read()
        assert answer.split()[1] in (b"400", b"404"), answer
        writer.close()
        await writer.wait_closed()


async def test_only_a_document_its_linked_host_signed_of_itself_is_kept(world):
    await world.start_relay()
    raw, identity, other = _Raw(world), world.identity, _identity()
    service = service_url(f"https://127.0.0.1:{world.port}")
    reader, writer, challenge = await raw.open(identity.host_id)
    text = link_text(host_id=identity.host_id, service=service, challenge=challenge)
    proof = {"identity_key": identity.identity_key, "signature": identity.sign(text)}
    assert "linked" in await raw.answer(writer, reader, proof)

    own, signature = await world.document()
    foreign = Documents(other, world.tmp / "other")
    (world.tmp / "other").mkdir()
    theirs = await asyncio.to_thread(
        foreign.document, tls_spki=[], routes=[], version="1", protocol="p"
    )

    async def publish(text: str, signature: str) -> dict:
        while True:  # A ping may come first
            answered = await raw.answer(writer, reader, {"document": text, "signature": signature})
            if "ping" not in answered:
                return answered

    assert await publish(own, other.sign(own.encode())) == {"refused": "document"}  # Forged
    assert await publish(*theirs) == {"refused": "document"}  # Another Host's, its own signature
    sequence = json.loads(own)["sequence"]
    assert await publish(own, signature) == {"published": sequence}
    stored = world.relay._documents[identity.host_id]
    assert (stored.text, stored.signature) == (own, signature)
    writer.close()
    await writer.wait_closed()


async def test_closing_the_link_ends_its_streams_and_canceling_the_close_never_abandons_it(world):
    link = await _linked(world)
    status, reader, writer = await world.tunnel()
    assert status == 200
    await _until(lambda: len(link._streams) == 1)

    closing = asyncio.create_task(link.close())
    await asyncio.sleep(0)
    closing.cancel()
    with pytest.raises(asyncio.CancelledError):
        await closing
    assert link._streams == set() and link.status.state == RelayState.OFF
    assert link.route is None
    assert await reader.read() == b""  # The device's tunnel ended with it
    writer.close()
    await writer.wait_closed()
    await _until(lambda: world.identity.host_id not in world.relay._links)
    await link.close()  # Again: nothing to do


async def test_the_link_comes_back_after_the_relay_restarts(world):
    link = await _linked(world)
    port = world.port
    await world.relay.close()
    await _until(lambda: link.status.state == RelayState.LINKING)
    assert link.status.problem and link.route is None

    await world.start_relay(port)
    await _until(lambda: link.status.state == RelayState.LINKED)
    assert (await world.through()).endswith(SECRET + b" echo")


async def test_past_its_limits_the_relay_refuses_and_a_stream_never_opened_times_out(
    world, monkeypatch
):
    monkeypatch.setattr(relay_server, "STREAM_SECONDS", 0.2)
    limits = {"streams_per_host": 1, "connections_per_address": 2, "hosts": 1}
    link = await _linked(world, limits=limits)
    held, _, held_writer = await world.tunnel()
    assert held == 200
    refused, _, writer = await world.tunnel()
    assert refused == 429  # One tunnel to this Host at once
    writer.close()
    await writer.wait_closed()

    # Another Host: one linked at once.
    raw = _Raw(world)
    other = _identity()
    reader, link_writer = await asyncio.open_connection(
        "127.0.0.1", world.port, ssl=world.device_context(), server_hostname="127.0.0.1"
    )
    link_writer.write(
        f"GET /v1/hosts/{other.host_id}/link HTTP/1.1\r\nHost: relay\r\n"
        "Connection: Upgrade\r\nUpgrade: alphaavatar-relay-link/1\r\n\r\n".encode()
    )
    assert (await reader.read()).split()[1] == b"503"
    link_writer.close()
    await link_writer.wait_closed()
    held_writer.close()
    await held_writer.wait_closed()
    await link.close()

    # A Host that never opens the stream asked for: the device is told it timed out.
    reader, raw_writer, challenge = await raw.open(world.identity.host_id)
    service = service_url(f"https://127.0.0.1:{world.port}")
    text = link_text(host_id=world.identity.host_id, service=service, challenge=challenge)
    proof = {"identity_key": world.identity.identity_key, "signature": world.identity.sign(text)}
    assert "linked" in await raw.answer(raw_writer, reader, proof)
    timed, _, writer = await world.tunnel()
    assert timed == 504
    writer.close()
    await writer.wait_closed()
    raw_writer.close()
    await raw_writer.wait_closed()
