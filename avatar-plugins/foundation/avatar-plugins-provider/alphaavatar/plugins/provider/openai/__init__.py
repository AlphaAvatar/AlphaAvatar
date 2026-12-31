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

from typing import TYPE_CHECKING

from alphaavatar.agents.runtime.plugin import AvatarModulePlugin
from alphaavatar.agents.runtime.plugin.schemas import ServedProvider

from ..version import __version__

if TYPE_CHECKING:
    from alphaavatar.agents.avatar.provider.base import StreamingLLMBase
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig

# A server of one's own with its Responses API can stand in for it.
OPENAI = ServedProvider(
    "openai",
    "OpenAI",
    "OPENAI_API_KEY",
    server=True,
    models=("gpt-5.6-luna", "gpt-4o", "gpt-4o-mini"),
    address="https://api.openai.com/v1",
)


class OpenAIResponsesPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__("OpenAI Responses", __version__, __name__)

    def providers(self, task: ProviderTaskConfig | None = None) -> tuple[ServedProvider, ...]:
        return (OPENAI,)

    def get_plugin(self, *, config: ProviderTaskConfig) -> StreamingLLMBase:
        from .llms.responses import OpenAIResponsesLLM

        return OpenAIResponsesLLM(config)
