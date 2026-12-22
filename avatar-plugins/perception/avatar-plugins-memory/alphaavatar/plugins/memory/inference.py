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
    backend = config.backend
    if backend == "qdrant":
        from .storage.vdb.qdrant_runner import QdrantRunner as runner
    elif backend == "lancedb":
        from .storage.vdb.lancedb_runner import LanceDBRunner as runner
    else:
        raise ValueError(f"Unsupported vector backend: {backend!r}")

    return runner


def configure_inference_runners(config: AvatarConfig) -> tuple[type[InferenceRunner], ...]:
    return (get_vdb_runner(config.memory.vdb_config),)
