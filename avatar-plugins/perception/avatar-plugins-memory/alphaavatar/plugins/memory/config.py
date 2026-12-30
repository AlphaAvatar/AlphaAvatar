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

from alphaavatar.agents.configs.setup_marks import shown

from .processors.conversation import ConversationConfig
from .processors.environment import EnvironmentConfig
from .processors.retrieval import RetrievalConfig
from .processors.tool import ToolConfig


class DefaultMemoryConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    retrieval: RetrievalConfig = Field(default_factory=RetrievalConfig)
    conversation: ConversationConfig = Field(
        default_factory=ConversationConfig,
        json_schema_extra=shown(title={"en": "Conversation", "zh": "对话"}),
    )
    tool: ToolConfig = Field(
        default_factory=ToolConfig, json_schema_extra=shown(title={"en": "Tool", "zh": "工具"})
    )
    environment: EnvironmentConfig = Field(
        default_factory=EnvironmentConfig,
        json_schema_extra=shown(title={"en": "Environment", "zh": "环境"}),
    )
