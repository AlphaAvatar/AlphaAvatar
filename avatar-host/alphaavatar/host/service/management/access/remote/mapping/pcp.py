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
"""PCP (RFC 6887): a MAP request for TCP to this machine's network entry, which a PCP server
grants with the outside address and port in its answer, for a lifetime; removed with a lifetime
of 0. Renewing or removing a mapping repeats its nonce (RFC 6887 §11.3): a server refuses one
it does not know (``not authorized``), so the lease keeps it (``handle``). Asked of the IPv4 gateway for an IPv4 mapping, and of the IPv6 router to let connections in
to this machine's global IPv6 address. A server of NAT-PMP only answers with version 0: then it is
no PCP server (``Unsupported``), and NAT-PMP is asked instead."""

from __future__ import annotations

import ipaddress
import os
import struct
import time

from ..enums import Family, Protocol
from ..schemas import Lease
from .datagram import TRIES, exchange

PORT = 5351
VERSION = 2
MAP = 1
TCP = 6
RESULTS = {
    1: "unsupported version",
    2: "not authorized",
    3: "malformed request",
    4: "unsupported opcode",
    5: "unsupported option",
    6: "malformed option",
    7: "network failure",
    8: "no resources",
    9: "unsupported protocol",
    10: "user exceeded quota",
    11: "cannot provide the external address",
    12: "address mismatch",
    13: "excessive remote peers",
}


class Unsupported(Exception):
    """The gateway answered, but speaks no PCP."""


NOT_AUTHORIZED = 2  # Another nonce holds that mapping, or none of this one is there to change


class Refused(Exception):
    """A PCP server refused the request: its result code, in words, and the code itself, which
    says whether anything is known by it (``NOT_AUTHORIZED``) or the server failed this once
    (``network failure``, ``no resources``: nothing known of the mapping)."""

    def __init__(self, message: str, code: int | None = None) -> None:
        super().__init__(message)
        self.code = code


def _wire(address: str) -> bytes:
    """An address as PCP carries it: 16 bytes, an IPv4 one mapped into IPv6."""
    parsed = ipaddress.ip_address(address)
    if isinstance(parsed, ipaddress.IPv4Address):
        return ipaddress.IPv6Address(f"::ffff:{parsed}").packed
    return parsed.packed


def _unwire(data: bytes) -> str:
    """An address as PCP carries it, read back: an IPv4-mapped one as IPv4."""
    parsed = ipaddress.IPv6Address(data)
    return str(parsed.ipv4_mapped) if parsed.ipv4_mapped is not None else str(parsed)


async def map_tcp(
    gateway: str,
    internal: str,
    internal_port: int,
    *,
    external_port: int,
    lifetime: int,
    nonce: str | None = None,
    port: int = PORT,
    tries: int = TRIES,
) -> Lease:
    """Ask the PCP server at ``gateway`` to map TCP to ``internal``:``internal_port``: a new
    mapping, or with the ``nonce`` of one it granted (hex), that mapping renewed or removed."""
    family = Family.IPV6 if ":" in internal else Family.IPV4
    mapping = bytes.fromhex(nonce) if nonce is not None else os.urandom(12)
    suggested = "::" if family == Family.IPV6 else "0.0.0.0"
    header = struct.pack("!BBHI", VERSION, MAP, 0, lifetime) + _wire(internal)
    body = mapping + struct.pack("!B3xHH", TCP, internal_port, external_port) + _wire(suggested)

    def ours(answer: bytes) -> bool:
        """A NAT-PMP-only gateway's "unsupported version", or the answer to this very MAP: its
        nonce, protocol and internal port (RFC 6887 §11.4); any other is not read."""
        if len(answer) < 4 or answer[0] != VERSION:
            return len(answer) >= 4
        if len(answer) < 60 or answer[1] != 0x80 | MAP:
            return False
        protocol, answered_port = struct.unpack_from("!B3xH", answer, 36)
        return answer[24:36] == mapping and protocol == TCP and answered_port == internal_port

    data = await exchange(gateway, port, header + body, ours, tries=tries)
    if data[0] != VERSION:
        raise Unsupported(f"version {data[0]}")
    if (code := data[3]) != 0:
        raise Refused(RESULTS.get(code, f"result {code}"), code)

    (granted,) = struct.unpack_from("!I", data, 4)
    _, _, granted_external = struct.unpack_from("!B3xHH", data, 36)

    outside = _unwire(data[44:60]) if lifetime > 0 else None
    return Lease(
        Protocol.PCP,
        family,
        internal,
        internal_port,
        outside,
        granted_external,
        granted,
        time.time(),
        mapping.hex(),
        gateway,
    )
