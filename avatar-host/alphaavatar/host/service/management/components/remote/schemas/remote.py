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
from ..enums import AddressKind, NearbyState, RelayState

if TYPE_CHECKING:
    from ..enums import (
        FactName,
        FactState,
        Family,
        NearbyReason,
        Protocol,
        Reason,
        RemoteState,
        RouteSource,
    )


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
class Wanted:
    """The access remote access is to keep, as its setting says: ``nearby``, devices on this
    network; ``outside``, from outside it; ``relay``, through the relay service."""

    nearby: bool = False
    outside: bool = False
    relay: bool = False

    @property
    def any(self) -> bool:
        return self.nearby or self.outside or self.relay


@dataclass(frozen=True, slots=True)
class NearbyStatus:
    """How the Host stands for devices on its network: announced (DNS-SD, under ``name``) or not,
    why not, and since when (``at``: when it last changed, by the Host's clock)."""

    state: NearbyState = NearbyState.OFF
    reason: NearbyReason | None = None
    name: str | None = None
    at: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "state": self.state.value,
            "reason": self.reason.value if self.reason is not None else None,
            "name": self.name,
            "at": stamp(self.at),
        }


@dataclass(frozen=True, slots=True)
class RelayStatus:
    """How the Host stands with its relay service: its state, the service (its URL, as the Host's
    settings name it), the route it publishes while linked, why the last link failed, and when
    it last changed; and its signed document there: when the relay last took the one the Host
    publishes now (``published_at``; None: not since it changed, or never), and why the last
    publication failed (``publish_problem``)."""

    state: RelayState = RelayState.OFF
    service: str | None = None
    route: str | None = None
    problem: str | None = None
    at: float | None = None
    published_at: float | None = None
    publish_problem: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "state": self.state.value,
            "service": self.service,
            "route": self.route,
            "problem": self.problem,
            "at": stamp(self.at),
            "published_at": stamp(self.published_at),
            "publish_problem": self.publish_problem,
        }


@dataclass(frozen=True, slots=True)
class Status:
    """How remote access stands, as the Host can tell it: from outside, its state (and why it is
    unavailable), the routes it publishes (candidates until a device reaches one), what it read
    of the network, each fact with its own time, and the mappings it holds; on its network
    (``nearby``); and with its relay service (``relay``). Apart from the setting, which is read
    on its own. ``revision``: the setting's revision fully applied when it was read (a setting
    saved is applied after: its services stand as they run until then)."""

    state: RemoteState
    revision: int
    reason: Reason | None = None
    routes: tuple[str, ...] = ()
    facts: tuple[Fact, ...] = ()
    leases: tuple[Lease, ...] = ()
    checked_at: float | None = None
    problem: str | None = None
    nearby: NearbyStatus = NearbyStatus()
    relay: RelayStatus = RelayStatus()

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
            "nearby": self.nearby.to_dict(),
            "relay": self.relay.to_dict(),
        }


@dataclass(frozen=True, slots=True)
class Entry:
    """A route the Host is reached by: its address, where it comes from, what the address
    reaches, and whether the remote access setting opens and closes it (``switched``: its own
    entry and what remote access published) or not (the Host's settings keep it open, whatever
    remote access is). A route is a candidate: never one a device is known to reach."""

    address: str
    source: RouteSource
    reach: AddressKind
    switched: bool

    @property
    def outside(self) -> bool:
        """Whether its address may be reached from the internet (public, or a name)."""
        return self.reach in (AddressKind.PUBLIC, AddressKind.NAMED)

    def to_dict(self) -> dict[str, Any]:
        return {
            "address": self.address,
            "source": self.source.value,
            "reach": self.reach.value,
            "switched": self.switched,
        }
