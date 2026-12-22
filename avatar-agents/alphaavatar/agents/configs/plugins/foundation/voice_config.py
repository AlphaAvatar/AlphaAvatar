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
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator

from alphaavatar.agents.avatar.voice import STTBase, TTSBase, VADBase, VoiceBundle
from alphaavatar.agents.configs.setup_marks import ASKED, SERVER
from alphaavatar.agents.runtime.inference import InferenceExecutor
from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin, resolve_plugin
from alphaavatar.agents.utils.env_utils import check_server_key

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


class STTConfig(BaseModel):
    """Configuration for AlphaAvatar speech-to-text."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="openai_segment",
        min_length=1,
        description="STT implementation used by Interaction Router.",
    )
    model: str | None = Field(
        default="gpt-4o-transcribe",
        validate_default=True,
        description="Model used by the AlphaAvatar STT provider; required for an enabled plugin.",
        json_schema_extra=ASKED,
    )
    delay: Literal["minimal", "low", "medium", "high", "xhigh"] = Field(
        default="low", description="Realtime transcription latency/quality preference."
    )
    language: str | None = Field(
        default=None,
        pattern=r"^(auto|[a-z]{2,3})$",
        description=(
            "The language the speech is in, as an ISO-639-1 code (zh, en): a hint the model "
            "takes as given. Unset or auto: the model detects it, as for speech that mixes or "
            "switches languages."
        ),
    )
    prompt: str | None = Field(
        default=None,
        min_length=1,
        max_length=1024,
        description="Text that guides the transcription (its names, its style); none when unset.",
    )
    max_concurrent_requests: int | None = Field(
        default=None,
        ge=1,
        strict=True,
        description="Concurrent transcription requests per source; the plugin's limit when unset.",
    )
    base_url: str | None = Field(
        default=None, description="Optional provider API base URL.", json_schema_extra=SERVER
    )
    api_key_env: str | None = Field(
        default=None,
        pattern=r"^[A-Z][A-Z0-9_]*$",
        description="The environment variable holding its API key; the plugin's own when unset.",
    )

    @field_validator("model")
    @classmethod
    def check_model(cls, model: str | None, info: ValidationInfo) -> str | None:
        # The rule TTS keeps, at the field itself: a report names voice.stt.model. The plugin,
        # declared first, is validated before it.
        if info.data.get("plugin") is not None and (model is None or not model.strip()):
            raise ValueError("voice.stt.model is required for an enabled STT plugin")
        return model

    @model_validator(mode="after")
    def check_key_server(self) -> "STTConfig":
        check_server_key(self.api_key_env, self.base_url)
        return self

    def options(self) -> dict[str, object]:
        """The settings implementations may or may not take, as the plugin is given them: the
        ones that ask for something; ``language: auto`` and the default delay ask for nothing,
        detection being what the model does unasked. An accepted snapshot holds every default."""
        found: dict[str, object] = {}
        if self.delay != type(self).model_fields["delay"].default:
            found["delay"] = self.delay
        if self.language not in (None, "auto"):
            found["language"] = self.language
        if self.prompt is not None:
            found["prompt"] = self.prompt
        if self.max_concurrent_requests is not None:
            found["max_concurrent_requests"] = self.max_concurrent_requests
        return found

    def unsupported(self, factory: AvatarModulePlugin) -> list[tuple[str, str]]:
        """Each setting here its implementation does not take, by field, with why."""
        return [
            (name, f"voice.stt.plugin {self.plugin!r} does not take {name}")
            for name in self.options()
            if not factory.supports(name)
        ]

    def get_plugin(self) -> STTBase | None:
        if self.plugin is None:
            return None

        factory = resolve_plugin(AvatarModule.VOICE_STT, self.plugin).factory
        if problems := self.unsupported(factory):
            raise ValueError("; ".join(f"voice.stt.{name}: {why}" for name, why in problems))

        kwargs: dict[str, object] = {"model": self.model, **self.options()}
        if "delay" not in kwargs and factory.supports("delay"):
            kwargs["delay"] = self.delay
        if self.base_url is not None:
            kwargs["base_url"] = self.base_url
        if self.api_key_env is not None:
            kwargs["api_key_env"] = self.api_key_env

        return factory.get_plugin(**kwargs)


class TTSConfig(BaseModel):
    """Configuration for the TTS plugin used in the agent."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="openai", min_length=1, description="TTS implementation to use for text-to-speech."
    )
    model: str | None = Field(
        default="gpt-4o-mini-tts",
        description="Model to use for text-to-speech.",
        json_schema_extra=ASKED,
    )
    speaker: str | None = Field(
        default="ash",
        description="Speaker to use for text-to-speech; voice.ai uses voice_id.",
        json_schema_extra=ASKED,
    )
    instructions: str | None = Field(
        default=TTS_INSTRUCTIONS, description="Instructions for the TTS model."
    )
    speed: float = Field(default=1.15, ge=0.25, le=4.0, allow_inf_nan=False, strict=True)

    base_url: str | None = Field(
        default=None, description="Optional provider API base URL.", json_schema_extra=SERVER
    )
    api_key_env: str | None = Field(
        default=None,
        pattern=r"^[A-Z][A-Z0-9_]*$",
        description="The environment variable holding its API key; the plugin's own when unset.",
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

    @staticmethod
    def takes_instructions(plugin: str, model: str) -> bool:
        """Whether an implementation and model read instructions: Voice.ai, tts-1 and tts-1-hd
        do not."""
        return plugin != "voiceai" and model not in ("tts-1", "tts-1-hd")

    @staticmethod
    def takes_speed(plugin: str) -> bool:
        """Whether an implementation speaks at another speed than 1.0: Voice.ai does not."""
        return plugin != "voiceai"

    @model_validator(mode="before")
    @classmethod
    def _taken_defaults(cls, value: Any) -> Any:
        """Speed and instructions left out take their defaults where the implementation and
        model take them, else the values that mean none: 1.0, null. Given, each is checked."""
        if not isinstance(value, dict):
            return value
        plugin = value.get("plugin", cls.model_fields["plugin"].default)
        if plugin is None:
            return value

        model = value.get("model", cls.model_fields["model"].default)
        given = dict(value)
        if "speed" not in given and not cls.takes_speed(plugin):
            given["speed"] = 1.0
        if "instructions" not in given and not cls.takes_instructions(plugin, model):
            given["instructions"] = None
        return given

    @model_validator(mode="after")
    def validate_provider(self) -> "TTSConfig":
        check_server_key(self.api_key_env, self.base_url)
        if self.first_audio_hedge_after is not None and (
            self.first_audio_hedge_after >= min(self.first_audio_timeout, self.timeout)
            or self.max_retries < 1
        ):
            raise ValueError("First-audio hedging requires retry quota and a shorter deadline")
        if self.plugin is None:
            return self
        if not self.model or not self.model.strip():
            raise ValueError("voice.tts.model is required for an enabled TTS plugin")
        if self.plugin == "openai" and (not self.speaker or not self.speaker.strip()):
            raise ValueError("voice.tts.speaker is required for OpenAI TTS")
        if self.speaker is not None and not self.speaker.strip():
            raise ValueError("voice.tts.speaker cannot be blank")
        if not self.takes_speed(self.plugin) and self.speed != 1.0:
            raise ValueError("Voice.ai TTS does not support voice.tts.speed")
        if self.plugin == "voiceai" and self.instructions is not None:
            raise ValueError("Voice.ai TTS does not support instructions")
        if self.instructions is not None and len(self.instructions) > 4096:
            raise ValueError("TTS instructions exceed 4096 characters")
        if self.instructions is not None and not self.takes_instructions(self.plugin, self.model):
            raise ValueError("The selected TTS model does not support instructions")
        return self

    def get_plugin(self) -> TTSBase | None:
        if self.plugin is None:
            return None

        return AvatarModulePlugin.create(
            AvatarModule.VOICE_TTS,
            self.plugin,
            model=self.model,
            speaker=self.speaker,
            instructions=self.instructions,
            speed=self.speed,
            base_url=self.base_url,
            **({} if self.api_key_env is None else {"api_key_env": self.api_key_env}),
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


class VADConfig(BaseModel):
    """Configuration for AlphaAvatar voice activity detection."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="silero", min_length=1, description="VAD implementation used by Interaction Router."
    )
    min_speech_duration: float = Field(default=0.05, ge=0.0)
    # Silence after speech before a segment closes; the next segment continues the same input.
    min_silence_duration: float = Field(default=0.3, ge=0.0)
    activation_threshold: float = Field(default=0.5, gt=0.0, le=1.0)
    deactivation_threshold: float | None = Field(default=None, gt=0.0, le=1.0)
    smoothing_alpha: float = Field(default=0.35, ge=0.0, lt=1.0)
    queue_size: int = Field(default=256, gt=0)
    inference_timeout_sec: float = Field(default=0.5, gt=0.0)

    def get_plugin(self, *, inference_executor: InferenceExecutor) -> VADBase | None:
        if self.plugin is None:
            return None

        return AvatarModulePlugin.create(
            AvatarModule.VOICE_VAD,
            self.plugin,
            min_speech_duration=self.min_speech_duration,
            min_silence_duration=self.min_silence_duration,
            activation_threshold=self.activation_threshold,
            deactivation_threshold=self.deactivation_threshold,
            smoothing_alpha=self.smoothing_alpha,
            queue_size=self.queue_size,
            inference_timeout_sec=self.inference_timeout_sec,
            inference_executor=inference_executor,
        )


class VoiceConfig(BaseModel):
    """Shared voice factories; interruption is configured under router.init_config."""

    model_config = ConfigDict(extra="forbid")

    stt: STTConfig = Field(default_factory=STTConfig, title="Speech recognition")
    tts: TTSConfig = Field(default_factory=TTSConfig, title="Speech synthesis")
    vad: VADConfig = Field(default_factory=VADConfig, title="Voice activity detection")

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
