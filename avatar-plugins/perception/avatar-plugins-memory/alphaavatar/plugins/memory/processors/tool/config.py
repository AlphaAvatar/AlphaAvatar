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


class ToolProviderConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task: str = "memory.tool_delta"
    gateway: ProvidersConfig = Field(
        default_factory=lambda: ProvidersConfig(
            tasks={"memory.tool_delta": ProviderTaskConfig(model="gpt-4o")}
        )
    )


class ToolConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: Switch = Field(
        default=True,
        description="Memories of the tools used, extracted by a model.",
        json_schema_extra=shown(
            title={"en": "Tool memory", "zh": "工具记忆"},
            purpose={"en": "Remember how tools were used", "zh": "记住工具的使用情况"},
        ),
    )
    provider: ToolProviderConfig = Field(default_factory=ToolProviderConfig)
