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
"""The segment STT's requests against a transcription server on loopback that answers as
the real one does, an HTTP/1.1 chunked event stream ended by ``data: [DONE]``: their timing,
the connection they keep, the response's rest after the segment's outcome, and the requests
under way at once, each settling its own segment whatever order they end in.

Each segment's audio says which it is (``voice``), so the server answers by segment, never by
the order requests reach it; a gate holds a segment's answer until the test opens it, so that
which request was under way when is shown by events, not by the clock. Tests of the connection
a request leaves to the next one set one request at a time, as they say."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import socket
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterable
from unittest import mock

import openai
import pytest
from pydantic import ValidationError

from alphaavatar.agents.configs.plugins.foundation.voice_config import STTConfig
from alphaavatar.core.media import AudioFrame
from alphaavatar.plugins.voice.stt import openai_segment
from alphaavatar.plugins.voice.stt.openai_segment import OpenAISegmentSTT

ANSWER_AFTER = 0.3  # The server's own time before it answers
FIRST_AFTER = DONE_AFTER = 0.05  # Then to its first event, and from that to the done
LATE_END = 0.1  # A body whose end comes after its [DONE], within the tail's bound
WAV_HEADER = 44  # The WAV the plugin sends: its samples start here
HANG_GUARD = 5


def line(event: dict | str) -> bytes:
    return f"data: {event if isinstance(event, str) else json.dumps(event)}\n\n".encode()


def chunk(data: bytes) -> bytes:
    return f"{len(data):x}\r\n".encode() + data + b"\r\n"


def done(text: str) -> bytes:
    return line({"type": "transcript.text.done", "text": text})


DELTA = line({"type": "transcript.text.delta", "delta": "Hello"})
DONE = done("Hello")
AGAIN = done("Hello again")
FAILED = line({"error": {"message": "the server failed"}})
END = line("[DONE]")
LAST = b"0\r\n\r\n"  # The chunked body's end
STREAM = b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream; charset=utf-8\r\n"
STREAM += b"transfer-encoding: chunked\r\nconnection: keep-alive\r\n\r\n"


class TranscriptionService:
    """A transcription server, keep-alive: each request answered after its wait (``after``),
    its events spaced, as the real one answers. A request's segment is the number its audio
    is filled with; ``answers`` says, segment by segment from 1, how its answer goes on or
    ends: ``end`` (the default), an event and [DONE] split across chunks, a second done, a
    body end that comes late, never or not at all (a cut), a done whose lines CR alone ends
    and nothing after it, a JSON answer, a stream error, or a [DONE] with no done before it.
    ``words`` gives a segment's final its own text; ``gate`` holds a segment's answer."""

    def __init__(
        self,
        *answers: str | dict | list[bytes],
        words: dict[int, str] | None = None,
        after: float = ANSWER_AFTER,
    ) -> None:
        self.answers = dict(enumerate(answers, 1))
        self.words, self.after = words or {}, after
        self.connections = 0
        self.received: dict[int, int] = {}  # When each segment's request came, by segment
        self.bodies: dict[int, bytes] = {}  # Each segment's request body, as sent
        self.ended: dict[int, float] = {}  # When each segment's body end was sent
        self.order: list[tuple[str, int]] = []  # ("received" | "answered", segment) in turn
        self.arrived: defaultdict[int, asyncio.Event] = defaultdict(asyncio.Event)
        self.gates: dict[int, asyncio.Event] = {}

    def gate(self, *segments: int) -> None:
        for segment in segments:
            self.gates[segment] = asyncio.Event()

    def release(self, *segments: int) -> None:
        """Opens these gates, or every gate: what a test holds, its ``finally`` lets go."""
        for segment in segments or tuple(self.gates):
            self.gates[segment].set()

    async def __call__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.connections += 1
        while True:
            try:
                head = await reader.readuntil(b"\r\n\r\n")
            except asyncio.IncompleteReadError:  # The client closed the connection.
                break
            size = next(
                int(field.split(b":", 1)[1])
                for field in head.split(b"\r\n")
                if field.lower().startswith(b"content-length:")
            )
            body = await reader.readexactly(size)
            segment = body[body.index(b"RIFF") + WAV_HEADER]
            self.bodies[segment] = body
            self.received[segment] = time.monotonic_ns()
            self.order.append(("received", segment))
            self.arrived[segment].set()
            if segment in self.gates:
                await self.gates[segment].wait()
            answer = self.answers.get(segment, "end")
            final = done(self.words[segment]) if segment in self.words else DONE
            await asyncio.sleep(self.after)
            if answer == "json" or isinstance(answer, dict):  # A whole transcript at once
                body = json.dumps(answer if isinstance(answer, dict) else {"text": "Hello"})
                body = body.encode()
                writer.write(
                    b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n"
                    + f"content-length: {len(body)}\r\n\r\n".encode()
                    + body
                )
                await writer.drain()
                self.order.append(("answered", segment))
                continue
            writer.write(STREAM)
            if isinstance(answer, list):  # The body's bytes as given, chunk by chunk
                for data in answer:
                    await writer.drain()
                    await asyncio.sleep(0.005)
                    writer.write(chunk(data))
                writer.write(LAST)
                await writer.drain()
                self.ended[segment] = time.monotonic()
                self.order.append(("answered", segment))
                continue
            if answer == "failed":
                writer.write(chunk(FAILED) + chunk(END) + LAST)
                await writer.drain()
                self.order.append(("answered", segment))
                continue
            if answer == "split":  # The events and [DONE] cut mid-way, across chunks
                body = DELTA + final + END
                for cut in zip(
                    (0, 9, len(DELTA) + 20, len(body) - 4),
                    (9, len(DELTA) + 20, len(body) - 4, len(body)),
                    strict=True,
                ):
                    await writer.drain()
                    await asyncio.sleep(0.01)
                    writer.write(chunk(body[slice(*cut)]))
            else:
                first = b"" if answer == "unfinished" else DELTA
                ending = final if first else b""
                if answer == "stall-cr":  # The done's last CR ends its chunk; nothing follows.
                    first, ending = first.replace(b"\n", b"\r"), ending.replace(b"\n", b"\r")
                for gap, data in ((FIRST_AFTER, first), (DONE_AFTER, ending)):
                    await writer.drain()
                    await asyncio.sleep(gap)
                    if data:
                        writer.write(chunk(data))
                if answer != "stall-cr":
                    writer.write(chunk(AGAIN + END if answer == "again" else END))
            await writer.drain()
            self.order.append(("answered", segment))
            if answer in ("stall", "stall-cr"):
                await reader.read()  # Until the client gives the connection up
                break
            if answer == "cut":
                break
            if answer == "late":
                await asyncio.sleep(LATE_END)
            writer.write(LAST)
            await writer.drain()
            self.ended[segment] = time.monotonic()
        writer.close()


async def serve(
    service: TranscriptionService, owned_addresses: set[object]
) -> tuple[asyncio.Server, str]:
    server = await asyncio.start_server(service, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    owned_addresses.add(("127.0.0.1", port))
    return server, f"http://127.0.0.1:{port}/v1"


def number(segment: str) -> int:
    return int(segment.rsplit("-", 1)[1])


async def speak(stream: object, segment: str, *, voice: int | None = None) -> None:
    """Half a second of 16 kHz PCM16 as frames arrive, filled with the segment's number (or
    ``voice``) for the server to tell it by, then its commit."""
    fill = bytes([number(segment) if voice is None else voice]) * 320
    for _ in range(50):
        assert stream.push_frame(AudioFrame(16_000, 1, 160, fill), segment_id=segment)
        await asyncio.sleep(0)
    assert stream.commit_segment(segment)


async def settled(stream: object, segments: Iterable[str]) -> list[tuple]:
    """The outcome events until each of ``segments`` has its own, whatever order they come in:
    (type, segment, text, reason code, when received)."""
    waiting, seen = set(segments), []
    async with asyncio.timeout(HANG_GUARD):
        async for event in stream:
            if event.type.name in ("FINAL_TRANSCRIPT", "ERROR"):
                seen.append(
                    (
                        event.type.name,
                        event.segment_id,
                        event.text,
                        event.reason_code,
                        time.monotonic(),
                    )
                )
                waiting.discard(event.segment_id)
                if not waiting:
                    break
    return seen


async def transcribe(
    stt: OpenAISegmentSTT, *segments: str, then: Callable | None = None
) -> list[tuple]:
    """Each segment spoken and committed back to back; the outcome events until every one of
    them has its own."""
    stream = stt.stream(source_id="microphone")
    for segment in segments:
        await speak(stream, segment)
    seen = await settled(stream, segments)
    if then is not None:
        await then(stream)
    await stream.aclose()
    return seen


async def arrived(service: TranscriptionService, *segments: int) -> None:
    async with asyncio.timeout(2):
        for segment in segments:
            await service.arrived[segment].wait()


def requests(caplog: pytest.LogCaptureFixture) -> dict[str, dict]:
    """Each segment's request, as the plugin timed it, by its segment."""
    found = [r.msg.fields for r in caplog.records if getattr(r.msg, "name", "") == "stt.request"]
    return {fields["segment_id"]: fields for fields in found}


def outcomes(seen: list[tuple]) -> list[tuple[str, str, str | None]]:
    return [event[:3] for event in seen]


def by_segment(seen: list[tuple]) -> dict[str, tuple]:
    return {event[1]: (event[0], event[2], event[3]) for event in seen}


def one_at_a_time(**settings: object) -> OpenAISegmentSTT:
    """A single request at a time: what a test of the connection a request leaves to the next
    one needs, and says so."""
    return OpenAISegmentSTT(
        model="gpt-4o-transcribe", api_key="sk-fictional", max_concurrent_requests=1, **settings
    )


async def test_one_at_a_time_each_request_is_timed_by_its_queue_connection_and_exchange(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService()
    server, url = await serve(service, owned_addresses)
    # Three segments committed back to back, one request at a time: each waits in the queue
    # for the one before, and takes the connection it leaves.
    seen = await transcribe(one_at_a_time(base_url=url), "seg-1", "seg-2", "seg-3")
    server.close()
    await server.wait_closed()

    assert outcomes(seen) == [("FINAL_TRANSCRIPT", f"seg-{n}", "Hello") for n in (1, 2, 3)]
    timed = requests(caplog)
    first, *rest = (timed[f"seg-{n}"] for n in (1, 2, 3))
    assert {t["outcome"] for t in timed.values()} == {"final"}
    # The first opens the connection (plain HTTP: no TLS); each body read to its end past its
    # [DONE], the next two reuse it, with no connect to time: an unset figure is left out.
    assert service.connections == 1
    assert first["reused"] is False and first["connect_ms"] >= 0 and "tls_ms" not in first
    for timing in rest:
        assert timing["reused"] is True and not timing.keys() & {"connect_ms", "tls_ms"}
    for timing in timed.values():
        # The server's wait falls between the audio sent and the answer's headers, and in
        # neither figure counted from those headers: they hold the events' own spacing.
        assert timing["wait_ms"] >= ANSWER_AFTER * 1000 - 5
        assert FIRST_AFTER * 1000 - 5 <= timing["first_event_ms"] < ANSWER_AFTER * 1000
        assert timing["first_event_ms"] + DONE_AFTER * 1000 - 5 <= timing["final_ms"]
        assert timing["final_ms"] < ANSWER_AFTER * 1000
        assert timing["upload_ms"] >= 0
        assert timing["request_limit"] == 1
    # The second segment waited in the queue while the first was answered.
    assert first["queue_ms"] < ANSWER_AFTER * 1000 <= rest[0]["queue_ms"] + 5


@pytest.mark.parametrize("answer", ["split", "again", "late", "stall", "stall-cr", "cut"])
async def test_the_final_goes_out_once_and_the_bodys_rest_never_holds_the_next_segment(
    answer: str, caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService(answer)
    server, url = await serve(service, owned_addresses)
    # One request at a time: the second segment's request follows the first's on the
    # connection the first leaves, or on a new one when the first's is given up.
    seen = await transcribe(one_at_a_time(base_url=url), "seg-1", "seg-2")
    server.close()
    await server.wait_closed()

    # One final for each, the first done's: a second done is not published, and a body that
    # ends late, never or cut is no error of the segment it follows.
    assert outcomes(seen) == [
        ("FINAL_TRANSCRIPT", "seg-1", "Hello"),
        ("FINAL_TRANSCRIPT", "seg-2", "Hello"),
    ]
    timed = requests(caplog)
    first, second = timed["seg-1"], timed["seg-2"]
    assert first["outcome"] == second["outcome"] == "final"
    answered = (ANSWER_AFTER + FIRST_AFTER + DONE_AFTER) * 1000
    if answer in ("split", "again", "late"):  # Read to its end within the bound: kept.
        assert service.connections == 1 and second["reused"] is True
        if answer == "late":  # The final did not wait for the body's end.
            assert service.ended[1] - seen[0][4] >= LATE_END - 0.02
        return
    # The connection whose body did not end is given up; the next segment opens another,
    # held by the tail no longer than its bound.
    assert service.connections == 2 and second["reused"] is False
    assert second["queue_ms"] < answered + openai_segment._TAIL_SEC * 1000 + 150
    if answer in ("stall", "stall-cr"):
        # The final went out as it arrived, the bound's length before its request ended.
        assert seen[0][4] - service.received[1] / 1e9 < answered / 1000 + 0.1
        logged = next(
            r.created
            for r in caplog.records
            if getattr(r.msg, "name", "") == "stt.request" and r.msg.fields["segment_id"] == "seg-1"
        )
        final_at = seen[0][4] - time.monotonic() + time.time()
        assert logged - final_at >= openai_segment._TAIL_SEC - 0.05
        assert second["queue_ms"] >= answered + openai_segment._TAIL_SEC * 1000 - 5


async def test_one_at_a_time_a_close_that_hangs_is_bounded_with_the_tail(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object], monkeypatch: pytest.MonkeyPatch
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    server, url = await serve(TranscriptionService("stall"), owned_addresses)
    real = openai._response.AsyncAPIResponse.close
    stuck: list[int] = []

    async def hangs(self: openai._response.AsyncAPIResponse) -> None:
        stuck[:] = stuck or [id(self)]
        if id(self) in stuck:
            await asyncio.sleep(30)  # The first response will not close, however asked.
        await real(self)

    monkeypatch.setattr(openai._response.AsyncAPIResponse, "close", hangs)
    seen = await transcribe(one_at_a_time(base_url=url), "seg-1", "seg-2")
    server.close()
    await server.wait_closed()

    assert outcomes(seen) == [
        ("FINAL_TRANSCRIPT", "seg-1", "Hello"),
        ("FINAL_TRANSCRIPT", "seg-2", "Hello"),
    ]
    timed = requests(caplog)
    # The stalled body and the close that hung share one bound: the second segment waited
    # for the first's answer and that bound, no more.
    answered = (ANSWER_AFTER + FIRST_AFTER + DONE_AFTER) * 1000
    assert timed["seg-2"]["queue_ms"] < answered + openai_segment._TAIL_SEC * 1000 + 150
    assert timed["seg-1"]["outcome"] == timed["seg-2"]["outcome"] == "final"


async def test_closing_the_stream_in_a_tail_cancels_it_and_releases_its_connection(
    owned_addresses: set[object],
) -> None:
    service = TranscriptionService("stall")
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    closed: list[float] = []

    async def close_in_the_tail(stream: object) -> None:
        await asyncio.sleep(0.05)  # The final is out; the body has not ended.
        began = time.monotonic()
        async with asyncio.timeout(2):  # A cancellation swallowed would hold the close.
            await stream.aclose()
        closed.append(time.monotonic() - began)

    seen = await transcribe(stt, "seg-1", then=close_in_the_tail)
    server.close()
    async with asyncio.timeout(2):  # The server saw its connection closed.
        await server.wait_closed()
    assert outcomes(seen) == [("FINAL_TRANSCRIPT", "seg-1", "Hello")]
    # The cancellation reached the request, whose response was closed: not left to its bound.
    assert closed[0] < openai_segment._TAIL_SEC


NULL_DONE = line({"type": "transcript.text.done", "text": None})
# The real service's line ends in another form: CR alone, a BOM before them, and a Chinese
# final whose UTF-8 bytes are cut between chunks.
CHINESE = "data: " + json.dumps(
    {"type": "transcript.text.done", "text": "你好"}, ensure_ascii=False
)
CR_STREAM = [
    "﻿".encode(),
    CHINESE.encode()[:-7],  # Within the UTF-8 of 你
    CHINESE.encode()[-7:] + b"\r\rdata: [DONE]\r\r",
]


@pytest.mark.parametrize(
    ("answer", "expected", "kept", "logged"),
    [
        ("json", ("FINAL_TRANSCRIPT", "Hello", None), True, "final"),  # whisper-1: no stream
        (CR_STREAM, ("FINAL_TRANSCRIPT", "你好", None), True, "final"),
        ("unfinished", ("ERROR", "", "missing_final"), True, "missing_final"),
        # A final without text is an invalid one, and logged as such: no final time.
        ([DELTA, NULL_DONE + END], ("ERROR", "", "invalid_final"), True, "invalid_final"),
        ({"text": None}, ("ERROR", "", "invalid_final"), True, "invalid_final"),
        # A stream error ends the request there, its body unread: that connection goes.
        ("failed", ("ERROR", "", "provider_error"), False, "no_final"),
    ],
    ids=["json", "cr-bom-utf8", "unfinished", "null-final", "json-null-final", "failed"],
)
async def test_each_answer_settles_its_segment_once_and_the_next_goes_on(
    answer: str | dict | list[bytes],
    expected: tuple,
    kept: bool,
    logged: str,
    caplog: pytest.LogCaptureFixture,
    owned_addresses: set[object],
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService(answer)
    server, url = await serve(service, owned_addresses)
    # One request at a time: whether the answer kept its connection for the next segment.
    seen = await transcribe(one_at_a_time(base_url=url), "seg-1", "seg-2")
    server.close()
    await server.wait_closed()

    kind, text, reason = expected
    assert [(e[0], e[1]) for e in seen] == [(kind, "seg-1"), ("FINAL_TRANSCRIPT", "seg-2")]
    assert (seen[0][2], seen[0][3]) == (text, reason)
    # Read to its end, the answer kept its connection for the next segment.
    timed = requests(caplog)
    assert (service.connections, timed["seg-2"]["reused"]) == (2 - kept, kept)
    # The request's log says what its consumer got: a final time for a valid final alone.
    first = timed["seg-1"]
    assert first["outcome"] == logged
    assert ("final_ms" in first) is (logged == "final")
    # A first event when the server sent one before its outcome: none before a bare [DONE].
    if logged in ("final", "invalid_final"):
        assert first["first_event_ms"] >= 0
    if logged == "missing_final":
        assert "first_event_ms" not in first


async def test_a_request_the_transport_did_not_trace_is_not_counted_as_reused(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object], monkeypatch: pytest.MonkeyPatch
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    server, url = await serve(TranscriptionService(), owned_addresses)
    # A client of the caller's own carries no trace of its connection.
    client = openai.AsyncOpenAI(api_key="sk-fictional", base_url=url, max_retries=0)
    seen = await transcribe(OpenAISegmentSTT(model="gpt-4o-transcribe", client=client), "seg-1")
    await client.close()
    server.close()
    await server.wait_closed()
    assert [event[:2] for event in seen] == [("FINAL_TRANSCRIPT", "seg-1")]

    # A request that failed before the transport took it; one that could not connect.
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        closed = probe.getsockname()[1]
    owned_addresses.add(("127.0.0.1", closed))
    refused = OpenAISegmentSTT(
        model="gpt-4o-transcribe", api_key="sk-fictional", base_url=f"http://127.0.0.1:{closed}/v1"
    )
    seen = await transcribe(refused, "seg-2")
    assert [event[:2] for event in seen] == [("ERROR", "seg-2")]

    def unbuilt(self: object, job: object) -> dict:
        raise RuntimeError("request not built")

    monkeypatch.setattr(openai_segment.OpenAISegmentSTTStream, "_request_kwargs", unbuilt)
    seen = await transcribe(refused, "seg-3")
    assert [event[:2] for event in seen] == [("ERROR", "seg-3")]

    timed = requests(caplog)
    own, refusal, unbuilt_request = timed["seg-1"], timed["seg-2"], timed["seg-3"]
    # Neither untraced request says it reused a connection, nor times one.
    for timing in (own, unbuilt_request):
        assert "reused" not in timing
        assert not timing.keys() & {"connect_ms", "tls_ms", "upload_ms", "wait_ms"}
    assert own["outcome"] == "final" and unbuilt_request["outcome"] == "no_final"
    assert "first_event_ms" not in own and "final_ms" not in own
    # The refused one opened a connection, or tried: it is not counted as reused.
    assert refusal["reused"] is False and refusal["outcome"] == "no_final"
    assert "connect_ms" not in refusal


async def test_the_sdk_prepares_its_transcription_off_the_event_loop_before_any_request(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object], monkeypatch: pytest.MonkeyPatch
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService()
    server, url = await serve(service, owned_addresses)
    prepared: list[tuple[bool, int]] = []
    real = openai_segment._prepare

    def slow(client: openai.AsyncOpenAI) -> None:  # A first import that takes its time
        time.sleep(0.3)
        real(client)
        on_loop = threading.current_thread() is threading.main_thread()
        prepared.append((on_loop, time.monotonic_ns()))

    monkeypatch.setattr(openai_segment, "_prepare", slow)
    ticks: list[float] = []

    async def heartbeat() -> None:
        while True:
            ticks.append(time.monotonic())
            await asyncio.sleep(0.01)

    beating = asyncio.create_task(heartbeat())
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    seen = await transcribe(stt, "seg-1")
    beating.cancel()
    server.close()
    await server.wait_closed()

    assert outcomes(seen) == [("FINAL_TRANSCRIPT", "seg-1", "Hello")]
    # Prepared once, in a thread of its own, the loop running on meanwhile; the request
    # waited for it rather than import on the loop.
    ((on_loop, done_at),) = prepared
    assert not on_loop
    assert max(later - earlier for earlier, later in zip(ticks, ticks[1:], strict=False)) < 0.1
    assert service.received[1] > done_at
    assert requests(caplog)["seg-1"]["queue_ms"] >= 300 - 50


@pytest.mark.parametrize(
    ("language", "prompt", "carried"),
    [
        ("zh", "Keep every sentence.", {"language": "zh", "prompt": "Keep every sentence."}),
        ("auto", None, {}),  # Detection is what the model does unasked: nothing is sent.
        (None, None, {}),
    ],
)
async def test_the_configured_language_and_prompt_are_what_the_request_carries(
    language: str | None, prompt: str | None, carried: dict, owned_addresses: set[object]
) -> None:
    service = TranscriptionService()
    server, url = await serve(service, owned_addresses)
    settings = STTConfig(
        plugin="openai_segment",
        init_config={
            "model": "gpt-4o-transcribe",
            "language": language,
            "prompt": prompt,
            "base_url": url,
        },
    )
    with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "sk-fictional"}):
        seen = await transcribe(settings.get_plugin(), "seg-1")
    server.close()
    await server.wait_closed()

    assert outcomes(seen) == [("FINAL_TRANSCRIPT", "seg-1", "Hello")]
    # The form fields the server got, the audio file apart.
    form = dict(re.findall(rb'name="([^"]+)"\r\n\r\n(.*?)\r\n--', service.bodies[1], re.S))
    form = {name.decode(): value.decode() for name, value in form.items()}
    assert {k: v for k, v in form.items() if k in ("language", "prompt")} == carried
    assert (form["model"], form["stream"]) == ("gpt-4o-transcribe", "true")


def refused(plugin: str, **settings: object) -> list[tuple[object, ...]]:
    """Where the STT ``plugin``'s own schema refuses ``settings``, as its section's plugins
    resolve, before anything is built."""
    from alphaavatar.plugins.voice.stt import OpenAIRealtimeSTTPlugin, OpenAISegmentSTTPlugin

    factory = {"openai_realtime": OpenAIRealtimeSTTPlugin, "openai_segment": OpenAISegmentSTTPlugin}
    with pytest.raises(ValidationError) as found:
        factory[plugin]().read("init_config", settings)
    return [error["loc"] for error in found.value.errors()]


def test_a_setting_its_stt_does_not_take_is_refused_before_it_is_built() -> None:
    """Each implementation's schema holds what it takes: a setting of another's is refused at
    it, before anything is built."""
    assert refused("openai_realtime", prompt="Hi.") == [("prompt",)]
    assert refused("openai_segment", delay="high") == [("delay",)]
    assert refused("openai_segment", model=" ") == [("model",)]


"""Requests under way at once"""


async def test_a_later_segment_goes_out_and_settles_while_an_earlier_one_is_unanswered(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService(words={1: "first words", 2: "second words"}, after=0)
    service.gate(1)
    server, url = await serve(service, owned_addresses)
    stream = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    stream = stream.stream(source_id="microphone")
    try:
        await speak(stream, "seg-1")
        await speak(stream, "seg-2")
        # The second request went out while the first was held unanswered, and settled its
        # own segment with its own words: nothing of the first's.
        await arrived(service, 1, 2)
        assert outcomes(await settled(stream, ["seg-2"])) == [
            ("FINAL_TRANSCRIPT", "seg-2", "second words")
        ]
        assert ("answered", 1) not in service.order
        service.release(1)
        assert outcomes(await settled(stream, ["seg-1"])) == [
            ("FINAL_TRANSCRIPT", "seg-1", "first words")
        ]
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    # Each request kept its own connection: neither waited for the other's.
    timed = requests(caplog)
    assert service.connections == 2 and timed["seg-2"]["reused"] is False
    assert timed["seg-2"]["running_at_commit"] <= 1 and timed["seg-2"]["request_limit"] == 4


async def test_four_requests_go_at_once_by_default_and_a_fifth_waits_for_one_to_end(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService(words={n: f"words {n}" for n in range(1, 6)}, after=0)
    service.gate(1, 2, 3, 4, 5)
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    stream = stt.stream(source_id="microphone")
    try:
        for segment in ("seg-1", "seg-2", "seg-3", "seg-4"):
            await speak(stream, segment)
        await arrived(service, 1, 2, 3, 4)
        await speak(stream, "seg-5")
        # White box: the fifth's job waits in the stream's request queue, not sent.
        async with asyncio.timeout(2):
            while stream._job_q.qsize() != 1:
                await asyncio.sleep(0)
        assert 5 not in service.received

        # One of the four ends: the fifth goes out on its free request, then settles.
        service.release(3)
        await arrived(service, 5)
        assert service.order.index(("answered", 3)) < service.order.index(("received", 5))
        service.release()
        seen = by_segment(await settled(stream, [f"seg-{n}" for n in range(1, 6)]))
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    assert seen == {f"seg-{n}": ("FINAL_TRANSCRIPT", f"words {n}", None) for n in range(1, 6)}
    # The fifth was committed with four requests running and none waiting before it: it
    # waited for a free request, as its log says.
    fifth = requests(caplog)["seg-5"]
    assert (fifth["request_limit"], fifth["running_at_commit"], fifth["waiting_at_commit"]) == (
        4,
        4,
        0,
    )


async def test_five_committed_at_once_the_fifth_records_four_queued_before_it_and_waits(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    # Review of db95db9: committed back to back, before any request began, none was under way
    # at any commit; the fifth had four queued before it, and its log says so.
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService(after=0)
    service.gate(1, 2, 3, 4, 5)
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    stream = stt.stream(source_id="microphone")
    try:
        for n in range(1, 6):  # No await between them: one burst for the stream to take in
            for _ in range(10):
                stream.push_frame(
                    AudioFrame(16_000, 1, 160, bytes([n]) * 320), segment_id=f"seg-{n}"
                )
            assert stream.commit_segment(f"seg-{n}")
        await arrived(service, 1, 2, 3, 4)
        assert 5 not in service.received
        service.release(3)
        await arrived(service, 5)
        assert service.order.index(("answered", 3)) < service.order.index(("received", 5))
        service.release()
        await settled(stream, [f"seg-{n}" for n in range(1, 6)])
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    timed = requests(caplog)
    ahead = [
        (timed[f"seg-{n}"]["running_at_commit"], timed[f"seg-{n}"]["waiting_at_commit"])
        for n in range(1, 6)
    ]
    assert ahead == [(0, 0), (0, 1), (0, 2), (0, 3), (0, 4)]
    assert timed["seg-5"]["request_limit"] == 4


async def test_failed_and_timed_out_requests_settle_their_own_segments_and_the_others_go_on(
    owned_addresses: set[object],
) -> None:
    service = TranscriptionService("failed", words={3: "third words"}, after=0)
    service.gate(2)  # Never answered: its request times out
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(
        model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url, request_timeout_sec=0.5
    )
    stream = stt.stream(source_id="microphone")
    try:
        for segment in ("seg-1", "seg-2", "seg-3"):
            await speak(stream, segment)
        seen = by_segment(await settled(stream, ["seg-1", "seg-2", "seg-3"]))
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    assert seen == {
        "seg-1": ("ERROR", "", "provider_error"),
        "seg-2": ("ERROR", "", "request_timeout"),
        "seg-3": ("FINAL_TRANSCRIPT", "third words", None),
    }


async def test_a_full_request_queue_refuses_only_the_segment_it_cannot_hold(
    owned_addresses: set[object],
) -> None:
    service = TranscriptionService(after=0)
    service.gate(1, 2, 3, 4, 5, 6)
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(
        model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url, request_queue_size=1
    )
    stream = stt.stream(source_id="microphone")
    try:
        for segment in ("seg-1", "seg-2", "seg-3", "seg-4"):
            await speak(stream, segment)
        await arrived(service, 1, 2, 3, 4)
        # Four under way, room for one to wait: the sixth is refused as it is committed.
        await speak(stream, "seg-5")
        await speak(stream, "seg-6")
        assert by_segment(await settled(stream, ["seg-6"])) == {
            "seg-6": ("ERROR", "", "request_queue_full")
        }
        service.release()
        seen = by_segment(await settled(stream, [f"seg-{n}" for n in range(1, 6)]))
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    assert {segment for segment, (kind, _, _) in seen.items() if kind == "FINAL_TRANSCRIPT"} == {
        f"seg-{n}" for n in range(1, 6)
    }
    assert 6 not in service.received


async def test_a_flush_drops_the_open_segment_and_leaves_the_requests_under_way(
    owned_addresses: set[object],
) -> None:
    service = TranscriptionService(words={1: "first words"}, after=0)
    service.gate(1)
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    stream = stt.stream(source_id="microphone")
    try:
        await speak(stream, "seg-1")
        await arrived(service, 1)
        # The second segment's audio, buffered and never committed, then the flush.
        for _ in range(10):
            stream.push_frame(AudioFrame(16_000, 1, 160, bytes([2]) * 320), segment_id="seg-2")
        assert stream.flush()
        assert by_segment(await settled(stream, ["seg-2"])) == {
            "seg-2": ("ERROR", "", "input_flushed")
        }
        service.release(1)
        assert by_segment(await settled(stream, ["seg-1"])) == {
            "seg-1": ("FINAL_TRANSCRIPT", "first words", None)
        }
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    assert 2 not in service.received


async def test_the_end_of_input_drains_every_admitted_request_then_ends_the_stream(
    owned_addresses: set[object],
) -> None:
    service = TranscriptionService(words={n: f"words {n}" for n in range(1, 7)}, after=0)
    service.gate(1, 2, 3, 4, 5, 6)
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    stream = stt.stream(source_id="microphone")
    seen: list[tuple[str, str]] = []
    try:
        for segment in [f"seg-{n}" for n in range(1, 7)]:
            await speak(stream, segment)
        await arrived(service, 1, 2, 3, 4)
        assert stream.end_input()
        assert not stream.commit_segment("seg-7")  # Nothing more is taken.
        # Four under way and two waiting: each is answered, last first, and the stream ends
        # on its own once every one has settled.
        service.release(4, 3, 2, 1, 5, 6)
        async with asyncio.timeout(HANG_GUARD):
            async for event in stream:
                if event.type.name in ("FINAL_TRANSCRIPT", "ERROR"):
                    seen.append((event.type.name, event.segment_id))
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    assert sorted(seen) == [("FINAL_TRANSCRIPT", f"seg-{n}") for n in range(1, 7)]


async def test_a_close_asked_twice_or_cancelled_is_one_and_ends_the_requests_under_way(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    service = TranscriptionService(after=0)
    service.gate(1, 2)
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    stream = stt.stream(source_id="microphone")
    try:
        await speak(stream, "seg-1")
        await speak(stream, "seg-2")
        await arrived(service, 1, 2)
        # Two callers close it; the first is cancelled while it waits. The close is one and
        # still completes: the requests under way end, and so does the stream.
        first = asyncio.create_task(stream.aclose())
        second = asyncio.create_task(stream.aclose())
        await asyncio.sleep(0)
        first.cancel()
        async with asyncio.timeout(2):
            with pytest.raises(asyncio.CancelledError):
                await first
            await second
        assert not stream.commit_segment("seg-3")
        async with asyncio.timeout(2):
            left = [event async for event in stream]
    finally:
        service.release()
        await stream.aclose()
        server.close()
        await server.wait_closed()

    # Ended unanswered: no final for either, each request logged as such.
    assert [e for e in left if e.type.name == "FINAL_TRANSCRIPT"] == []
    timed = requests(caplog)
    assert (timed["seg-1"]["outcome"], timed["seg-2"]["outcome"]) == ("no_final", "no_final")


async def test_two_sources_keep_their_own_segments_and_words(owned_addresses: set[object]) -> None:
    # The same segment names on two sources; each one's audio says whose it is.
    words = {11: "left one", 12: "left two", 21: "right one"}
    service = TranscriptionService(words=words, after=0)
    service.gate(11)  # The left source's first request is still unanswered while the rest go on.
    server, url = await serve(service, owned_addresses)
    stt = OpenAISegmentSTT(model="gpt-4o-transcribe", api_key="sk-fictional", base_url=url)
    left, right = stt.stream(source_id="left"), stt.stream(source_id="right")
    try:
        await speak(left, "seg-1", voice=11)
        await speak(right, "seg-1", voice=21)
        await speak(left, "seg-2", voice=12)
        heard_right = await settled(right, ["seg-1"])
        service.release(11)
        heard_left = await settled(left, ["seg-1", "seg-2"])
    finally:
        service.release()
        await left.aclose()
        await right.aclose()
        server.close()
        await server.wait_closed()

    assert by_segment(heard_right) == {"seg-1": ("FINAL_TRANSCRIPT", "right one", None)}
    assert by_segment(heard_left) == {
        "seg-1": ("FINAL_TRANSCRIPT", "left one", None),
        "seg-2": ("FINAL_TRANSCRIPT", "left two", None),
    }


@pytest.mark.parametrize("value", [0, -1, "2", 1.5, True])
def test_the_request_limit_is_a_whole_number_of_one_or_more(value: object) -> None:
    assert refused("openai_segment", max_concurrent_requests=value) == [
        ("max_concurrent_requests",)
    ]


async def test_the_request_limit_is_a_setting_of_the_segment_stt_alone(
    caplog: pytest.LogCaptureFixture, owned_addresses: set[object]
) -> None:
    assert refused("openai_realtime", max_concurrent_requests=2) == [("max_concurrent_requests",)]

    caplog.set_level(logging.DEBUG, logger="alphaavatar")
    server, url = await serve(TranscriptionService(after=0), owned_addresses)
    settings = STTConfig(
        plugin="openai_segment",
        init_config={"model": "gpt-4o-transcribe", "base_url": url, "max_concurrent_requests": 2},
    )
    with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "sk-fictional"}):
        seen = await transcribe(settings.get_plugin(), "seg-1")
    server.close()
    await server.wait_closed()
    assert outcomes(seen) == [("FINAL_TRANSCRIPT", "seg-1", "Hello")]
    assert requests(caplog)["seg-1"]["request_limit"] == 2


"""Server-sent events"""


async def events(*chunks: str) -> list[str]:
    async def text():
        for piece in chunks:
            yield piece

    return [data async for data in openai_segment._sse(text())]


@pytest.mark.parametrize(
    ("chunks", "found"),
    [
        (["data: a\n\n", "data: b\n\n"], ["a", "b"]),
        (["data: a\r\n\r\ndata: b\r\n\r\n"], ["a", "b"]),
        (["data: a\r\rdata: b\r\r"], ["a", "b"]),
        # A CR at a chunk's end, its LF at the next one's start: one line end, not two.
        (['data: {"x":\r', "\ndata: 1}\r", "\n\r", "\n"], ['{"x":\n1}']),
        (["data: a\r", "", "\ndata: b\r", "", "\n\r"], ["a\nb"]),
        (['data: {"x":\n', "data: 1}\n\n"], ['{"x":\n1}']),
        ([": keep-alive\n", "event: message\nid: 7\nretry: 10\ndata:a\n\n"], ["a"]),
        (["﻿data: a\n\n"], ["a"]),
        # The body's end closes the event it holds, without its blank line.
        (["data: a\n\ndata: [DONE]"], ["a", "[DONE]"]),
        (["data: a\n\ndata: [DONE]\r"], ["a", "[DONE]"]),
        # A line separator inside a JSON string is no line end of the stream's.
        (['data: {"text": "x y\x85z"}\n\n'], ['{"text": "x y\x85z"}']),
    ],
    ids=[
        "lf",
        "crlf",
        "cr",
        "crlf-across-chunks",
        "crlf-across-an-empty-chunk",
        "data-lines",
        "comments-fields",
        "bom",
        "end",
        "end-cr",
        "u2028",
    ],
)
async def test_server_sent_events_are_read_at_each_line_end_the_stream_may_use(
    chunks: list[str], found: list[str]
) -> None:
    assert await events(*chunks) == found
