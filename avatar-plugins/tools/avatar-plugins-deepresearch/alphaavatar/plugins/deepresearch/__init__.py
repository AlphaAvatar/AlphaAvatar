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
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from alphaavatar.agents.configs.schemas import CredentialNeed
from alphaavatar.agents.runtime.plugin import AvatarModulePlugin
from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress

from .version import __version__

TAVILY_API_KEY = "TAVILY_API_KEY"
TAVILY_ADDRESS = "https://api.tavily.com"  # Where its searches and extractions are asked

if TYPE_CHECKING:
    from alphaavatar.agents.runtime import AvatarRuntime
    from alphaavatar.agents.tools import ToolBase


class DeepResearchToolPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__("DeepResearch", __version__, __name__)

    def credentials(self, section: Any) -> tuple[CredentialNeed, ...]:
        """Tavily's key, unless its settings give it (``tavily_api_key``)."""
        if section.init_config.get("tavily_api_key"):
            return ()
        return (CredentialNeed(TAVILY_API_KEY, "web search", source="Tavily"),)

    def remote_services(self, section: Any) -> tuple[ServiceAddress, ...]:
        """Tavily's, which it searches and extracts with; the pages a search finds, read as
        they are found, are none it can declare."""
        return (ServiceAddress("Tavily", TAVILY_ADDRESS),)

    def get_plugin(self, *, runtime: AvatarRuntime, init_config: dict[str, Any]) -> ToolBase:
        from .service import DeepResearchService

        return DeepResearchService(runtime=runtime, init_config=init_config)
