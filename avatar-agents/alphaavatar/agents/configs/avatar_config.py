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
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from alphaavatar.agents.configs.runtime_config import RuntimeConfig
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


class AvatarConfig(BaseModel):
    """Runtime settings and configurable Avatar plugins, not SDK generation settings."""

    # The outer model renders nested errors: plugin sections may carry credentials.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    # Avatar information and runtime configuration.
    avatar: AvatarInfoConfig
    runtime: RuntimeConfig = Field(default_factory=RuntimeConfig)

    # Foundation plugins.
    context: ContextConfig = Field(default_factory=ContextConfig, title="Context")
    loop: LoopConfig = Field(default_factory=LoopConfig, title="Conversation loop")
    voice: VoiceConfig = Field(default_factory=VoiceConfig)
    vision: VisionConfig = Field(default_factory=VisionConfig)

    # Agent-owned plugins.
    status: StatusConfig = Field(default_factory=StatusConfig, title="Status events")
    router: RouterConfig = Field(default_factory=RouterConfig, title="Interaction router")
    character: VirtualCharacterConfig = Field(
        default_factory=VirtualCharacterConfig, title="Virtual character"
    )
    memory: MemoryConfig = Field(default_factory=MemoryConfig, title="Memory")
    persona: PersonaConfig = Field(default_factory=PersonaConfig, title="Persona")
    tools: ToolsConfig = Field(default_factory=ToolsConfig)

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
        """Each setting that selects an implementation, with the capability type it selects."""
        return {
            "loop.plugin": AvatarModule.LOOP,
            "context.plugin": AvatarModule.CONTEXT,
            "voice.vad.plugin": AvatarModule.VOICE_VAD,
            "voice.stt.plugin": AvatarModule.VOICE_STT,
            "voice.tts.plugin": AvatarModule.VOICE_TTS,
            "status.plugin": AvatarModule.STATUS,
            "router.plugin": AvatarModule.ROUTER,
            "character.plugin": AvatarModule.CHARACTER,
            "memory.plugin": AvatarModule.MEMORY,
            "persona.plugin": AvatarModule.PERSONA,
            "tools.deepresearch.plugin": AvatarModule.DEEPRESEARCH,
            "tools.rag.plugin": AvatarModule.RAG,
            "tools.mcp.plugin": AvatarModule.MCP,
        }

    def plugin_factories(self) -> dict[str, tuple[AvatarModule, str]]:
        """The capability type and implementation name each setting selects, as start creates
        them: ``voice.stt.plugin`` selects ``(voice.stt, openai_segment)``. A part switched off
        selects nothing."""
        found = {}
        for location, module in self.selections().items():
            section: Any = self.section(location)
            # On with no server, MCP creates nothing, so selects nothing.
            if module == AvatarModule.MCP and not section.servers:
                continue
            if section.plugin:
                found[location] = (module, section.plugin)
        return found

    def section(self, location: str) -> BaseModel:
        """The section a setting belongs to: ``tools.mcp`` for ``tools.mcp.plugin``."""
        section: BaseModel = self
        for part in location.split(".")[:-1]:
            section = getattr(section, part)
        return section
