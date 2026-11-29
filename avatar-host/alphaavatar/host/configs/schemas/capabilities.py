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

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from alphaavatar.agents.runtime.plugin import PluginSelection


@dataclass(frozen=True, slots=True)
class Need:
    location: str  # The setting that selects it, e.g. voice.vad.plugin.
    requirement: str  # A PEP 508 requirement, e.g. alpha-avatar-plugins-voice[silero].


@dataclass(frozen=True, slots=True)
class Capabilities:
    needs: tuple[Need, ...]
    selection: PluginSelection

    @property
    def problems(self) -> tuple[str, ...]:
        """Selections no single installed implementation serves, by location."""
        return tuple(f"{location}: {error}" for location, error in self.selection.problems.items())
