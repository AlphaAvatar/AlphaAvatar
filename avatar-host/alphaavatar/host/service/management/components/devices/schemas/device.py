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
"""A device as the Host keeps it."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from ....security.enums import Scope
from ....timestamps import stamp


@dataclass(slots=True)
class Device:
    """A device this Host authorized, as it keeps it: its credential's hash, never the
    credential, which the device made and holds. ``confirmed_at`` is null until the device
    confirmed it holds it: an approved device not confirmed is shown as such, and can be
    revoked."""

    id: str
    name: str  # As the device reported it: a label, not proof of anything
    fingerprint: str
    scopes: tuple[Scope, ...]
    credential_sha256: str = field(repr=False)
    created_at: float
    confirmed_at: float | None = None
    last_seen_at: float | None = None  # This run's, not kept

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> Device:
        confirmed = data.get("confirmed_at")
        return cls(
            id=str(data["id"]),
            name=str(data["name"]),
            fingerprint=str(data["fingerprint"]),
            scopes=tuple(Scope(scope) for scope in data["scopes"]),
            credential_sha256=str(data["credential_sha256"]),
            created_at=float(data["created_at"]),
            confirmed_at=None if confirmed is None else float(confirmed),
        )

    def stored(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "fingerprint": self.fingerprint,
            "scopes": [scope.value for scope in self.scopes],
            "credential_sha256": self.credential_sha256,
            "created_at": self.created_at,
            "confirmed_at": self.confirmed_at,
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "fingerprint": self.fingerprint,
            "scopes": [scope.value for scope in self.scopes],
            "created_at": stamp(self.created_at),
            "confirmed_at": stamp(self.confirmed_at),
            "last_seen_at": stamp(self.last_seen_at),
        }
