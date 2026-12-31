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

import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from ....timestamps import stamp
from ..enums import AvatarState

if TYPE_CHECKING:
    from alphaavatar.host.configs import ApplicationConfig
    from alphaavatar.host.configs.schemas import ConfigSource


@dataclass(frozen=True, slots=True)
class LoadedAvatar:
    """A configuration loaded as start loads it: what a run starts from, and what it read."""

    config: ApplicationConfig
    source: ConfigSource
    files: dict[str, str]  # The revision of each file the load read, as it read it


@dataclass(slots=True)
class AvatarRun:
    """One start of an Avatar on this Host, from its request to its end."""

    # What was asked for: a bundle or file (None, the default bundle), KEY=VALUE overrides, and
    # the revision each file was reviewed at (loaded at another, the run fails).
    id: str
    target: str | None
    overrides: tuple[str, ...]
    reviewed: dict[str, str] = field(default_factory=dict)

    # What it loaded: its bundle or file, its Avatar, and each configuration file's revision then.
    source: dict[str, Any] | None = None
    avatar_id: str | None = None
    files: dict[str, str] = field(default_factory=dict)

    # Where it is, whether a stop was asked for, and why it ended when it failed.
    state: AvatarState = AvatarState.STARTING
    phase: str = "loading"
    stop_requested: bool = False
    failure: dict[str, Any] | None = None

    # When, in wall time.
    requested_at: float = field(default_factory=time.time)
    ready_at: float | None = None
    ended_at: float | None = None

    def request(self) -> dict[str, Any]:
        """What was asked for, overrides by key alone (a value may be a credential), and the
        run it starts."""
        keys = [item.partition("=")[0] for item in self.overrides]
        return {"run": self.id, "target": self.target, "override_keys": keys}

    def to_dict(self) -> dict[str, Any]:
        return {
            **self.request(),
            "id": self.id,
            "source": self.source,
            "avatar_id": self.avatar_id,
            "files": self.files,
            "state": self.state.value,
            "phase": self.phase,
            "stop_requested": self.stop_requested,
            "failure": self.failure,
            "requested_at": stamp(self.requested_at),
            "ready_at": stamp(self.ready_at),
            "ended_at": stamp(self.ended_at),
        }
