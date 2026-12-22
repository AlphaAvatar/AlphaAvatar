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

from alphaavatar.agents.runtime.plugin import AvatarModulePlugin

from ..log import logger
from ..version import __version__
from .config import SileroVADConfig
from .runner.silero_runner import SileroVADRunner
from .silero import SileroVAD

if TYPE_CHECKING:
    from alphaavatar.agents.runtime.inference import InferenceExecutor


class SileroVADPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__(__name__, __version__, __package__, logger)  # type: ignore

    def settings(self, init_config: dict[str, Any]) -> SileroVADConfig:
        return SileroVADConfig.model_validate(init_config)

    def inference_runners(self, config):
        return (SileroVADRunner,)

    def get_plugin(
        self, *, init_config: dict[str, Any], inference_executor: InferenceExecutor
    ) -> SileroVAD:
        settings = self.settings(init_config)
        return SileroVAD(**settings.model_dump(), inference_executor=inference_executor)


__all__ = ["SileroVAD", "SileroVADPlugin", "SileroVADRunner"]
