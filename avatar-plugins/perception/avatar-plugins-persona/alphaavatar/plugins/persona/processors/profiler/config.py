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

from alphaavatar.agents.configs.plugins.foundation.provider_config import (
    ProvidersConfig,
    ProviderTaskConfig,
)
from alphaavatar.agents.configs.setup_marks import Switch, shown


class ProfilerProviderConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    profile_delta_task: str = "persona.profile_delta"
    gateway: ProvidersConfig = Field(
        default_factory=lambda: ProvidersConfig(
            tasks={"persona.profile_delta": ProviderTaskConfig(model="gpt-4o")}
        )
    )


class ProfilerConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: Switch = Field(
        default=True,
        description="A user's personal details from the conversation, extracted by a model.",
        json_schema_extra=shown(
            title={"en": "Personal details", "zh": "基础信息"},
            purpose={
                "en": "Note details people share in conversation, such as their name and preferences",
                "zh": "记录用户在对话中提到的信息，如称呼和偏好",
            },
        ),
    )
    provider: ProfilerProviderConfig = Field(default_factory=ProfilerProviderConfig)
