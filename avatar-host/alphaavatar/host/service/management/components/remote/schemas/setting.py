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
"""Remote access's setting as the Host keeps it: who may reach the Host from elsewhere (devices
on this network, from outside it, by a relay), written whole with a revision by the changes
that wrote it, each read back by its request ID."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ....timestamps import stamp

if TYPE_CHECKING:
    from ..enums import RequestState


REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{22}")  # 22 base64url characters, made by the caller
LATEST_TIME = 253402300799  # 9999-12-31T23:59:59Z: the last a stored time may be, as stamped


def request_id_of(value: Any) -> str:
    """A request ID as stored: refused (``ValueError``) when it is none."""
    if not isinstance(value, str) or REQUEST_ID.fullmatch(value) is None:
        raise ValueError(f"not a request ID: {value!r}")
    return value


def time_of(value: Any) -> float:
    """A stored time, in seconds since the epoch: refused (``ValueError``) unless a number
    between the epoch and the year 9999 (milliseconds taken for seconds are past it)."""
    if type(value) not in (int, float) or not 0 <= value <= LATEST_TIME:
        raise ValueError(f"not a time: {value!r}")
    return float(value)


@dataclass(frozen=True, slots=True)
class Access:
    """How the Host may be reached from other devices: ``nearby``, by those on its network (its
    network entry open there, and announced: DNS-SD); ``outside``, from outside its network
    (its gateway asked for mappings, the routes found published); ``relay``, through the relay
    service its settings name, when direct routes fail. All off: none of them."""

    nearby: bool = False
    outside: bool = False
    relay: bool = False

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> Access:
        """The switches as stored, each a boolean (``ValueError`` otherwise)."""
        values = (data["nearby"], data["outside"], data["relay"])
        if any(type(value) is not bool for value in values):
            raise ValueError(f"not booleans: {values!r}")
        return cls(*values)

    def to_dict(self) -> dict[str, bool]:
        return {"nearby": self.nearby, "outside": self.outside, "relay": self.relay}


@dataclass(frozen=True, slots=True)
class Change:
    """One write of the setting: the request that made it (the client's own ID), the revision
    it made and the access it set, and when. ``sealed``: a change of no effect
    the Host wrote over a request read back as not applied, so that its base revision is gone
    and it can never be written."""

    request_id: str
    revision: int
    access: Access
    at: float
    sealed: bool = False

    @classmethod
    def from_stored(cls, data: Any) -> Change:
        """A change as stored, its fields of their own types only (``ValueError`` otherwise):
        the text "false" is no boolean, nor ``true`` a revision."""
        fields = ("request_id", "revision", "nearby", "outside", "relay", "at", "sealed")
        if not isinstance(data, dict) or set(data) != set(fields):
            raise ValueError("not a change")

        revision, sealed = data["revision"], data["sealed"]
        if type(revision) is not int or revision < 1:
            raise ValueError(f"not a revision: {revision!r}")
        if type(sealed) is not bool:
            raise ValueError(f"not a boolean: {sealed!r}")
        access = Access.from_stored(data)
        return cls(request_id_of(data["request_id"]), revision, access, time_of(data["at"]), sealed)

    def to_stored(self) -> dict[str, Any]:
        return {
            "request_id": self.request_id,
            "revision": self.revision,
            **self.access.to_dict(),
            "at": self.at,
            "sealed": self.sealed,
        }


@dataclass(frozen=True, slots=True)
class Setting:
    """The access remote access allows, as last written: its revision rises with each write
    (0: never written, all off), and it names the request that wrote it and when."""

    access: Access = Access()
    revision: int = 0
    request_id: str | None = None
    changed_at: float | None = None

    @classmethod
    def of(cls, change: Change | None) -> Setting:
        """The setting the last change made; never written, off."""
        if change is None:
            return cls()
        request_id = None if change.sealed else change.request_id  # No client's write
        return cls(change.access, change.revision, request_id, change.at)

    def to_dict(self) -> dict[str, Any]:
        return {
            **self.access.to_dict(),
            "revision": self.revision,
            "request_id": self.request_id,
            "changed_at": stamp(self.changed_at),
        }


@dataclass(frozen=True, slots=True)
class Request:
    """What became of one change, read back by its request ID: written (at its revision, the
    access it set), not written, or unknown."""

    request_id: str
    state: RequestState
    revision: int | None = None
    access: Access | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "request_id": self.request_id,
            "state": self.state.value,
            "revision": self.revision,
            "access": self.access.to_dict() if self.access is not None else None,
        }
