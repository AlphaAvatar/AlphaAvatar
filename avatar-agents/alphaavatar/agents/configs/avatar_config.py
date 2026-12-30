# Copyright 2025 AlphaAvatar project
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
from collections.abc import Mapping
from functools import cache
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from alphaavatar.agents.configs.enums import SetupMark
from alphaavatar.agents.configs.runtime_config import RuntimeConfig
from alphaavatar.agents.configs.setup_marks import marked, profile, shown
from alphaavatar.agents.runtime.plugin import AvatarModule

from .avatar_info_config import AvatarInfoConfig
from .plugins.foundation import ContextConfig, LoopConfig, VisionConfig, VoiceConfig
from .plugins.perception import (
    MemoryConfig,
    PersonaConfig,
    RouterConfig,
    StatusConfig,
    VirtualCharacterConfig,
)
from .plugins.tools import ToolsConfig

# The layer each section's profile is written in.
AGENT = profile("agent")
FOUNDATION = profile("plugins/foundation")
PERCEPTION = profile("plugins/perception")
TOOLS = profile("plugins/tools")


@cache
def _selections() -> tuple[tuple[str, AvatarModule], ...]:
    return tuple(
        (location, AvatarModule(location.rpartition(".")[0]))
        for location, _ in marked(AvatarConfig, SetupMark.SELECTS)
    )


class AvatarConfig(BaseModel):
    """Runtime settings and configurable Avatar plugins, not SDK generation settings."""

    # The outer model renders nested errors: plugin sections may carry credentials.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    # Avatar information, which stays in the bundle, and runtime configuration.
    avatar: AvatarInfoConfig
    runtime: RuntimeConfig = Field(
        default_factory=RuntimeConfig,
        json_schema_extra=AGENT | shown(title={"en": "Runtime", "zh": "运行时"}),
    )

    # Foundation plugins.
    context: ContextConfig = Field(
        default_factory=ContextConfig,
        title="Context",
        json_schema_extra=FOUNDATION | shown(title={"en": "Context", "zh": "上下文"}),
    )
    loop: LoopConfig = Field(
        default_factory=LoopConfig,
        title="Conversation loop",
        json_schema_extra=FOUNDATION
        | shown(
            title={"en": "Conversation loop", "zh": "对话循环"},
            use={"en": "conversation", "zh": "对话"},
        ),
    )
    voice: VoiceConfig = Field(
        default_factory=VoiceConfig,
        json_schema_extra=FOUNDATION | shown(title={"en": "Voice", "zh": "语音"}),
    )
    vision: VisionConfig = Field(
        default_factory=VisionConfig,
        json_schema_extra=FOUNDATION | shown(title={"en": "Vision", "zh": "视觉"}),
    )

    # Agent-owned plugins.
    status: StatusConfig = Field(
        default_factory=StatusConfig,
        title="Status events",
        json_schema_extra=PERCEPTION | shown(title={"en": "Status events", "zh": "状态事件"}),
    )
    router: RouterConfig = Field(
        default_factory=RouterConfig,
        title="Interaction router",
        json_schema_extra=PERCEPTION | shown(title={"en": "Interaction router", "zh": "交互路由"}),
    )
    character: VirtualCharacterConfig = Field(
        default_factory=VirtualCharacterConfig,
        title="Virtual character",
        json_schema_extra=PERCEPTION | shown(title={"en": "Virtual character", "zh": "虚拟角色"}),
    )
    memory: MemoryConfig = Field(
        default_factory=MemoryConfig,
        title="Memory",
        json_schema_extra=PERCEPTION
        | shown(title={"en": "Memory", "zh": "记忆"}, use={"en": "memory", "zh": "记忆"}),
    )
    persona: PersonaConfig = Field(
        default_factory=PersonaConfig,
        title="Persona",
        json_schema_extra=PERCEPTION
        | shown(
            title={"en": "Persona", "zh": "用户画像"}, use={"en": "user profiles", "zh": "用户画像"}
        ),
    )
    tools: ToolsConfig = Field(
        default_factory=ToolsConfig,
        json_schema_extra=TOOLS | shown(title={"en": "Tools", "zh": "工具"}),
    )

    @model_validator(mode="before")
    @classmethod
    def validate_sections(cls, value: Any) -> Any:
        if not isinstance(value, Mapping):
            return value
        if "llm" in value:
            raise ValueError("llm was removed; configure loop.init_config.model instead")
        if "defaults" not in value:
            return value
        if not isinstance(value["defaults"], Mapping):
            raise ValueError("defaults must be a mapping of YAML anchor definitions")
        # YAML aliases are already expanded. This is authoring data, not a runtime section.
        return {key: item for key, item in value.items() if key != "defaults"}

    @staticmethod
    def selections() -> dict[str, AvatarModule]:
        """Each setting its schema marks as selecting an implementation (``SELECTS``), with the
        capability type its section's path is, in the schema's order."""
        return dict(_selections())

    def section(self, location: str) -> BaseModel:
        """The section a setting belongs to: ``tools.mcp`` for ``tools.mcp.plugin``."""
        section: BaseModel = self
        for part in location.split(".")[:-1]:
            section = getattr(section, part)
        return section

    def implementations(self) -> dict[str, tuple[AvatarModule, str]]:
        """The capability type and implementation name each setting selects: ``voice.stt.plugin``
        selects ``(voice.stt, openai_segment)``. What is installed, resolved and described: a
        part its settings say is idle (``idle``) among them. A part switched off selects nothing."""
        found = {}
        for location, module in self.selections().items():
            section: Any = self.section(location)
            if section.plugin:
                found[location] = (module, section.plugin)
        return found

    def plugin_factories(self) -> dict[str, tuple[AvatarModule, str]]:
        """The implementations selected (``implementations``) as start creates them: not a part
        its settings say is idle (``idle``, why it creates nothing yet, such as MCP with no
        server), which reads no credential, opens no store and runs nothing."""
        return {
            location: selected
            for location, selected in self.implementations().items()
            if getattr(self.section(location), "idle", None) is None
        }
