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
"""What asking gateways to let connections in needs and finds."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ..enums import Reason
    from .remote import Fact, Lease


@dataclass(frozen=True, slots=True)
class Ports:
    """Where gateways are asked: PCP's and NAT-PMP's port (5351, RFC 6887 and RFC 6886), the
    SSDP search's target (UPnP's multicast group) and how long its answers are waited for.
    Tests ask gateways of their own on this machine."""

    pcp: int = 5351
    natpmp: int = 5351
    ssdp: tuple[str, int] = ("239.255.255.250", 1900)
    ssdp_wait: float = 2.0


@dataclass(frozen=True, slots=True)
class Gateway:
    """A UPnP gateway as its description names it: its connection service and control URL,
    and its IPv6 firewall control's, if it has one."""

    location: str
    service: str
    control: str
    firewall: str | None = None


@dataclass(frozen=True, slots=True)
class PortMapping:
    """A port mapping as a UPnP gateway lists it: its outside port and protocol, the address
    and port inside it leads to, and its description (who made it, as its maker said)."""

    external_port: int
    protocol: str
    internal: str
    internal_port: int
    description: str


@dataclass(frozen=True, slots=True)
class Outcome:
    """One reading of the network: what it found, each fact at its own time; the mappings now
    held; the routes from outside to publish; and, when there is none, why."""

    facts: tuple[Fact, ...]
    leases: tuple[Lease, ...]
    routes: tuple[str, ...]
    reason: Reason | None
    problem: str | None = None
