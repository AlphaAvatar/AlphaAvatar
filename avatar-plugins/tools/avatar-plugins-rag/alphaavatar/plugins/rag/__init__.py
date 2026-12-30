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

from typing import TYPE_CHECKING, Any

from alphaavatar.agents.configs.schemas import CredentialNeed
from alphaavatar.agents.runtime.plugin import AvatarModulePlugin

from .version import __version__

OPENAI_API_KEY = "OPENAI_API_KEY"

if TYPE_CHECKING:
    from alphaavatar.agents.runtime import AvatarRuntime
    from alphaavatar.agents.tools import ToolBase


class RAGToolPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__("RAG", __version__, __name__)

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        """OpenAI's key, which its libraries embed and answer with, unless its settings give it
        (``openai_api_key``)."""
        if section.init_config.get("openai_api_key"):
            return ()
        return (CredentialNeed(OPENAI_API_KEY, "RAG", source="OpenAI"),)

    def get_plugin(self, *, runtime: AvatarRuntime, init_config: dict[str, Any]) -> ToolBase:
        from .service import RAGService

        return RAGService(runtime=runtime, init_config=init_config)
