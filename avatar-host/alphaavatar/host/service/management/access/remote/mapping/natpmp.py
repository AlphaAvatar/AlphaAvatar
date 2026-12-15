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
"""NAT-PMP (RFC 6886): a gateway's outside IPv4 address, and a TCP mapping from it to this
machine's network entry, granted for a lifetime and removed with a lifetime of 0."""

from __future__ import annotations

import ipaddress
import struct
import time

from ..enums import Family, Protocol
from ..schemas import Lease
from .datagram import TRIES, exchange

PORT = 5351
TCP = 2
RESULTS = {
    1: "unsupported version",
    2: "not authorized",
    3: "network failure",
    4: "out of resources",
    5: "unsupported opcode",
}


class Refused(Exception):
    """The gateway answered and refused: its result code, in words, and the code itself (None
    for an answer that is no NAT-PMP answer to the request)."""

    def __init__(self, message: str, code: int | None = None) -> None:
        super().__init__(message)
        self.code = code


def _result(data: bytes, opcode: int, size: int) -> None:
    """Refuse an answer that is not one to ``opcode``, or one that says no."""
    if len(data) < size or data[0] != 0 or data[1] != 128 + opcode:
        raise Refused("not a NAT-PMP answer")

    (code,) = struct.unpack_from("!H", data, 2)
    if code != 0:
        raise Refused(RESULTS.get(code, f"result {code}"), code)


async def external_address(gateway: str, *, port: int = PORT) -> str:
    """The gateway's outside IPv4 address."""
    data = await exchange(
        gateway, port, b"\x00\x00", lambda answer: len(answer) >= 2 and answer[1] == 128
    )
    _result(data, 0, 12)
    return str(ipaddress.IPv4Address(data[8:12]))


async def map_tcp(
    gateway: str,
    internal: str,
    internal_port: int,
    *,
    external_port: int,
    lifetime: int,
    port: int = PORT,
    tries: int = TRIES,
) -> Lease:
    """Ask for a TCP mapping to ``internal_port`` (lifetime 0: remove it): the lease the
    gateway granted, its external port and lifetime its own (they may differ from those asked
    for). Its outside address is read apart (``external_address``), once the lease is held."""
    request = struct.pack("!BBHHHI", 0, TCP, 0, internal_port, external_port, lifetime)
    data = await exchange(
        gateway,
        port,
        request,
        lambda answer: len(answer) >= 2 and answer[1] == 128 + TCP,
        tries=tries,
    )
    _result(data, TCP, 16)

    _, _, _, _, granted_internal, granted_external, granted = struct.unpack_from("!BBHIHHI", data)
    if granted_internal != internal_port:
        raise Refused("an answer for another port")

    return Lease(
        Protocol.NAT_PMP,
        Family.IPV4,
        internal,
        internal_port,
        None,
        granted_external,
        granted,
        time.time(),
        gateway=gateway,
    )
