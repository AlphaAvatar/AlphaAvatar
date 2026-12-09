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

import hmac
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from ....timestamps import stamp
from ..enums import PairingCodeState, PairingKind, PairingRequestState

if TYPE_CHECKING:
    from ....security.enums import Scope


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
class LocalWindow:
    """When a first device may ask without a code, through this computer's local entry: the
    first authorization's, open until a device is granted ``pair`` (no end of its own); or one
    the Host's own user reopened after it closed, for one request, until ``expires_at``. One
    request of it waits at a time."""

    generation: str
    opened_at: float
    expires_at: float | None
    reopened: bool
    requests: list[str] = field(default_factory=list)
    # How it ended, once it did: ``expired`` (its time up), ``closed`` (its owner closed it, or
    # the first authorization closed), ``taken`` (its one request approved).
    ended: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "generation": self.generation,
            "reopened": self.reopened,
            "opened_at": stamp(self.opened_at),
            "expires_at": stamp(self.expires_at),
            "ended": self.ended,
        }

    def end(self, how: str) -> None:
        if self.ended is None:
            self.ended = how


@dataclass(frozen=True, slots=True)
class Replacing:
    """The code a new one is to replace, as its caller last saw it (``generation``; None: none):
    the new one is made only while that is still the current one."""

    generation: str | None


@dataclass(slots=True)
class PairingOperation:
    """An open or a close of the local window, or a new code, under the ID its caller made:
    ``pending`` while it waits for the decision lock, ``done`` with what it did (the window it
    opened or left; the code it made, shown again only to the same operation), ``failed`` when it
    ended without being done. Kept in memory: a Host restarted knows none."""

    operation: str
    kind: str
    state: str = "pending"
    window: LocalWindow | None = None
    code: str | None = field(default=None, repr=False)
    issued: PairingCode | None = None
    url: str | None = None  # The address the code's invitation names, when not the Host's own


@dataclass(slots=True)
class PairingRequest:
    """A device's request to pair, with a code's generation or a local window's, under the ID
    the device made, and its decision. What it was made with (how, its code's hash (none for a
    local request), name, scopes and the hash of the credential the device holds) is what a
    repeat of it must bring again. ``comparison_code`` is the Host's: six digits chosen at
    random as the request is made, none the same as another undecided request's, which both
    sides show to compare; it is no secret, and stands for none of the request's ID, credential
    or scopes, which an approval names in full."""

    id: str
    kind: PairingKind
    generation: str
    code_sha256: str = field(repr=False)
    device_name: str
    credential_sha256: str = field(repr=False)
    fingerprint: str
    comparison_code: str
    scopes: tuple[Scope, ...]
    created_at: float
    expires_at: float  # Undecided by then, it lapses
    state: PairingRequestState = PairingRequestState.PENDING
    decided_at: float | None = None
    device_id: str | None = None

    def same(
        self,
        kind: PairingKind,
        code_sha256: str,
        device_name: str,
        scopes: tuple[Scope, ...],
        credential_sha256: str,
    ) -> bool:
        """Whether a repeat brings what this request was made with."""
        return (
            self.kind == kind
            and self.code_sha256 == code_sha256
            and self.device_name == device_name
            and self.scopes == scopes
            and hmac.compare_digest(self.credential_sha256, credential_sha256)
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind.value,
            "generation": self.generation,
            "device_name": self.device_name,
            "fingerprint": self.fingerprint,
            "comparison_code": self.comparison_code,
            "credential_sha256": self.credential_sha256,
            "scopes": [scope.value for scope in self.scopes],
            "state": self.state.value,
            "created_at": stamp(self.created_at),
            "expires_at": stamp(self.expires_at),
            "decided_at": stamp(self.decided_at),
            "device_id": self.device_id,
        }
