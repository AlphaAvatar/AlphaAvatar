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
"""How remote access stands, as the Host says it: what it read of the network, each fact with its
own time; the mappings it holds; and its status."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ....timestamps import stamp

if TYPE_CHECKING:
    from ..enums import FactName, FactState, Family, Protocol, Reason, RemoteState


@dataclass(frozen=True, slots=True)
class Fact:
    """One thing read of the network, at its own time, as it was read; its value when found,
    and what refused or why when it failed."""

    name: FactName
    state: FactState
    at: float
    value: str | None = None
    detail: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name.value,
            "state": self.state.value,
            "value": self.value,
            "detail": self.detail,
            "at": stamp(self.at),
        }


@dataclass(frozen=True, slots=True)
class Lease:
    """A mapping a gateway granted: from outside (``external``, its port) to this machine's
    network entry, until ``expires_at``; renewed halfway, removed when remote access stops.
    ``handle`` is what renewing or removing it needs beyond the ports (a PCP mapping's nonce, a
    UPnP pinhole's ID); ``gateway``, who granted it (its address, or a UPnP gateway's
    description URL), asked again to remove it wherever this machine is now."""

    protocol: Protocol
    family: Family
    internal: str
    internal_port: int
    external: str | None
    external_port: int
    lifetime: int
    granted_at: float
    handle: str | None = None
    gateway: str | None = None

    @property
    def expires_at(self) -> float:
        return self.granted_at + self.lifetime

    @property
    def renew_at(self) -> float:
        return self.granted_at + self.lifetime / 2

    def to_dict(self) -> dict[str, Any]:
        return {
            "protocol": self.protocol.value,
            "family": self.family.value,
            "external": self.external,
            "external_port": self.external_port,
            "internal_port": self.internal_port,
            "granted_at": stamp(self.granted_at),
            "expires_at": stamp(self.expires_at),
        }


@dataclass(frozen=True, slots=True)
class Status:
    """How remote access stands, as the Host can tell it: its state (and why it is unavailable),
    the routes it publishes from outside (candidates until a device reaches one), what it read
    of the network, each fact with its own time, and the mappings it holds. Apart from the
    setting, which is read on its own."""

    state: RemoteState
    revision: int
    reason: Reason | None = None
    routes: tuple[str, ...] = ()
    facts: tuple[Fact, ...] = ()
    leases: tuple[Lease, ...] = ()
    checked_at: float | None = None
    problem: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "state": self.state.value,
            "revision": self.revision,
            "reason": self.reason.value if self.reason is not None else None,
            "routes": list(self.routes),
            "facts": [fact.to_dict() for fact in self.facts],
            "mappings": [lease.to_dict() for lease in self.leases],
            "checked_at": stamp(self.checked_at),
            "problem": self.problem,
        }
