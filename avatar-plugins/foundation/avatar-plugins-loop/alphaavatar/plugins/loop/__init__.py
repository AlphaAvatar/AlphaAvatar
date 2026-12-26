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

from .version import __version__

if TYPE_CHECKING:
    from alphaavatar.agents.avatar.loop import Loop
    from alphaavatar.agents.runtime import AvatarRuntime


class RealtimeLoopPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__("Realtime interaction loop", __version__, __name__)

    def settings(self) -> dict[str, Any]:
        from .config import RealtimeLoopConfig

        return {"init_config": RealtimeLoopConfig}

    def get_plugin(self, *, runtime: AvatarRuntime, init_config: Any) -> Loop:
        from .loop import AvatarLoop

        return AvatarLoop(self.read("init_config", init_config), runtime=runtime)
