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

from typing import TYPE_CHECKING, Any, ClassVar

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.configs.setup_marks import SELECTS, credentials, shown
from alphaavatar.agents.configs.vdb_config import VectorStoreConfig
from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin
from alphaavatar.agents.tools import ToolBase
from alphaavatar.agents.utils import resolve_env_placeholders

if TYPE_CHECKING:
    from alphaavatar.agents.runtime import AvatarRuntime


class ToolPluginConfig(BaseModel):
    """Common config for a tool plugin."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="default",
        description="Tool plugin name. Set to null to disable this tool.",
        json_schema_extra=SELECTS,
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="Custom initialization parameters for this tool plugin."
    )


class MCPStoreConfig(VectorStoreConfig):
    """Where MCP keeps its tools' vectors: on this machine."""

    servers: ClassVar[bool] = False

    collection_name: str = Field(
        default="mcp", min_length=1, description="The collection, or table, of its tools."
    )


class MCPConfig(BaseModel):
    """Configuration for MCP tool integration."""

    # Server headers and VDB settings carry credentials; errors report locations only.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    plugin: str | None = Field(
        default="default",
        description="MCP tool plugin name. Set to null to disable MCP tool creation.",
        json_schema_extra=SELECTS,
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="Custom initialization parameters for the MCP plugin."
    )
    vdb_config: MCPStoreConfig = Field(
        default_factory=MCPStoreConfig,
        repr=False,
        description="Where its tools' vectors are kept, and the embeddings they are made with.",
    )
    servers: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        repr=False,
        description="Mapping of MCP server identifiers to their configuration objects.",
        json_schema_extra=credentials("Authorization"),
    )

    @property
    def creates(self) -> bool:
        """Whether MCP is created: only then are its servers' credentials read and sent."""
        return self.plugin is not None

    @property
    def idle(self) -> str | None:
        """Why, selected, it creates nothing: no server yet; None once one is configured."""
        return None if self.servers else "no server yet: add one in its settings"

    def model_post_init(self, __context: Any) -> None:
        if self.creates:
            self.servers = resolve_env_placeholders(self.servers, ("servers",))

    def runner_config(self) -> dict[str, Any]:
        """What the plugin's inference runners read at launch; it holds credentials."""
        return {"vdb_config": self.vdb_config.model_dump(mode="json"), "servers": self.servers}


class ToolsConfig(BaseModel):
    """Configuration for AlphaAvatar tools."""

    model_config = ConfigDict(extra="forbid")

    deepresearch: ToolPluginConfig = Field(
        default_factory=ToolPluginConfig,
        title="DeepResearch",
        json_schema_extra=shown(
            title={"en": "Web research", "zh": "网页研究"},
            use={"en": "web search", "zh": "网页搜索"},
        ),
    )
    rag: ToolPluginConfig = Field(
        default_factory=ToolPluginConfig,
        title="RAG",
        json_schema_extra=shown(
            title={"en": "Knowledge search", "zh": "知识库检索"},
            use={"en": "knowledge search", "zh": "知识库检索"},
        ),
    )
    mcp: MCPConfig = Field(
        default_factory=MCPConfig,
        title="MCP",
        json_schema_extra=shown(title={"en": "MCP tools", "zh": "MCP 工具"}),
    )

    def get_tools(self, runtime: AvatarRuntime) -> tuple[ToolBase, ...]:
        tools = []

        selections = (
            (AvatarModule.DEEPRESEARCH, "deepresearch", self.deepresearch),
            (AvatarModule.RAG, "rag", self.rag),
        )
        for module, package, config in selections:
            if config.plugin is None:
                continue

            tool = AvatarModulePlugin.create(
                module, config.plugin, runtime=runtime, init_config=config.init_config
            )
            if not isinstance(tool, ToolBase):
                raise TypeError(f"Tool plugin {package} must return ToolBase")

            tools.append(tool)

        # Idle, as with no server, MCP connects to nothing: it is created once it is not.
        if self.mcp.creates and self.mcp.idle is None:
            tool = AvatarModulePlugin.create(
                AvatarModule.MCP,
                self.mcp.plugin,
                runtime=runtime,
                init_config=self.mcp.init_config,
                servers=self.mcp.servers,
                vdb_config=self.mcp.vdb_config,
            )
            if not isinstance(tool, ToolBase):
                raise TypeError("MCP plugin must return ToolBase")
            tools.append(tool)

        return tuple(tools)
