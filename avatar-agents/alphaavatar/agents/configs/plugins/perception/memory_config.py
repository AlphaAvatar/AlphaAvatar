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
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.configs.setup_marks import SELECTS
from alphaavatar.agents.configs.vdb_config import VectorStoreConfig
from alphaavatar.agents.memory import MemoryBase
from alphaavatar.agents.runtime import AvatarRuntime
from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin


class MemoryStoreConfig(VectorStoreConfig):
    """Where Memory keeps its vectors."""

    collection_name: str = Field(
        default="memory", min_length=1, description="The collection, or table, of its memories."
    )


class MemoryConfig(BaseModel):
    """Configuration for the Memory plugin used in the agent."""

    model_config = ConfigDict(extra="forbid")

    plugin: str = Field(
        default="default",
        description="Avatar Memory plugin to use for memory management.",
        json_schema_extra=SELECTS,
    )

    # Memory Metadata
    maximum_memory_num: int = Field(
        default=28, description="The maximum number of memory items to use"
    )

    # Memory init config
    init_config: dict = Field(
        default_factory=dict, description="Custom configuration parameters for the memory plugin."
    )

    vdb_config: MemoryStoreConfig = Field(
        default_factory=MemoryStoreConfig,
        repr=False,
        description="Where its memories' vectors are kept, and the embeddings they are made with.",
    )

    def runner_config(self) -> dict[str, Any]:
        """What the plugin's inference runners read at launch; it holds credentials."""
        return self.vdb_config.model_dump(mode="json")

    def get_plugin(self, runtime: AvatarRuntime, avatar_id: str) -> MemoryBase:
        """Returns the Memory plugin instance based on the configuration."""
        return AvatarModulePlugin.create(
            AvatarModule.MEMORY,
            self.plugin,
            runtime=runtime,
            avatar_id=avatar_id,
            maximum_memory_num=self.maximum_memory_num,
            vdb_config=self.vdb_config,
            init_config=self.init_config,
        )
