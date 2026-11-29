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
from typing import Any

from ..enums import PairingCodeState, PairingRequestState, Scope
from .operation import stamp


@dataclass(slots=True)
class Device:
    """A device this Host authorized, as it keeps it: its token's hash, never the token."""

    id: str
    name: str  # As the device reported it: a label, not proof of anything
    fingerprint: str
    scopes: tuple[Scope, ...]
    token_sha256: str = field(repr=False)
    created_at: float
    last_seen_at: float | None = None  # This run's, not kept

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> Device:
        return cls(
            id=str(data["id"]),
            name=str(data["name"]),
            fingerprint=str(data["fingerprint"]),
            scopes=tuple(Scope(scope) for scope in data["scopes"]),
            token_sha256=str(data["token_sha256"]),
            created_at=float(data["created_at"]),
        )

    def stored(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "fingerprint": self.fingerprint,
            "scopes": [scope.value for scope in self.scopes],
            "token_sha256": self.token_sha256,
            "created_at": self.created_at,
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "fingerprint": self.fingerprint,
            "scopes": [scope.value for scope in self.scopes],
            "created_at": stamp(self.created_at),
            "last_seen_at": stamp(self.last_seen_at),
        }


@dataclass(slots=True)
class PairingCode:
    """One generation of a pairing code: its hash, its lifetime and the requests made with it."""

    generation: str
    code_sha256: str = field(repr=False)
    created_at: float
    expires_at: float
    state: PairingCodeState = PairingCodeState.ACTIVE
    failures: int = 0  # Wrong codes tried while it was active
    requests: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "generation": self.generation,
            "state": self.state.value,
            "created_at": stamp(self.created_at),
            "expires_at": stamp(self.expires_at),
        }


@dataclass(slots=True)
class PairingRequest:
    """A device's request to pair with a code's generation, and its decision."""

    id: str
    generation: str
    device_name: str
    device_key_sha256: str = field(repr=False)
    fingerprint: str
    scopes: tuple[Scope, ...]
    created_at: float
    expires_at: float  # Undecided by then, it lapses; approved, its token waits that long
    state: PairingRequestState = PairingRequestState.PENDING
    decided_at: float | None = None
    device_id: str | None = None
    token: str | None = field(default=None, repr=False)  # Handed to the device once

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "generation": self.generation,
            "device_name": self.device_name,
            "fingerprint": self.fingerprint,
            "scopes": [scope.value for scope in self.scopes],
            "state": self.state.value,
            "created_at": stamp(self.created_at),
            "expires_at": stamp(self.expires_at),
            "decided_at": stamp(self.decided_at),
            "device_id": self.device_id,
        }
