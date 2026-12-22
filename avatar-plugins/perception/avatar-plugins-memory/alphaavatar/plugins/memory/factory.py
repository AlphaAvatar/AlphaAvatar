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

import logging
from typing import TYPE_CHECKING, Any

from alphaavatar.agents.memory import MemoryBase
from alphaavatar.agents.runtime import AvatarRuntime
from alphaavatar.agents.runtime.plugin import AvatarModulePlugin

from .config import DefaultMemoryConfig
from .inference import configure_inference_runners, get_vdb_runner
from .processors import (
    ConversationProcessor,
    EnvironmentProcessor,
    RetrievalProcessor,
    ToolProcessor,
)
from .runtime import MemoryRuntime
from .storage import MemoryStore
from .version import __version__

if TYPE_CHECKING:
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.vdb_config import VectorStoreConfig
    from alphaavatar.agents.runtime.inference import InferenceRunner

logger = logging.getLogger(__name__)


class MemoryPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)

    def settings(self, init_config: dict[str, Any]) -> DefaultMemoryConfig:
        return DefaultMemoryConfig.model_validate(init_config)

    def inference_runners(self, config: AvatarConfig) -> tuple[type[InferenceRunner], ...]:
        return configure_inference_runners(config)

    def get_plugin(
        self,
        *,
        runtime: AvatarRuntime,
        avatar_id: str,
        maximum_memory_num: int,
        vdb_config: VectorStoreConfig,
        init_config: dict[str, Any] | None = None,
    ) -> MemoryBase:
        config = self.settings(init_config or {})

        store = MemoryStore(
            runtime=runtime, inference_method=get_vdb_runner(vdb_config).INFERENCE_METHOD
        )
        memory = MemoryRuntime(
            runtime=runtime, avatar_id=avatar_id, store=store, maximum_memory_num=maximum_memory_num
        )

        processors = []
        conversation = None

        if config.conversation.enabled:
            conversation = ConversationProcessor(
                runtime=runtime, memory=memory, config=config.conversation
            )
            processors.append(conversation)

        if config.tool.enabled:
            processors.append(ToolProcessor(runtime=runtime, memory=memory, config=config.tool))

        if config.environment.enabled:
            processors.append(
                EnvironmentProcessor(runtime=runtime, memory=memory, config=config.environment)
            )

        # Retrieval is Memory's own: selected, its memories are read back.
        processors.insert(
            0,
            RetrievalProcessor(
                runtime=runtime,
                memory=memory,
                config=config.retrieval,
                recall_observers=(
                    (conversation.record_recall,) if conversation is not None else ()
                ),
            ),
        )

        memory.bind_processors(processors)
        return memory
