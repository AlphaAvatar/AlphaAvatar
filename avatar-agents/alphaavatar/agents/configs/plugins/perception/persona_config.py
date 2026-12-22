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

from alphaavatar.agents.persona import PersonaBase
from alphaavatar.agents.runtime import AvatarRuntime
from alphaavatar.agents.runtime.plugin import AvatarModule, AvatarModulePlugin
from alphaavatar.agents.utils.vdb.backend import default_embedding, snapshot_vdb_config


class PersonaConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plugin: str = Field(default="default", description="Persona runtime plugin name.")
    vdb_config: dict[str, Any] = Field(
        default_factory=lambda: {
            "profiler_collection_name": "persona_profiler",
            "speaker_collection_name": "persona_speaker",
            "face_collection_name": "persona_face",
            "embedding": default_embedding(),
        },
        repr=False,
        description="Persona VDB initialization parameters.",
    )
    init_config: dict[str, Any] = Field(
        default_factory=dict, description="Persona plugin-owned configuration."
    )

    def model_post_init(self, __context: Any) -> None:
        self.vdb_config = snapshot_vdb_config(self.vdb_config)

    def runner_config(self) -> dict[str, Any]:
        """What the plugin's inference runners read at launch; it holds credentials."""
        return self.vdb_config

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
