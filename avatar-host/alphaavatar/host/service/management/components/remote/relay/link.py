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
"""The Host's link to the relay service its settings name (``management.relay``), while remote
access allows it: where devices reach the Host when no direct route does.

The Host connects out to the relay over TLS (verified against the system's certificate
authorities, or only the ``ca`` its settings name; never unverified), proves its identity
(``protocol``) and keeps the link, linking again after a failure (or any end) later each time
(1 s to 60 s, jittered; from 1 s again once it linked), however many times it failed. Linked, it
publishes its relay route and its signed document there: at once, whenever the Host's document
changes (``refresh``), when it differs from the one the relay took (checked every 5 minutes), and
every few hours; a document that could not be made or was refused is tried again, later each
time. Each stream the relay asks for, a device's tunnel, is spliced to the Host's own network
entry (``target``), so the device's TLS ends at the Host: the relay passes ciphertext.

A relay is never where an identity comes from: devices verify the Host's document and its TLS
key as on any route. Its route is published only while linked.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import ssl
import time
from collections import deque
from dataclasses import replace
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from alphaavatar.core.cleanup import wait_for_cleanup

from ..enums import RelayState
from ..schemas import RelayStatus
from .protocol import (
    LINE_LIMIT,
    LINK_UPGRADE,
    STREAM_ID,
    STREAM_UPGRADE,
    head,
    line,
    link_text,
    read_head,
    read_line,
    route_of,
    service_url,
    splice,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Coroutine
    from pathlib import Path
    from typing import Any

logger = logging.getLogger(__name__)

CONNECT_SECONDS = 10.0  # Connecting to the relay, TLS and the answer to an upgrade
LINK_IDLE = 90.0  # A link with nothing from the relay (it pings every 30 s)
TUNNEL_IDLE = 300.0  # A stream with nothing either way
TUNNEL_STALL = 60.0  # A stream's write taken nothing of (its reader stopped reading)
BACKOFF = (1.0, 60.0)  # Linking again after a failure: from, to
PUBLISH_RETRY = (1.0, 60.0)  # A document that could not be made, made again: from, to
PUBLISH_GAP = 1.0  # Between two publications of the document
CHECK_DOCUMENT = 300.0  # The Host's document compared with the one the relay took, this often
REPUBLISH = 6 * 3600.0  # The document published again, before the relay's copy expires
DOUBLINGS = 30  # A backoff doubles this many times at most: never an overflow, however many


class _Refused(Exception):
    """The relay answered, and refused: its answer, in words."""


def _later(failures: int, bounds: tuple[float, float]) -> float:
    """How long after ``failures`` in a row (1: the first): from ``bounds[0]``, doubling up to
    ``bounds[1]``, jittered (no secret)."""
    low, high = bounds
    ceiling = min(high, low * 2.0 ** min(max(failures, 1) - 1, DOUBLINGS))
    return ceiling / 2 + random.uniform(0, ceiling / 2)


class RelayLink:
    """The Host's link to its relay: linked again after failures, its streams spliced to the
    Host's entry, its document published there; ``status`` and ``route`` say how it stands."""

    def __init__(
        self,
        service: str,
        *,
        token: str | None,
        ca_file: Path | None,
        identity_key: str,
        host_id: str,
        sign: Callable[[bytes], str],
        document: Callable[[], Awaitable[tuple[str, str]]],
        changed: Callable[[], None],
    ) -> None:
        # The relay, what the Host proves itself with, its document, and whom it tells.
        self._service = service_url(service)
        self._token, self._ca_file = token, ca_file
        self._identity_key, self._host_id, self._sign = identity_key, host_id, sign
        self._document, self._changed = document, changed

        # How it stands, the Host's entry each stream is spliced to, and the link's failures in
        # a row (none once it links).
        self._status = RelayStatus(RelayState.OFF, self._service)
        self._target: tuple[str, int] | None = None
        self._failures = 0

        # The document over the current link: the last one made (``_current``; None once the
        # Host's changed, until made again), those sent and not yet answered (in order), the
        # one the relay took and when, when one was last sent, and what is wrong now (None once
        # the relay holds the document the Host publishes now; what went wrong before is logged).
        self._current: str | None = None
        self._sent: deque[str] = deque()
        self._taken: str | None = None
        self._taken_at: float | None = None
        self._sent_at = 0.0
        self._publish_problem: str | None = None

        # What runs: the link, the streams it carries, and the document wanted published.
        self._linking: asyncio.Task[None] | None = None
        self._streams: set[asyncio.Task[None]] = set()
        self._publish = asyncio.Event()
        self._closing: asyncio.Task[None] | None = None

    @property
    def status(self) -> RelayStatus:
        """How it stands now; linked, with its document: when the relay confirmed taking the one
        the Host publishes now (None until it did), and what keeps it from the relay now (None
        once the relay holds it)."""
        if self._status.state != RelayState.LINKED:
            return self._status
        current = self._current is not None and self._current == self._taken
        published_at = self._taken_at if current else None
        return replace(
            self._status, published_at=published_at, publish_problem=self._publish_problem
        )

    @property
    def route(self) -> str | None:
        """The relay route the Host publishes: only while linked."""
        return self._status.route

    @staticmethod
    def _backoff(failures: int) -> float:
        return _later(failures, BACKOFF)

    def _set(self, state: RelayState, problem: str | None = None) -> None:
        """Stand as ``state`` (the route published only when linked), telling the Host when
        that changes."""
        route = route_of(self._service, self._host_id) if state == RelayState.LINKED else None
        if (self._status.state, self._status.problem, self._status.route) == (
            state,
            problem,
            route,
        ):
            return
        self._status = RelayStatus(state, self._service, route, problem, time.time())
        self._changed()

    """Connections"""

    def _context(self) -> ssl.SSLContext:
        """TLS to the relay, verified: the ``ca`` named, else the system's and certifi's."""
        if self._ca_file is not None:
            return ssl.create_default_context(cafile=str(self._ca_file))

        import certifi

        context = ssl.create_default_context()
        context.load_verify_locations(certifi.where())
        return context

    async def _upgraded(
        self, path: str, upgrade: str
    ) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        """A connection to the relay at ``path``, upgraded to ``upgrade``: ``_Refused`` when
        the relay answers otherwise."""
        parts = urlsplit(self._service)
        host, port = parts.hostname or "", parts.port or 443
        async with asyncio.timeout(CONNECT_SECONDS):
            reader, writer = await asyncio.open_connection(
                host, port, ssl=self._context(), server_hostname=host, limit=LINE_LIMIT
            )
            try:
                authority = parts.netloc
                asked = {"Host": authority, "Connection": "Upgrade", "Upgrade": upgrade}
                writer.write(head(f"GET {path} HTTP/1.1", asked))
                await writer.drain()
                answered = await read_head(reader)
                _, status, reason = answered.first
                if status != "101" or answered.header("upgrade") != upgrade:
                    raise _Refused(f"The relay answered {status} {reason}")
            except BaseException:
                writer.close()
                raise
        return reader, writer

    """Streams"""

    def _stream_done(self, task: asyncio.Task[None]) -> None:
        self._streams.discard(task)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.debug("A relayed stream ended: %s", error)

    async def _relayed(self, stream: str) -> None:
        """Open the stream the relay asked for, and splice it to the Host's entry."""
        assert self._target is not None
        path = f"/v1/hosts/{self._host_id}/streams/{stream}"
        relayed = await self._upgraded(path, STREAM_UPGRADE)
        try:
            async with asyncio.timeout(CONNECT_SECONDS):
                entry = await asyncio.open_connection(*self._target)
        except BaseException:
            relayed[1].close()
            raise
        await splice(relayed, entry, idle=TUNNEL_IDLE, stall=TUNNEL_STALL)

    def _spawn(self, work: Coroutine[Any, Any, None]) -> None:
        task = asyncio.create_task(work, name="relay_stream")
        self._streams.add(task)
        task.add_done_callback(self._stream_done)

    """Publishing"""

    def _settle(self) -> None:
        """Once the relay confirmed taking the very document the Host publishes now, nothing
        is wrong now: a failure before it is history (logged when it happened), never the
        current state. A document made or sent, not yet confirmed, settles nothing."""
        if self._publish_problem is None or self._current is None:
            return
        if self._current == self._taken:
            logger.info("Relay %s: the Host's document is with the relay again", self._service)
            self._publish_problem = None

    def _answered(self, taken: bool) -> None:
        """The relay answered the oldest document sent: ``taken``, or refused (then tried again
        at the next check)."""
        if not self._sent:
            return
        content = self._sent.popleft()
        if taken:
            self._taken, self._taken_at = content, time.time()
            self._settle()
        else:
            self._publish_problem = "The relay refused the Host's document"
            logger.warning("Relay %s: %s", self._service, self._publish_problem)

    async def _consume_publications(
        self, writer: asyncio.StreamWriter, writing: asyncio.Lock
    ) -> None:
        """Publish the Host's document over this link: when wanted (``refresh``), when it
        differs from the one the relay took (checked every ``CHECK_DOCUMENT``), and every
        ``REPUBLISH``; at most once a second. One that could not be made is made again later
        each time. A link that cannot take it has failed: that ends this, and the link."""
        failures = 0
        while True:
            if failures:
                await asyncio.sleep(_later(failures, PUBLISH_RETRY))
            else:
                with contextlib.suppress(TimeoutError):
                    async with asyncio.timeout(CHECK_DOCUMENT):
                        await self._publish.wait()
            self._publish.clear()

            try:
                content, signature = await self._document()
            except Exception as error:  # Made again later: never the end of publishing
                failures += 1
                self._publish_problem = f"The Host's document could not be made: {error}"
                logger.warning("Relay %s: %s", self._service, self._publish_problem)
                continue
            failures, self._current = 0, content
            self._settle()  # Made again as the relay holds it: nothing to send, nothing wrong
            if content == self._taken and time.monotonic() - self._sent_at < REPUBLISH:
                continue

            async with writing:
                self._sent.append(content)
                writer.write(line({"document": content, "signature": signature}))
                await writer.drain()
            self._sent_at = time.monotonic()
            await asyncio.sleep(PUBLISH_GAP)

    @staticmethod
    def _publishing_done(writer: asyncio.StreamWriter, task: asyncio.Task[None]) -> None:
        """Publishing ended other than by the link's end: the link is ended too, and linked
        again (publishing again)."""
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.info("The relay link could not take the Host's document: %s", error)
            writer.close()

    """Linking"""

    async def _linked(self) -> None:
        """Link to the relay and keep the link until it ends: ``_Refused`` when the relay
        refuses it."""
        reader, writer = await self._upgraded(f"/v1/hosts/{self._host_id}/link", LINK_UPGRADE)
        publishing: asyncio.Task[None] | None = None
        try:
            async with asyncio.timeout(CONNECT_SECONDS):
                challenge = (await read_line(reader)).get("challenge")
                if not isinstance(challenge, str):
                    raise _Refused("The relay sent no challenge")
                signed = link_text(
                    host_id=self._host_id, service=self._service, challenge=challenge
                )
                proof = {
                    "identity_key": self._identity_key,
                    "signature": self._sign(signed),
                    "token": self._token,
                }
                writer.write(line(proof))
                await writer.drain()
                answer = await read_line(reader)
            if "linked" not in answer:
                raise _Refused(f"The relay refused the link: {answer.get('refused', answer)}")

            # Linked: its failures forgotten, and nothing of a former link's document kept (a
            # relay restarted has none): published at once.
            self._failures = 0
            self._sent.clear()
            self._taken = self._taken_at = self._publish_problem = None
            self._set(RelayState.LINKED)
            writing = asyncio.Lock()
            self._publish.set()
            publishing = asyncio.create_task(
                self._consume_publications(writer, writing), name="relay_publish"
            )
            publishing.add_done_callback(lambda task: self._publishing_done(writer, task))
            while True:
                async with asyncio.timeout(LINK_IDLE):
                    message = await read_line(reader)
                stream = message.get("stream")
                if isinstance(stream, str) and STREAM_ID.fullmatch(stream):
                    self._spawn(self._relayed(stream))
                elif "ping" in message:
                    async with writing:
                        writer.write(line({"pong": message["ping"]}))
                        await writer.drain()
                elif "published" in message or "refused" in message:
                    self._answered("published" in message)
        finally:
            if publishing is not None:
                publishing.cancel()
                await asyncio.gather(publishing, return_exceptions=True)
            writer.close()

    def _linking_done(self, task: asyncio.Task[None]) -> None:
        """Linking never ends but by ``close``: ended otherwise, it says so (not linking), and
        the owner's next ``open`` links again."""
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.error("The relay link stopped: %s", error, exc_info=error)
            self._set(RelayState.UNAVAILABLE, f"The relay link stopped: {error}")

    async def _consume_link(self) -> None:
        """Link, and link again after each end or failure, later each time (from the first
        again once linked): whatever failed, linking goes on."""
        while True:
            try:
                await self._linked()
                problem = "The relay ended the link"
            except (_Refused, ConnectionError, OSError, TimeoutError, ValueError) as error:
                problem = str(error) or type(error).__name__
            except Exception as error:  # Not expected: said, and linked again all the same
                logger.warning("Relay %s: the link failed", self._service, exc_info=error)
                problem = str(error) or type(error).__name__
            self._failures += 1
            logger.info("Relay %s: %s", self._service, problem)
            self._set(RelayState.LINKING, problem)
            await asyncio.sleep(self._backoff(self._failures))

    def refresh(self) -> None:
        """The Host's document changed: published again soon, while linked (said not to be
        with the relay until it is)."""
        self._current = None
        self._publish.set()

    """Lifecycle"""

    async def _close(self) -> None:
        linking, self._linking = self._linking, None
        tasks = [*([linking] if linking is not None else []), *self._streams]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._set(RelayState.OFF)

    async def open(self, target: tuple[str, int]) -> None:
        """Link (in the background), each stream spliced to ``target``, the Host's own TLS
        network entry. Linking already: its streams go to ``target`` from now."""
        self._target = target
        if self._closing is not None:
            await wait_for_cleanup(self._closing)
        if self._linking is not None and not self._linking.done():
            return

        self._failures = 0
        self._set(RelayState.LINKING)
        self._linking = asyncio.create_task(self._consume_link(), name="relay_link")
        self._linking.add_done_callback(self._linking_done)

    async def close(self) -> None:
        """Unlink and end every stream, waiting for them: whatever happens to the caller, the
        cleanup goes on. Closed already, or never opened: nothing to do."""
        if self._closing is None or self._closing.done():
            self._closing = asyncio.create_task(self._close(), name="relay_close")
        await wait_for_cleanup(self._closing)
