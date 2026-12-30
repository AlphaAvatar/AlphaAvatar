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
from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.configs.setup_marks import Switch, shown


class FaceConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: Switch = Field(
        default=True,
        description="People recognized by their face, on this machine.",
        json_schema_extra=shown(
            title={"en": "Face recognition", "zh": "人脸识别"},
            purpose={"en": "Recognize people by their face", "zh": "通过人脸识别人"},
        ),
    )

    # Seconds between the frames of one source that face analysis samples.
    sample_interval_sec: float = Field(default=0.2, gt=0, allow_inf_nan=False)
    # Seconds of one source's sampled frames the frame queue holds while analysis is behind; the
    # oldest give way to newer ones.
    frame_queue_sec: float = Field(default=0.4, gt=0, allow_inf_nan=False)
    # Faces of a frame tracked, nearest (largest box) first.
    max_faces: int = Field(default=16, ge=1, le=128)
    # Participants whose face attributes are kept; the earliest kept goes first.
    max_face_caches: int = Field(default=128, ge=1, le=1024)

    # Cosines of the buffalo_l w600k_r50 face vectors.
    identity_match_threshold: float = Field(default=0.40, ge=0, le=1)
    track_match_threshold: float = Field(default=0.65, gt=0, le=1)
    track_match_margin: float = Field(default=0.08, ge=0, le=1)
