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

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.configs.setup_marks import SELECTS

# The session backends' capability type: their setting's section in a bundle, and the entry
# point group their packages declare them in, ``alphaavatar.host.rtc``.
SESSION_BACKENDS = "host.rtc"


class SessionConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    backend: str = Field(
        default="livekit",
        min_length=1,
        description="The session backend sessions arrive through.",
        json_schema_extra=SELECTS,
    )
    init_config: dict[str, Any] = Field(default_factory=dict, repr=False)
