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
from contextlib import AsyncExitStack
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.avatar.voice import STTBase, TTSBase, VADBase, VoiceBundle
from alphaavatar.agents.configs.setup_marks import SELECTS, shown
from alphaavatar.agents.runtime.inference import InferenceExecutor
from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin


class STTConfig(BaseModel):
    """Speech recognition: the implementation the Interaction Router transcribes speech with,
    and its own settings, as its schema has them."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="openai_segment",
        min_length=1,
        description="STT implementation used by Interaction Router.",
        json_schema_extra=SELECTS,
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="The implementation's own settings: its model, …"
    )

    def get_plugin(self) -> STTBase | None:
        return AvatarModulePlugin.create(
            AvatarModule.VOICE_STT, self.plugin, init_config=self.init_config
        )


class TTSConfig(BaseModel):
    """Speech synthesis: the implementation the Avatar speaks with, and its own settings."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="openai",
        min_length=1,
        description="TTS implementation to use for text-to-speech.",
        json_schema_extra=SELECTS,
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="The implementation's own settings: its model, voice, …"
    )

    def get_plugin(self) -> TTSBase | None:
        return AvatarModulePlugin.create(
            AvatarModule.VOICE_TTS, self.plugin, init_config=self.init_config
        )


class VADConfig(BaseModel):
    """Voice activity detection: the implementation speech segments are found with, and its
    own settings."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="silero",
        min_length=1,
        description="VAD implementation used by Interaction Router.",
        json_schema_extra=SELECTS,
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="The implementation's own settings: its thresholds, …"
    )

    def get_plugin(self, *, inference_executor: InferenceExecutor) -> VADBase | None:
        return AvatarModulePlugin.create(
            AvatarModule.VOICE_VAD,
            self.plugin,
            init_config=self.init_config,
            inference_executor=inference_executor,
        )


class VoiceConfig(BaseModel):
    """Shared voice factories; interruption is configured under router.init_config."""

    model_config = ConfigDict(extra="forbid")

    stt: STTConfig = Field(
        default_factory=STTConfig,
        title="Speech recognition",
        json_schema_extra=shown(
            title={"en": "Speech recognition", "zh": "语音识别"},
            use={"en": "speech recognition", "zh": "语音识别"},
        ),
    )
    tts: TTSConfig = Field(
        default_factory=TTSConfig,
        title="Speech synthesis",
        json_schema_extra=shown(
            title={"en": "Speech synthesis", "zh": "语音合成"},
            use={"en": "speech synthesis", "zh": "语音合成"},
        ),
    )
    vad: VADConfig = Field(
        default_factory=VADConfig,
        title="Voice activity detection",
        json_schema_extra=shown(title={"en": "Voice activity detection", "zh": "语音活动检测"}),
    )

    async def get_plugin(self, *, inference_executor: InferenceExecutor) -> VoiceBundle:
        async with AsyncExitStack() as resources:
            vad = self.vad.get_plugin(inference_executor=inference_executor)
            if vad is not None:
                resources.push_async_callback(vad.aclose)

            stt = self.stt.get_plugin()
            if stt is not None:
                resources.push_async_callback(stt.aclose)

            tts = self.tts.get_plugin()
            if tts is not None:
                resources.push_async_callback(tts.aclose)

            bundle = VoiceBundle(vad=vad, stt=stt, tts=tts)
            resources.pop_all()
            return bundle
