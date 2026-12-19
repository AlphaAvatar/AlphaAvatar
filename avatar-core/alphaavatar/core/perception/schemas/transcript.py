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

from dataclasses import dataclass

from alphaavatar.core.env import EnvObservation
from alphaavatar.core.env.schemas import PerceptionSegmentRef


@dataclass(frozen=True, slots=True)
class TranscriptSkip:
    """What a transcript reader moved past without a final, and why: an unavailable
    transcript's outcome, ``hold_expired`` or ``capacity`` (an awaited segment it stopped
    waiting for), ``late`` or ``duplicate`` (a final behind what it gave), or ``stream_gap``
    (finals lost to retention, ``missed_count`` records)."""

    reason: str
    segment: PerceptionSegmentRef | None = None
    missed_count: int = 0


@dataclass(frozen=True, slots=True)
class OrderedTranscripts:
    """One read of a transcript reader: the finals given, in the order spoken, and what was
    moved past."""

    delivered: tuple[EnvObservation, ...] = ()
    skipped: tuple[TranscriptSkip, ...] = ()
