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

from pydantic import BaseModel, ConfigDict, Field, model_validator

from alphaavatar.agents.configs.setup_marks import asked, server, shown
from alphaavatar.agents.utils.env_utils import check_server_key

from .codec.pcm import PCMSettings

# How speech is synthesized where its model reads instructions.
TTS_INSTRUCTIONS = (
    "Speak naturally, as if having a relaxed, attentive conversation with one person. Use a "
    "warm voice, a steady conversational rhythm, and clear articulation. Keep pauses brief and "
    "meaningful. Connect phrases smoothly without stretching vowels or lingering at sentence "
    "endings. Use subtle, natural intonation; avoid a formal announcer style or exaggerated "
    "emotion. Follow the language of the supplied text. Use natural Mandarin for Chinese and "
    "clear pronunciation for names, numbers, and English words. Read only the supplied text. Do"
    " not add greetings, fillers, reactions, translations, or explanations, and do not rewrite "
    "or omit words.\n"
)
# OpenAI's models reading no instructions.
NO_INSTRUCTIONS = ("tts-1", "tts-1-hd")
# How an interface names what setup asks here.
MODEL = shown(title={"en": "Speech model", "zh": "语音模型"})
VOICE = shown(title={"en": "Voice", "zh": "声音"})
SERVER = shown(title={"en": "Use your own server", "zh": "使用自有服务器"})


class TTSConfig(BaseModel):
    """What both speech syntheses take: a server of one's own, and the transport's bounds."""

    model_config = ConfigDict(extra="forbid")

    base_url: str | None = Field(
        default=None,
        description="A server of your own with the provider's API in place of its own; null: "
        "the provider's.",
        json_schema_extra=server(key="api_key_env", remote_https=True) | SERVER,
    )
    api_key_env: str | None = Field(
        default=None,
        pattern=r"^[A-Z][A-Z0-9_]*$",
        description="The environment variable holding its API key; null: the provider's own.",
    )

    # HTTP waits and retry backoff; queued audio and local playout do not use this budget.
    timeout: float = Field(default=30.0, gt=0, le=3600, allow_inf_nan=False)
    first_audio_timeout: float = Field(default=5.0, gt=0, le=3600, allow_inf_nan=False)
    read_timeout: float = Field(default=15.0, gt=0, le=3600, allow_inf_nan=False)

    # Slow-response diagnostics are independent of hard deadlines.
    slow_response_after: float = Field(default=2.5, gt=0, le=3600, allow_inf_nan=False)
    trust_env: bool = Field(default=False, strict=True)

    # Optional speculation spends retry quota and may incur a second synthesis charge.
    first_audio_hedge_after: float | None = Field(
        default=2.5, gt=0, le=3600, allow_inf_nan=False, strict=True
    )
    max_retries: int = Field(default=1, ge=0, le=3, strict=True)
    retry_interval: float = Field(default=0.1, gt=0, le=3600, allow_inf_nan=False)
    frame_size_ms: int = Field(default=20, ge=1, le=100, strict=True)
    queue_frames: int = Field(default=64, ge=1, le=128, strict=True)
    max_streams: int = Field(default=4, ge=1, le=32, strict=True)
    max_audio_seconds: float = Field(default=120.0, gt=0, le=3600, allow_inf_nan=False)

    @model_validator(mode="after")
    def check_transport(self) -> TTSConfig:
        check_server_key(self.api_key_env, self.base_url)
        if self.first_audio_hedge_after is not None and (
            self.first_audio_hedge_after >= min(self.first_audio_timeout, self.timeout)
            or self.max_retries < 1
        ):
            raise ValueError("First-audio hedging requires retry quota and a shorter deadline")
        return self

    def pcm(self) -> PCMSettings:
        """The transport's bounds, as the PCM codec takes them."""
        return PCMSettings(
            timeout=self.timeout,
            first_audio_timeout=self.first_audio_timeout,
            read_timeout=self.read_timeout,
            slow_response_after=self.slow_response_after,
            trust_env=self.trust_env,
            first_audio_hedge_after=self.first_audio_hedge_after,
            max_retries=self.max_retries,
            retry_interval=self.retry_interval,
            frame_size_ms=self.frame_size_ms,
            queue_frames=self.queue_frames,
            max_streams=self.max_streams,
            max_audio_seconds=self.max_audio_seconds,
        )


class OpenAITTSConfig(TTSConfig):
    """OpenAI's speech synthesis."""

    model: str = Field(
        default="gpt-4o-mini-tts",
        pattern=r"\S",
        description="The speech model.",
        json_schema_extra=asked(("gpt-4o-mini-tts", *NO_INSTRUCTIONS), custom=True) | MODEL,
    )
    speaker: str = Field(
        default="ash",
        pattern=r"\S",
        description="The voice it speaks with.",
        json_schema_extra=asked(
            tuple("alloy ash ballad coral echo fable nova onyx sage shimmer verse".split()),
            custom=True,
        )
        | VOICE,
    )
    instructions: str | None = Field(
        default=TTS_INSTRUCTIONS,
        max_length=4096,
        description="How it speaks, for a model that reads instructions; null: none.",
    )
    speed: float = Field(default=1.15, ge=0.25, le=4.0, allow_inf_nan=False, strict=True)

    @model_validator(mode="before")
    @classmethod
    def _taken_instructions(cls, value: Any) -> Any:
        """Instructions left out are none for a model that reads none; given, checked."""
        if not isinstance(value, dict):
            return value
        model = value.get("model", cls.model_fields["model"].default)
        if model in NO_INSTRUCTIONS and "instructions" not in value:
            return {**value, "instructions": None}
        return value

    @model_validator(mode="after")
    def check_instructions(self) -> OpenAITTSConfig:
        if self.instructions is not None and self.model in NO_INSTRUCTIONS:
            raise ValueError(f"{self.model} reads no instructions: set them to null")
        return self


class VoiceAITTSConfig(TTSConfig):
    """Voice.ai's speech synthesis, at its one speed and without instructions."""

    model: str = Field(
        default="voiceai-tts-v1-latest",
        pattern=r"\S",
        description="The speech model.",
        json_schema_extra=asked(("voiceai-tts-v1-latest",), custom=True) | MODEL,
    )
    voice_id: str | None = Field(
        default=None,
        pattern=r"\S",
        description="The Voice.ai voice it speaks with, by its ID; null: its default voice.",
        json_schema_extra=asked(custom=True) | VOICE,
    )
    language: str = Field(
        default="en", pattern=r"\S", description="The language Voice.ai speaks the text in."
    )
