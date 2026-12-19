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
"""The user's words over LiveKit: sent in the order spoken whichever transcript ended first,
each with its own speech's media time, in both protocols alike. The room is a stand-in that
keeps what each protocol was given; Core and the output are production code."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from livekit import rtc

from alphaavatar.core.env import EnvObservation
from alphaavatar.core.env.schemas import PerceptionSegmentRef
from alphaavatar.core.media import TextPayload
from alphaavatar.core.perception import PerceptionRuntime
from alphaavatar.core.perception.enums import (
    MediaModality,
    MediaSourceKind,
    MediaSourceState,
    PerceptionStreamKind,
)
from alphaavatar.core.perception.schemas import MediaSourceStateEvent
from alphaavatar.core.time import RuntimeTimeRange
from alphaavatar.rtc.livekit.transcript.user import LiveKitUserTranscriptOutput

HANG_GUARD = 5
DEVICE, TRACK = "web-user", "TR_microphone"


class Writer:
    def __init__(self, sent: list[dict], attributes: dict[str, str]) -> None:
        self.sent, self.opened, self.text = sent, attributes, ""

    async def write(self, text: str) -> None:
        self.text += text

    async def aclose(self, *, attributes: dict[str, str]) -> None:
        self.sent.append({"text": self.text, "opened": self.opened, "closed": attributes})


class Room:
    """What the output reaches of a LiveKit room: the user's microphone track, and the local
    participant that sends text streams and legacy transcriptions, kept in turn."""

    def __init__(self) -> None:
        self.streams: list[dict] = []
        self.legacy: list[rtc.TranscriptionSegment] = []
        self.sent = asyncio.Event()
        publication = SimpleNamespace(kind=rtc.TrackKind.KIND_AUDIO, track=object())
        self.remote_participants = {
            DEVICE: SimpleNamespace(track_publications={TRACK: publication})
        }
        self.local_participant = SimpleNamespace(
            stream_text=self._stream_text, publish_transcription=self._publish_transcription
        )

    async def _stream_text(self, *, topic: str, sender_identity: str, attributes: dict) -> Writer:
        assert (topic, sender_identity) == ("lk.transcription", DEVICE)
        return Writer(self.streams, attributes)

    async def _publish_transcription(self, transcription: rtc.Transcription) -> None:
        self.legacy.extend(transcription.segments)
        self.sent.set()


class Session:
    """Core's perception for one user's microphone, and its spoken segments one second each,
    a pause between, transcribed in whatever order their requests end."""

    def __init__(self) -> None:
        maxlens = dict.fromkeys(PerceptionStreamKind, 256)
        self.perception = PerceptionRuntime(session_id="session", stream_maxlens=maxlens)
        self.microphone = self.perception.next_source("microphone")
        self.speech = self.perception.next_source("router:speech:microphone")
        self.transcripts = self.perception.next_source("router:transcript:microphone")
        self.perception.publish_source_state(
            MediaSourceStateEvent(
                source=self.microphone,
                modality=MediaModality.AUDIO,
                source_kind=MediaSourceKind.MICROPHONE,
                state=MediaSourceState.STARTED,
                device_id=DEVICE,
                metadata={"rtc_backend": "livekit", "track_sid": TRACK},
            )
        )
        self.spans: dict[PerceptionSegmentRef, RuntimeTimeRange] = {}

    def close(self, name: str) -> PerceptionSegmentRef:
        segment = PerceptionSegmentRef(self.speech, name)
        start = self.perception.started_at.shifted(1.0 + 2.0 * len(self.spans))
        self.spans[segment] = RuntimeTimeRange(start, start.shifted(1.0))
        self.perception.publish_observation(
            EnvObservation.speech_segment(
                time_range=self.spans[segment], source=self.speech, segment=segment
            )
        )
        return segment

    def final(self, segment: PerceptionSegmentRef, words: str) -> None:
        self.perception.publish_observation(
            EnvObservation.transcript_segment(
                time_range=self.spans[segment],
                source=self.transcripts,
                segment=segment,
                device_id=DEVICE,
                payload=TextPayload.create(text=words),
                metadata={"input_source": self.microphone.to_dict()},
            )
        )

    def unavailable(self, segment: PerceptionSegmentRef, outcome: str) -> None:
        self.perception.publish_observation(
            EnvObservation.transcript_unavailable(
                outcome=outcome,
                reason=outcome,
                system_notice_code=None,
                time_range=self.perception.clock.point(),
                source=self.transcripts,
                segment=segment,
            )
        )


async def sent(room: Room, count: int) -> None:
    async with asyncio.timeout(HANG_GUARD):
        while len(room.legacy) < count or len(room.streams) < count:
            room.sent.clear()
            await room.sent.wait()
            await asyncio.sleep(0)  # The text stream's close is sent before the legacy one


async def nothing_sent(room: Room) -> None:
    for _ in range(20):
        await asyncio.sleep(0)
    assert room.legacy == [] and room.streams == []


@pytest.fixture
async def started():
    session, room = Session(), Room()
    output = LiveKitUserTranscriptOutput(
        room=room, perception=session.perception, device_ids=frozenset({DEVICE})
    )
    await output.on_start()
    try:
        yield session, room, output
    finally:
        await output.on_stop()


async def test_the_users_words_go_in_the_order_spoken_each_with_its_own_speech_time(
    started,
) -> None:
    session, room, _ = started
    a, b = session.close("a"), session.close("b")
    # B's transcript ended first: it is in Core's text stream at once, and waits for A here.
    session.final(b, "plus three?")
    await nothing_sent(room)
    session.final(a, "What is two")
    await sent(room, 2)

    assert [s.text for s in room.legacy] == ["What is two", "plus three?"]
    assert [s["text"] for s in room.streams] == ["What is two", "plus three?"]
    # One media interval per segment, its speech's, in both protocols: milliseconds from the
    # session's media origin, not when the transcript came or was sent.
    origin = session.perception.started_at
    for segment, legacy, stream in zip((a, b), room.legacy, room.streams, strict=True):
        start, end = session.spans[segment].offsets_ms(origin)
        assert (legacy.start_time, legacy.end_time) == (start, end) and start > 0
        attributes = stream["closed"]
        assert (
            attributes["alphaavatar.media_start_ms"],
            attributes["alphaavatar.media_end_ms"],
        ) == (str(start), str(end))
        assert attributes["alphaavatar.media_origin_unix_ms"] == str(origin.unix_ns // 1_000_000)
        assert stream["opened"]["alphaavatar.media_start_ms"] == str(start)
        # The same segment in both, and its full identity in Core's terms.
        assert legacy.id == attributes["lk.segment_id"] and legacy.final
        assert (attributes["alphaavatar.session_id"], attributes["alphaavatar.segment_id"]) == (
            "session",
            segment.segment_id,
        )
        assert (
            attributes["alphaavatar.source_id"],
            attributes["alphaavatar.source_generation"],
        ) == (segment.source.source_id, str(segment.source.source_generation))
    assert room.legacy[0].end_time < room.legacy[1].start_time


async def test_an_earlier_segment_without_words_sends_nothing_for_it_and_the_later_goes(
    started,
) -> None:
    session, room, _ = started
    a, b = session.close("a"), session.close("b")
    session.final(b, "plus three?")
    await nothing_sent(room)
    session.unavailable(a, "error")
    await sent(room, 1)

    assert [s.text for s in room.legacy] == ["plus three?"]
    assert [s["text"] for s in room.streams] == ["plus three?"]
    assert (
        room.legacy[0].start_time == session.spans[b].offsets_ms(session.perception.started_at)[0]
    )
