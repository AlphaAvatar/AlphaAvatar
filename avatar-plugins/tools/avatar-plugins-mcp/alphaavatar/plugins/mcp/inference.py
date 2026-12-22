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

from alphaavatar.agents.runtime.inference import InferenceRunner

if TYPE_CHECKING:
    from alphaavatar.agents.configs.avatar_config import AvatarConfig
    from alphaavatar.agents.configs.vdb_config import VectorStoreConfig


def get_vdb_runner(config: VectorStoreConfig) -> type[InferenceRunner]:
    """Its tools' vectors are in LanceDB, as ``config``'s schema keeps them."""
    from .runner import LanceDBRunner

    return LanceDBRunner


def configure_inference_runners(config: AvatarConfig) -> tuple[type[InferenceRunner], ...]:
    options = config.tools.mcp
    if not options.servers:
        return ()

    return (get_vdb_runner(options.vdb_config),)
