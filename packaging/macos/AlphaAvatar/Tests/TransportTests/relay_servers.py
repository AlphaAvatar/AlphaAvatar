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
"""The servers RelayTransportTests.swift connects the shared transport to, over loopback.

A Host's TLS entry with its own self-signed certificate (``host``, and ``host6`` on IPv6's
loopback), answering any request with one small JSON body, reached by its address or by a name
the workflow points at loopback (DirectRouteTests); and two relays speaking HTTP CONNECT over
TLS, as a relay service does: ``relay``, its certificate signed by the authority the workflow
trusts for the run, and ``rogue``, its certificate signed by one no system trusts. A relay
accepts only ``CONNECT <name>.relay.invalid:443`` and splices it to the Host's entry, carrying
bytes it cannot read. Python's standard library only.

    python3 -I relay_servers.py DIR LOG

DIR holds the certificates (relay_certificates.sh). Once all listen on loopback (127.0.0.1, the
Host's entry on ::1 too), their ports are printed as one JSON line; what each saw is written to
LOG, one JSON object per line, flushed at once: a relay's handshakes and CONNECT lines, and every
byte count the Host's entry received after its handshake (so a test can say nothing reached
it). They run until stdin closes, or LIFETIME at most. Every read is bounded: a head within
WAIT, a tunnel idle in one direction past IDLE ends it.
"""

from __future__ import annotations

import asyncio
import json
import ssl
import sys
import threading
from pathlib import Path

HEAD = 64 * 1024  # The most a request's head may take
WAIT = 15.0  # For a head, or a connection to the Host
IDLE = 60.0  # A tunnel's direction with nothing to carry for this long ends
LIFETIME = 900.0  # The most the servers run, stdin closed or not


class Servers:
    def __init__(self, folder: Path, log: Path) -> None:
        self._folder = folder
        self._log = log.open("a", encoding="utf-8")
        self._host_port = 0

    def _note(self, **event: object) -> None:
        self._log.write(json.dumps(event) + "\n")
        self._log.flush()

    def _context(self, name: str) -> ssl.SSLContext:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(self._folder / f"{name}.pem", self._folder / f"{name}.key")
        return context

    """The Host's entry"""

    @staticmethod
    def _fields(head: bytes) -> dict[str, str]:
        """A request head's fields, their names lowercased; an authorization only as present."""
        fields = {}
        for line in head.split(b"\r\n")[1:]:
            name, colon, value = line.decode("latin-1").partition(":")
            if colon:
                name = name.strip().lower()
                fields[name] = "present" if name == "authorization" else value.strip()
        return fields

    async def _host(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        """One connection to the Host, its handshake done: what it receives counted, then one
        answer to the first request head (its line and fields noted: which client sent it)."""
        self._note(kind="host-handshake")
        head = b""
        try:
            while b"\r\n\r\n" not in head and len(head) < HEAD:
                chunk = await asyncio.wait_for(reader.read(4096), WAIT)
                if not chunk:
                    break
                self._note(kind="host-bytes", count=len(chunk))
                head += chunk
            if b"\r\n\r\n" not in head:
                return
            request = head.split(b"\r\n\r\n", 1)[0]
            line = request.split(b"\r\n", 1)[0].decode("latin-1")
            self._note(kind="host-request", line=line, fields=self._fields(request))
            body = b'{"probe":"host"}'
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                b"Content-Length: %d\r\nConnection: close\r\n\r\n" % len(body) + body
            )
            await writer.drain()
        except (TimeoutError, OSError, ssl.SSLError) as error:
            self._note(kind="host-error", error=type(error).__name__)
        finally:
            writer.close()

    """A relay"""

    @staticmethod
    async def _pump(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            while chunk := await asyncio.wait_for(reader.read(65536), IDLE):
                writer.write(chunk)
                await asyncio.wait_for(writer.drain(), WAIT)
        except (OSError, TimeoutError, ssl.SSLError):
            pass
        finally:
            if writer.can_write_eof():
                writer.write_eof()
            else:
                writer.close()

    def _relay(self, name: str):
        async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            """One device's connection to the relay, its TLS handshake done: a CONNECT to a Host
            behind it spliced to the Host's entry; anything else refused."""
            self._note(kind="relay-handshake", relay=name)
            upstream: asyncio.StreamWriter | None = None
            try:
                head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), WAIT)
                line = head.split(b"\r\n", 1)[0].decode("latin-1")
                self._note(kind="connect", relay=name, line=line)
                parts = line.split()
                if (
                    len(parts) != 3
                    or parts[0] != "CONNECT"
                    or not parts[1].endswith(".relay.invalid:443")
                ):
                    writer.write(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
                    await writer.drain()
                    return
                host_reader, upstream = await asyncio.wait_for(
                    asyncio.open_connection("127.0.0.1", self._host_port), WAIT
                )
                writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                await writer.drain()
                await asyncio.gather(self._pump(reader, upstream), self._pump(host_reader, writer))
            except (
                TimeoutError,
                OSError,
                ssl.SSLError,
                asyncio.IncompleteReadError,
                asyncio.LimitOverrunError,
            ) as error:
                self._note(kind="relay-error", relay=name, error=type(error).__name__)
            finally:
                if upstream is not None:
                    upstream.close()
                writer.close()

        return handle

    """Running"""

    def _failed(self, loop: asyncio.AbstractEventLoop, context: dict) -> None:
        """A failure no handler saw (a TLS handshake refused, say): noted, never fatal."""
        error = context.get("exception")
        self._note(
            kind="loop",
            message=context.get("message"),
            error=type(error).__name__ if error else None,
        )

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        loop.set_exception_handler(self._failed)
        host = await asyncio.start_server(self._host, "127.0.0.1", 0, ssl=self._context("host"))
        self._host_port = host.sockets[0].getsockname()[1]
        host6 = await asyncio.start_server(self._host, "::1", 0, ssl=self._context("host"))
        relay = await asyncio.start_server(
            self._relay("relay"), "127.0.0.1", 0, ssl=self._context("relay")
        )
        rogue = await asyncio.start_server(
            self._relay("rogue"), "127.0.0.1", 0, ssl=self._context("rogue-relay")
        )
        ports = {
            "host": self._host_port,
            "host6": host6.sockets[0].getsockname()[1],
            "relay": relay.sockets[0].getsockname()[1],
            "rogue": rogue.sockets[0].getsockname()[1],
        }
        print(json.dumps(ports), flush=True)

        # Until the test closes stdin (read by a daemon thread: never waited for at exit), or
        # LIFETIME.
        closed = asyncio.Event()

        def wait_for_stdin() -> None:
            sys.stdin.read()
            loop.call_soon_threadsafe(closed.set)

        threading.Thread(target=wait_for_stdin, daemon=True).start()
        try:
            await asyncio.wait_for(closed.wait(), LIFETIME)
        except TimeoutError:
            self._note(kind="lifetime", seconds=LIFETIME)
        for server in (host, host6, relay, rogue):
            server.close()


if __name__ == "__main__":
    asyncio.run(Servers(Path(sys.argv[1]), Path(sys.argv[2])).run())
