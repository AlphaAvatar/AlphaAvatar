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
"""UPnP IGD: an Internet Gateway Device found on the local network (SSDP), its connection
service read from its description, then asked over SOAP for its outside IPv4 address and a TCP
port mapping to this machine's network entry (removed when remote access stops), and, where it
has IGDv2's IPv6 firewall control, a pinhole letting connections in to this machine's global
IPv6 address.

What the gateway sends is the local network's, never trusted beyond its use here: its
description is read with a size limit and parsed without entities or network access, its
control URL must be on the gateway's own address, and every answer is read with a time limit.
"""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import time
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree
from xml.sax.saxutils import escape

import aiohttp

from ..enums import Family, Protocol
from ..schemas import Gateway, Lease, PortMapping

SSDP = ("239.255.255.250", 1900)
DEVICES = (
    "urn:schemas-upnp-org:device:InternetGatewayDevice:2",
    "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
)
CONNECTIONS = (
    "urn:schemas-upnp-org:service:WANIPConnection:2",
    "urn:schemas-upnp-org:service:WANIPConnection:1",
    "urn:schemas-upnp-org:service:WANPPPConnection:1",
)
FIREWALL = "urn:schemas-upnp-org:service:WANIPv6FirewallControl:1"
LIMIT = 64 * 1024
TIMEOUT = 3.0
DESCRIPTION = "AlphaAvatar"


NO_SUCH_ENTRY = "714"  # GetSpecificPortMappingEntry: no mapping at that port
NO_MORE_ENTRIES = "713"  # GetGenericPortMappingEntry: past the last entry


class Refused(Exception):
    """The gateway answered and refused: its UPnP error, in words, and its code."""

    def __init__(self, message: str, code: str | None = None) -> None:
        super().__init__(message)
        self.code = code


class _Search(asyncio.DatagramProtocol):
    """The description URLs SSDP answers name, each once, in the order they came."""

    def __init__(self) -> None:
        self.locations: list[str] = []

    def datagram_received(self, data: bytes, addr: object) -> None:
        for line in data[:2048].decode("latin-1", "replace").split("\r\n"):
            name, _, value = line.partition(":")
            location = value.strip()
            if name.strip().lower() != "location" or not location.startswith("http://"):
                continue

            if location not in self.locations:
                self.locations.append(location)


def _local(tag: str) -> str:
    """An XML tag without its namespace."""
    return tag.rsplit("}", 1)[-1]


def _same_host(base: str, url: str) -> bool:
    return urlsplit(base).hostname == urlsplit(url).hostname


def _envelope(service: str, action: str, arguments: dict[str, str]) -> bytes:
    """A SOAP request for ``action``, its arguments escaped (a gateway's pinhole ID among them)."""
    fields = "".join(f"<{name}>{escape(value)}</{name}>" for name, value in arguments.items())
    return (
        '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
        's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
        f'<u:{action} xmlns:u="{service}">{fields}</u:{action}></s:Body></s:Envelope>'
    ).encode()


async def _read(
    session: aiohttp.ClientSession, method: str, url: str, **kwargs: object
) -> tuple[int, bytes]:
    """An answer's status and its whole body, however it arrives (in parts, chunked), read
    within ``TIMEOUT`` in all and refused past ``LIMIT``; never a redirect followed."""
    timeout = aiohttp.ClientTimeout(total=TIMEOUT)
    async with session.request(
        method, url, timeout=timeout, allow_redirects=False, **kwargs
    ) as response:
        body = bytearray()
        while chunk := await response.content.read(LIMIT + 1 - len(body)):
            body += chunk
            if len(body) > LIMIT:
                raise Refused("an answer too large")
        return response.status, bytes(body)


async def discover(*, target: tuple[str, int] = SSDP, wait: float = 2.0) -> list[str]:
    """The description URLs of the gateways answering an SSDP search within ``wait``."""
    loop = asyncio.get_running_loop()
    search = _Search()
    try:
        transport, _ = await loop.create_datagram_endpoint(
            lambda: search, local_addr=("0.0.0.0", 0)
        )
    except OSError:
        return []

    try:
        for device in DEVICES:
            message = (
                f"M-SEARCH * HTTP/1.1\r\nHOST: {target[0]}:{target[1]}\r\n"
                f'MAN: "ssdp:discover"\r\nMX: 2\r\nST: {device}\r\n\r\n'
            )
            with contextlib.suppress(OSError):
                transport.sendto(message.encode("ascii"), target)
        await asyncio.sleep(wait)
    finally:
        transport.close()
    return search.locations


def parse_description(location: str, xml: bytes) -> Gateway | None:
    """The connection service (and IPv6 firewall control) a description names, with control
    URLs on the gateway's own address; None when it has neither."""
    try:
        root = ElementTree.fromstring(xml)
    except ElementTree.ParseError:
        return None

    named = (el.text.strip() for el in root.iter() if _local(el.tag) == "URLBase" and el.text)
    base = next(named, location)
    found: dict[str, str] = {}
    for service in root.iter():
        if _local(service.tag) != "service":
            continue

        fields = {_local(child.tag): (child.text or "").strip() for child in service}
        kind, control = fields.get("serviceType", ""), fields.get("controlURL", "")
        url = urljoin(base, control)
        if control and url.startswith("http://") and _same_host(location, url):
            found.setdefault(kind, url)

    connection = next((kind for kind in CONNECTIONS if kind in found), None)
    if connection is None:
        return None
    return Gateway(location, connection, found[connection], found.get(FIREWALL))


async def describe(session: aiohttp.ClientSession, location: str) -> Gateway | None:
    """The gateway at ``location``, as its description says; None when it is none we can use."""
    status, body = await _read(session, "GET", location)
    return parse_description(location, body) if status == 200 else None


async def call(
    session: aiohttp.ClientSession,
    control: str,
    service: str,
    action: str,
    arguments: dict[str, str],
) -> dict[str, str]:
    """A SOAP action: its answer's fields, or ``Refused`` with the gateway's error."""
    headers = {"Content-Type": 'text/xml; charset="utf-8"', "SOAPAction": f'"{service}#{action}"'}
    request = _envelope(service, action, arguments)
    status, body = await _read(session, "POST", control, data=request, headers=headers)
    try:
        root = ElementTree.fromstring(body)
    except ElementTree.ParseError:
        raise Refused(f"{action}: not a SOAP answer (HTTP {status})") from None

    if status != 200:
        code = next((el.text for el in root.iter() if _local(el.tag) == "errorCode"), None)
        words = next((el.text for el in root.iter() if _local(el.tag) == "errorDescription"), None)
        raise Refused(f"{action}: {words or 'refused'} ({code or status})", code)

    answer = next((el for el in root.iter() if _local(el.tag) == f"{action}Response"), None)
    if answer is None:
        return {}
    return {_local(child.tag): (child.text or "").strip() for child in answer}


async def external_address(session: aiohttp.ClientSession, gateway: Gateway) -> str:
    """The gateway's outside IPv4 address."""
    fields = await call(session, gateway.control, gateway.service, "GetExternalIPAddress", {})
    try:
        return str(ipaddress.IPv4Address(fields.get("NewExternalIPAddress", "")))
    except ValueError:
        raise Refused("no outside address") from None


async def map_tcp(
    session: aiohttp.ClientSession,
    gateway: Gateway,
    internal: str,
    internal_port: int,
    *,
    external_port: int,
    lifetime: int,
) -> Lease:
    """A TCP port mapping (IGDv2: any port, the gateway's choice when the one asked is taken).
    Its outside address is read apart (``external_address``), once the lease is held."""
    arguments = {
        "NewRemoteHost": "",
        "NewExternalPort": str(external_port),
        "NewProtocol": "TCP",
        "NewInternalPort": str(internal_port),
        "NewInternalClient": internal,
        "NewEnabled": "1",
        "NewPortMappingDescription": DESCRIPTION,
        "NewLeaseDuration": str(lifetime),
    }
    if gateway.service.endswith(":2"):
        fields = await call(
            session, gateway.control, gateway.service, "AddAnyPortMapping", arguments
        )
        granted = int(fields.get("NewReservedPort", external_port))
    else:
        await call(session, gateway.control, gateway.service, "AddPortMapping", arguments)
        granted = external_port

    return Lease(
        Protocol.UPNP,
        Family.IPV4,
        internal,
        internal_port,
        None,
        granted,
        lifetime,
        time.time(),
        gateway=gateway.location,
    )


def _mapping(fields: dict[str, str], external_port: int, protocol: str) -> PortMapping:
    try:
        internal_port = int(fields.get("NewInternalPort", ""))
    except ValueError:
        internal_port = -1  # Unreadable: never taken for anyone's
    return PortMapping(
        external_port,
        protocol,
        fields.get("NewInternalClient", ""),
        internal_port,
        fields.get("NewPortMappingDescription", ""),
    )


def owned(mapping: PortMapping, internal: str, internal_port: int) -> bool:
    """Whether ``mapping`` is one this Host made: TCP to its own address and port, under its
    description. An outside port asked for proves nothing: another device may hold it."""
    return (
        mapping.protocol.upper(),
        mapping.internal,
        mapping.internal_port,
        mapping.description,
    ) == ("TCP", internal, internal_port, DESCRIPTION)


async def mapping_at(
    session: aiohttp.ClientSession, gateway: Gateway, external_port: int
) -> PortMapping | None:
    """The TCP mapping at ``external_port``, as the gateway lists it; None when there is none."""
    arguments = {"NewRemoteHost": "", "NewExternalPort": str(external_port), "NewProtocol": "TCP"}
    try:
        fields = await call(
            session, gateway.control, gateway.service, "GetSpecificPortMappingEntry", arguments
        )
    except Refused as error:
        if error.code == NO_SUCH_ENTRY:
            return None
        raise
    return _mapping(fields, external_port, "TCP")


async def mappings(
    session: aiohttp.ClientSession, gateway: Gateway, start: int, count: int
) -> tuple[list[PortMapping], bool]:
    """The mappings the gateway lists from index ``start``, at most ``count``, one per index
    (one it lists unreadably, as no one's), and whether its list ended there: a list read up to
    ``count`` without its end proves nothing of what comes after it."""
    found: list[PortMapping] = []
    for index in range(start, start + count):
        try:
            fields = await call(
                session,
                gateway.control,
                gateway.service,
                "GetGenericPortMappingEntry",
                {"NewPortMappingIndex": str(index)},
            )
        except Refused as error:
            if error.code == NO_MORE_ENTRIES:
                return found, True
            raise
        try:
            external_port = int(fields.get("NewExternalPort", ""))
        except ValueError:
            external_port = -1  # Unreadable: kept in its place, never taken for this Host's
        found.append(_mapping(fields, external_port, fields.get("NewProtocol", "")))
    return found, False


async def unmap_tcp(session: aiohttp.ClientSession, gateway: Gateway, external_port: int) -> None:
    """Remove the TCP port mapping at ``external_port``."""
    arguments = {"NewRemoteHost": "", "NewExternalPort": str(external_port), "NewProtocol": "TCP"}
    await call(session, gateway.control, gateway.service, "DeletePortMapping", arguments)


async def open_pinhole(
    session: aiohttp.ClientSession,
    gateway: Gateway,
    internal: str,
    internal_port: int,
    *,
    lifetime: int,
) -> Lease:
    """An IPv6 pinhole to ``internal``:``internal_port`` (IGDv2 firewall control), from any
    address and port outside."""
    if gateway.firewall is None:
        raise Refused("no IPv6 firewall control")

    arguments = {
        "RemoteHost": "",
        "RemotePort": "0",
        "InternalClient": internal,
        "InternalPort": str(internal_port),
        "Protocol": "6",
        "LeaseTime": str(lifetime),
    }
    fields = await call(session, gateway.firewall, FIREWALL, "AddPinhole", arguments)
    if not (handle := fields.get("UniqueID")):
        raise Refused("no pinhole ID")

    return Lease(
        Protocol.UPNP,
        Family.IPV6,
        internal,
        internal_port,
        internal,
        internal_port,
        lifetime,
        time.time(),
        handle,
        gateway.location,
    )


async def renew_pinhole(
    session: aiohttp.ClientSession, gateway: Gateway, lease: Lease, *, lifetime: int
) -> Lease:
    """The pinhole ``lease`` holds, given ``lifetime`` again."""
    if gateway.firewall is None or lease.handle is None:
        raise Refused("no pinhole to renew")

    arguments = {"UniqueID": lease.handle, "NewLeaseTime": str(lifetime)}
    await call(session, gateway.firewall, FIREWALL, "UpdatePinhole", arguments)
    return Lease(
        Protocol.UPNP,
        Family.IPV6,
        lease.internal,
        lease.internal_port,
        lease.external,
        lease.external_port,
        lifetime,
        time.time(),
        lease.handle,
        gateway.location,
    )


async def close_pinhole(session: aiohttp.ClientSession, gateway: Gateway, handle: str) -> None:
    """Remove the pinhole ``handle`` names."""
    if gateway.firewall is not None:
        await call(session, gateway.firewall, FIREWALL, "DeletePinhole", {"UniqueID": handle})
