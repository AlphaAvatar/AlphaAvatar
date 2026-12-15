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
"""How remote access stands and what it reads of the network, as the Host says it."""

from __future__ import annotations

from enum import StrEnum


class RemoteState(StrEnum):
    """Where the Host's remote access stands: what the Host itself can tell. Reachable from
    outside is never one: only a device that reached a route from another network can say so
    (the App's evidence), never the Host, nor a mapping it made."""

    OFF = "off"  # Not enabled
    CHECKING = "checking"  # Enabled; the network is being read, a mapping asked for
    CANDIDATE = "candidate"  # Routes published from outside, for a device to verify
    UNAVAILABLE = "unavailable"  # Enabled, and nothing reaches it from outside: see the reason
    UNKNOWN = "unknown"  # Enabled; how it stands cannot be told now (a reading failed)


class Reason(StrEnum):
    """Why no route from outside is published, as far as the Host can tell."""

    CGNAT = "cgnat"  # The gateway's own address is a carrier's (100.64.0.0/10)
    DOUBLE_NAT = "double_nat"  # The gateway's own address is private: another NAT beyond it
    GATEWAY_UNSUPPORTED = "gateway_unsupported"  # No PCP, NAT-PMP or UPnP-IGD answered
    MAPPING_REFUSED = "mapping_refused"  # The gateway answered and refused the mapping
    NO_NETWORK = "no_network"  # No address of this machine on a network
    LISTENER_UNAVAILABLE = "listener_unavailable"  # The network entry could not listen
    ADDRESS_UNKNOWN = "address_unknown"  # No outside address could be read


class FactName(StrEnum):
    """What a reading of the network found, one fact each."""

    IPV4 = "ipv4"  # This machine's IPv4 address on the local network
    GATEWAY = "gateway"  # Its default gateway, whom NAT-PMP, PCP and UPnP are asked
    IPV6 = "ipv6"  # Its global IPv6 address
    MAPPING = "mapping"  # The IPv4 mapping the gateway granted (its protocol)
    EXTERNAL_IPV4 = "external_ipv4"  # The outside address the gateway answered with
    IPV6_INBOUND = "ipv6_inbound"  # Connections let in to the IPv6 address (its protocol)


class FactState(StrEnum):
    """How a fact was read."""

    FOUND = "found"  # Read: its value
    NONE = "none"  # Read, and there is none
    FAILED = "failed"  # Asked and refused, or not read: never taken for none


class AddressKind(StrEnum):
    """What an address reaches, as far as the address itself tells."""

    PUBLIC = "public"  # Reached from the internet
    CGNAT = "cgnat"  # A carrier's shared space (RFC 6598): its NAT, not this network's, faces out
    PRIVATE = "private"  # A private network's (behind a NAT, or this machine's local network)
    LOOPBACK = "loopback"  # This machine only
    NAMED = "named"  # A name: where it leads is its DNS's to say


class RouteSource(StrEnum):
    """Where a route of the Host comes from."""

    ASKED = "asked"  # Named by whoever asked for an invitation (`host pair --url`)
    CONFIGURED = "configured"  # The Host's settings: `management.url`, or where `bind` listens
    AUTOMATIC = "automatic"  # Remote access: its own entry, a gateway's mapping, an IPv6 address


class Protocol(StrEnum):
    """How a gateway was asked to let connections in: RFC 6887, RFC 6886, UPnP IGD."""

    PCP = "pcp"
    NAT_PMP = "nat-pmp"
    UPNP = "upnp-igd"


class Family(StrEnum):
    """An outside route's address family."""

    IPV4 = "ipv4"
    IPV6 = "ipv6"
