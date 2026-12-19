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

import asyncio
from collections.abc import Callable, Mapping, Sequence
from threading import RLock
from typing import Any

from alphaavatar.core.env import EnvAnnotation, EnvObservation
from alphaavatar.core.env.enums import ObservationKind
from alphaavatar.core.env.schemas import PerceptionSegmentRef, PerceptionSourceRef, SourceId
from alphaavatar.core.log.trace import InputTrace
from alphaavatar.core.time import RuntimeClock, RuntimeTime, RuntimeTimeRange

from .enums import MediaModality, MediaSourceKind, PerceptionEventKind, PerceptionStreamKind
from .schemas import (
    MediaSourceSnapshot,
    MediaSourceStateEvent,
    PerceptionCutoff,
    PerceptionEvent,
    PerceptionSnapshot,
)
from .source_registry import MediaSourceRegistry
from .stream import PerceptionStream, StreamRead
from .timeline import EnvAnnotationRenderer, PerceptionTimeline
from .transcripts import AwaitedTranscripts, TranscriptReader
from .window import PerceptionWindow, PerceptionWindowBuilder


class PerceptionRuntime:
    """Session-scoped full-duplex perception runtime."""

    _MAX_RETIRED_SPEECH_SEGMENTS = 1024
    _MAX_SPEECH_SOURCES = 256
    _SPEECH_TRACE_STAGES = {
        ObservationKind.SPEECH_SEGMENT: "perception.speech_closed",
        ObservationKind.SPEECH_CANCELLED: "perception.speech_cancelled",
        ObservationKind.TRANSCRIPT_SEGMENT: "perception.transcript_final",
    }

    _STREAM_BY_OBSERVATION_KIND = {
        ObservationKind.VIDEO_FRAME: PerceptionStreamKind.VIDEO,
        ObservationKind.VIDEO_CLIP: PerceptionStreamKind.VIDEO,
        ObservationKind.SCREEN_FRAME: PerceptionStreamKind.SCREEN,
        ObservationKind.AUDIO_FRAME: PerceptionStreamKind.AUDIO,
        ObservationKind.AUDIO_SEGMENT: PerceptionStreamKind.AUDIO,
        ObservationKind.SPEECH_FRAME: PerceptionStreamKind.SPEECH,
        ObservationKind.SPEECH_SEGMENT: PerceptionStreamKind.SPEECH,
        ObservationKind.SPEECH_CANCELLED: PerceptionStreamKind.SPEECH,
        ObservationKind.TRANSCRIPT_DELTA: PerceptionStreamKind.TEXT,
        ObservationKind.TRANSCRIPT_SEGMENT: PerceptionStreamKind.TEXT,
        ObservationKind.TRANSCRIPT_UNAVAILABLE: PerceptionStreamKind.TEXT,
        ObservationKind.TEXT_INPUT: PerceptionStreamKind.TEXT,
    }

    _TIMELINE_RETENTION_BY_KIND = {
        ObservationKind.VIDEO_FRAME: 256,
        ObservationKind.VIDEO_CLIP: 32,
        ObservationKind.SCREEN_FRAME: 128,
        ObservationKind.AUDIO_SEGMENT: 64,
        ObservationKind.SPEECH_SEGMENT: 64,
        ObservationKind.SPEECH_CANCELLED: 64,
        ObservationKind.TRANSCRIPT_SEGMENT: 128,
        ObservationKind.TEXT_INPUT: 128,
        ObservationKind.IMAGE_INPUT: 64,
    }

    _EVENT_EXCLUDED_OBSERVATION_KINDS = {
        # AUDIO_FRAME intentionally remains in events so Realtime consumers and
        # ENV Memory can build time-aligned continuous audio windows.
        ObservationKind.SPEECH_FRAME,
        ObservationKind.TRANSCRIPT_DELTA,
        # STT terminal control is for stream consumers, not Context or Memory.
        ObservationKind.TRANSCRIPT_UNAVAILABLE,
    }

    _TIMELINE_EXCLUDED_OBSERVATION_KINDS = {
        ObservationKind.AUDIO_FRAME,
        ObservationKind.SPEECH_FRAME,
        ObservationKind.TRANSCRIPT_DELTA,
        ObservationKind.TRANSCRIPT_UNAVAILABLE,
    }

    def __init__(
        self,
        *,
        session_id: str,
        stream_maxlens: dict[PerceptionStreamKind, int],
        clock: RuntimeClock | None = None,
        input_trace: InputTrace | None = None,
    ) -> None:
        if not session_id:
            raise ValueError("session_id cannot be empty")

        required_streams = set(PerceptionStreamKind)
        missing = required_streams.difference(stream_maxlens)
        if missing:
            raise ValueError(f"Missing perception stream maxlen: {', '.join(sorted(missing))}")

        self.session_id = session_id
        self.clock = clock or RuntimeClock()
        self.input_trace = input_trace if input_trace is not None else InputTrace()
        # The session's media origin: times its consumers give relative to the session.
        self.started_at = self.clock.now()

        # Visual
        self.video = PerceptionStream[EnvObservation](
            name=PerceptionStreamKind.VIDEO, maxlen=stream_maxlens[PerceptionStreamKind.VIDEO]
        )
        self.screen = PerceptionStream[EnvObservation](
            name=PerceptionStreamKind.SCREEN, maxlen=stream_maxlens[PerceptionStreamKind.SCREEN]
        )

        # Voice
        self.audio = PerceptionStream[EnvObservation](
            name=PerceptionStreamKind.AUDIO, maxlen=stream_maxlens[PerceptionStreamKind.AUDIO]
        )
        self.speech = PerceptionStream[EnvObservation](
            name=PerceptionStreamKind.SPEECH, maxlen=stream_maxlens[PerceptionStreamKind.SPEECH]
        )

        # Text
        self.text = PerceptionStream[EnvObservation](
            name=PerceptionStreamKind.TEXT, maxlen=stream_maxlens[PerceptionStreamKind.TEXT]
        )

        # Derived annotations
        self.annotation_events = PerceptionStream[PerceptionEvent](
            name=PerceptionStreamKind.ANNOTATION,
            maxlen=stream_maxlens[PerceptionStreamKind.ANNOTATION],
        )

        # Session-level Events
        self.events = PerceptionStream[PerceptionEvent](
            name=PerceptionStreamKind.EVENT, maxlen=stream_maxlens[PerceptionStreamKind.EVENT]
        )

        # Stream
        self._observation_streams = {
            self.video.name: self.video,
            self.screen.name: self.screen,
            self.audio.name: self.audio,
            self.speech.name: self.speech,
            self.text.name: self.text,
        }

        self.timeline = PerceptionTimeline(
            max_observations=256,
            retention_by_kind=self._TIMELINE_RETENTION_BY_KIND,
            pending_annotation_ttl_sec=5.0,
            max_pending_annotations=512,
        )
        self.window_builder = PerceptionWindowBuilder(streams=self._observation_streams)

        self._event_sequence = 0
        self._source_registry = MediaSourceRegistry()
        self._lock = RLock()

        # speech active event
        self._active_speech_segments: set[PerceptionSegmentRef] = set()
        # Recent terminal/source protection is bounded, not an infinite replay ledger.
        self._retired_speech_segments: dict[PerceptionSegmentRef, None] = {}
        self._speech_generations: dict[str, tuple[int, bool]] = {}
        self._retired_speech_evictions = 0
        self._speech_idle_event = asyncio.Event()
        self._speech_idle_event.set()
        self._last_speech_idle_cutoff = self._capture_cutoff_locked()
        # Closed segments awaiting their transcript, apart from speech activity, which ends
        # at the close: what transcript readers wait on.
        self._awaited_transcripts = AwaitedTranscripts(self.input_trace)

    @property
    def latest_event_sequence(self) -> int:
        with self._lock:
            return self._event_sequence

    @property
    def has_active_speech(self) -> bool:
        with self._lock:
            return bool(self._active_speech_segments)

    @property
    def active_speech_segments(self) -> tuple[PerceptionSegmentRef, ...]:
        with self._lock:
            return tuple(
                sorted(
                    self._active_speech_segments,
                    key=lambda item: (
                        item.source.source_id,
                        item.source.source_generation,
                        item.segment_id,
                    ),
                )
            )

    """Helper"""

    def _accept_speech_locked(self, observation: EnvObservation) -> bool:
        if observation.kind not in {
            ObservationKind.SPEECH_FRAME,
            ObservationKind.SPEECH_SEGMENT,
            ObservationKind.SPEECH_CANCELLED,
        }:
            return True

        segment = observation.segment
        source = observation.source
        generation, cancelled = self._speech_generations.get(source.source_id, (0, False))
        reason = None
        if segment in self._retired_speech_segments:
            reason = "segment_terminal"
        elif observation.kind == ObservationKind.SPEECH_FRAME:
            if source.source_generation < generation:
                reason = "source_generation_retired"
            elif source.source_generation == generation and cancelled:
                reason = "speech_source_cancelled"

        if reason is not None:
            self.input_trace.record(
                "perception.speech_ignored",
                source_id=source.source_id,
                source_generation=source.source_generation,
                segment_id=segment.segment_id if segment is not None else None,
                observation_id=observation.observation_id,
                reason=reason,
            )
            return False

        if source.source_generation > generation or (
            source.source_generation == generation
            and observation.kind == ObservationKind.SPEECH_CANCELLED
        ):
            self._speech_generations[source.source_id] = (
                source.source_generation,
                observation.kind == ObservationKind.SPEECH_CANCELLED,
            )
            self._awaited_transcripts.retire(
                source.source_id,
                source.source_generation,
                cancelled=observation.kind == ObservationKind.SPEECH_CANCELLED,
            )
            if len(self._speech_generations) > self._MAX_SPEECH_SOURCES:
                self._speech_generations.pop(next(iter(self._speech_generations)))
                self.input_trace.record("perception.speech_source_evicted", evicted_count=1)
        return True

    def _update_speech_activity_locked(self, observation: EnvObservation) -> None:
        if observation.kind not in {
            ObservationKind.SPEECH_FRAME,
            ObservationKind.SPEECH_SEGMENT,
            ObservationKind.SPEECH_CANCELLED,
        }:
            return

        segment = observation.segment
        if segment is None:
            return

        if observation.kind == ObservationKind.SPEECH_FRAME:
            if segment in self._active_speech_segments:
                return

            if not self._active_speech_segments:
                # Replace the event instead of clearing it. Existing waiters keep
                # waiting on the event belonging to their current speech period.
                self._speech_idle_event = asyncio.Event()

            self._active_speech_segments.add(segment)
            return

        was_active = bool(self._active_speech_segments)
        self._active_speech_segments.discard(segment)
        self._retired_speech_segments[segment] = None
        if len(self._retired_speech_segments) > self._MAX_RETIRED_SPEECH_SEGMENTS:
            self._retired_speech_segments.pop(next(iter(self._retired_speech_segments)))
            self._retired_speech_evictions += 1

        if was_active and not self._active_speech_segments:
            # Completion/cancellation already entered the event stream, so the
            # idle cutoff includes the terminal boundary that released this waiter.
            self._last_speech_idle_cutoff = self._capture_cutoff_locked()
            self._speech_idle_event.set()

    def _publish_event_locked(
        self,
        *,
        kind: PerceptionEventKind,
        payload: EnvObservation | EnvAnnotation | MediaSourceStateEvent,
        time_range: RuntimeTimeRange,
    ) -> PerceptionEvent:
        self._event_sequence += 1

        event = PerceptionEvent(
            session_id=self.session_id,
            sequence=self._event_sequence,
            time_range=time_range,
            kind=kind,
            payload=payload,
        )

        sequence = self.events.publish(event)
        if sequence != event.sequence:
            raise RuntimeError(
                f"Perception event sequence diverged: stream={sequence}, session={event.sequence}"
            )

        self._source_registry.apply_event(event)

        if kind == PerceptionEventKind.ANNOTATION:
            self.annotation_events.publish(event)

        return event

    def _publish_observation_locked(self, observation: EnvObservation) -> PerceptionEvent | None:
        if not self._accept_speech_locked(observation):
            return None

        source = observation.source
        self._awaited_transcripts.observe(
            observation,
            current=self._speech_generations.get(source.source_id)
            == (source.source_generation, False),
        )

        stream_name = self._STREAM_BY_OBSERVATION_KIND.get(observation.kind)
        stream_sequence = None

        if stream_name is not None:
            stream_sequence = self._observation_streams[stream_name].publish(observation)

        event: PerceptionEvent | None = None

        if observation.kind not in self._EVENT_EXCLUDED_OBSERVATION_KINDS:
            event = self._publish_event_locked(
                kind=PerceptionEventKind.OBSERVATION,
                payload=observation,
                time_range=observation.time_range,
            )

        self._update_speech_activity_locked(observation)
        if stage := self._SPEECH_TRACE_STAGES.get(observation.kind):
            segment = observation.segment
            source = segment.source if segment is not None else observation.source
            input_source = observation.metadata.get("input_source")
            input_source = input_source if isinstance(input_source, Mapping) else {}
            self.input_trace.record(
                stage,
                source_id=source.source_id,
                source_generation=source.source_generation,
                input_source_id=input_source.get("source_id"),
                input_source_generation=input_source.get("source_generation"),
                segment_id=segment.segment_id if segment is not None else None,
                observation_id=observation.observation_id,
                event_id=event.event_id if event is not None else None,
                sequence=event.sequence if event is not None else None,
                stream_sequence=stream_sequence,
                start_time_ns=observation.time_range.start.monotonic_ns,
                end_time_ns=observation.time_range.end.monotonic_ns,
                reason=observation.metadata.get("reason_code")
                if observation.kind == ObservationKind.SPEECH_CANCELLED
                else None,
                retired_evictions=self._retired_speech_evictions,
            )
        return event

    def _add_to_timeline(self, observations: Sequence[EnvObservation]) -> None:
        for observation in observations:
            if observation.kind not in self._TIMELINE_EXCLUDED_OBSERVATION_KINDS:
                self.timeline.add_observation(observation)

    """Annotation operations"""

    def add_annotation_renderer(self, renderer: EnvAnnotationRenderer) -> None:
        self.timeline.add_renderer(renderer)

    def remove_annotation_renderer(self, renderer: EnvAnnotationRenderer) -> None:
        self.timeline.remove_renderer(renderer)

    def publish_annotation(self, annotation: EnvAnnotation) -> PerceptionEvent | None:
        observation, added = self.timeline.attach_annotation(annotation)
        if not added:
            return None

        with self._lock:
            event = self._publish_event_locked(
                kind=PerceptionEventKind.ANNOTATION,
                payload=annotation,
                time_range=self.clock.point(),
            )

        if observation is not None:
            self.timeline.render_annotation(observation, annotation)

        return event

    async def wait_for_pending_annotations(
        self, *, consumer_id: str, timeout: float | None = None, min_age_sec: float = 0.0
    ) -> bool:
        return await self.annotation_events.wait_for_pending(
            consumer_id=consumer_id, timeout=timeout, min_age_sec=min_age_sec
        )

    def take_pending_annotations(
        self,
        *,
        consumer_id: str,
        predicate: Callable[[EnvAnnotation], bool] | None = None,
        min_age_sec: float = 0.0,
        limit: int | None = None,
    ) -> StreamRead[PerceptionEvent]:
        event_predicate = (
            None
            if predicate is None
            else lambda event: event.annotation is not None and predicate(event.annotation)
        )
        return self.annotation_events.read_pending(
            consumer_id=consumer_id, predicate=event_predicate, min_age_sec=min_age_sec, limit=limit
        )

    def commit_annotations(self, *, consumer_id: str, cursor_seq: int) -> None:
        self.annotation_events.commit(consumer_id=consumer_id, cursor_seq=cursor_seq)

    def clear_annotation_consumer(self, consumer_id: str) -> None:
        self.annotation_events.clear_consumer(consumer_id)

    """Cutoff operations"""

    def _capture_cutoff_locked(self) -> PerceptionCutoff:
        return PerceptionCutoff(
            sequence=self._event_sequence,
            captured_at=self.clock.now(),
            sources=self._source_registry.snapshot(),
        )

    def capture_cutoff(self) -> PerceptionCutoff:
        with self._lock:
            return self._capture_cutoff_locked()

    def capture_snapshot(
        self, *, after_sequence: int, final_observations: Sequence[EnvObservation] = ()
    ) -> PerceptionSnapshot:
        """
        Atomically publish final direct inputs and freeze one immutable event range.

        No producer using this runtime can insert an event between final_observations
        and the returned cutoff.
        """
        if after_sequence < 0:
            raise ValueError("after_sequence cannot be negative")

        final_observations = tuple(final_observations)
        published: list[EnvObservation] = []
        with self._lock:
            for observation in final_observations:
                if self._publish_observation_locked(observation) is not None:
                    published.append(observation)

            cutoff = self._capture_cutoff_locked()
            if after_sequence > cutoff.sequence:
                raise ValueError(
                    "after_sequence cannot exceed current perception event sequence: "
                    f"after_sequence={after_sequence}, current={cutoff.sequence}"
                )
            event_slice = self.events.read_range(
                after_seq=after_sequence, until_seq=cutoff.sequence
            )

        self._add_to_timeline(published)
        return PerceptionSnapshot(
            after_sequence=after_sequence,
            cutoff=cutoff,
            events=event_slice.items,
            first_available_sequence=event_slice.first_available_seq,
            missed_count=event_slice.missed_count,
        )

    def capture_snapshot_until(
        self,
        *,
        after_cutoff: PerceptionCutoff,
        until_sequence: int,
        captured_at: RuntimeTime,
        input_observation_ids: Sequence[str] = (),
    ) -> PerceptionSnapshot:
        if until_sequence < after_cutoff.sequence:
            raise ValueError(
                "until_sequence cannot precede after_cutoff: "
                f"until={until_sequence}, after={after_cutoff.sequence}"
            )

        with self._lock:
            if until_sequence > self._event_sequence:
                raise ValueError(
                    "until_sequence cannot exceed current event sequence: "
                    f"until={until_sequence}, current={self._event_sequence}"
                )

            event_slice = self.events.read_range(
                after_seq=after_cutoff.sequence, until_seq=until_sequence
            )
            # Two speech candidates can overlap while one waits for STT. Retain the new
            # Turn's explicitly owned observations even if the earlier Turn cut across them.
            missing = set(input_observation_ids)
            if missing and after_cutoff.sequence:
                missing.difference_update(
                    event.observation.observation_id
                    for event in event_slice.items
                    if event.observation is not None
                )
            inputs = ()
            if missing and after_cutoff.sequence:
                inputs = tuple(
                    event
                    for event in self.events.read_range(
                        after_seq=0, until_seq=after_cutoff.sequence
                    ).items
                    if event.observation is not None and event.observation.observation_id in missing
                )

        cutoff = PerceptionCutoff(
            sequence=until_sequence,
            captured_at=captured_at,
            sources=MediaSourceRegistry.project_snapshot(
                initial_sources=after_cutoff.sources, events=event_slice.items
            ),
        )

        return PerceptionSnapshot(
            after_sequence=after_cutoff.sequence,
            cutoff=cutoff,
            events=inputs + event_slice.items,
            first_available_sequence=event_slice.first_available_seq,
            missed_count=event_slice.missed_count,
        )

    """Speech active operations"""

    def speech_source_is_current(self, source: PerceptionSourceRef) -> bool:
        with self._lock:
            return self._speech_generations.get(source.source_id) == (
                source.source_generation,
                False,
            )

    def capture_cutoff_if_speech_idle(self) -> PerceptionCutoff | None:
        """
        Atomically check speech activity and capture a cutoff.

        A speech segment cannot start between the idle check and the cutoff.
        """
        with self._lock:
            if self._active_speech_segments:
                return None

            return self._capture_cutoff_locked()

    async def wait_for_speech_idle_cutoff(
        self, *, timeout: float | None = None
    ) -> PerceptionCutoff | None:
        """
        Wait for the next boundary at which all active speech segments are closed.

        The returned cutoff was captured atomically when the final active
        speech completion or cancellation was published.
        """
        with self._lock:
            if not self._active_speech_segments:
                return self._capture_cutoff_locked()

            event = self._speech_idle_event

        try:
            if timeout is None:
                await event.wait()
            else:
                await asyncio.wait_for(event.wait(), timeout=timeout)
        except TimeoutError:
            return None

        with self._lock:
            return self._last_speech_idle_cutoff

    """Source state operations"""

    def publish_source_state(
        self, source_state: MediaSourceStateEvent, *, at: RuntimeTime | None = None
    ) -> PerceptionEvent:
        occurred_at = at or self.clock.now()
        with self._lock:
            event = self._publish_event_locked(
                kind=PerceptionEventKind.SOURCE_STATE,
                payload=source_state,
                time_range=RuntimeTimeRange.point(occurred_at),
            )

        return event

    def get_source_states(
        self, *, modality: MediaModality | None = None, source_kind: MediaSourceKind | None = None
    ) -> tuple[MediaSourceSnapshot, ...]:
        with self._lock:
            return self._source_registry.snapshot(modality=modality, source_kind=source_kind)

    def next_source(self, source_id: SourceId) -> PerceptionSourceRef:
        with self._lock:
            return self._source_registry.next_source(source_id)

    """Observation operations"""

    def _get_observation_streams(
        self, names: set[PerceptionStreamKind]
    ) -> tuple[PerceptionStream[EnvObservation], ...]:
        if not names:
            raise ValueError("At least one perception stream is required")
        unknown = names.difference(self._observation_streams)
        if unknown:
            raise ValueError(f"Unknown perception stream(s): {', '.join(sorted(unknown))}")
        return tuple(self._observation_streams[name] for name in sorted(names))

    async def _wait_for_streams(
        self,
        *,
        consumer_id: str,
        streams: tuple[PerceptionStream[Any], ...],
        timeout: float | None,
        min_age_sec: float,
    ) -> bool:
        if len(streams) == 1:
            return await streams[0].wait_for_pending(
                consumer_id=consumer_id, timeout=timeout, min_age_sec=min_age_sec
            )

        tasks = [
            asyncio.create_task(
                stream.wait_for_pending(consumer_id=consumer_id, min_age_sec=min_age_sec),
                name=f"perception_wait:{consumer_id}:{stream.name}",
            )
            for stream in streams
        ]

        try:
            done, _ = await asyncio.wait(
                tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
            )
            return bool(done) and any(task.result() for task in done)
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()

            await asyncio.gather(*tasks, return_exceptions=True)

    def publish_observation(self, observation: EnvObservation) -> PerceptionEvent | None:
        with self._lock:
            event = self._publish_observation_locked(observation)

        if event is not None:
            self._add_to_timeline((observation,))
        return event

    async def wait_for_pending_observations(
        self,
        *,
        consumer_id: str,
        streams: set[PerceptionStreamKind],
        timeout: float | None = None,
        min_age_sec: float = 0.0,
    ) -> bool:
        return await self._wait_for_streams(
            consumer_id=consumer_id,
            streams=self._get_observation_streams(streams),
            timeout=timeout,
            min_age_sec=min_age_sec,
        )

    def take_pending_observations(
        self,
        *,
        consumer_id: str,
        streams: set[PerceptionStreamKind],
        require_payload: bool = False,
        min_age_sec: float = 0.0,
        limit_per_stream: int | None = None,
    ) -> PerceptionWindow:
        return self.window_builder.take_pending(
            consumer_id=consumer_id,
            streams=streams,
            require_payload=require_payload,
            min_age_sec=min_age_sec,
            limit_per_stream=limit_per_stream,
        )

    def commit_observations(self, window: PerceptionWindow) -> None:
        self.window_builder.commit(window)

    def transcript_reader(
        self, *, consumer_id: str, hold_sec: float = 5.0, max_held: int = 64
    ) -> TranscriptReader:
        """Finals of the text stream in the order spoken, per source generation, from now on
        (see ``perception.transcripts``): ``hold_sec`` is how long a final waits for an earlier
        segment's transcript, ``max_held`` how many may wait at once."""
        return TranscriptReader(
            consumer_id=consumer_id,
            text=self.text,
            awaited=self._awaited_transcripts,
            lock=self._lock,
            trace=self.input_trace,
            clock=self.clock,
            hold_sec=hold_sec,
            max_held=max_held,
        )

    def clear_observation_consumer(
        self, consumer_id: str, *, streams: set[PerceptionStreamKind] | None = None
    ) -> None:
        selected = (
            self._get_observation_streams(streams)
            if streams is not None
            else tuple(self._observation_streams.values())
        )
        for stream in selected:
            stream.clear_consumer(consumer_id)
