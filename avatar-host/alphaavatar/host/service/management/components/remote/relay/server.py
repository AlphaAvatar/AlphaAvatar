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
"""The relay: where a device reaches a Host that no direct route reaches, both connecting out to
it, and where a device reads the Host's latest signed document. It splices bytes and keeps
documents; it is trusted with neither identity nor content (``protocol``).

A Host links by proving its identity: the key whose hash is its host_id, signing the relay's
challenge bound to this relay's URL (and, when the operator lists tokens, one of them). A newer
link of the same Host replaces an older one. A device's ``CONNECT`` to a linked Host is told to
the Host over its link; the Host opens a stream for it, and the relay splices the two. A
device's TLS to the Host passes through unread.

Its limits: Hosts linked at once, tunnels per Host, a device address's tunnels and reads at once,
and connections of any kind; past them it answers ``429`` (``503`` for Hosts). Its timeouts: a
head, a Host's answer to its challenge, a Host opening a stream (``504``), a link left idle, a
tunnel with nothing either way (one way busy keeps it), a tunnel's write its reader takes nothing
of. A device's read of a document is open to any page (CORS): it is signed, and public. A Host's
documents are kept in memory, ``keep_days`` after its link ends: a restart
forgets them until each Host links again.
"""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
import logging
import secrets
import ssl
import time
from typing import TYPE_CHECKING, Any

from ....security.identity import b64url, host_id_of, unb64url, verify
from ..schemas import StoredDocument
from .protocol import (
    LINE_LIMIT,
    LINK_UPGRADE,
    STREAM_UPGRADE,
    head,
    host_of_authority,
    line,
    link_text,
    path_of,
    read_head,
    read_line,
    response,
    splice,
)

if TYPE_CHECKING:
    from ..schemas import Head
    from .config import RelayServerConfig

    Stream = tuple[asyncio.StreamReader, asyncio.StreamWriter]

logger = logging.getLogger(__name__)

HEAD_SECONDS = 10.0  # A head, and a TLS handshake
LINK_SECONDS = 10.0  # A Host's answer to its challenge
STREAM_SECONDS = 10.0  # A Host opening a device's stream
LINK_IDLE = 90.0  # A link with nothing from its Host (it answers each ping)
PING_SECONDS = 30.0
TUNNEL_IDLE = 300.0  # A tunnel with nothing either way
TUNNEL_STALL = 60.0  # A tunnel's write taken nothing of (its reader stopped reading)
DOCUMENT_HEADERS = {"Access-Control-Allow-Origin": "*"}  # Signed and public: any page reads it


class _Refused(Exception):
    """A Host's link refused: its code, as the Host is told it."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class _Link:
    """A Host linked: its host_id and key, its link (one message at a time), the tunnels it
    carries, and whether it ended."""

    def __init__(self, host_id: str, spki: bytes, writer: asyncio.StreamWriter) -> None:
        self.host_id, self.spki = host_id, spki
        self._writer = writer
        self._writing = asyncio.Lock()
        self.streams = 0
        self.ended = False

    async def send(self, message: dict[str, Any]) -> None:
        if self.ended:
            raise ConnectionError("The Host's link ended")
        async with self._writing:
            self._writer.write(line(message))
            await self._writer.drain()

    def end(self) -> None:
        self.ended = True
        self._writer.close()


class _Pending:
    """A device's tunnel waiting for its Host's stream: the link it was told on, the stream once
    opened, and the tunnel's end (until which the stream's connection stays open)."""

    def __init__(self, link: _Link) -> None:
        self.link = link
        self.opened: asyncio.Future[Stream] = asyncio.get_running_loop().create_future()
        self.done = asyncio.Event()


def context_of(certificate: str, key: str) -> ssl.SSLContext:
    """The TLS the relay serves: its operator's certificate chain and key, TLS 1.2 at least."""
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(certificate, key)
    return context


class RelayServer:
    """The relay, serving Hosts' links and streams, devices' tunnels and documents."""

    def __init__(self, config: RelayServerConfig, *, context: ssl.SSLContext | None) -> None:
        # Its settings, and the TLS it serves (None: plain, a TLS proxy in front).
        self._config = config
        self._limits = config.limits
        self._context = context

        # The Hosts linked, their documents, and the tunnels waiting for a Host's stream.
        self._links: dict[str, _Link] = {}
        self._documents: dict[str, StoredDocument] = {}
        self._pending: dict[str, _Pending] = {}

        # What it carries at once: connections of any kind, and each device address's.
        self._connections = 0
        self._addresses: dict[str, int] = {}

        # Lifecycle: its listening server and the connections it serves.
        self._server: asyncio.Server | None = None
        self._serving: set[asyncio.Task[None]] = set()

    @property
    def port(self) -> int:
        """The port it listens on (one chosen when its settings say 0)."""
        if self._server is None:
            raise RuntimeError("The relay is not listening")
        return int(self._server.sockets[0].getsockname()[1])

    """Documents"""

    def _prune(self, now: float) -> None:
        """Forget documents whose Host's link ended more than ``keep_days`` ago."""
        keep = self._config.keep_days * 86400
        for host_id, stored in list(self._documents.items()):
            if host_id not in self._links and now - stored.at > keep:
                del self._documents[host_id]

    async def _published(self, link: _Link, message: dict[str, Any]) -> None:
        """Keep a document the linked Host signed of itself, its sequence the highest yet."""
        text, signature = message.get("document"), message.get("signature")
        sequence = None
        if isinstance(text, str) and isinstance(signature, str):
            if verify(link.spki, signature, text.encode("utf-8")):
                with contextlib.suppress(ValueError):
                    document = json.loads(text)
                    own = isinstance(document, dict) and (
                        document.get("host_id"),
                        document.get("identity_key"),
                    ) == (link.host_id, b64url(link.spki))
                    if own and type(document.get("sequence")) is int:
                        sequence = document["sequence"]

        stored = self._documents.get(link.host_id)
        if sequence is None or (stored is not None and sequence < stored.sequence):
            await link.send({"refused": "document"})
            return

        assert isinstance(text, str) and isinstance(signature, str)
        now = time.time()
        self._documents[link.host_id] = StoredDocument(text, signature, sequence, now)
        self._prune(now)
        await link.send({"published": sequence})

    async def _document(self, host_id: str, writer: asyncio.StreamWriter) -> None:
        self._prune(time.time())
        stored = self._documents.get(host_id)
        if stored is None:
            writer.write(response(404, "Not Found", {"error": "no_document"}, DOCUMENT_HEADERS))
        else:
            body = {"document": stored.text, "signature": stored.signature}
            writer.write(response(200, "OK", body, DOCUMENT_HEADERS))
        await writer.drain()

    """Links"""

    def _proved(self, host_id: str, challenge: str, answer: dict[str, Any]) -> bytes:
        """The key a Host's answer proves it holds, for ``host_id``: ``_Refused`` otherwise."""
        key, signature, token = (
            answer.get("identity_key"),
            answer.get("signature"),
            answer.get("token"),
        )
        if not isinstance(key, str) or not isinstance(signature, str):
            raise _Refused("malformed", "An answer names its identity key and signature")
        try:
            spki = unb64url(key)
        except ValueError:
            raise _Refused("malformed", "Not an identity key") from None
        if host_id_of(spki) != host_id:
            raise _Refused("host_id", "This identity key is another host_id's")

        signed = link_text(host_id=host_id, service=self._config.url, challenge=challenge)
        if not verify(spki, signature, signed):
            raise _Refused("signature", "The signature is not this key's over this challenge")
        tokens = self._config.tokens
        if tokens and not (
            isinstance(token, str) and any(hmac.compare_digest(token, kept) for kept in tokens)
        ):
            raise _Refused("token", "This relay links Hosts with one of its operator's tokens")
        return spki

    def _unlinked(self, link: _Link) -> None:
        """A link ended: no longer the Host's (unless a newer one replaced it), its waiting
        tunnels told, its document kept from now."""
        link.end()
        if self._links.get(link.host_id) is link:
            del self._links[link.host_id]
        for pending in self._pending.values():
            if pending.link is link and not pending.opened.done():
                pending.opened.set_exception(ConnectionError("The Host's link ended"))
        if (stored := self._documents.get(link.host_id)) is not None:
            now = time.time()
            self._documents[link.host_id] = StoredDocument(
                stored.text, stored.signature, stored.sequence, now
            )

    async def _consume_pings(self, link: _Link) -> None:
        for count in range(1, 1 << 62):
            await asyncio.sleep(PING_SECONDS)
            await link.send({"ping": count})

    async def _link(
        self, asked: Head, host_id: str, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        if asked.header("upgrade") != LINK_UPGRADE:
            writer.write(response(400, "Bad Request", {"error": "upgrade"}))
            return
        if host_id not in self._links and len(self._links) >= self._limits.hosts:
            writer.write(response(503, "Service Unavailable", {"error": "hosts"}))
            return

        upgraded = {"Connection": "Upgrade", "Upgrade": LINK_UPGRADE}
        writer.write(head("HTTP/1.1 101 Switching Protocols", upgraded))
        challenge = b64url(secrets.token_bytes(32))
        writer.write(line({"challenge": challenge}))
        await writer.drain()
        try:
            async with asyncio.timeout(LINK_SECONDS):
                answer = await read_line(reader)
            spki = self._proved(host_id, challenge, answer)
        except _Refused as refused:
            writer.write(line({"refused": refused.code, "message": str(refused)}))
            await writer.drain()
            return

        link = _Link(host_id, spki, writer)
        if (previous := self._links.get(host_id)) is not None:
            self._unlinked(previous)  # The same Host linked again: the newer link is its own
        self._links[host_id] = link
        pinging = asyncio.create_task(self._consume_pings(link), name="relay_pings")
        try:
            limits = {"streams": self._limits.streams_per_host, "ping": PING_SECONDS}
            await link.send({"linked": limits})
            while True:
                async with asyncio.timeout(LINK_IDLE):
                    message = await read_line(reader)
                if "document" in message:
                    await self._published(link, message)
        finally:
            pinging.cancel()
            await asyncio.gather(pinging, return_exceptions=True)
            self._unlinked(link)

    async def _stream(
        self,
        asked: Head,
        host_id: str,
        stream: str,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        """A Host's stream for a device's tunnel: spliced by the tunnel, open until it ends."""
        pending = self._pending.get(stream)
        if (
            asked.header("upgrade") != STREAM_UPGRADE
            or pending is None
            or pending.link.host_id != host_id
            or pending.opened.done()
        ):
            writer.write(response(404, "Not Found", {"error": "no_stream"}))
            return

        upgraded = {"Connection": "Upgrade", "Upgrade": STREAM_UPGRADE}
        writer.write(head("HTTP/1.1 101 Switching Protocols", upgraded))
        await writer.drain()
        pending.opened.set_result((reader, writer))
        await pending.done.wait()

    """Tunnels"""

    async def _tunnel(
        self, link: _Link, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        """Have the Host open a stream for this device's tunnel, and splice the two."""
        stream = secrets.token_hex(16)
        pending = _Pending(link)
        self._pending[stream] = pending
        link.streams += 1
        try:
            try:
                await link.send({"stream": stream})
                async with asyncio.timeout(STREAM_SECONDS):
                    opened = await pending.opened
            except TimeoutError:
                writer.write(response(504, "Gateway Timeout", {"error": "stream_timeout"}))
                return
            except ConnectionError:
                writer.write(response(503, "Service Unavailable", {"error": "unlinked"}))
                return

            writer.write(head("HTTP/1.1 200 Connection established"))
            await writer.drain()
            await splice((reader, writer), opened, idle=TUNNEL_IDLE, stall=TUNNEL_STALL)
        finally:
            del self._pending[stream]
            link.streams -= 1
            if not pending.opened.done():
                pending.opened.cancel()
            pending.done.set()

    async def _connect(
        self, target: str, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        host_id = host_of_authority(target)
        if host_id is None:
            writer.write(response(400, "Bad Request", {"error": "authority"}))
            return

        link = self._links.get(host_id)
        if link is None:
            writer.write(response(404, "Not Found", {"error": "unlinked"}))
            return
        if link.streams >= self._limits.streams_per_host:
            writer.write(response(429, "Too Many Requests", {"error": "streams"}))
            return
        await self._tunnel(link, reader, writer)

    """Connections"""

    async def _answer(
        self, address: str, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        try:
            async with asyncio.timeout(HEAD_SECONDS):
                asked = await read_head(reader)
        except ValueError:
            writer.write(response(400, "Bad Request", {"error": "head"}))
            return

        method, target, version = asked.first
        path = path_of(target) if method == "GET" else None
        if version != "HTTP/1.1":
            writer.write(response(400, "Bad Request", {"error": "version"}))
        elif path is not None and path[1] == "link":
            await self._link(asked, path[0], reader, writer)
        elif path is not None and path[1] == "stream":
            assert path[2] is not None
            await self._stream(asked, path[0], path[2], reader, writer)
        elif method == "CONNECT" or path is not None:
            # A device's: counted against its address.
            if self._addresses.get(address, 0) >= self._limits.connections_per_address:
                writer.write(response(429, "Too Many Requests", {"error": "address"}))
                return
            self._addresses[address] = self._addresses.get(address, 0) + 1
            try:
                if method == "CONNECT":
                    await self._connect(target, reader, writer)
                else:
                    assert path is not None
                    await self._document(path[0], writer)
            finally:
                self._addresses[address] -= 1
                if not self._addresses[address]:
                    del self._addresses[address]
        else:
            writer.write(response(404, "Not Found", {"error": "path"}))

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        task = asyncio.current_task()
        assert task is not None
        self._serving.add(task)
        peer = writer.get_extra_info("peername")
        address = str(peer[0]) if peer else ""
        try:
            if self._connections < self._limits.connections:
                self._connections += 1
                try:
                    await self._answer(address, reader, writer)
                    await writer.drain()
                finally:
                    self._connections -= 1
        except (ConnectionError, OSError, TimeoutError, ValueError) as error:
            logger.debug("A relay connection ended: %s", error)
        finally:
            self._serving.discard(task)
            writer.close()
            with contextlib.suppress(OSError, TimeoutError):
                async with asyncio.timeout(1.0):
                    await writer.wait_closed()

    """Lifecycle"""

    async def start(self) -> None:
        """Listen, as its settings say."""
        self._server = await asyncio.start_server(
            self._serve,
            self._config.listen,
            self._config.port,
            ssl=self._context,
            ssl_handshake_timeout=HEAD_SECONDS if self._context is not None else None,
            limit=LINE_LIMIT,
        )

    async def close(self) -> None:
        """Stop listening, end every link, tunnel and stream, and wait for them."""
        server, self._server = self._server, None
        if server is not None:
            server.close()
        for link in list(self._links.values()):
            self._unlinked(link)
        serving = list(self._serving)
        for task in serving:
            task.cancel()
        await asyncio.gather(*serving, return_exceptions=True)
        if server is not None:
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(5.0):
                    await server.wait_closed()
