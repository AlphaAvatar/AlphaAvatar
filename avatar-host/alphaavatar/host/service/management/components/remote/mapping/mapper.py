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
"""Letting connections in from outside, as far as the network allows, and saying what it found.

Each reading (``Mapper.establish``) starts again from this machine's network, so that a changed
address (a new lease, another IPv6 prefix, another network, another gateway) is followed:

- IPv4: the gateway is asked for a TCP mapping to the network entry, by PCP, then NAT-PMP, then
  UPnP-IGD, the one that held the last mapping first. The outside address it answers with is
  published only when it is public: a carrier's (CGNAT) or a private one (another NAT beyond)
  reaches nothing from outside, and that mapping is removed again.
- IPv6: this machine's global address is published as it is (no NAT), and its router is asked
  to let connections in (PCP, or UPnP IGDv2's firewall control); a router that does not answer
  may still let them in, which only a device reaching it can tell.

A mapping that may exist on a gateway is this Host's to remove from before anything is awaited
for it (asking for it, renewing it, removing it: canceled meanwhile, it stays owed), kept by the
network it is on, its gateway and what removing it needs (PCP's nonce, a pinhole's ID), until
proof clears it:

- never made: a request never sent, sent where nothing listens, answered by no PCP server, or
  refused, when nothing was owed by its key before (a refusal answers that request only);
- held: an answer granting it (PCP's by its nonce, NAT-PMP's by this machine's port: the one
  owed), unless UPnP owed something there before (AddAnyPortMapping may have made another, at a
  port of the gateway's choosing, a renewal's too). A gateway asked again is asked by what it is
  owed: PCP by the same nonce, so that it renews the mapping rather than refuse another;
- removed: an answer removing it (PCP and NAT-PMP answer so for one they do not hold too: RFC
  6887 §15.1, RFC 6886 §3.4), or two passes in a row through the UPnP gateway's whole list
  reading the same entries in the same order, nothing of this Host's in them beside the one
  held (a gateway keeps its list contiguous, not in any order: a removed entry's place may be
  filled by another, from anywhere, UPnP WANIPConnection:2 §2.5.14). Passes are bounded, each
  step going on from where the last stopped.

Only on its own network is a gateway asked about what is owed there, and only from the address
the mapping is for: a network is told by its gateway's address and link-layer address (an
address alone is many networks' gateway: 192.168.1.1), else by readings that found nothing
changed. Elsewhere, what is owed stays owed (a gateway at the same address answering "removed"
of one it never held proves nothing of the first), asked for again by its own nonce once this
machine is back there.

A refusal never proves a mapping gone: "not authorized" may be the server's policy or a static
mapping (RFC 6887 §7.4, §15.1), and a gateway's own failure ("network failure", "no
resources") says nothing of what it holds.

Nothing here says a route is reachable: a mapping granted, an address found, a reply from the
gateway are candidates only, verified by a device that reaches them from another network.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import itertools
import os
import time
from dataclasses import replace
from typing import TYPE_CHECKING

import aiohttp

from ...pairing.invitation import address_url
from ..enums import AddressKind, FactName, FactState, Family, Protocol, Reason
from ..network import classify, read_local
from ..schemas import Fact, Lease, Outcome, Ports
from . import natpmp, pcp, upnp
from .datagram import NoAnswer, NotSent, Unanswered, Unreachable

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from ..schemas import Gateway, Local

LIFETIME = 7200  # Two hours, renewed halfway (RFC 6886's recommendation)
RELEASE_WAIT = 3.0
DELETE_TRIES = 3  # A removal's tries: 250, 500 and 1000 ms, within RELEASE_WAIT
ONLY_PERMANENT = "725"  # UPnP: OnlyPermanentLeasesSupported
PASS_ENTRIES = 64  # UPnP list entries one step of a pass reads (each with the one before)
# What says a request was acted on by no one: never sent, sent where nothing listens, or
# answered by no PCP server. Anything else unanswered may have made a mapping.
NOT_MADE = (NotSent, Unreachable, pcp.Unsupported)
UNKNOWN = (Unanswered, aiohttp.ClientError, TimeoutError)
REFUSED = (pcp.Refused, natpmp.Refused, upnp.Refused)
# Why nothing is published, the most telling first.
REASONS = (
    Reason.CGNAT,
    Reason.DOUBLE_NAT,
    Reason.ADDRESS_UNKNOWN,
    Reason.MAPPING_REFUSED,
    Reason.GATEWAY_UNSUPPORTED,
)
UNREACHED = {AddressKind.CGNAT: Reason.CGNAT, AddressKind.PRIVATE: Reason.DOUBLE_NAT}

type Key = tuple[int, Protocol, Family, str | None, str, int, str | None]
# A pass's place: the index it goes on from, what it read so far (a digest of the entries, in
# order), whether it removed nothing, the last whole pass's digest when it removed nothing, and
# the ports held when it began.
type Place = tuple[int, bytes, bool, bytes | None, frozenset[int]]


class Mapper:
    """Asks this machine's gateway and router to let connections in to the network entry."""

    def __init__(
        self,
        *,
        lifetime: int = LIFETIME,
        ports: Ports | None = None,
        local: Callable[[], Awaitable[Local]] = read_local,
        clock: Callable[[], float] = time.time,
    ) -> None:
        # How long a mapping is asked for, where gateways are asked, and what it reads by.
        self._lifetime = lifetime
        self._ports = ports or Ports()
        self._local, self._clock = local, clock

        # The network this machine is on (a number of this Mapper's: ``_observe``), the networks
        # a gateway's address and link-layer address named, this machine's address and gateway
        # as the last reading found them, and whether that reading read no link-layer address;
        # and the UPnP gateway found last (asked again before searching anew, on that network).
        self._network = 0
        self._numbers = itertools.count(1)
        self._named: dict[tuple[str, str], int] = {}
        self._seen: tuple[str | None, str | None] | None = None
        self._unnamed = False
        self._gateway: Gateway | None = None

        # What is this Host's to remove: the leases held on this network, one per family, and
        # what is owed by key (``_key``, its network's included): asked for with no answer
        # known, or no longer held and not proven removed.
        self._held: dict[Family, Lease] = {}
        self._owed: dict[Key, Lease] = {}

        # UPnP: the gateways asked (on their network) for this Host's mappings an earlier run
        # left, and where each pass through a gateway's list is.
        self._recovering: set[tuple[int, str]] = set()
        self._passes: dict[Key, Place] = {}

    @property
    def held(self) -> tuple[Lease, ...]:
        """The mappings held and those owed (asked for and maybe made, or not proven removed):
        ``close`` removes them, and keeps owed those still not proven removed."""
        return (*self._held.values(), *self._owed.values())

    @staticmethod
    def _found(name: FactName, at: float, value: str | None) -> Fact:
        return Fact(name, FactState.FOUND if value else FactState.NONE, at, value)

    def _key(self, lease: Lease) -> Key:
        """What a mapping is owed by: the network it is on (this one), its protocol, family,
        gateway, this machine's address and port, and a pinhole's ID (each its own; PCP's nonce
        is not part of it: one per key)."""
        pinhole = lease.protocol == Protocol.UPNP and lease.family == Family.IPV6
        return (
            self._network,
            lease.protocol,
            lease.family,
            lease.gateway,
            lease.internal,
            lease.internal_port,
            lease.handle if pinhole else None,
        )

    @staticmethod
    def _one_per_key(lease: Lease) -> bool:
        """Whether what ``lease``'s key owes is that one mapping (PCP's by its nonce, NAT-PMP's by
        this machine's port, a pinhole by its ID), so that an answer about it settles the key.
        UPnP IPv4's may be several, wherever the gateway put each: only a pass settles those."""
        return lease.protocol != Protocol.UPNP or lease.family == Family.IPV6

    """Networks"""

    def _moved(self, network: int) -> None:
        """This machine is on ``network`` now: what it held where it was stays owed there, never
        asked for there from here, and the UPnP gateway is found anew."""
        for lease in self._held.values():
            self._owed.setdefault(self._key(lease), lease)
        self._held.clear()
        self._network, self._gateway = network, None

    def _observe(self, local: Local) -> None:
        """Which network a reading finds this machine on: the one its gateway's address and
        link-layer address name, when that is read. When it is not read, the last reading's
        only if that one read none either and this machine's address and gateway are the same
        (nothing was ever known to differ); else a new one. An unread link-layer address is
        never taken for a network named by one, before or after it: A, then none read, then B
        are three networks, and A's is never asked about on the others. An address alone never
        names a network: 192.168.1.1 is many networks' gateway."""
        seen = (local.ipv4, local.gateway)
        named = (local.gateway, local.gateway_mac) if local.gateway and local.gateway_mac else None
        if named is not None:
            network = self._named.get(named) or next(self._numbers)
            self._named.setdefault(named, network)
        elif self._unnamed and self._seen == seen:
            network = self._network
        else:
            network = next(self._numbers)

        self._seen, self._unnamed = seen, named is None
        if network != self._network:
            self._moved(network)

    """Gateways"""

    async def _gateway_at(
        self, session: aiohttp.ClientSession, location: str | None
    ) -> Gateway | None:
        """The UPnP gateway whose description is at ``location``: the one found last, or read
        again."""
        if self._gateway is not None and self._gateway.location == location:
            return self._gateway
        return await upnp.describe(session, location) if location is not None else None

    async def _found_gateway(self, session: aiohttp.ClientSession) -> Gateway | None:
        """The UPnP gateway found last, or the first one an SSDP search finds now."""
        if self._gateway is not None:
            return self._gateway

        for location in await upnp.discover(target=self._ports.ssdp, wait=self._ports.ssdp_wait):
            with contextlib.suppress(aiohttp.ClientError, TimeoutError, upnp.Refused):
                if (found := await upnp.describe(session, location)) is not None:
                    self._gateway = found
                    return found
        return None

    def _intent(
        self, protocol: Protocol, family: Family, gateway: str, internal: str, port: int
    ) -> Lease:
        """What asking ``gateway`` for a mapping may make: the one owed there (asked for again as
        it is: PCP by its nonce, so that the gateway renews it rather than refuse another), or a
        new one, PCP's nonce chosen now."""
        key: Key = (self._network, protocol, family, gateway, internal, port, None)
        if (owed := self._owed.get(key)) is not None:
            return owed
        nonce = os.urandom(12).hex() if protocol == Protocol.PCP else None
        return Lease(
            protocol,
            family,
            internal,
            port,
            None,
            port,
            self._lifetime,
            self._clock(),
            nonce,
            gateway,
        )

    async def _attempt(self, intent: Lease, ask: Callable[[], Awaitable[Lease]]) -> Lease:
        """Ask for the mapping ``intent`` names, owing it from before it is asked: cleared by an
        answer granting it (``_one_per_key``, or nothing owed there before), or by one saying
        this request made nothing when nothing was owed there before. Unanswered, canceled or
        failed meanwhile, it stays owed."""
        key = self._key(intent)
        earlier = key in self._owed
        self._owed.setdefault(key, intent)
        try:
            lease = await ask()
        except (*NOT_MADE, *REFUSED):
            if not earlier:
                self._owed.pop(key, None)
            raise

        if self._one_per_key(intent) or not earlier:
            self._owed.pop(key, None)
        return lease

    """UPnP lists"""

    async def _step(self, session: aiohttp.ClientSession, gateway: Gateway, key: Key) -> bool:
        """One step of the passes through the gateway's list for what ``key`` owes, from where
        the last stopped: what it lists as this Host's (``upnp.owned``) beside the one held is
        removed. True once two passes in a row read the whole list, the same entries in the same
        order, neither removing anything: a list nothing changed meanwhile, no entry of this
        Host's in it. Any change (an entry removed, added or moved, by this Host or another
        device: a gateway may fill a removed entry's place with any other) shows as passes that
        differ, so passes go on. False when the step's bound comes first, its place kept; a pass
        begun with other mappings held starts again. An outside port asked for is never proof:
        another device may hold it, and IGDv2 may give this Host another."""
        internal, port = key[4], key[5]
        held = frozenset(
            lease.external_port
            for lease in self._held.values()
            if lease.protocol == Protocol.UPNP and lease.family == Family.IPV4
        )
        index, read, clean, last, kept = self._passes.get(key, (0, b"", True, None, held))
        if kept != held:
            index, read, clean, last = 0, b"", True, None

        for _ in range(PASS_ENTRIES):
            found = await upnp.entry(session, gateway, index)
            if found is None:  # A pass's end
                if clean and read == last:
                    self._passes.pop(key, None)
                    return True
                index, read, clean, last = 0, b"", True, read if clean else None
            elif upnp.owned(found, internal, port) and found.external_port not in held:
                try:  # Whatever fills its place is read at ``index`` next
                    await upnp.unmap_tcp(session, gateway, found.external_port)
                except upnp.Refused as error:
                    if error.code != upnp.NO_SUCH_ENTRY:  # Gone meanwhile: a change all the same
                        raise
                clean = False
            else:
                index, read = index + 1, hashlib.sha256(read + repr(found).encode()).digest()
            self._passes[key] = (index, read, clean, last, held)
        return False

    async def _pass(self, key: Key) -> bool:
        """A step of the pass for what ``key`` owes at its UPnP gateway: True once through."""
        async with aiohttp.ClientSession() as session:
            gateway = await self._gateway_at(session, key[3])
            if gateway is None:
                raise NotSent("No UPnP gateway to ask")
            return await self._step(session, gateway, key)

    """IPv4"""

    async def _pcp(self, local: Local, port: int, held: Lease | None) -> Lease:
        assert local.gateway is not None and local.ipv4 is not None
        gateway, internal = local.gateway, local.ipv4
        intent = held or self._intent(Protocol.PCP, Family.IPV4, gateway, internal, port)

        async def ask() -> Lease:
            return await pcp.map_tcp(
                gateway,
                internal,
                port,
                external_port=intent.external_port,
                lifetime=self._lifetime,
                nonce=intent.handle,
                port=self._ports.pcp,
            )

        return await self._attempt(intent, ask)

    async def _natpmp(self, local: Local, port: int, held: Lease | None) -> Lease:
        assert local.gateway is not None and local.ipv4 is not None
        gateway, internal = local.gateway, local.ipv4
        intent = held or self._intent(Protocol.NAT_PMP, Family.IPV4, gateway, internal, port)

        async def ask() -> Lease:
            return await natpmp.map_tcp(
                gateway,
                internal,
                port,
                external_port=intent.external_port,
                lifetime=self._lifetime,
                port=self._ports.natpmp,
            )

        return await self._attempt(intent, ask)

    async def _map_upnp(
        self,
        session: aiohttp.ClientSession,
        gateway: Gateway,
        internal: str,
        port: int,
        external: int,
    ) -> Lease:
        try:
            return await upnp.map_tcp(
                session, gateway, internal, port, external_port=external, lifetime=self._lifetime
            )
        except upnp.Refused as error:
            if ONLY_PERMANENT not in str(error):
                raise
            return await upnp.map_tcp(
                session, gateway, internal, port, external_port=external, lifetime=0
            )

    async def _upnp(self, local: Local, port: int, held: Lease | None) -> Lease:
        assert local.ipv4 is not None
        internal = local.ipv4
        async with aiohttp.ClientSession() as session:
            gateway = await self._found_gateway(session)
            if gateway is None:
                raise NotSent("No UPnP gateway answered")

            # A gateway asked for the first time: what an earlier run left there is owed, cleared
            # by a pass through its list.
            if (self._network, gateway.location) not in self._recovering:
                self._recovering.add((self._network, gateway.location))
                left = self._intent(Protocol.UPNP, Family.IPV4, gateway.location, internal, port)
                self._owed.setdefault(self._key(left), left)

            # A renewal is asked for as a new one is (IGDv2 may make another, at another port,
            # when the one held is gone and another holds its port): owed from before it is sent.
            intent = held or self._intent(
                Protocol.UPNP, Family.IPV4, gateway.location, internal, port
            )
            try:
                return await self._attempt(
                    intent,
                    lambda: self._map_upnp(session, gateway, internal, port, intent.external_port),
                )
            except (aiohttp.ClientError, TimeoutError):
                self._gateway = None  # Searched for again next time
                raise

    async def _ipv4(
        self, local: Local, port: int, held: Lease | None
    ) -> tuple[Lease | None, list[str]]:
        """A mapping, by the protocol that held the last one first (renewing it): the lease, or
        None and what each protocol that answered refused (``_attempt`` keeps what is owed)."""
        order = [Protocol.PCP, Protocol.NAT_PMP, Protocol.UPNP]
        if held is not None:
            order.remove(held.protocol)
            order.insert(0, held.protocol)

        asks = {Protocol.PCP: self._pcp, Protocol.NAT_PMP: self._natpmp, Protocol.UPNP: self._upnp}
        refusals: list[str] = []
        for protocol in order:
            same = held if held is not None and held.protocol == protocol else None
            try:
                return await asks[protocol](local, port, same), refusals
            except (*NOT_MADE, *UNKNOWN):
                continue
            except REFUSED as error:
                refusals.append(f"{protocol.value}: {error}")
        return None, refusals

    async def _outside_address(self, lease: Lease) -> str | None:
        """The outside address of a mapping held, as its gateway says it (PCP's answer holds
        it); None when it cannot be read."""
        if lease.external is not None or lease.gateway is None:
            return lease.external

        try:
            if lease.protocol == Protocol.NAT_PMP:
                return await natpmp.external_address(lease.gateway, port=self._ports.natpmp)
            async with aiohttp.ClientSession() as session:
                gateway = await self._gateway_at(session, lease.gateway)
                return await upnp.external_address(session, gateway) if gateway else None
        except (NoAnswer, natpmp.Refused, upnp.Refused, aiohttp.ClientError, TimeoutError):
            return None

    """IPv6"""

    async def _pinhole(self, local: Local, port: int, held: Lease | None) -> Lease | None:
        """A UPnP IGDv2 pinhole to this machine's global address: the one held renewed, else a
        new one; None when the gateway has no IPv6 firewall control."""
        assert local.ipv6 is not None
        async with aiohttp.ClientSession() as session:
            gateway = await self._found_gateway(session)
            if gateway is None or gateway.firewall is None:
                return None

            if held is not None and held.protocol == Protocol.UPNP:
                with contextlib.suppress(upnp.Refused):  # Gone (the router restarted): a new one
                    return await upnp.renew_pinhole(session, gateway, held, lifetime=self._lifetime)
            return await upnp.open_pinhole(
                session, gateway, local.ipv6, port, lifetime=self._lifetime
            )

    async def _ipv6(
        self, local: Local, port: int, held: Lease | None
    ) -> tuple[Lease | None, list[str]]:
        """Connections let in to this machine's global address: its router asked by PCP, else
        a UPnP pinhole; None, and what refused, when neither did."""
        assert local.ipv6 is not None
        refusals: list[str] = []
        if local.router6 is not None:
            router, internal = local.router6, local.ipv6
            same = held if held is not None and held.protocol == Protocol.PCP else None
            intent = same or self._intent(Protocol.PCP, Family.IPV6, router, internal, port)

            async def ask() -> Lease:
                return await pcp.map_tcp(
                    router,
                    internal,
                    port,
                    external_port=port,
                    lifetime=self._lifetime,
                    nonce=intent.handle,
                    port=self._ports.pcp,
                )

            try:
                lease = await self._attempt(intent, ask)
                return lease, refusals
            except (*NOT_MADE, Unanswered):
                pass
            except pcp.Refused as error:
                refusals.append(f"pcp: {error}")

        if local.gateway is not None:
            try:
                return await self._pinhole(local, port, held), refusals
            except upnp.Refused as error:
                refusals.append(f"upnp-igd: {error}")
            except (aiohttp.ClientError, TimeoutError):
                pass
        return None, refusals

    """Releasing"""

    async def _removed_upnp(self, lease: Lease, *, granted: bool) -> bool:
        """Whether a UPnP mapping is removed, removing it only where the gateway lists it as
        this Host's: one granted, at its outside port (gone already, or another's now: none of
        this Host's to remove); what a key owes, by a step of the pass; a pinhole by its ID."""
        if lease.family == Family.IPV4 and not granted:
            return await self._pass(self._key(lease))

        async with aiohttp.ClientSession() as session:
            gateway = await self._gateway_at(session, lease.gateway)
            if gateway is None:
                return False

            if lease.family == Family.IPV6:
                if lease.handle is not None:
                    await upnp.close_pinhole(session, gateway, lease.handle)
                return True

            found = await upnp.mapping_at(session, gateway, lease.external_port)
            if found is not None and upnp.owned(found, lease.internal, lease.internal_port):
                try:
                    await upnp.unmap_tcp(session, gateway, lease.external_port)
                except upnp.Refused as error:
                    return error.code == upnp.NO_SUCH_ENTRY
            return True

    async def _removed_one(self, lease: Lease, *, granted: bool) -> bool:
        """Ask whoever granted ``lease`` (or was asked for it) to remove it: whether that is
        proven. PCP by its nonce, NAT-PMP by this machine's port (an answer removing it: either
        says so of one it does not hold too; a refusal proves nothing), UPnP where it lists it
        as this Host's."""
        if lease.protocol == Protocol.PCP and lease.gateway is not None:
            await pcp.map_tcp(
                lease.gateway,
                lease.internal,
                lease.internal_port,
                external_port=0,
                lifetime=0,
                nonce=lease.handle,
                port=self._ports.pcp,
                tries=DELETE_TRIES,
            )
            return True

        if lease.protocol == Protocol.NAT_PMP and lease.gateway is not None:
            await natpmp.map_tcp(
                lease.gateway,
                lease.internal,
                lease.internal_port,
                external_port=0,
                lifetime=0,
                port=self._ports.natpmp,
                tries=DELETE_TRIES,
            )
            return True

        return lease.protocol == Protocol.UPNP and await self._removed_upnp(lease, granted=granted)

    async def _remove(self, lease: Lease, *, granted: bool) -> bool:
        """Remove ``lease``, given a few seconds: True once its removal is proven, False when
        not (no answer, a refusal, a pass not through): owed still, removed again (a mapping with
        a lifetime ends with it meanwhile)."""
        try:
            async with asyncio.timeout(RELEASE_WAIT):
                return await self._removed_one(lease, granted=granted)
        except Exception:
            return False

    async def _release(self, lease: Lease | None) -> None:
        """Remove ``lease``, no longer held: owed from before its removal is asked (canceled
        meanwhile, it stays owed), cleared by proof of it (``_one_per_key``, or nothing owed
        there before)."""
        if lease is None:
            return

        key = self._key(lease)
        earlier = key in self._owed
        self._owed.setdefault(key, lease)
        if await self._remove(lease, granted=True) and (self._one_per_key(lease) or not earlier):
            self._owed.pop(key, None)

    async def _passed(self, lease: Lease) -> None:
        """With a UPnP mapping held: a step of the pass for what its key owes beside it (an
        unanswered request's, an earlier run's), cleared once the pass is through."""
        key = self._key(lease)
        if (owed := self._owed.get(key)) is not None and await self._remove(owed, granted=False):
            self._owed.pop(key, None)

    async def _remove_owed(self) -> None:
        """Remove, at once, what is owed on this network: what is not proven removed stays
        owed, and so does what is owed on another, never asked for from here."""
        owed = [(key, lease) for key, lease in self._owed.items() if key[0] == self._network]
        removed = await asyncio.gather(*(self._remove(lease, granted=False) for _, lease in owed))
        for (key, _), done in zip(owed, removed, strict=True):
            if done:
                self._owed.pop(key, None)

    """Readings"""

    async def _read_ipv4(
        self, local: Local, port: int, facts: list[Fact]
    ) -> tuple[str | None, Reason | None, list[str]]:
        """IPv4's part of a reading: the mapping asked for again (the one held renewed, while
        this machine's address is the same on this network: ``_observe``), and its route when
        its outside address is public; else why there is none."""
        held = self._held.get(Family.IPV4)
        if held is not None and held.internal != local.ipv4:
            await self._release(self._held.pop(Family.IPV4))  # This machine's address changed
            held = None

        lease, refusals = await self._ipv4(local, port, held)
        mapped = self._clock()
        if lease is None:
            await self._release(self._held.pop(Family.IPV4, None))
            state = FactState.FAILED if refusals else FactState.NONE
            facts.append(Fact(FactName.MAPPING, state, mapped, None, "; ".join(refusals) or None))
            reason = Reason.MAPPING_REFUSED if refusals else Reason.GATEWAY_UNSUPPORTED
            return None, reason, refusals

        self._held[Family.IPV4] = lease  # Held before anything more is asked: removed by close
        if held is not None and (held.protocol, held.gateway) != (lease.protocol, lease.gateway):
            await self._release(held)  # Granted anew by another: the old one removed
        if lease.protocol == Protocol.UPNP:
            await self._passed(lease)

        outside = await self._outside_address(lease)
        lease = replace(lease, external=outside)
        self._held[Family.IPV4] = lease
        done = self._clock()
        kind = classify(lease.external) if lease.external is not None else None
        facts.append(Fact(FactName.MAPPING, FactState.FOUND, mapped, lease.protocol.value))
        state = FactState.FOUND if kind is not None else FactState.FAILED
        facts.append(Fact(FactName.EXTERNAL_IPV4, state, done, lease.external, kind))
        if kind == AddressKind.PUBLIC and lease.external is not None:
            return address_url("https", lease.external, lease.external_port), None, refusals

        await self._release(self._held.pop(Family.IPV4))  # It reaches nothing from outside
        reason = UNREACHED.get(kind, Reason.ADDRESS_UNKNOWN) if kind else Reason.ADDRESS_UNKNOWN
        return None, reason, refusals

    async def _read_ipv6(self, local: Local, port: int, facts: list[Fact]) -> list[str]:
        """IPv6's part of a reading: the router asked again to let connections in (what it
        granted renewed). The address's route is published either way: a router may let them
        in without being asked, which only a device can tell."""
        held = self._held.get(Family.IPV6)
        router = local.router6 if held is not None and held.protocol == Protocol.PCP else None
        if held is not None and (held.internal != local.ipv6 or router not in (None, held.gateway)):
            await self._release(self._held.pop(Family.IPV6))  # Another address, or router's
            held = None

        pinhole, refusals = await self._ipv6(local, port, held)
        done = self._clock()
        if pinhole is None:
            await self._release(self._held.pop(Family.IPV6, None))
            state = FactState.FAILED if refusals else FactState.NONE
            detail = "; ".join(refusals) or None
            facts.append(Fact(FactName.IPV6_INBOUND, state, done, None, detail))
            return refusals

        self._held[Family.IPV6] = pinhole  # Held before the old one's removal is asked
        if held is not None and (held.protocol, held.gateway) != (
            pinhole.protocol,
            pinhole.gateway,
        ):
            await self._release(held)
        facts.append(Fact(FactName.IPV6_INBOUND, FactState.FOUND, done, pinhole.protocol.value))
        return refusals

    async def establish(self, port: int, *, ipv4: bool, ipv6: bool) -> Outcome:
        """Read the network and ask for the mappings again (renewing those held): what was
        found, held and published now. ``port`` is the network entry's; ``ipv4`` and ``ipv6``,
        whether it takes connections of each family."""
        local = await self._local()
        self._observe(local)
        at = self._clock()
        facts = [
            self._found(FactName.IPV4, at, local.ipv4),
            self._found(FactName.GATEWAY, at, local.gateway),
            self._found(FactName.IPV6, at, local.ipv6),
        ]

        routes: list[str] = []
        reasons: list[Reason] = []
        problems: list[str] = []
        if ipv4 and local.ipv4 is not None and local.gateway is not None:
            route, reason, refusals = await self._read_ipv4(local, port, facts)
            routes += [route] if route is not None else []
            reasons += [reason] if reason is not None else []
            problems += refusals
        else:
            await self._release(self._held.pop(Family.IPV4, None))

        if ipv6 and local.ipv6 is not None:
            routes.append(address_url("https", local.ipv6, port))
            problems += await self._read_ipv6(local, port, facts)
        else:
            await self._release(self._held.pop(Family.IPV6, None))

        reason = None
        if not routes and local.ipv4 is None and local.ipv6 is None:
            reason = Reason.NO_NETWORK
        elif not routes:
            reason = next((r for r in REASONS if r in reasons), Reason.GATEWAY_UNSUPPORTED)
        # The leases held on this network: what is owed (here or on another network) is no lease
        # to renew, and never times the next reading.
        leases = tuple(self._held.values())
        return Outcome(tuple(facts), leases, tuple(routes), reason, "; ".join(problems) or None)

    async def close(self) -> None:
        """Remove every mapping held and everything owed on the network this machine is on now
        (read first): what is not proven removed stays owed, and so does what is owed on
        another network, asked for there once this machine is back (a reading) or removed at
        a close there. Where this machine is that cannot be read, nothing is asked."""
        if not self._held and not self._owed:
            return

        try:
            self._observe(await self._local())
        except Exception:
            self._seen = None
            self._moved(next(self._numbers))  # Nowhere known: nothing taken for this network's

        for family in list(self._held):
            await self._release(self._held.pop(family))
        await self._remove_owed()
