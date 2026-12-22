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

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.configs.setup_marks import SELECTS
from alphaavatar.agents.configs.vdb_config import VectorStoreConfig
from alphaavatar.agents.persona import PersonaBase
from alphaavatar.agents.runtime import AvatarRuntime
from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin


class PersonaStoreConfig(VectorStoreConfig):
    """Where Persona keeps its vectors: profiles, voices and faces apart."""

    profiler_collection_name: str = Field(
        default="persona_profiler", min_length=1, description="The collection of user profiles."
    )
    speaker_collection_name: str = Field(
        default="persona_speaker", min_length=1, description="The collection of stored voices."
    )
    face_collection_name: str = Field(
        default="persona_face", min_length=1, description="The collection of stored faces."
    )


class PersonaConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plugin: str = Field(
        default="default", description="Persona runtime plugin name.", json_schema_extra=SELECTS
    )
    vdb_config: PersonaStoreConfig = Field(
        default_factory=PersonaStoreConfig,
        repr=False,
        description="Where its vectors are kept, and the embeddings profiles are made with.",
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="Persona plugin-owned configuration."
    )

    def runner_config(self) -> dict[str, Any]:
        """What the plugin's inference runners read at launch; it holds credentials."""
        return self.vdb_config.model_dump(mode="json")

    def get_plugin(self, runtime: AvatarRuntime) -> PersonaBase:
        persona = AvatarModulePlugin.create(
            AvatarModule.PERSONA,
            self.plugin,
            runtime=runtime,
            init_config=self.init_config,
            vdb_config=self.vdb_config,
        )
        if persona is None:
            raise ValueError(f"Persona plugin '{self.plugin}' is not registered or returned None.")
        if not isinstance(persona, PersonaBase):
            raise TypeError(
                f"Persona plugin '{self.plugin}' must return PersonaBase, "
                f"got {type(persona).__name__}."
            )
        return persona
