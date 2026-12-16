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
"""What this machine's network is, as remote access needs it: its IPv4 address on the local
network and its default gateway (whom NAT-PMP, PCP and UPnP are asked, and its link-layer
address, which tells it from another network's at the same address), its global IPv6 address
(reached from outside where the router lets connections in) and its IPv6 router, and what kind
of address a gateway says it has outside (``classify``): a public one, a carrier's (behind
carrier-grade NAT, RFC 6598) or a private one (another NAT beyond it). Reading it sends nothing
and blocks nothing: the route tables are read off the event loop."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import sys
from pathlib import Path
from urllib.parse import urlsplit

from ..pairing.invitation import lan_address
from .enums import AddressKind
from .schemas import Local

CGNAT = ipaddress.IPv4Network("100.64.0.0/10")
ROUTE_WAIT = 3.0
COMPLETE = 0x2  # Linux's ATF_COM: a neighbor entry whose link-layer address is known
MAC = re.compile(r"^[0-9a-f]{1,2}(:[0-9a-f]{1,2}){5}$")


def _linux_gateway() -> str | None:
    """The default route's gateway in Linux's IPv4 route table."""
    try:
        lines = Path("/proc/net/route").read_text().splitlines()[1:]
    except OSError:
        return None

    for line in lines:
        fields = line.split()
        if len(fields) > 3 and fields[1] == "00000000" and int(fields[3], 16) & 2:
            return str(ipaddress.IPv4Address(int(fields[2], 16).to_bytes(4, "little")))
    return None


def _linux_router6() -> str | None:
    """The default route's router in Linux's IPv6 route table, with its interface when it is
    link-local (as routers advertise themselves)."""
    try:
        lines = Path("/proc/net/ipv6_route").read_text().splitlines()
    except OSError:
        return None

    for line in lines:
        fields = line.split()
        default = len(fields) > 9 and fields[0] == "0" * 32 and fields[1] == "00"
        if default and fields[4] != "0" * 32:
            router = ipaddress.IPv6Address(bytes.fromhex(fields[4]))
            return f"{router}%{fields[9]}" if router.is_link_local else str(router)
    return None


def _mac(text: str) -> str | None:
    """A link-layer address as ``aa:bb:cc:dd:ee:ff``; None for one unread or all zeros."""
    text = text.strip().lower()
    if not MAC.match(text):
        return None
    mac = ":".join(part.zfill(2) for part in text.split(":"))
    return None if mac == "00:00:00:00:00:00" else mac


def neighbor(table: str, address: str) -> str | None:
    """The link-layer address Linux's IPv4 neighbor table (``/proc/net/arp``, as text) holds
    for ``address``: only a complete entry's (an incomplete one's is all zeros)."""
    for line in table.splitlines()[1:]:
        fields = line.split()
        if len(fields) >= 4 and fields[0] == address and int(fields[2], 16) & COMPLETE:
            return _mac(fields[3])
    return None


def _linux_neighbor(address: str) -> str | None:
    try:
        return neighbor(Path("/proc/net/arp").read_text(), address)
    except OSError:
        return None


async def _darwin_neighbor(address: str) -> str | None:
    """The link-layer address macOS's neighbor table holds for an IPv4 neighbor
    (``arp -n``: "? (192.168.1.1) at a4:2b:b0:1:2:3 on en0 ...")."""
    try:
        process = await asyncio.create_subprocess_exec(
            "/usr/sbin/arp",
            "-n",
            address,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(process.communicate(), ROUTE_WAIT)
    except (OSError, TimeoutError):
        return None

    found = re.search(r" at (\S+) on ", out.decode("utf-8", "replace"))
    return _mac(found.group(1)) if found else None


async def _route_get(*arguments: str) -> dict[str, str]:
    """macOS's ``route -n get`` for a destination, as its fields."""
    try:
        process = await asyncio.create_subprocess_exec(
            "/sbin/route",
            "-n",
            "get",
            *arguments,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(process.communicate(), ROUTE_WAIT)
    except (OSError, TimeoutError):
        return {}

    fields: dict[str, str] = {}
    for line in out.decode("utf-8", "replace").splitlines():
        name, _, value = line.strip().partition(":")
        fields[name.strip()] = value.strip()
    return fields


async def _darwin_routers(ipv6: bool) -> tuple[str | None, str | None]:
    """macOS's default gateway and, with a global IPv6 address, its IPv6 router."""
    gateway = (await _route_get("default")).get("gateway")
    route6 = await _route_get("-inet6", "default") if ipv6 else {}
    router6 = route6.get("gateway")
    if router6 is not None and router6.startswith("fe80") and "%" not in router6:
        router6 = f"{router6}%{route6['interface']}" if route6.get("interface") else None
    return gateway, router6


def classify(address: str) -> AddressKind:
    """What an outside IPv4 address reaches: the internet, a carrier's NAT, or another NAT."""
    parsed = ipaddress.IPv4Address(address)
    if parsed in CGNAT:
        return AddressKind.CGNAT
    return AddressKind.PUBLIC if parsed.is_global else AddressKind.PRIVATE


def reach_of(url: str) -> AddressKind:
    """What a route's address reaches: an IPv4 address as ``classify`` says, an IPv6 one by its
    scope, and a name as its DNS leads (``localhost``, ``.local`` names and names of one label
    stay on this machine or its network)."""
    host = (urlsplit(url).hostname or "").lower()
    try:
        parsed = ipaddress.ip_address(host.split("%")[0])
    except ValueError:
        if host == "localhost":
            return AddressKind.LOOPBACK
        local = host.endswith(".local") or "." not in host
        return AddressKind.PRIVATE if local else AddressKind.NAMED

    if parsed.is_loopback:
        return AddressKind.LOOPBACK
    if isinstance(parsed, ipaddress.IPv4Address):
        return classify(str(parsed))
    return AddressKind.PUBLIC if parsed.is_global else AddressKind.PRIVATE


def global_ipv6() -> str | None:
    """This machine's global IPv6 address, as its default route picks it; None when it has
    none (no IPv6, or only link-local and private ones, which no one outside reaches)."""
    address = lan_address(socket.AF_INET6)
    if address is None:
        return None

    parsed = ipaddress.IPv6Address(address)
    return str(parsed) if parsed.is_global else None


async def read_local() -> Local:
    """This machine on its network, now."""
    ipv4 = await asyncio.to_thread(lan_address, socket.AF_INET)
    ipv6 = await asyncio.to_thread(global_ipv6)

    if sys.platform == "darwin":
        gateway, router6 = await _darwin_routers(ipv6 is not None)
    else:
        gateway = await asyncio.to_thread(_linux_gateway)
        router6 = await asyncio.to_thread(_linux_router6) if ipv6 is not None else None

    try:
        gateway = str(ipaddress.IPv4Address(gateway)) if gateway else None
    except ValueError:
        gateway = None  # Not an IPv4 address (a link name, say): no gateway to ask

    mac = None
    if gateway is not None and sys.platform == "darwin":
        mac = await _darwin_neighbor(gateway)
    elif gateway is not None:
        mac = await asyncio.to_thread(_linux_neighbor, gateway)
    return Local(ipv4=ipv4, gateway=gateway, ipv6=ipv6, router6=router6, gateway_mac=mac)
