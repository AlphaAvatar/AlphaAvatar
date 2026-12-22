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

from alphaavatar.agents.runtime.plugin import AvatarModulePlugin, CredentialNeed

from ..log import logger
from ..version import __version__
from .openai_realtime import OpenAIRealtimeSTT
from .openai_segment import OpenAISegmentSTT


class OpenAIRealtimeSTTPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def supports(self, option: str) -> bool:
        return option in inspect.signature(OpenAIRealtimeSTT).parameters

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        """The variable its section names (``api_key_env``), else its own; OpenAI's, unless a
        server of one's own (``base_url``) stands in for it."""
        variable = (
            section.api_key_env
            or inspect.signature(OpenAIRealtimeSTT).parameters["api_key_env"].default
        )
        source = None if section.base_url else "OpenAI"
        return (CredentialNeed(variable, "speech recognition", source=source),)

    def get_plugin(self, *args, **kwargs):
        return OpenAIRealtimeSTT(*args, **kwargs)


class OpenAISegmentSTTPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def supports(self, option: str) -> bool:
        return option in inspect.signature(OpenAISegmentSTT).parameters

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        """The variable its section names (``api_key_env``), else its own; OpenAI's, unless a
        server of one's own (``base_url``) stands in for it."""
        variable = (
            section.api_key_env
            or inspect.signature(OpenAISegmentSTT).parameters["api_key_env"].default
        )
        source = None if section.base_url else "OpenAI"
        return (CredentialNeed(variable, "speech recognition", source=source),)

    def get_plugin(self, *args, **kwargs):
        return OpenAISegmentSTT(*args, **kwargs)


__all__ = ["OpenAIRealtimeSTTPlugin", "OpenAISegmentSTTPlugin"]
