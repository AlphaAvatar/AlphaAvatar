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

from pydantic import BaseModel, ConfigDict, Field


class SileroVADConfig(BaseModel):
    """Silero's voice activity detection on this machine."""

    model_config = ConfigDict(extra="forbid")

    min_speech_duration: float = Field(default=0.05, ge=0.0)
    # Silence after speech before a segment closes; the next segment continues the same input.
    min_silence_duration: float = Field(default=0.3, ge=0.0)
    activation_threshold: float = Field(default=0.5, gt=0.0, le=1.0)
    deactivation_threshold: float | None = Field(default=None, gt=0.0, le=1.0)
    smoothing_alpha: float = Field(default=0.35, ge=0.0, lt=1.0)
    queue_size: int = Field(default=256, gt=0)
    inference_timeout_sec: float = Field(default=0.5, gt=0.0)
