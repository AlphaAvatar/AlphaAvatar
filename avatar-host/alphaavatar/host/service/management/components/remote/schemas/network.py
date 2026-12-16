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
"""This machine on its network, as remote access reads it."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Local:
    """This machine's IPv4 address on the local network and its default gateway, its global
    IPv6 address and its IPv6 router: None for what it has not. ``gateway_mac``, the gateway's
    link-layer address as this machine's neighbor table holds it (None when it holds none):
    what tells one network's gateway from another's at the same address."""

    ipv4: str | None
    gateway: str | None
    ipv6: str | None
    router6: str | None
    gateway_mac: str | None = None


@dataclass(frozen=True, slots=True)
class Listening:
    """The network entry remote access is reached by: its port, the address families it takes
    connections on, whether remote access opened it (none was set), and, for one it opened,
    whether it listens on every address (``wide``: devices on the network or outside it allowed)
    or on loopback alone (the relay alone allowed: only its link reaches it)."""

    port: int
    ipv4: bool
    ipv6: bool
    own: bool
    wide: bool = True
