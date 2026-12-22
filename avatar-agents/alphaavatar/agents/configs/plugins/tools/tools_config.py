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

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin
from alphaavatar.agents.tools import ToolBase
from alphaavatar.agents.utils import resolve_env_placeholders
from alphaavatar.agents.utils.vdb.backend import default_embedding

if TYPE_CHECKING:
    from alphaavatar.agents.runtime import AvatarRuntime


class ToolPluginConfig(BaseModel):
    """Common config for a tool plugin."""

    model_config = ConfigDict(extra="forbid")

    plugin: str | None = Field(
        default="default", description="Tool plugin name. Set to null to disable this tool."
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="Custom initialization parameters for this tool plugin."
    )


class MCPConfig(BaseModel):
    """Configuration for MCP tool integration."""

    # Server headers and VDB settings carry credentials; errors report locations only.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    plugin: str | None = Field(
        default="default",
        description="MCP tool plugin name. Set to null to disable MCP tool creation.",
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="Custom initialization parameters for the MCP plugin."
    )
    vdb_config: dict[str, Any] = Field(
        default_factory=lambda: {"collection_name": "mcp", "embedding": default_embedding()},
        repr=False,
        description=(
            "Custom initialization parameters for the MCP VDB backend "
            "(e.g. host, port, url, api_key, prefer_grpc, embedding)."
        ),
    )
    servers: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        repr=False,
        description="Mapping of MCP server identifiers to their configuration objects.",
    )

    @property
    def creates(self) -> bool:
        """Whether MCP is created: only then are its servers' credentials read and sent."""
        return self.plugin is not None

    def model_post_init(self, __context: Any) -> None:
        if self.creates:
            self.servers = resolve_env_placeholders(self.servers, ("servers",))

    def runner_config(self) -> dict[str, Any]:
        """What the plugin's inference runners read at launch; it holds credentials."""
        return {"vdb_config": self.vdb_config, "servers": self.servers}


class ToolsConfig(BaseModel):
    """Configuration for AlphaAvatar tools."""

    model_config = ConfigDict(extra="forbid")

    deepresearch: ToolPluginConfig = Field(default_factory=ToolPluginConfig, title="DeepResearch")
    rag: ToolPluginConfig = Field(default_factory=ToolPluginConfig, title="RAG")
    mcp: MCPConfig = Field(default_factory=MCPConfig, title="MCP")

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

        # On with no server, MCP connects to nothing: it is created once one is configured.
        if self.mcp.creates and self.mcp.servers:
            tool = AvatarModulePlugin.create(
                AvatarModule.MCP,
                self.mcp.plugin,
                runtime=runtime,
                init_config=self.mcp.init_config,
                servers=self.mcp.servers,
                **({"vdb_config": self.mcp.vdb_config} if self.mcp.plugin == "default" else {}),
            )
            if not isinstance(tool, ToolBase):
                raise TypeError("MCP plugin must return ToolBase")
            tools.append(tool)

        return tuple(tools)
