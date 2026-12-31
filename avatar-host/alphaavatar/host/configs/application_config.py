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

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pathlib import Path

    from pydantic.fields import FieldInfo

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.workspace import WorkspacePaths
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from .host_config import HostConfig
    from .schemas import ConfigSource


@dataclass(frozen=True, slots=True)
class ApplicationConfig:
    """An application configuration as loaded and validated: what a Host runs."""

    host: HostConfig
    avatar: AvatarConfig

    paths: ApplicationPaths
    workspace: WorkspacePaths

    # Resolved input, not a file to re-read after accepting an assignment.
    payload: str = field(repr=False)
    previous_workspace_roots: tuple[Path, ...] = ()
    # The bundle or file it was loaded from, which reports name; None when built from data.
    source: ConfigSource | None = None


def selection_fields(location: str) -> tuple[FieldInfo, FieldInfo | None]:
    """The field a bundle's setting is in the schemas a bundle composes (``host.rtc.backend``,
    ``voice.stt.plugin``), and the field holding its section (None for a top-level one)."""
    from alphaavatar.agents.configs import AvatarConfig

    from .host_config import HostConfig

    keys = location.split(".")
    hosted = keys[0] == "host"
    model = HostConfig if hosted else AvatarConfig
    keys = keys[1:] if hosted else keys
    holder = None
    for key in keys[:-1]:
        holder = model.model_fields[key]
        model = holder.annotation
    return model.model_fields[keys[-1]], holder
