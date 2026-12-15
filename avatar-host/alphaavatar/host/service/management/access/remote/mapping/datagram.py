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
"""One request to a gateway over UDP, sent again as RFC 6886 and RFC 6887 ask while no answer
comes (250 ms, doubling), on a socket connected to the gateway: an answer from anywhere else is
never read. A few tries only. How it ends without an answer says what is known of the request:
never sent (``NotSent``), sent where nothing listens (``Unreachable``, the network said so), or
sent and unanswered (``Unanswered``): then the gateway may have acted on it, its answers lost."""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Callable

FIRST_WAIT = 0.25
TRIES = 4


class NoAnswer(Exception):
    """The gateway did not answer."""


class NotSent(NoAnswer):
    """Nothing was sent: no socket to the gateway could be made."""


class Unreachable(NoAnswer):
    """Nothing listens there (an ICMP port unreachable): the request was acted on by no one."""


class Unanswered(NoAnswer):
    """Sent, and no answer came within the tries: whether the gateway acted on it is not known."""


class _Exchange(asyncio.DatagramProtocol):
    """The first answer ``accept`` takes, as a future."""

    def __init__(self, accept: Callable[[bytes], bool]) -> None:
        self._accept = accept
        self.answer: asyncio.Future[bytes] = asyncio.get_running_loop().create_future()

    def datagram_received(self, data: bytes, addr: object) -> None:
        if not self.answer.done() and self._accept(data):
            self.answer.set_result(data)

    def error_received(self, exc: Exception) -> None:
        # An ICMP port unreachable: nothing listens there. Said at once, never waited out.
        if not self.answer.done():
            self.answer.set_exception(Unreachable(str(exc)))


async def exchange(
    gateway: str,
    port: int,
    request: bytes,
    accept: Callable[[bytes], bool],
    *,
    source: str | None = None,
    tries: int = TRIES,
) -> bytes:
    """Send ``request`` to the gateway until an answer it ``accept``s comes, waiting 250 ms,
    then twice as long each time: ``NotSent``, ``Unreachable``, or ``Unanswered`` once ``tries``
    have gone unanswered. ``source``: the address it is sent from, for a request whose meaning
    is its sender's (a gateway takes the client for the address a request comes from): never
    sent when that address is not this machine's (``NotSent``)."""
    loop = asyncio.get_running_loop()
    local = (source, 0) if source is not None else None
    try:
        transport, protocol = await loop.create_datagram_endpoint(
            lambda: _Exchange(accept), local_addr=local, remote_addr=(gateway, port)
        )
    except (OSError, ValueError) as error:  # ValueError: a source of another family
        raise NotSent(str(error)) from None

    sent_from = transport.get_extra_info("sockname")
    if source is not None and (
        not sent_from or ipaddress.ip_address(sent_from[0]) != ipaddress.ip_address(source)
    ):
        transport.close()
        raise NotSent(f"Not sent from {source}")

    try:
        wait = FIRST_WAIT
        for _ in range(tries):
            transport.sendto(request)
            with contextlib.suppress(TimeoutError):
                return await asyncio.wait_for(asyncio.shield(protocol.answer), wait)
            wait *= 2
        raise Unanswered(f"No answer from {gateway}:{port}")
    finally:
        transport.close()
        if not protocol.answer.done():
            protocol.answer.cancel()
