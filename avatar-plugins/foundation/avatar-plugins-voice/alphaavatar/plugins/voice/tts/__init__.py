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

import inspect
from typing import TYPE_CHECKING, Any

from alphaavatar.agents.configs.schemas import CredentialNeed
from alphaavatar.agents.runtime.plugin import AvatarModulePlugin
from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress

from ..log import logger
from ..version import __version__
from .config import OpenAITTSConfig, TTSConfig, VoiceAITTSConfig

if TYPE_CHECKING:
    from .openai import OpenAITTS
    from .voiceai import VoiceAITTS


SERVED = ("init_config", "base_url")  # Where a server of one's own is written in its settings


def _credentials(
    settings: TTSConfig, implementation: type, provider: str
) -> tuple[CredentialNeed, ...]:
    """The variable its settings name (``api_key_env``), else its own; the provider's, unless a
    server of one's own (``base_url``) stands in for it."""
    default = inspect.signature(implementation).parameters["api_key_env"].default
    source = None if settings.base_url else provider
    return (CredentialNeed(settings.api_key_env or default, "speech synthesis", source=source),)


def _server(settings: TTSConfig) -> dict[str, str]:
    """A server of one's own and the variable its key is in, where the settings name them."""
    named = {"base_url": settings.base_url, "api_key_env": settings.api_key_env}
    return {name: value for name, value in named.items() if value is not None}


class OpenAITTSPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def settings(self) -> dict[str, Any]:
        return {"init_config": OpenAITTSConfig}

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        from .openai import OpenAITTS

        return _credentials(self.read("init_config", section.init_config), OpenAITTS, "OpenAI")

    def remote_services(self, section: Any) -> tuple[ServiceAddress, ...]:
        from .openai import address

        settings = self.read("init_config", section.init_config)
        own = settings.base_url is not None
        title = settings.base_url or "OpenAI"
        written = SERVED if own else ()
        return (ServiceAddress(title, address(settings.base_url), server=own, setting=written),)

    def get_plugin(self, *, init_config: dict[str, Any]) -> OpenAITTS:
        from .openai import OpenAITTS

        settings = self.read("init_config", init_config)
        return OpenAITTS(
            model=settings.model,
            speaker=settings.speaker,
            instructions=settings.instructions,
            speed=settings.speed,
            settings=settings.pcm(),
            **_server(settings),
        )


class VoiceAITTSPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def settings(self) -> dict[str, Any]:
        return {"init_config": VoiceAITTSConfig}

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        from .voiceai import VoiceAITTS

        return _credentials(self.read("init_config", section.init_config), VoiceAITTS, "Voice.ai")

    def remote_services(self, section: Any) -> tuple[ServiceAddress, ...]:
        from .voiceai import address

        settings = self.read("init_config", section.init_config)
        own = settings.base_url is not None
        title = settings.base_url or "Voice.ai"
        written = SERVED if own else ()
        return (ServiceAddress(title, address(settings.base_url), server=own, setting=written),)

    def get_plugin(self, *, init_config: dict[str, Any]) -> VoiceAITTS:
        from .voiceai import VoiceAITTS

        settings = self.read("init_config", init_config)
        return VoiceAITTS(
            model=settings.model,
            speaker=settings.voice_id,
            language=settings.language,
            settings=settings.pcm(),
            **_server(settings),
        )


__all__ = ["OpenAITTSPlugin", "VoiceAITTSPlugin"]
