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

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ..enums import FrameKind


@dataclass(slots=True)
class Frame:
    """One published input frame, as the session received it."""

    kind: FrameKind
    sequence: int  # The perception event sequence
    observation_id: str
    published_ns: int
    end_ns: int  # The observation time the frame carries
    encode_ms: float = 0.0  # Screen frames: JPEG encoding before publication


@dataclass(slots=True)
class SourceTimeline:
    """What the diagnostic source sent, as it went in: filled while it plays."""

    started_ns: int = 0
    voiced_end_ns: int | None = None  # When the frame with the last voiced sample went in
    voiced_end_sequence: int | None = None  # That frame's perception event sequence
    audio_frames: int = 0
    max_lateness_ms: float = 0.0  # Behind the sample cadence, at worst
    frames: list[Frame] = field(default_factory=list)  # Screen frames, and audio milestones


@dataclass(slots=True)
class OutputRecord:
    """One event at the output boundary, without audio or private payload bodies."""

    monotonic_ns: int
    kind: str
    lane: str
    turn_id: str | None
    run_id: str | None
    output_id: str | None
    text: str = ""  # Text chunks only, for the task check and a bounded excerpt
    audio_sec: float = 0.0
    control: str | None = None
    reason: str | None = None  # Controls: why, as the producer states it
    playback: str | None = None
    targets: tuple[str, ...] = ()  # The outputs an interruption ends
    request_id: str | None = None  # The model request a model's output came from


@dataclass(slots=True)
class AudioQueue:
    """A real-time audio queue from the first frame: gaps are where playback would starve."""

    end_ns: int = 0
    underruns: int = 0
    underrun_ms: float = 0.0


@dataclass(frozen=True, slots=True)
class LogRecord:
    """One timing event the session logged, stamped when it was emitted."""

    monotonic_ns: int
    name: str
    fields: dict[str, Any]
    text: str = ""  # input.committed only: the committed transcript, kept in memory
