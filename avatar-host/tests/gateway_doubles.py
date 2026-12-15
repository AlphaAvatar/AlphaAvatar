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
"""Gateways of the tests' own on loopback, answering as routers do: one UDP port speaking PCP
(RFC 6887) and NAT-PMP (RFC 6886), as port 5351 does; an SSDP responder and the UPnP IGD's
description and SOAP control over HTTP. Each records what it was asked."""

from __future__ import annotations

import asyncio
import ipaddress
import struct
from collections.abc import Callable
from dataclasses import dataclass, field
from xml.etree import ElementTree

from aiohttp import web

EPOCH = 1000
IGD1 = "urn:schemas-upnp-org:service:WANIPConnection:1"
IGD2 = "urn:schemas-upnp-org:service:WANIPConnection:2"
FIREWALL = "urn:schemas-upnp-org:service:WANIPv6FirewallControl:1"


def _unwire(data: bytes) -> str:
    parsed = ipaddress.IPv6Address(data)
    return str(parsed.ipv4_mapped) if parsed.ipv4_mapped is not None else str(parsed)


def _wire(address: str) -> bytes:
    parsed = ipaddress.ip_address(address)
    if isinstance(parsed, ipaddress.IPv4Address):
        return ipaddress.IPv6Address(f"::ffff:{parsed}").packed
    return parsed.packed


@dataclass
class Asked:
    """One mapping request: its protocol, the ports and lifetime asked, and PCP's nonce."""

    protocol: str
    internal: str | None
    internal_port: int
    external_port: int
    lifetime: int
    nonce: bytes | None = None


@dataclass
class PortGateway(asyncio.DatagramProtocol):
    """PCP and NAT-PMP on one port. ``pcp`` False answers PCP as a NAT-PMP-only router does
    (version 0, unsupported version); ``natpmp`` False never answers NAT-PMP. ``refuse``, a
    result code for every mapping; ``external``, the outside address; ``lifetime``, the most
    it grants. ``no_external``: NAT-PMP's outside address never answered (its mapping is);
    ``protocol``: the protocol PCP's answer names (another than TCP's is no answer to it);
    ``hold``: PCP's answers held until it is set (the mapping made meanwhile); ``deaf``, the
    requests it hears (records) and neither acts on nor answers. NAT-PMP's client is the
    address a request comes from (``mapped``: its mappings by that address and internal port,
    and ``Asked.internal`` that address)."""

    owned: set
    pcp: bool = True
    natpmp: bool = True
    refuse: int = 0
    external: str = "203.0.113.7"
    lifetime: int | None = None
    no_external: bool = False
    protocol: int = 6
    hold: asyncio.Event | None = None
    deaf: Callable[[Asked], bool] | None = None
    asked: list[Asked] = field(default_factory=list)
    nonces: dict[int, bytes] = field(default_factory=dict)  # internal port -> its mapping's
    mapped: set[tuple[str, int]] = field(default_factory=set)  # NAT-PMP's: (client, port)

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport

    def _pcp(self, data: bytes) -> bytes | None:
        (lifetime,) = struct.unpack_from("!I", data, 4)
        client, nonce = _unwire(data[8:24]), data[24:36]
        _, internal, external = struct.unpack_from("!B3xHH", data, 36)
        self.asked.append(Asked("pcp", client, internal, external, lifetime, nonce))
        if self.deaf is not None and self.deaf(self.asked[-1]):
            return None
        known = self.nonces.get(internal)
        code = self.refuse
        if known is not None and known != nonce:
            code = 2  # NOT_AUTHORIZED: another mapping's nonce
        elif code == 0 and lifetime > 0:
            self.nonces[internal] = nonce
        elif code == 0:
            self.nonces.pop(internal, None)
        granted = min(lifetime, self.lifetime or lifetime)
        external_port = external or internal
        header = struct.pack("!BBBBII", 2, 0x81, 0, code, granted, EPOCH) + bytes(12)
        body = (
            nonce
            + struct.pack("!B3xHH", self.protocol, internal, external_port)
            + _wire(self.external)
        )
        return header + body

    def _natpmp(self, data: bytes, client: str) -> bytes | None:
        if data[1] == 0:
            if self.no_external:
                return None
            outside = ipaddress.IPv4Address(self.external).packed
            return struct.pack("!BBHI", 0, 128, 0, EPOCH) + outside
        _, opcode, _, internal, external, lifetime = struct.unpack("!BBHHHI", data[:12])
        self.asked.append(Asked("nat-pmp", client, internal, external, lifetime))
        if self.deaf is not None and self.deaf(self.asked[-1]):
            return None
        if self.refuse == 0 and lifetime > 0:
            self.mapped.add((client, internal))
        elif self.refuse == 0:
            self.mapped.discard((client, internal))
        granted = min(lifetime, self.lifetime or lifetime)
        mapped = external or internal
        return struct.pack(
            "!BBHIHHI", 0, 128 + opcode, self.refuse, EPOCH, internal, mapped, granted
        )

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        self.owned.add(addr[:2])  # The client's port: this test's own
        if data[0] == 2 and not self.pcp:
            answer: bytes | None = struct.pack("!BBHI", 0, 128 + (data[1] & 0x7F), 1, EPOCH)
        elif data[0] == 2:
            answer = self._pcp(data)
            if answer is not None and self.hold is not None:
                hold = self.hold

                async def later() -> None:
                    await hold.wait()
                    self.transport.sendto(answer, addr)

                asyncio.ensure_future(later())
                return
        else:
            answer = self._natpmp(data, addr[0]) if self.natpmp else None
        if answer is not None:
            self.transport.sendto(answer, addr)


class _Ssdp(asyncio.DatagramProtocol):
    def __init__(self, owned: set, location: str) -> None:
        self.owned, self.location, self.searched = owned, location, 0

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        self.searched += 1
        self.owned.add(addr[:2])
        answer = f"HTTP/1.1 200 OK\r\nST: x\r\nLOCATION: {self.location}\r\n\r\n"
        self.transport.sendto(answer.encode(), addr)


@dataclass
class Igd:
    """A UPnP IGD: ``service`` its connection service (IGDv1 or v2), ``firewall`` whether it has
    IPv6 firewall control, ``permanent_only`` refusing leases (725), ``refuse`` every mapping
    (718, conflict), ``control_host`` the host its description names for control. ``table`` its
    mappings by outside port (internal client, internal port, description), others' included;
    IGDv1 refuses a port another holds (718), IGDv2's AddAnyPortMapping takes ``reserved`` or the
    next free one. ``drop``: the next mapping is made, then the connection dropped unanswered."""

    owned: set
    service: str = IGD1
    firewall: bool = False
    permanent_only: bool = False
    refuse: bool = False
    external: str = "203.0.113.9"
    control_host: str = "127.0.0.1"
    reserved: int | None = None
    no_external: bool = False  # GetExternalIPAddress refused (its mappings are made)
    parts: bool = False  # Answers sent in small parts, a moment apart
    port: int = 0  # Its HTTP server's, once it runs
    table: dict[int, tuple[str, int, str]] = field(default_factory=dict)
    drop: bool = False
    unlisted: int = 0  # Its list refused this many times (501) before it is read again
    hold: asyncio.Event | None = None  # A mapping made, its answer held until it is set
    # Its list's order, when given (new mappings added at its end, a removed one's place filled
    # by its last, as a gateway may keep it contiguous); else in port order.
    listed: list[int] | None = None
    listing: Callable[[int], None] | None = None  # Called with each list index asked, first
    calls: list[tuple[str, dict[str, str]]] = field(default_factory=list)

    def _add(self, action: str, arguments: dict[str, str]) -> int | None:
        """Make a mapping as asked; its outside port, or None when another holds the one asked."""
        asked = int(arguments["NewExternalPort"])
        mine = (
            arguments["NewInternalClient"],
            int(arguments["NewInternalPort"]),
            arguments["NewPortMappingDescription"],
        )
        held = self.table.get(asked)
        if held is None or held == mine:
            port = asked if self.reserved is None or action == "AddPortMapping" else self.reserved
        elif action == "AddAnyPortMapping":
            port = self.reserved or next(
                free for free in range(40000, 65535) if free not in self.table
            )
        else:
            return None
        if port not in self.table and self.listed is not None:
            self.listed.append(port)
        self.table[port] = mine
        return port

    def remove(self, port: int) -> None:
        """Remove the mapping at ``port`` (as asked, or as another device asks)."""
        del self.table[port]
        if self.listed is not None:
            place, last = self.listed.index(port), self.listed.pop()
            if place < len(self.listed):
                self.listed[place] = last

    def _description(self, port: int) -> str:
        firewall = (
            f"<service><serviceType>{FIREWALL}</serviceType>"
            "<controlURL>/firewall</controlURL></service>"
            if self.firewall
            else ""
        )
        return (
            '<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>'
            "<deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType>"
            f"<serviceList><service><serviceType>{self.service}</serviceType>"
            f"<controlURL>http://{self.control_host}:{port}/control</controlURL></service>"
            f"{firewall}</serviceList></device></root>"
        )

    @staticmethod
    def _fault(code: int, words: str) -> web.Response:
        body = (
            '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">'
            '<s:Body><s:Fault><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">'
            f"<errorCode>{code}</errorCode><errorDescription>{words}</errorDescription>"
            "</UPnPError></detail></s:Fault></s:Body></s:Envelope>"
        )
        return web.Response(status=500, text=body, content_type="text/xml")

    @staticmethod
    def _answer(service: str, action: str, fields: dict[str, str]) -> web.Response:
        inner = "".join(f"<{name}>{value}</{name}>" for name, value in fields.items())
        body = (
            '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">'
            f'<s:Body><u:{action}Response xmlns:u="{service}">{inner}</u:{action}Response>'
            "</s:Body></s:Envelope>"
        )
        return web.Response(text=body, content_type="text/xml")

    async def _control(self, request: web.Request) -> web.Response:
        action = request.headers["SOAPAction"].strip('"').split("#")[1]
        root = ElementTree.fromstring(await request.read())
        call = next(el for el in root.iter() if el.tag.endswith("}" + action))
        arguments = {child.tag: child.text or "" for child in call}
        self.calls.append((action, arguments))
        service = request.headers["SOAPAction"].strip('"').split("#")[0]
        if action == "GetExternalIPAddress":
            if self.no_external:
                return self._fault(501, "ActionFailed")
            return self._answer(service, action, {"NewExternalIPAddress": self.external})
        if action in ("AddPortMapping", "AddAnyPortMapping"):
            if self.refuse:
                return self._fault(718, "ConflictInMappingEntry")
            if self.permanent_only and arguments["NewLeaseDuration"] != "0":
                return self._fault(725, "OnlyPermanentLeasesSupported")
            if (port := self._add(action, arguments)) is None:
                return self._fault(718, "ConflictInMappingEntry")
            if self.hold is not None:
                await self.hold.wait()
            if self.drop:  # Made, and its answer lost
                self.drop = False
                assert request.transport is not None
                request.transport.abort()
                return self._answer(service, action, {})
            if action == "AddAnyPortMapping":
                return self._answer(service, action, {"NewReservedPort": str(port)})
        if action == "DeletePortMapping":
            if int(arguments["NewExternalPort"]) not in self.table:
                return self._fault(714, "NoSuchEntryInArray")
            self.remove(int(arguments["NewExternalPort"]))
        if action == "GetSpecificPortMappingEntry":
            if (found := self.table.get(int(arguments["NewExternalPort"]))) is None:
                return self._fault(714, "NoSuchEntryInArray")
            fields = {
                "NewInternalClient": found[0],
                "NewInternalPort": str(found[1]),
                "NewPortMappingDescription": found[2],
            }
            return self._answer(service, action, fields)
        if action == "GetGenericPortMappingEntry":
            if self.unlisted:
                self.unlisted -= 1
                return self._fault(501, "ActionFailed")
            index = int(arguments["NewPortMappingIndex"])
            if self.listing is not None:
                self.listing(index)  # The list as another device changes it meanwhile
            ports = self.listed if self.listed is not None else sorted(self.table)
            if index >= len(ports):
                return self._fault(713, "SpecifiedArrayIndexInvalid")
            port, found = ports[index], self.table[ports[index]]
            fields = {
                "NewExternalPort": str(port),
                "NewProtocol": "TCP",
                "NewInternalClient": found[0],
                "NewInternalPort": str(found[1]),
                "NewPortMappingDescription": found[2],
            }
            return self._answer(service, action, fields)
        if action == "AddPinhole":
            return self._answer(service, action, {"UniqueID": "17"})
        return self._answer(service, action, {})

    async def _describe(self, request: web.Request) -> web.StreamResponse:
        text = self._description(self.port)
        if not self.parts:
            return web.Response(text=text, content_type="text/xml")

        response = web.StreamResponse(headers={"Content-Type": "text/xml"})
        await response.prepare(request)
        for start in range(0, len(text), 40):
            await response.write(text[start : start + 40].encode())
            await asyncio.sleep(0.01)
        await response.write_eof()
        return response


@dataclass
class Running:
    """A gateway running on loopback: where its PCP/NAT-PMP port and SSDP search are."""

    port: int
    ssdp: tuple[str, int]
    closers: list = field(default_factory=list)

    async def close(self) -> None:
        for close in reversed(self.closers):
            result = close()
            if asyncio.iscoroutine(result):
                await result


@dataclass
class Networks(asyncio.DatagramProtocol):
    """The gateways of several networks at one address (as 192.168.1.1 is many networks'): the
    one this machine is ``on`` answers what comes; the others hear nothing meanwhile."""

    gateways: dict[str, PortGateway]
    on: str

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        for gateway in self.gateways.values():
            gateway.connection_made(transport)

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        self.gateways[self.on].datagram_received(data, addr)


async def port_gateway(
    owned: set, gateway: PortGateway | Networks, *, host: str = "127.0.0.1", port: int = 0
) -> Running:
    """``gateway`` on ``host`` (an IPv6 one: ``::1``), at ``port``."""
    loop = asyncio.get_running_loop()
    transport, _ = await loop.create_datagram_endpoint(lambda: gateway, local_addr=(host, port))
    port = transport.get_extra_info("sockname")[1]
    owned.add((host, port))
    return Running(port, ("127.0.0.1", 9), [transport.close])


async def igd(owned: set, gateway: Igd) -> Running:
    """The IGD's HTTP server and its SSDP responder."""
    app = web.Application()
    app.router.add_get("/description.xml", gateway._describe)
    app.router.add_post("/control", gateway._control)
    app.router.add_post("/firewall", gateway._control)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    gateway.port = runner.addresses[0][1]
    owned.add(("127.0.0.1", gateway.port))

    loop = asyncio.get_running_loop()
    location = f"http://127.0.0.1:{gateway.port}/description.xml"
    transport, _ = await loop.create_datagram_endpoint(
        lambda: _Ssdp(owned, location), local_addr=("127.0.0.1", 0)
    )
    ssdp = transport.get_extra_info("sockname")[:2]
    owned.add(ssdp)
    return Running(0, ssdp, [runner.cleanup, transport.close])


async def closed_port(owned: set) -> int:
    """A loopback UDP port nothing listens on: asked, it answers at once that none does."""
    loop = asyncio.get_running_loop()
    transport, _ = await loop.create_datagram_endpoint(
        asyncio.DatagramProtocol, local_addr=("127.0.0.1", 0)
    )
    port = transport.get_extra_info("sockname")[1]
    transport.close()
    owned.add(("127.0.0.1", port))
    return port
