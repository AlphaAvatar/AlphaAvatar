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
from dataclasses import dataclass
from threading import RLock

from alphaavatar.core.env import EnvObservation
from alphaavatar.core.env.enums import ObservationKind
from alphaavatar.core.env.schemas import PerceptionSegmentRef
from alphaavatar.core.log.trace import InputTrace
from alphaavatar.core.time import RuntimeTimeRange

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


@dataclass(frozen=True, slots=True)
class TranscriptSkip:
    """What a reader moved past without a final, and why: an unavailable transcript's outcome,
    ``hold_expired`` or ``capacity`` (an awaited segment it stopped waiting for), ``late`` or
    ``duplicate`` (a final behind what it gave), or ``stream_gap`` (finals lost to retention,
    ``missed_count`` records)."""

    reason: str
    segment: PerceptionSegmentRef | None = None
    missed_count: int = 0


@dataclass(frozen=True, slots=True)
class OrderedTranscripts:
    """One read: the finals given, in the order spoken, and what was moved past."""

    delivered: tuple[EnvObservation, ...] = ()
    skipped: tuple[TranscriptSkip, ...] = ()


class AwaitedTranscripts:
    """Closed speech segments awaiting their transcript, by source generation. The runtime
    updates it under its lock as it publishes; readers consult it under the same lock."""

    _MAX_AWAITED = 1024

    def __init__(self, trace: InputTrace) -> None:
        self._trace = trace
        self._awaited: dict[PerceptionSegmentRef, _Order] = {}
        self._waiters: set[asyncio.Future[None]] = set()

    @staticmethod
    def _resolve(waiter: asyncio.Future[None]) -> None:
        if not waiter.done():
            waiter.set_result(None)

    def _settle(self, segments: list[PerceptionSegmentRef], reason: str) -> None:
        """Ends segments no transcript will come for, and wakes the readers held by them."""
        for segment in segments:
            self._awaited.pop(segment, None)
            self._trace.record(
                "perception.transcript_unawaited",
                source_id=segment.source.source_id,
                source_generation=segment.source.source_generation,
                segment_id=segment.segment_id,
                reason=reason,
            )
        waiters, self._waiters = self._waiters, set()
        for waiter in waiters:
            try:
                waiter.get_loop().call_soon_threadsafe(self._resolve, waiter)
            except RuntimeError:
                pass

    def observe(self, observation: EnvObservation, *, current: bool) -> None:
        """A close of the ``current`` generation awaits its transcript; a final or an
        unavailable transcript ends the wait for its segment."""
        segment = observation.segment
        if segment is None:
            return

        if observation.kind == ObservationKind.SPEECH_SEGMENT and current:
            self._awaited[segment] = _order(observation.time_range)
            if len(self._awaited) > self._MAX_AWAITED:
                self._settle([next(iter(self._awaited))], "capacity")
        elif observation.kind in _RESULTS:
            self._awaited.pop(segment, None)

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
    still awaited then still come first. Closing it releases its own reading alone."""

    _MAX_GENERATIONS = 1024

    def __init__(
        self,
        *,
        consumer_id: str,
        text: PerceptionStream[EnvObservation],
        awaited: AwaitedTranscripts,
        lock: RLock,
        trace: InputTrace,
        hold_sec: float,
        max_held: int,
    ) -> None:
        if not consumer_id:
            raise ValueError("A transcript reader needs a consumer identity")
        if not (math.isfinite(hold_sec) and hold_sec > 0) or type(max_held) is not int:
            raise ValueError("A transcript reader's hold must be positive and finite")
        if max_held <= 0:
            raise ValueError("A transcript reader must hold at least one final")

        # What it reads and the state it shares, under the runtime's lock.
        self._consumer_id = consumer_id
        self._text, self._awaited, self._lock, self._trace = text, awaited, lock, trace
        self._hold_sec, self._max_held = hold_sec, max_held

        # Where each generation's delivery stands, the finals held behind an awaited segment,
        # and since when the first of them waits.
        self._delivered: OrderedDict[_Generation, _Order] = OrderedDict()
        self._held: dict[_Generation, dict[PerceptionSegmentRef, tuple[_Order, EnvObservation]]]
        self._held = {}
        self._held_since: dict[_Generation, float] = {}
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
        now: float,
        delivered: list[EnvObservation],
        skipped: list[TranscriptSkip],
        force: str | None = None,
    ) -> None:
        """Gives the generation's held finals in order while nothing earlier is awaited; past
        the hold, or ``force``d, moves past the awaited ones first."""
        held = self._held[generation]
        for segment, (order, observation) in sorted(held.items(), key=lambda item: item[1][0]):
            blocking = self._awaited.earlier(generation, self._delivered.get(generation), order)
            if blocking:
                since = self._held_since.setdefault(generation, now)
                reason = force or ("hold_expired" if now - since >= self._hold_sec else None)
                if reason is None:
                    return

                force = None
                for awaited in blocking:
                    self._skip(skipped, reason, awaited)

            del held[segment]
            delivered.append(observation)
            self._advance(generation, order)
            self._held_since.pop(generation, None)
        self._held.pop(generation, None)

    def _take_locked(self, now: float) -> OrderedTranscripts:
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

            held[segment] = (order, observation)

        for generation in tuple(self._held):
            self._release_locked(generation, now, delivered, skipped)

        # Bounded: past it, the generation held longest stops waiting for what it awaits.
        while sum(map(len, self._held.values())) > self._max_held:
            longest = min(self._held_since, key=self._held_since.__getitem__)
            self._release_locked(longest, now, delivered, skipped, force="capacity")
        return OrderedTranscripts(tuple(delivered), tuple(skipped))

    async def _wait(self, changed: asyncio.Future[None], timeout: float | None) -> None:
        """Until the text stream has more, a wait ends without a transcript (``changed``, taken
        with the read that found nothing), or the hold of the finals waiting longest runs out."""
        text = asyncio.create_task(
            self._text.wait_for_pending(consumer_id=self._consumer_id),
            name=f"transcript_reader:{self._consumer_id}",
        )
        try:
            await asyncio.wait(
                (text, changed), timeout=timeout, return_when=asyncio.FIRST_COMPLETED
            )
        finally:
            text.cancel()
            with self._lock:
                self._awaited.discard(changed)
            await asyncio.gather(text, return_exceptions=True)

    async def read(self) -> OrderedTranscripts:
        """The next finals in the order spoken, and what was moved past to give them; it waits
        until there is one or the other."""
        loop = asyncio.get_running_loop()
        while True:
            if self._closed:
                raise RuntimeError(f"Transcript reader {self._consumer_id!r} is closed")

            with self._lock:
                found = self._take_locked(loop.time())
                if found.delivered or found.skipped:
                    return found

                since = min(self._held_since.values(), default=None)
                changed = self._awaited.changed(loop)
            timeout = None if since is None else max(0.0, since + self._hold_sec - loop.time())
            await self._wait(changed, timeout)

    def close(self) -> None:
        """Releases its reading of the text stream; the runtime and other readers go on."""
        if self._closed:
            return

        self._closed = True
        self._text.clear_consumer(self._consumer_id)
        self._held.clear()
        self._held_since.clear()
