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

A mapping that may exist on a gateway is this Host's to remove from before it is asked for, kept
by what removing it needs (its gateway, PCP's nonce), until proof clears it:

- never made: a request never sent, sent where nothing listens, answered by no PCP server, or
  refused, when no earlier request for it went unanswered (a refusal answers that request only);
- held: an answer granting it (PCP's by its nonce, NAT-PMP's by this machine's port: the same
  mapping), unless an earlier UPnP request went unanswered (AddAnyPortMapping may have made
  another, at a port of the gateway's choosing);
- removed: an answer removing it, PCP's "not authorized" (none by its nonce is there), or a pass
  through the UPnP gateway's whole list removing what it lists as this Host's beside the one
  held. A pass is bounded and goes on from where it stopped: its end, never its bound, proves
  nothing of this Host's is left. A gateway's own failure ("network failure", "no resources")
  proves nothing.

Nothing here says a route is reachable: a mapping granted, an address found, a reply from the
gateway are candidates only, verified by a device that reaches them from another network.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import time
from dataclasses import replace
from typing import TYPE_CHECKING

import aiohttp

from ...invitation import address_url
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
PASS_ENTRIES = 64  # UPnP list entries read by one step of a pass, which goes on from there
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

type Key = tuple[Protocol, Family, str | None, str, int]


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

        # The IPv4 gateway of the last reading, and the UPnP gateway found last (asked again
        # before searching anew, while the gateway is the same).
        self._router: str | None = None
        self._gateway: Gateway | None = None

        # What is this Host's to remove: the leases held, one per family; the mappings asked
        # for whose outcome is not known, by gateway, protocol, family, address and port
        # (``_owed``); and leases granted whose removal is not confirmed.
        self._held: dict[Family, Lease] = {}
        self._owed: dict[Key, Lease] = {}
        self._leftover: list[Lease] = []

        # UPnP: the gateways asked for this Host's mappings an earlier run left, and where each
        # pass through a gateway's list stopped (by gateway, address and port).
        self._recovering: set[str] = set()
        self._passes: dict[tuple[str, str, int], int] = {}

    @property
    def held(self) -> tuple[Lease, ...]:
        """The mappings granted, asked for and maybe made, or whose removal was never
        confirmed: ``close`` removes them, and keeps those still not confirmed removed."""
        return (*self._held.values(), *self._owed.values(), *self._leftover)

    @staticmethod
    def _found(name: FactName, at: float, value: str | None) -> Fact:
        return Fact(name, FactState.FOUND if value else FactState.NONE, at, value)

    @staticmethod
    def _key(lease: Lease) -> Key:
        return (lease.protocol, lease.family, lease.gateway, lease.internal, lease.internal_port)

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
        """What asking ``gateway`` for a mapping may make: the one owed by an earlier request
        (asked for again as it was: PCP by its nonce, so that the gateway renews rather than
        makes another), or a new one, PCP's nonce chosen now."""
        key: Key = (protocol, family, gateway, internal, port)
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
        """Ask for the mapping ``intent`` names, owing its removal from before it is asked:
        cleared by an answer granting it (for UPnP only when no earlier request went
        unanswered), or by one saying this request made nothing when no earlier one went
        unanswered. Unanswered, canceled or failed meanwhile, it stays owed."""
        key = self._key(intent)
        earlier = key in self._owed
        self._owed[key] = self._owed.get(key, intent)
        try:
            lease = await ask()
        except (*NOT_MADE, *REFUSED):
            if not earlier:
                del self._owed[key]
            raise

        if intent.protocol != Protocol.UPNP or not earlier:
            self._owed.pop(key, None)
        return lease

    """UPnP lists"""

    async def _step(
        self, session: aiohttp.ClientSession, gateway: Gateway, internal: str, port: int
    ) -> bool:
        """One step of a pass through the gateway's list, from where the last stopped: removes
        what it lists as this Host's (``upnp.owned``) beside the one held; True once the list's
        end was read (nothing of this Host's left), False when the step's bound came first
        (where it stopped kept). An outside port asked for is never proof: another device may
        hold it, and IGDv2 may give this Host another."""
        pass_key = (gateway.location, internal, port)
        held = {
            lease.external_port
            for lease in self._held.values()
            if lease.protocol == Protocol.UPNP and lease.family == Family.IPV4
        }
        index = self._passes.get(pass_key, 0)
        listed, ended = await upnp.mappings(session, gateway, index, PASS_ENTRIES)
        removed = 0
        for found in listed:
            if not upnp.owned(found, internal, port) or found.external_port in held:
                continue

            try:
                await upnp.unmap_tcp(session, gateway, found.external_port)
            except upnp.Refused as error:
                if error.code != upnp.NO_SUCH_ENTRY:
                    raise
            removed += 1  # Removed, or gone meanwhile: either way out of the list
        if ended:
            self._passes.pop(pass_key, None)
            return True

        self._passes[pass_key] = index + len(listed) - removed  # Those after a removal moved up
        return False

    async def _pass(self, location: str | None, internal: str, port: int) -> bool:
        """A step of the pass through the list of the UPnP gateway at ``location``: True once
        nothing of this Host's is left there beside the one held."""
        async with aiohttp.ClientSession() as session:
            gateway = await self._gateway_at(session, location)
            if gateway is None:
                raise NotSent("No UPnP gateway to ask")
            return await self._step(session, gateway, internal, port)

    async def _passed(self, lease: Lease) -> None:
        """With a UPnP mapping held: go on with what an unanswered request, or an earlier run,
        left owed at its gateway, clearing it once a pass reached the list's end."""
        key = self._key(lease)
        if key not in self._owed:
            return

        with contextlib.suppress(upnp.Refused, NoAnswer, aiohttp.ClientError, TimeoutError):
            if await self._pass(lease.gateway, lease.internal, lease.internal_port):
                self._owed.pop(key, None)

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

        return await ask() if held is not None else await self._attempt(intent, ask)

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

        return await ask() if held is not None else await self._attempt(intent, ask)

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
            if gateway.location not in self._recovering:
                self._recovering.add(gateway.location)
                left = self._intent(Protocol.UPNP, Family.IPV4, gateway.location, internal, port)
                self._owed.setdefault(self._key(left), left)

            try:
                if held is not None:
                    return await self._map_upnp(
                        session, gateway, internal, port, held.external_port
                    )
                intent = self._intent(Protocol.UPNP, Family.IPV4, gateway.location, internal, port)
                return await self._attempt(
                    intent, lambda: self._map_upnp(session, gateway, internal, port, port)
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
                lease = await ask() if same is not None else await self._attempt(intent, ask)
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
        this Host's to remove); one owed, by a step of the pass through the list."""
        if not granted:
            return await self._pass(lease.gateway, lease.internal, lease.internal_port)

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
        proven. PCP by its nonce ("not authorized": none by it is there), NAT-PMP by this
        machine's port (an answer removing it), UPnP where it lists it as this Host's."""
        if lease.protocol == Protocol.PCP and lease.gateway is not None:
            try:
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
            except pcp.Refused as error:
                return error.code == pcp.NOT_AUTHORIZED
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
        not (no answer, the gateway's own failure, a list not read to its end): kept to be
        removed again (a mapping with a lifetime ends with it meanwhile)."""
        try:
            async with asyncio.timeout(RELEASE_WAIT):
                return await self._removed_one(lease, granted=granted)
        except Exception:
            return False

    async def _release(self, family: Family) -> None:
        """Remove the lease held for ``family``: no longer held, and kept to be removed again
        when its removal is not proven."""
        lease = self._held.pop(family, None)
        if lease is not None and not await self._remove(lease, granted=True):
            self._leftover.append(lease)

    async def _remove_owed(self) -> None:
        """Remove, at once, what is owed and what was not confirmed removed: what still is not,
        kept for the next time."""
        leftover, owed = self._leftover, list(self._owed.items())
        removed = await asyncio.gather(
            *(self._remove(lease, granted=True) for lease in leftover),
            *(self._remove(lease, granted=False) for _, lease in owed),
        )
        self._leftover = [lease for lease, done in zip(leftover, removed, strict=False) if not done]
        for (key, _), done in zip(owed, removed[len(leftover) :], strict=False):
            if done:
                self._owed.pop(key, None)

    """Readings"""

    async def _read_ipv4(
        self, local: Local, port: int, facts: list[Fact]
    ) -> tuple[str | None, Reason | None, list[str]]:
        """IPv4's part of a reading: the mapping asked for again (the one held renewed, while
        this machine's address and gateway are the same), and its route when its outside
        address is public; else why there is none."""
        if local.gateway != self._router:
            self._router, self._gateway = local.gateway, None  # Another gateway: UPnP found anew
            await self._release(Family.IPV4)  # The old gateway's: removed there, or kept
        held = self._held.get(Family.IPV4)
        if held is not None and held.internal != local.ipv4:
            await self._release(Family.IPV4)  # This machine's address changed: it leads nowhere
            held = None

        lease, refusals = await self._ipv4(local, port, held)
        mapped = self._clock()
        if lease is None:
            await self._release(Family.IPV4)
            state = FactState.FAILED if refusals else FactState.NONE
            facts.append(Fact(FactName.MAPPING, state, mapped, None, "; ".join(refusals) or None))
            reason = Reason.MAPPING_REFUSED if refusals else Reason.GATEWAY_UNSUPPORTED
            return None, reason, refusals

        if held is not None and (held.protocol, held.gateway) != (lease.protocol, lease.gateway):
            await self._release(Family.IPV4)  # Granted anew by another: the old one removed
        self._held[Family.IPV4] = lease  # Held before anything more is asked: removed by close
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

        await self._release(Family.IPV4)  # It reaches nothing from outside
        reason = UNREACHED.get(kind, Reason.ADDRESS_UNKNOWN) if kind else Reason.ADDRESS_UNKNOWN
        return None, reason, refusals

    async def _read_ipv6(self, local: Local, port: int, facts: list[Fact]) -> list[str]:
        """IPv6's part of a reading: the router asked again to let connections in (what it
        granted renewed). The address's route is published either way: a router may let them
        in without being asked, which only a device can tell."""
        held = self._held.get(Family.IPV6)
        router = local.router6 if held is not None and held.protocol == Protocol.PCP else None
        if held is not None and (held.internal != local.ipv6 or router not in (None, held.gateway)):
            await self._release(Family.IPV6)  # Another address, or another router's
            held = None

        pinhole, refusals = await self._ipv6(local, port, held)
        done = self._clock()
        if pinhole is None:
            await self._release(Family.IPV6)
            state = FactState.FAILED if refusals else FactState.NONE
            detail = "; ".join(refusals) or None
            facts.append(Fact(FactName.IPV6_INBOUND, state, done, None, detail))
            return refusals

        if held is not None and (held.protocol, held.gateway) != (
            pinhole.protocol,
            pinhole.gateway,
        ):
            await self._release(Family.IPV6)
        self._held[Family.IPV6] = pinhole
        facts.append(Fact(FactName.IPV6_INBOUND, FactState.FOUND, done, pinhole.protocol.value))
        return refusals

    async def establish(self, port: int, *, ipv4: bool, ipv6: bool) -> Outcome:
        """Read the network and ask for the mappings again (renewing those held): what was
        found, held and published now. ``port`` is the network entry's; ``ipv4`` and ``ipv6``,
        whether it takes connections of each family."""
        local = await self._local()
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
            await self._release(Family.IPV4)

        if ipv6 and local.ipv6 is not None:
            routes.append(address_url("https", local.ipv6, port))
            problems += await self._read_ipv6(local, port, facts)
        else:
            await self._release(Family.IPV6)

        reason = None
        if not routes and local.ipv4 is None and local.ipv6 is None:
            reason = Reason.NO_NETWORK
        elif not routes:
            reason = next((r for r in REASONS if r in reasons), Reason.GATEWAY_UNSUPPORTED)
        return Outcome(tuple(facts), self.held, tuple(routes), reason, "; ".join(problems) or None)

    async def close(self) -> None:
        """Remove every mapping held, every one owed, and every one not confirmed removed
        before; those whose removal still is not proven are kept, removed again at the next
        close."""
        for family in list(self._held):
            await self._release(family)
        await self._remove_owed()
