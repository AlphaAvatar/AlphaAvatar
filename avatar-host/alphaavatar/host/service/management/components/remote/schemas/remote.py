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
"""Remote access's setting as the Host keeps it: written whole with a revision, by the changes
that wrote it, each read back by its request ID."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ....timestamps import stamp

if TYPE_CHECKING:
    from ..enums import RequestState


@dataclass(frozen=True, slots=True)
class Change:
    """One write of the setting: the request that made it (the client's own ID), the revision
    it made and whether it enabled remote access, and when."""

    request_id: str
    revision: int
    enabled: bool
    at: float

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> Change:
        return cls(
            str(data["request_id"]), int(data["revision"]), bool(data["enabled"]), float(data["at"])
        )

    def to_stored(self) -> dict[str, Any]:
        return {
            "request_id": self.request_id,
            "revision": self.revision,
            "enabled": self.enabled,
            "at": self.at,
        }


@dataclass(frozen=True, slots=True)
class Setting:
    """Whether remote access is enabled, as last written: its revision rises with each write
    (0: never written, off), and it names the request that wrote it and when."""

    enabled: bool = False
    revision: int = 0
    request_id: str | None = None
    changed_at: float | None = None

    @classmethod
    def of(cls, change: Change | None) -> Setting:
        """The setting the last change made; never written, off."""
        if change is None:
            return cls()
        return cls(change.enabled, change.revision, change.request_id, change.at)

    def to_dict(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "revision": self.revision,
            "request_id": self.request_id,
            "changed_at": stamp(self.changed_at),
        }


@dataclass(frozen=True, slots=True)
class Request:
    """What became of one change, read back by its request ID: written (at its revision, to
    enable or not), not written, or unknown."""

    request_id: str
    state: RequestState
    revision: int | None = None
    enabled: bool | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "request_id": self.request_id,
            "state": self.state.value,
            "revision": self.revision,
            "enabled": self.enabled,
        }
