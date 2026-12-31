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
import inspect
from typing import Any

from alphaavatar.agents.configs.schemas import CredentialNeed
from alphaavatar.agents.runtime.plugin import AvatarModulePlugin
from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress

from ..log import logger
from ..version import __version__
from .config import OpenAIRealtimeSTTConfig, OpenAISegmentSTTConfig, OpenAISTTConfig
from .openai_realtime import OpenAIRealtimeSTT
from .openai_segment import OpenAISegmentSTT


def _credentials(settings: OpenAISTTConfig, implementation: type) -> tuple[CredentialNeed, ...]:
    """The variable its settings name (``api_key_env``), else its own; OpenAI's, unless a
    server of one's own (``base_url``) stands in for it."""
    default = inspect.signature(implementation).parameters["api_key_env"].default
    source = None if settings.base_url else "OpenAI"
    return (CredentialNeed(settings.api_key_env or default, "speech recognition", source=source),)


SERVED = ("init_config", "base_url")  # Where a server of one's own is written in its settings


def _remote_services(settings: OpenAISTTConfig, implementation: type) -> tuple[ServiceAddress, ...]:
    """Where it recognizes speech: a server of one's own (``base_url``, written where its settings
    hold it), else its own default."""
    default = inspect.signature(implementation).parameters["base_url"].default
    if settings.base_url is None:
        return (ServiceAddress("OpenAI", default),)
    own = ServiceAddress(settings.base_url, settings.base_url, server=True, setting=SERVED)
    return (own,)


def _server(settings: OpenAISTTConfig) -> dict[str, str]:
    """A server of one's own and the variable its key is in, where the settings name them."""
    named = {"base_url": settings.base_url, "api_key_env": settings.api_key_env}
    return {name: value for name, value in named.items() if value is not None}


class OpenAIRealtimeSTTPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def settings(self) -> dict[str, Any]:
        return {"init_config": OpenAIRealtimeSTTConfig}

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        return _credentials(self.read("init_config", section.init_config), OpenAIRealtimeSTT)

    def remote_services(self, section: Any) -> tuple[ServiceAddress, ...]:
        return _remote_services(self.read("init_config", section.init_config), OpenAIRealtimeSTT)

    def get_plugin(self, *, init_config: dict[str, Any]) -> OpenAIRealtimeSTT:
        settings = self.read("init_config", init_config)
        return OpenAIRealtimeSTT(
            model=settings.model,
            language=settings.detected,
            delay=settings.delay,
            **_server(settings),
        )


class OpenAISegmentSTTPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def settings(self) -> dict[str, Any]:
        return {"init_config": OpenAISegmentSTTConfig}

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        return _credentials(self.read("init_config", section.init_config), OpenAISegmentSTT)

    def remote_services(self, section: Any) -> tuple[ServiceAddress, ...]:
        return _remote_services(self.read("init_config", section.init_config), OpenAISegmentSTT)

    def get_plugin(self, *, init_config: dict[str, Any]) -> OpenAISegmentSTT:
        settings = self.read("init_config", init_config)
        return OpenAISegmentSTT(
            model=settings.model,
            language=settings.detected,
            prompt=settings.prompt,
            max_concurrent_requests=settings.max_concurrent_requests,
            **_server(settings),
        )


__all__ = ["OpenAIRealtimeSTTPlugin", "OpenAISegmentSTTPlugin"]
