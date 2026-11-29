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


class LiveKitAccess(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str
    token: str = Field(min_length=1, repr=False)
    room_name: str = Field(min_length=1, max_length=256)
    agent_device_id: str = Field(min_length=1, max_length=256)
    device_id: str | None = Field(default=None, min_length=1, max_length=256)
