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

import uuid
from dataclasses import dataclass, field
from typing import Any

from alphaavatar.core.media import MediaPayload
from alphaavatar.core.time import RuntimeTimeRange

from .annotation import EnvAnnotation
from .enums import ObservationKind, SpeechCancellationReason
from .schemas import DeviceId, PerceptionSegmentRef, PerceptionSourceRef

_SEGMENT_REQUIRED_KINDS = {
    ObservationKind.AUDIO_SEGMENT,
    ObservationKind.SPEECH_FRAME,
    ObservationKind.SPEECH_SEGMENT,
    ObservationKind.SPEECH_CANCELLED,
    ObservationKind.TRANSCRIPT_DELTA,
    ObservationKind.TRANSCRIPT_SEGMENT,
    ObservationKind.TRANSCRIPT_UNAVAILABLE,
}

_SPEECH_KINDS = {
    ObservationKind.SPEECH_FRAME,
    ObservationKind.SPEECH_SEGMENT,
    ObservationKind.SPEECH_CANCELLED,
}


_RESERVED_METADATA_KEYS = frozenset(
    {
        # Observation identity
        "observation_id",
        "frame_id",
        # Perception source
        "source_id",
        "source_generation",
        "source_kind",
        "modality",
        # Segment lineage
        "segment_id",
        "speech_source_id",
        "speech_source_generation",
        # Device identity
        "device_id",
        # Entity and session identity must not be shadowed in metadata.
        "entity_id",
        "participant_id",
        "user_id",
    }
)


@dataclass(slots=True)
class EnvObservation:
    kind: ObservationKind
    time_range: RuntimeTimeRange
    source: PerceptionSourceRef

    payload: MediaPayload | None = None
    segment: PerceptionSegmentRef | None = None

    device_id: DeviceId | None = None

    frame_id: str | None = None
    path: str | None = None
    mime_type: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    observation_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    annotations: list[EnvAnnotation] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.device_id == "":
            raise ValueError("device_id cannot be empty")
        if self.frame_id == "":
            raise ValueError("frame_id cannot be empty")

        reserved = self.metadata.keys() & _RESERVED_METADATA_KEYS
        if reserved:
            raise ValueError(
                f"{self.kind.value} metadata contains reserved fields: "
                f"{', '.join(sorted(reserved))}"
            )

        if self.kind in _SEGMENT_REQUIRED_KINDS and self.segment is None:
            raise ValueError(f"{self.kind.value} requires a segment reference")

        if (
            self.kind in _SPEECH_KINDS
            and self.segment is not None
            and self.segment.source != self.source
        ):
            raise ValueError(f"{self.kind.value} segment source must match observation source")

        if self.kind == ObservationKind.SPEECH_CANCELLED:
            if self.payload is not None:
                raise ValueError("speech_cancelled cannot carry an audio payload")
            self.metadata["reason_code"] = SpeechCancellationReason(
                self.metadata.get("reason_code")
            ).value
        elif self.kind == ObservationKind.TRANSCRIPT_UNAVAILABLE:
            if self.payload is not None:
                raise ValueError("transcript_unavailable cannot carry a payload")
            reason = self.metadata.get("reason_code")
            if not isinstance(reason, str) or not reason:
                raise ValueError("transcript_unavailable requires a reason code")

    @property
    def source_id(self) -> str:
        return self.source.source_id

    @property
    def source_generation(self) -> int:
        return self.source.source_generation

    @property
    def segment_id(self) -> str | None:
        return self.segment.segment_id if self.segment is not None else None

    @property
    def timestamp(self) -> str:
        return str(self.time_range.end.unix_seconds)

    @property
    def has_payload(self) -> bool:
        return self.payload is not None and self.payload.has_any

    @classmethod
    def _create(
        cls,
        *,
        kind: ObservationKind,
        time_range: RuntimeTimeRange,
        source: PerceptionSourceRef,
        payload: MediaPayload | None = None,
        segment: PerceptionSegmentRef | None = None,
        device_id: DeviceId | None = None,
        frame_id: str | None = None,
        path: str | None = None,
        mime_type: str | None = None,
        metadata: dict[str, Any] | None = None,
        annotations: list[EnvAnnotation] | None = None,
    ) -> EnvObservation:
        return cls(
            kind=kind,
            time_range=time_range,
            source=source,
            payload=payload,
            segment=segment,
            device_id=device_id,
            frame_id=frame_id,
            path=path,
            mime_type=mime_type,
            metadata=dict(metadata or {}),
            annotations=list(annotations or ()),
        )

    @classmethod
    def video_frame(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "image/jpeg")
        return cls._create(kind=ObservationKind.VIDEO_FRAME, **kwargs)

    @classmethod
    def screen_frame(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "image/jpeg")
        return cls._create(kind=ObservationKind.SCREEN_FRAME, **kwargs)

    @classmethod
    def video_clip(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "video/mp4")
        return cls._create(kind=ObservationKind.VIDEO_CLIP, **kwargs)

    @classmethod
    def audio_frame(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "audio/pcm")
        return cls._create(kind=ObservationKind.AUDIO_FRAME, **kwargs)

    @classmethod
    def audio_segment(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "audio/pcm")
        return cls._create(kind=ObservationKind.AUDIO_SEGMENT, **kwargs)

    @classmethod
    def speech_frame(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "audio/pcm")
        return cls._create(kind=ObservationKind.SPEECH_FRAME, **kwargs)

    @classmethod
    def speech_segment(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "audio/pcm")
        return cls._create(kind=ObservationKind.SPEECH_SEGMENT, **kwargs)

    @classmethod
    def speech_cancelled(cls, *, reason: SpeechCancellationReason, **kwargs: Any) -> EnvObservation:
        metadata = dict(kwargs.pop("metadata", None) or {})
        metadata["reason_code"] = SpeechCancellationReason(reason).value
        return cls._create(kind=ObservationKind.SPEECH_CANCELLED, metadata=metadata, **kwargs)

    @classmethod
    def transcript_delta(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "text/plain")
        return cls._create(kind=ObservationKind.TRANSCRIPT_DELTA, **kwargs)

    @classmethod
    def transcript_segment(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "text/plain")
        return cls._create(kind=ObservationKind.TRANSCRIPT_SEGMENT, **kwargs)

    @classmethod
    def transcript_unavailable(
        cls,
        *,
        outcome: str,
        reason: str,
        system_notice_code: str | None,
        affects_input: bool = True,
        **kwargs: Any,
    ) -> EnvObservation:
        """A segment's transcription ended without a transcript. ``affects_input``: its input
        is to say so; False when its speech was dropped (cancelled, retired, flushed, its
        stream closed), which only tells readers waiting on the segment that it ended."""
        metadata = dict(kwargs.pop("metadata", None) or {})
        metadata.update(
            outcome=outcome,
            reason_code=reason,
            system_notice_code=system_notice_code,
            affects_input=affects_input,
        )
        return cls._create(kind=ObservationKind.TRANSCRIPT_UNAVAILABLE, metadata=metadata, **kwargs)

    @classmethod
    def text_input(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "text/plain")
        return cls._create(kind=ObservationKind.TEXT_INPUT, **kwargs)

    @classmethod
    def image_input(cls, **kwargs: Any) -> EnvObservation:
        kwargs.setdefault("mime_type", "image/*")
        return cls._create(kind=ObservationKind.IMAGE_INPUT, **kwargs)

    def add_annotation(self, annotation: EnvAnnotation) -> bool:
        if any(current.annotation_id == annotation.annotation_id for current in self.annotations):
            return False
        self.annotations.append(annotation)
        return True

    def clear_payload(self) -> None:
        if self.payload is not None:
            self.payload.clear()
        self.payload = None

    def to_evidence_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "observation_id": self.observation_id,
            "kind": self.kind.value,
            "source": self.source.to_dict(),
            "timestamp": self.timestamp,
            "time_range": {
                "start_unix_ns": self.time_range.start.unix_ns,
                "start_monotonic_ns": self.time_range.start.monotonic_ns,
                "end_unix_ns": self.time_range.end.unix_ns,
                "end_monotonic_ns": self.time_range.end.monotonic_ns,
            },
            "mime_type": self.mime_type,
            "metadata": dict(self.metadata),
            "annotations": [annotation.to_dict() for annotation in self.annotations],
        }

        if self.segment is not None:
            data["segment"] = self.segment.to_dict()

        if self.device_id is not None:
            data["device_id"] = self.device_id

        if self.frame_id is not None:
            data["frame_id"] = self.frame_id

        if self.path is not None:
            data["path"] = self.path

        return data
