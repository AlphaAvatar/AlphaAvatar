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
"""Transcripts in the order spoken.

Each speech segment that closed awaits its transcript (``AwaitedTranscripts``, kept by the
runtime as it publishes) until a final or an unavailable transcript is published for it, or its
source generation is retired or cancelled. A ``TranscriptReader`` reads the text stream for one
consumer and gives each source generation's finals in the order their segments were spoken: a
final whose generation still awaits an earlier segment is held, and given once that one ends.
Held past the reader's hold, it moves past the awaited ones and says so; what comes for them
after is never given. The text stream itself is unchanged: every consumer of it sees each
transcript as it is published, and segments are transcribed at once as before.
"""

from __future__ import annotations

import asyncio
import math
from collections import OrderedDict
from threading import RLock

from alphaavatar.core.env import EnvObservation
from alphaavatar.core.env.enums import ObservationKind
from alphaavatar.core.env.schemas import PerceptionSegmentRef
from alphaavatar.core.log.trace import InputTrace
from alphaavatar.core.time import RuntimeClock, RuntimeTimeRange

from .schemas import OrderedTranscripts, TranscriptSkip
from .stream import PerceptionStream

# A source generation, and where a segment of it stands in it: where its speech started and
# ended, on the monotonic clock. A generation's segments do not overlap.
type _Generation = tuple[str, int]
type _Order = tuple[int, int]

_RESULTS = frozenset((ObservationKind.TRANSCRIPT_SEGMENT, ObservationKind.TRANSCRIPT_UNAVAILABLE))


def _generation(segment: PerceptionSegmentRef) -> _Generation:
    return segment.source.source_id, segment.source.source_generation


def _order(time_range: RuntimeTimeRange) -> _Order:
    return time_range.start.monotonic_ns, time_range.end.monotonic_ns


def _resolve(waiter: asyncio.Future[None]) -> None:
    if not waiter.done():
        waiter.set_result(None)


def _wake(waiter: asyncio.Future[None]) -> None:
    """Resolves the waiter on its own loop, from any thread; a closed loop has none to wake."""
    try:
        waiter.get_loop().call_soon_threadsafe(_resolve, waiter)
    except RuntimeError:
        pass


class AwaitedTranscripts:
    """Closed speech segments awaiting their transcript, by source generation, and the
    segments whose transcription already ended: a close that comes after its segment's end (a
    first frame refused, an early error) does not make it awaited again. The runtime updates it
    under its lock as it publishes; readers consult it under the same lock."""

    _MAX_AWAITED = 1024
    _MAX_ENDED = 1024

    def __init__(self, trace: InputTrace) -> None:
        self._trace = trace
        self._awaited: dict[PerceptionSegmentRef, _Order] = {}
        self._ended: OrderedDict[PerceptionSegmentRef, None] = OrderedDict()
        self._waiters: set[asyncio.Future[None]] = set()

    def _end(self, segment: PerceptionSegmentRef) -> None:
        self._awaited.pop(segment, None)
        self._ended[segment] = None
        self._ended.move_to_end(segment)
        if len(self._ended) > self._MAX_ENDED:
            self._ended.popitem(last=False)

    def _settle(self, segments: list[PerceptionSegmentRef], reason: str) -> None:
        """Ends segments no transcript will come for, and wakes the readers held by them."""
        for segment in segments:
            self._end(segment)
            self._trace.record(
                "perception.transcript_unawaited",
                source_id=segment.source.source_id,
                source_generation=segment.source.source_generation,
                segment_id=segment.segment_id,
                reason=reason,
            )
        waiters, self._waiters = self._waiters, set()
        for waiter in waiters:
            _wake(waiter)

    def observe(self, observation: EnvObservation, *, current: bool) -> None:
        """A close of the ``current`` generation awaits its transcript, unless that already
        ended; a final or an unavailable transcript ends its segment, whenever it comes."""
        segment = observation.segment
        if segment is None:
            return

        if observation.kind == ObservationKind.SPEECH_SEGMENT:
            if current and segment not in self._ended:
                self._awaited[segment] = _order(observation.time_range)
                if len(self._awaited) > self._MAX_AWAITED:
                    self._settle([next(iter(self._awaited))], "capacity")
        elif observation.kind in _RESULTS:
            self._end(segment)

    def retire(self, source_id: str, generation: int, *, cancelled: bool) -> None:
        """The source moved to ``generation``, or cancelled it: its older generations (and that
        one, when cancelled) transcribe nothing more."""
        ended = [
            segment
            for segment in self._awaited
            if segment.source.source_id == source_id
            and (
                segment.source.source_generation < generation
                or (cancelled and segment.source.source_generation == generation)
            )
        ]
        if ended:
            self._settle(ended, "source_cancelled" if cancelled else "source_retired")

    def earlier(
        self, generation: _Generation, after: _Order | None, before: _Order
    ) -> list[PerceptionSegmentRef]:
        """The segments of ``generation`` still awaited, spoken after ``after`` and before
        ``before``."""
        return [
            segment
            for segment, order in self._awaited.items()
            if _generation(segment) == generation
            and order < before
            and (after is None or order > after)
        ]

    def changed(self, loop: asyncio.AbstractEventLoop) -> asyncio.Future[None]:
        """Resolved when a wait ends without a transcript, which no stream record wakes."""
        waiter = loop.create_future()
        self._waiters.add(waiter)
        return waiter

    def discard(self, waiter: asyncio.Future[None]) -> None:
        self._waiters.discard(waiter)


class TranscriptReader:
    """One consumer's finals, each source generation's in the order spoken (see the module).
    It starts at the text stream's end when made: earlier transcripts are not given, segments
    still awaited then still come first. Each held final keeps its own deadline, ``hold_sec``
    from when it was held, on the runtime's clock. One read at a time; closing it ends that read
    and releases its own reading alone."""

    _MAX_GENERATIONS = 1024

    def __init__(
        self,
        *,
        consumer_id: str,
        text: PerceptionStream[EnvObservation],
        awaited: AwaitedTranscripts,
        lock: RLock,
        trace: InputTrace,
        clock: RuntimeClock,
        hold_sec: float,
        max_held: int,
    ) -> None:
        if not consumer_id:
            raise ValueError("A transcript reader needs a consumer identity")
        if not (math.isfinite(hold_sec) and hold_sec > 0) or type(max_held) is not int:
            raise ValueError("A transcript reader's hold must be positive and finite")
        if max_held <= 0:
            raise ValueError("A transcript reader must hold at least one final")

        # What it reads and the state it shares, under the runtime's lock; its clock.
        self._consumer_id = consumer_id
        self._text, self._awaited, self._lock, self._trace = text, awaited, lock, trace
        self._clock = clock
        self._hold_ns, self._max_held = round(hold_sec * 1e9), max_held

        # Where each generation's delivery stands, and the finals held behind an awaited
        # segment, each with when it was held.
        self._delivered: OrderedDict[_Generation, _Order] = OrderedDict()
        self._held: dict[
            _Generation, dict[PerceptionSegmentRef, tuple[_Order, EnvObservation, int]]
        ]
        self._held = {}

        # Its read's wake, which closing it resolves; whether it is closed.
        self._wake: asyncio.Future[None] | None = None
        self._closed = False

        with self._lock:
            self._text.commit(consumer_id=consumer_id, cursor_seq=self._text.latest_seq)

    def _skip(self, skipped: list[TranscriptSkip], reason: str, segment=None, missed=0) -> None:
        skipped.append(TranscriptSkip(reason, segment, missed))
        self._trace.record(
            "perception.transcript_skipped",
            source_id=segment.source.source_id if segment is not None else None,
            source_generation=segment.source.source_generation if segment is not None else None,
            segment_id=segment.segment_id if segment is not None else None,
            missed_count=missed or None,
            reason=reason,
        )

    def _advance(self, generation: _Generation, order: _Order) -> None:
        self._delivered[generation] = order
        self._delivered.move_to_end(generation)
        if len(self._delivered) > self._MAX_GENERATIONS:
            self._delivered.popitem(last=False)

    def _release_locked(
        self,
        generation: _Generation,
        now: int,
        delivered: list[EnvObservation],
        skipped: list[TranscriptSkip],
        force: str | None = None,
    ) -> None:
        """Gives the generation's held finals in order while nothing earlier is awaited. For
        the finals past their own hold, or ``force``d for the first held, it moves past the
        awaited segments before them; the rest keep waiting, their deadlines unchanged."""
        held = self._held[generation]
        entries = sorted(held.items(), key=lambda item: item[1][0])
        expired = max(
            (order for _, (order, _, since) in entries if now - since >= self._hold_ns),
            default=None,
        )
        for segment, (order, observation, _) in entries:
            blocking = self._awaited.earlier(generation, self._delivered.get(generation), order)
            if blocking:
                reason = force or (
                    "hold_expired" if expired is not None and order <= expired else None
                )
                if reason is None:
                    return

                force = None
                for awaited in blocking:
                    self._skip(skipped, reason, awaited)

            del held[segment]
            delivered.append(observation)
            self._advance(generation, order)
        self._held.pop(generation, None)

    def _first_held(self) -> tuple[_Generation, int] | None:
        """The generation of the final held longest, and when it was held."""
        return min(
            (
                (generation, since)
                for generation, held in self._held.items()
                for _, _, since in held.values()
            ),
            key=lambda item: item[1],
            default=None,
        )

    def _take_locked(self, now: int) -> OrderedTranscripts:
        read = self._text.read_pending(
            consumer_id=self._consumer_id, predicate=lambda item: item.kind in _RESULTS
        )
        self._text.commit(consumer_id=self._consumer_id, cursor_seq=read.cursor_seq)
        delivered: list[EnvObservation] = []
        skipped: list[TranscriptSkip] = []
        if read.has_gap:
            self._skip(skipped, "stream_gap", missed=read.missed_count)

        for observation in read.items:
            segment = observation.segment
            if segment is None:
                continue

            generation = _generation(segment)
            if observation.kind == ObservationKind.TRANSCRIPT_UNAVAILABLE:
                self._skip(skipped, observation.metadata.get("outcome") or "unavailable", segment)
                continue

            order, position = _order(observation.time_range), self._delivered.get(generation)
            held = self._held.setdefault(generation, {})
            if (position is not None and order <= position) or segment in held:
                late = position is not None and order < position
                self._skip(skipped, "late" if late else "duplicate", segment)
                continue

            held[segment] = (order, observation, now)

        for generation in tuple(self._held):
            self._release_locked(generation, now, delivered, skipped)

        # Bounded: past it, the generation of the final held longest stops waiting.
        while sum(map(len, self._held.values())) > self._max_held:
            generation, _ = self._first_held()
            self._release_locked(generation, now, delivered, skipped, force="capacity")
        return OrderedTranscripts(tuple(delivered), tuple(skipped))

    async def _wait(self, wake: asyncio.Future[None], timeout: float | None) -> None:
        """Until the text stream has more, a wait ends without a transcript or the reader
        closes (``wake``, taken with the read that found nothing), or the hold of the final
        held longest runs out."""
        text = asyncio.create_task(
            self._text.wait_for_pending(consumer_id=self._consumer_id),
            name=f"transcript_reader:{self._consumer_id}",
        )
        try:
            await asyncio.wait((text, wake), timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        finally:
            text.cancel()
            with self._lock:
                self._awaited.discard(wake)
                if self._wake is wake:
                    self._wake = None
            await asyncio.gather(text, return_exceptions=True)

    async def read(self) -> OrderedTranscripts:
        """The next finals in the order spoken, and what was moved past to give them; it waits
        until there is one or the other. Closed, before or while it waits, it raises."""
        loop = asyncio.get_running_loop()
        while True:
            with self._lock:
                if self._closed:
                    raise RuntimeError(f"Transcript reader {self._consumer_id!r} is closed")

                now = self._clock.now().monotonic_ns
                found = self._take_locked(now)
                if found.delivered or found.skipped:
                    return found

                first = self._first_held()
                wake = self._wake = self._awaited.changed(loop)
            timeout = None if first is None else max(0.0, (first[1] + self._hold_ns - now) / 1e9)
            await self._wait(wake, timeout)

    def close(self) -> None:
        """Ends its read, if one waits, and releases its reading of the text stream; the
        runtime and other readers go on."""
        with self._lock:
            if self._closed:
                return

            self._closed = True
            if (wake := self._wake) is not None:
                self._awaited.discard(wake)
                _wake(wake)
            self._text.clear_consumer(self._consumer_id)
            self._held.clear()
