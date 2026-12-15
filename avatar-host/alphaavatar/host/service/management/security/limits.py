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
"""How often the network entry answers one peer what anyone may ask: who the Host is, its
challenges and pairing requests, and refusals of a credential it does not hold. Once its entry is
reached from outside (remote access), anyone on the internet may ask; a peer asking too often is
told when to ask again (``rate_limited``), never answered more slowly.

A peer is its address: an IPv4 address, or an IPv6 address's /64 (one network's, which may hold
any number of addresses). Each has a bucket of ``burst``, filled again at ``rate`` a second, and
each request takes its cost from it: a read costs 1, so that a paired device checking its Host
every second (its version, identity and a challenge each time) never meets it; a guess costs
``GUESS`` (a pairing code submitted, a credential refused), so that guessing stays slow. The
least recently seen past ``peers`` are forgotten, so that many peers cannot grow it without
bound."""

from __future__ import annotations

import ipaddress
import math
import time
from collections import OrderedDict
from typing import TYPE_CHECKING

from ..errors import ManagementError

if TYPE_CHECKING:
    from collections.abc import Callable

RATE = 10.0  # Reads a second, on average
BURST = 200  # At once
GUESS = 20.0  # What a pairing code submitted or a credential refused costs: one in two seconds
PEERS = 4096


def _peer(address: str | None) -> str:
    """The peer a request's address belongs to: an IPv6 address by its /64."""
    if address is None:
        return ""

    try:
        parsed = ipaddress.ip_address(address.split("%")[0])
    except ValueError:
        return address
    if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
        return str(parsed.ipv4_mapped)
    if isinstance(parsed, ipaddress.IPv6Address):
        return str(ipaddress.IPv6Network((parsed, 64), strict=False))
    return str(parsed)


class RateLimit:
    """A bucket of requests for each peer."""

    def __init__(
        self,
        *,
        rate: float = RATE,
        burst: int = BURST,
        peers: int = PEERS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        # How many at once, how fast they come back, and how many peers are remembered.
        self._rate, self._burst, self._peers = rate, burst, peers
        self._clock = clock

        # Each peer's requests left and when they were counted, the least recent first.
        self._buckets: OrderedDict[str, tuple[float, float]] = OrderedDict()

    def take(self, address: str | None, cost: float = 1.0) -> None:
        """Count a request of ``cost`` from ``address``: ``rate_limited``, with when to ask
        again, when its peer has not that much left."""
        peer, now = _peer(address), self._clock()
        left, at = self._buckets.pop(peer, (float(self._burst), now))
        left = min(float(self._burst), left + (now - at) * self._rate)
        if left < cost:
            self._buckets[peer] = (left, now)
            retry_after = math.ceil((cost - left) / self._rate)
            raise ManagementError(
                "rate_limited",
                f"Too many requests: ask again in {retry_after} s",
                result={"retry_after": retry_after},
            )

        self._buckets[peer] = (left - cost, now)
        while len(self._buckets) > self._peers:
            self._buckets.popitem(last=False)
