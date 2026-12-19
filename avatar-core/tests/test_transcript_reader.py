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
"""Core's transcript reader: each source generation's finals in the order spoken, however
their requests ended, while the text stream gives every transcript as it is published.

Which read waits is shown by events: a read still pending after the loop has run is held."""

from __future__ import annotations

import asyncio

import pytest

from alphaavatar.core.env import EnvObservation
from alphaavatar.core.env.enums import ObservationKind, SpeechCancellationReason
from alphaavatar.core.env.schemas import PerceptionSegmentRef, PerceptionSourceRef
from alphaavatar.core.media import TextPayload
from alphaavatar.core.perception import PerceptionRuntime, TranscriptReader
from alphaavatar.core.perception.enums import PerceptionStreamKind
from alphaavatar.core.perception.schemas import OrderedTranscripts
from alphaavatar.core.time import RuntimeClock, RuntimeTime, RuntimeTimeRange

HANG_GUARD = 5


class Clock(RuntimeClock):
    """The runtime's clock, moved by the test alone."""

    def __init__(self) -> None:
        self.at = 1_000_000_000_000

    def now(self) -> RuntimeTime:
        return RuntimeTime(unix_ns=self.at, monotonic_ns=self.at)

    def advance(self, seconds: float) -> None:
        self.at += round(seconds * 1e9)


class Speech:
    """A session's speech source as Audio Activity and the Router publish to Core: segments
    spoken in turn, one second each with a pause between, then their transcripts."""

    def __init__(self, *, text_maxlen: int = 256, clock: RuntimeClock | None = None) -> None:
        maxlens = dict.fromkeys(PerceptionStreamKind, 256) | {
            PerceptionStreamKind.TEXT: text_maxlen
        }
        self.runtime = PerceptionRuntime(session_id="session", stream_maxlens=maxlens, clock=clock)
        self.began = self.runtime.clock.now()
        self.source = self.runtime.next_source("router:speech:microphone")
        self.transcripts = self.runtime.next_source("router:transcript:microphone")
        self.spans: dict[PerceptionSegmentRef, RuntimeTimeRange] = {}

    def close(
        self, name: str, *, source: PerceptionSourceRef | None = None
    ) -> PerceptionSegmentRef:
        source = source or self.source
        segment = PerceptionSegmentRef(source, name)
        start = self.began.shifted(2.0 * len(self.spans))
        self.spans[segment] = RuntimeTimeRange(start, start.shifted(1.0))
        self.runtime.publish_observation(
            EnvObservation.speech_segment(
                time_range=self.spans[segment], source=source, segment=segment
            )
        )
        return segment

    def final(self, segment: PerceptionSegmentRef, words: str) -> None:
        self.runtime.publish_observation(
            EnvObservation.transcript_segment(
                time_range=self.spans[segment],
                source=self.transcripts,
                segment=segment,
                payload=TextPayload.create(text=words),
            )
        )

    def unavailable(self, segment: PerceptionSegmentRef, outcome: str, **kwargs: object) -> None:
        self.runtime.publish_observation(
            EnvObservation.transcript_unavailable(
                outcome=outcome,
                reason=f"{outcome}_reason",
                system_notice_code=None,
                time_range=self.runtime.clock.point(),
                source=self.transcripts,
                segment=segment,
                **kwargs,
            )
        )

    def raw(self) -> list[str]:
        """The text stream's finals as published, to every consumer, in the order they came."""
        items = self.runtime.text.read_range(after_seq=0).items
        return [o.payload.text for o in items if o.kind == ObservationKind.TRANSCRIPT_SEGMENT]

    def skipped(self, stage: str = "perception.transcript_skipped") -> list[str]:
        records = self.runtime.input_trace.snapshot().to_dict()["records"]
        return [r["reason"] for r in records if r["stage"] == stage]


def words(found: OrderedTranscripts) -> list[str]:
    return [observation.payload.text for observation in found.delivered]


async def held(read: asyncio.Task) -> None:
    """The read is waiting: the loop has run and it has not returned."""
    for _ in range(10):
        await asyncio.sleep(0)
    assert not read.done()


async def read(reader: TranscriptReader) -> OrderedTranscripts:
    async with asyncio.timeout(HANG_GUARD):
        return await reader.read()


async def test_a_later_final_waits_for_an_earlier_segment_then_both_come_in_the_order_spoken() -> (
    None
):
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    a, b = speech.close("a"), speech.close("b")
    # B's request ended first: its final is in the text stream at once, for every consumer;
    # the reader holds it while A is still awaited.
    speech.final(b, "plus three?")
    assert speech.raw() == ["plus three?"]
    pending = asyncio.create_task(reader.read())
    await held(pending)

    speech.final(a, "What is two")
    async with asyncio.timeout(HANG_GUARD):
        found = await pending
    assert (words(found), found.skipped) == (["What is two", "plus three?"], ())
    assert speech.raw() == ["plus three?", "What is two"]
    reader.close()


async def test_finals_ending_in_any_order_come_as_their_segments_were_spoken() -> None:
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    a, b, c, d = (speech.close(name) for name in "abcd")
    speech.final(d, "four")
    speech.final(c, "three")
    pending = asyncio.create_task(reader.read())
    await held(pending)

    # A ends: it goes, C and D still wait for B. B ends: the rest go at once, in order.
    speech.final(a, "one")
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["one"]
    pending = asyncio.create_task(reader.read())
    await held(pending)
    speech.final(b, "two")
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["two", "three", "four"]
    reader.close()


@pytest.mark.parametrize(
    "outcome", ["error", "final_empty", "rejected", "cancelled", "closed_without_final", "stale"]
)
async def test_an_earlier_segment_ending_without_a_final_lets_the_later_go_and_gives_nothing_for_it(
    outcome: str,
) -> None:
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    a, b = speech.close("a"), speech.close("b")
    speech.final(b, "plus three?")
    pending = asyncio.create_task(reader.read())
    await held(pending)

    # Its request failed, came back empty, was refused or cancelled: no words for it, no
    # stand-in either; the reader says why it moved past it, and B goes.
    speech.unavailable(a, outcome, affects_input=outcome != "cancelled")
    async with asyncio.timeout(HANG_GUARD):
        found = await pending
    assert words(found) == ["plus three?"]
    assert [(skip.reason, skip.segment) for skip in found.skipped] == [(outcome, a)]
    assert outcome in speech.skipped()
    reader.close()


async def test_past_its_hold_a_final_goes_and_the_late_one_never_comes_before_it() -> None:
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions", hold_sec=0.05)
    a, b = speech.close("a"), speech.close("b")
    speech.final(b, "plus three?")

    # A is still awaited once B has waited its hold: the reader moves past A and says so;
    # nothing of the STT request is said to have failed.
    found = await read(reader)
    assert words(found) == ["plus three?"]
    assert [(skip.reason, skip.segment) for skip in found.skipped] == [("hold_expired", a)]

    # A's final then comes: in the text stream and the trace, never after B in this reader.
    speech.final(a, "What is two")
    found = await read(reader)
    assert (words(found), [(skip.reason, skip.segment) for skip in found.skipped]) == (
        [],
        [("late", a)],
    )
    assert speech.raw() == ["plus three?", "What is two"]
    assert speech.skipped() == ["hold_expired", "late"]
    assert "unavailable" not in speech.skipped() and "error" not in speech.skipped()
    reader.close()


async def test_a_gap_in_the_text_stream_is_said_and_reading_goes_on() -> None:
    speech = Speech(text_maxlen=2)
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    segments = [speech.close(name) for name in "abcd"]
    for segment, text in zip(segments, ("one", "two", "three", "four"), strict=True):
        speech.final(segment, text)

    # Retention kept the last two: the first two are lost to this reader, which says how many.
    found = await read(reader)
    assert words(found) == ["three", "four"]
    assert [(skip.reason, skip.missed_count) for skip in found.skipped] == [("stream_gap", 2)]
    reader.close()


async def test_past_its_bound_the_longest_held_stops_waiting_for_what_it_awaits() -> None:
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions", max_held=2)
    a, *rest = (speech.close(name) for name in "abcd")
    for segment, text in zip(rest, ("two", "three", "four"), strict=True):
        speech.final(segment, text)

    found = await read(reader)
    assert words(found) == ["two", "three", "four"]
    assert [(skip.reason, skip.segment) for skip in found.skipped] == [("capacity", a)]
    reader.close()


async def test_other_sources_and_generations_never_wait_for_each_other() -> None:
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    speech.close("a")  # Still awaited
    b = speech.close("b")
    other = speech.runtime.next_source("router:speech:headset")
    c = speech.close("c", source=other)

    # The headset's final does not wait for the microphone's A.
    speech.final(c, "headset")
    assert words(await read(reader)) == ["headset"]
    speech.final(b, "plus three?")
    pending = asyncio.create_task(reader.read())
    await held(pending)

    # The microphone's next generation retires the first one: nothing more is transcribed for
    # A, so B goes; the new generation's segments wait for nothing of the old one's.
    newer = speech.runtime.next_source("router:speech:microphone")
    d = speech.close("d", source=newer)
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["plus three?"]
    speech.final(d, "new generation")
    assert words(await read(reader)) == ["new generation"]
    assert "source_retired" in speech.skipped("perception.transcript_unawaited")
    reader.close()


async def test_a_cancelled_generation_ends_what_it_awaited() -> None:
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    speech.close("a")  # Still awaited
    b = speech.close("b")
    speech.final(b, "plus three?")
    pending = asyncio.create_task(reader.read())
    await held(pending)

    speech.runtime.publish_observation(
        EnvObservation.speech_cancelled(
            reason=SpeechCancellationReason.SOURCE_ENDED,
            time_range=speech.runtime.clock.point(),
            source=speech.source,
            segment=PerceptionSegmentRef(speech.source, "e"),
        )
    )
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["plus three?"]
    assert speech.skipped("perception.transcript_unawaited") == ["source_cancelled"]
    reader.close()


async def test_it_starts_at_the_end_of_the_text_stream_and_still_waits_for_earlier_speech() -> None:
    speech = Speech()
    a, b, c = (speech.close(name) for name in "abc")
    speech.final(a, "said before")
    reader = speech.runtime.transcript_reader(consumer_id="captions")

    # A's final came before the reader: not given. B, closed before it too, is still awaited.
    speech.final(c, "three")
    pending = asyncio.create_task(reader.read())
    await held(pending)
    speech.final(b, "two")
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["two", "three"]
    reader.close()


async def test_readers_are_independent_and_closing_or_cancelling_one_leaves_the_rest() -> None:
    speech = Speech()
    first = speech.runtime.transcript_reader(consumer_id="captions")
    second = speech.runtime.transcript_reader(consumer_id="archive", hold_sec=0.05)
    a, b = speech.close("a"), speech.close("b")
    speech.final(b, "plus three?")

    # One read cancelled while it waits: the reader stays whole and reads on.
    pending = asyncio.create_task(first.read())
    await held(pending)
    pending.cancel()
    with pytest.raises(asyncio.CancelledError):
        await pending
    # The second moves past A on its own hold; the first still waits for it.
    assert words(await read(second)) == ["plus three?"]
    pending = asyncio.create_task(first.read())
    await held(pending)

    second.close()
    second.close()  # Twice: one release.
    with pytest.raises(RuntimeError, match="closed"):
        await second.read()
    speech.final(a, "What is two")
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["What is two", "plus three?"]

    # A final given again is no second caption.
    speech.final(b, "plus three?")
    found = await read(first)
    assert (words(found), [skip.reason for skip in found.skipped]) == ([], ["duplicate"])
    first.close()
    assert speech.runtime.text.latest_seq > 0  # The shared runtime goes on.


async def test_a_segment_whose_transcription_ended_before_its_close_is_never_awaited_again() -> (
    None
):
    # Review of c5a274f, P2: A's first frame was refused (or its request failed early), so its
    # end reached Core before its close; that close must not make it awaited again.
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    a = PerceptionSegmentRef(speech.source, "a")
    speech.unavailable(a, "rejected", affects_input=False)
    assert speech.close("a") == a
    b = speech.close("b")
    speech.final(b, "plus three?")

    pending = asyncio.create_task(reader.read())
    for _ in range(10):
        await asyncio.sleep(0)
    assert pending.done()  # At once: nothing held B
    found = pending.result()
    # B given, A's own end said as such: nothing waited out a hold.
    assert words(found) == ["plus three?"]
    assert [(skip.reason, skip.segment) for skip in found.skipped] == [("rejected", a)]
    reader.close()


async def test_each_held_final_keeps_its_own_deadline_whatever_is_released_before_it() -> None:
    # Review of c5a274f, P2: C held behind A and B; A released later must not restart C's
    # wait for B. The runtime's clock is the test's, so no wall-clock threshold.
    clock = Clock()
    speech = Speech(clock=clock)
    reader = speech.runtime.transcript_reader(consumer_id="captions", hold_sec=10)
    a, b, c = (speech.close(name) for name in "abc")
    speech.final(c, "three")
    pending = asyncio.create_task(reader.read())
    await held(pending)

    clock.advance(8)
    speech.final(a, "one")
    async with asyncio.timeout(HANG_GUARD):
        assert words(await pending) == ["one"]  # C still waits for B: 8 s of its 10
    pending = asyncio.create_task(reader.read())
    await held(pending)

    # Past C's own deadline (held at 0, 10 s), B still awaited: C goes, B moved past. A typed
    # word wakes the reader; nothing of it is a transcript.
    clock.advance(3)
    speech.runtime.publish_observation(
        EnvObservation.text_input(
            time_range=speech.runtime.clock.point(),
            source=speech.runtime.next_source("keyboard"),
            payload=TextPayload.create(text="typed"),
        )
    )
    async with asyncio.timeout(HANG_GUARD):
        found = await pending
    assert words(found) == ["three"]
    assert [(skip.reason, skip.segment) for skip in found.skipped] == [("hold_expired", b)]
    reader.close()


async def test_closing_a_reader_ends_the_read_that_waits_and_releases_what_it_waited_on() -> None:
    # Review of c5a274f, P2: nothing comes; closing it must end the waiting read and release
    # its waits, not leave them for good.
    speech = Speech()
    reader = speech.runtime.transcript_reader(consumer_id="captions")
    pending = asyncio.create_task(reader.read())
    await held(pending)

    reader.close()
    async with asyncio.timeout(HANG_GUARD):
        with pytest.raises(RuntimeError, match="closed"):
            await pending
    for _ in range(10):
        await asyncio.sleep(0)
    # White box: its wake left the shared registry, its wait on the text stream ended.
    assert speech.runtime._awaited_transcripts._waiters == set()
    assert not [t for t in asyncio.all_tasks() if t.get_name().startswith("transcript_reader:")]
