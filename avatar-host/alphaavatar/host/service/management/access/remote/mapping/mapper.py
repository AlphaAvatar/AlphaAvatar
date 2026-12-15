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
address (a new lease, another IPv6 prefix, another network) is followed:

- IPv4: the gateway is asked for a TCP mapping to the network entry, by PCP, then NAT-PMP, then
  UPnP-IGD, the one that held the last mapping first. The outside address it answers with is
  published only when it is public: a carrier's (CGNAT) or a private one (another NAT beyond)
  reaches nothing from outside, and that mapping is removed again.
- IPv6: this machine's global address is published as it is (no NAT), and its router is asked
  to let connections in (PCP, or UPnP IGDv2's firewall control); a router that does not answer
  may still let them in, which only a device reaching it can tell.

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

        # The UPnP gateway found last, asked again before searching anew.
        self._gateway: Gateway | None = None

        # What it is to remove: the leases held, one per family, each kept from when it is
        # granted until it is removed; the mappings asked for, each kept from before it is
        # asked until an answer says whether it was made (one canceled, or whose answers were
        # all lost, may be); and leases whose removal was never confirmed, removed again.
        self._held: dict[Family, Lease] = {}
        self._asking: list[Lease] = []
        self._leftover: list[Lease] = []

        # UPnP: whether this Host's mappings a gateway lists were swept once (those an earlier
        # run left), and whether an unanswered request may have made one beside the one held.
        self._swept = False
        self._strays = False

    @property
    def held(self) -> tuple[Lease, ...]:
        """The mappings granted, asked for and maybe made, or whose removal was never
        confirmed: ``close`` removes them, and keeps those still not confirmed removed."""
        return (*self._held.values(), *self._asking, *self._leftover)

    @staticmethod
    def _found(name: FactName, at: float, value: str | None) -> Fact:
        return Fact(name, FactState.FOUND if value else FactState.NONE, at, value)

    @staticmethod
    def _same_asking(one: Lease, other: Lease) -> bool:
        """Whether two leases are the same one asked for (its gateway learned meanwhile)."""
        fields = ("protocol", "family", "internal", "internal_port", "handle")
        return all(getattr(one, name) == getattr(other, name) for name in fields)

    """Gateways"""

    def _settled(self, intent: Lease) -> None:
        """An answer said whether ``intent`` was made: no longer kept as being asked for."""
        self._asking = [lease for lease in self._asking if not self._same_asking(lease, intent)]

    def _pending(
        self, protocol: Protocol, family: Family, internal: str, port: int
    ) -> Lease | None:
        """A mapping asked for and not answered: asked again as it was (PCP: by its nonce, so
        that the gateway renews the one it may have made rather than make another)."""
        key = (protocol, family, internal, port)
        return next(
            (
                lease
                for lease in self._asking
                if (lease.protocol, lease.family, lease.internal, lease.internal_port) == key
            ),
            None,
        )

    def _ask(self, intent: Lease) -> None:
        """Keep ``intent`` to be removed from before it is asked for, once."""
        if not any(self._same_asking(lease, intent) for lease in self._asking):
            self._asking.append(intent)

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

    """IPv4"""

    def _intent(self, protocol: Protocol, local: Local, port: int, held: Lease | None) -> Lease:
        """What asking ``protocol`` may make, known before it is asked: the lease it holds
        (renewed), or a new one, PCP's nonce chosen now (what removing it needs)."""
        if held is not None:
            return held

        assert local.ipv4 is not None
        if (pending := self._pending(protocol, Family.IPV4, local.ipv4, port)) is not None:
            return pending
        nonce = os.urandom(12).hex() if protocol == Protocol.PCP else None
        gateway = local.gateway if protocol != Protocol.UPNP else None  # Known once found
        return Lease(
            protocol,
            Family.IPV4,
            local.ipv4,
            port,
            None,
            port,
            self._lifetime,
            self._clock(),
            nonce,
            gateway,
        )

    async def _pcp(self, local: Local, port: int, intent: Lease) -> Lease:
        assert local.gateway is not None and local.ipv4 is not None
        return await pcp.map_tcp(
            local.gateway,
            local.ipv4,
            port,
            external_port=intent.external_port,
            lifetime=self._lifetime,
            nonce=intent.handle,
            port=self._ports.pcp,
        )

    async def _natpmp(self, local: Local, port: int, intent: Lease) -> Lease:
        assert local.gateway is not None and local.ipv4 is not None
        return await natpmp.map_tcp(
            local.gateway,
            local.ipv4,
            port,
            external_port=intent.external_port,
            lifetime=self._lifetime,
            port=self._ports.natpmp,
        )

    async def _sweep(
        self, session: aiohttp.ClientSession, gateway: Gateway, internal: str, port: int
    ) -> None:
        """Remove this Host's mappings the gateway lists beside the one held: those an earlier
        run left, or one a request whose answer was lost made (IGDv2 may put it at another port
        than the one asked for). Only those the gateway lists as this Host's (``upnp.owned``):
        an outside port asked for is no proof, another device may hold it."""
        held = {
            lease.external_port
            for lease in self._held.values()
            if lease.protocol == Protocol.UPNP and lease.family == Family.IPV4
        }
        for found in await upnp.mappings(session, gateway):
            if upnp.owned(found, internal, port) and found.external_port not in held:
                await upnp.unmap_tcp(session, gateway, found.external_port)

    async def _sweep_strays(self, lease: Lease) -> None:
        """Once a UPnP mapping is held again, remove what an unanswered request may have made
        beside it; kept to be swept later when the gateway cannot be read."""
        with contextlib.suppress(upnp.Refused, aiohttp.ClientError, TimeoutError):
            async with aiohttp.ClientSession() as session:
                gateway = await self._gateway_at(session, lease.gateway)
                if gateway is not None:
                    await self._sweep(session, gateway, lease.internal, lease.internal_port)
                    self._strays = False

    async def _upnp(self, local: Local, port: int, intent: Lease) -> Lease:
        assert local.ipv4 is not None
        async with aiohttp.ClientSession() as session:
            gateway = await self._found_gateway(session)
            if gateway is None:
                raise NotSent("No UPnP gateway answered")

            # Where it is asked is where it is removed.
            self._asking = [
                replace(lease, gateway=gateway.location)
                if self._same_asking(lease, intent)
                else lease
                for lease in self._asking
            ]
            if not self._swept:  # Once: what an earlier run of this Host left
                with contextlib.suppress(upnp.Refused, aiohttp.ClientError, TimeoutError):
                    await self._sweep(session, gateway, local.ipv4, port)
                    self._swept = True

            external = intent.external_port
            try:
                return await upnp.map_tcp(
                    session,
                    gateway,
                    local.ipv4,
                    port,
                    external_port=external,
                    lifetime=self._lifetime,
                )
            except upnp.Refused as error:
                if ONLY_PERMANENT not in str(error):
                    raise
                return await upnp.map_tcp(
                    session, gateway, local.ipv4, port, external_port=external, lifetime=0
                )
            except (aiohttp.ClientError, TimeoutError):
                self._gateway = None  # Searched for again next time
                self._strays = True  # It may have made one: swept once one is held
                raise

    async def _ipv4(
        self, local: Local, port: int, held: Lease | None
    ) -> tuple[Lease | None, list[str]]:
        """A mapping, by the protocol that held the last one first (renewing it): the lease, or
        None and what each protocol that answered refused. A new one asked for is kept to be
        removed (``_asking``) until an answer says whether it was made: granted, refused, or
        acted on by no one (``NOT_MADE``); sent and unanswered, or canceled, it stays kept,
        and is asked for again as it was."""
        order = [Protocol.PCP, Protocol.NAT_PMP, Protocol.UPNP]
        if held is not None:
            order.remove(held.protocol)
            order.insert(0, held.protocol)

        asks = {Protocol.PCP: self._pcp, Protocol.NAT_PMP: self._natpmp, Protocol.UPNP: self._upnp}
        refusals: list[str] = []
        for protocol in order:
            same = held if held is not None and held.protocol == protocol else None
            intent = self._intent(protocol, local, port, same)
            if same is None:
                self._ask(intent)
            try:
                lease = await asks[protocol](local, port, intent)
            except NOT_MADE:
                self._settled(intent)
                continue
            except UNKNOWN:
                continue  # Sent, no answer: it may be made, kept to be removed
            except REFUSED as error:
                self._settled(intent)
                refusals.append(f"{protocol.value}: {error}")
                continue

            self._settled(intent)
            return lease, refusals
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
            same = held if held is not None and held.protocol == Protocol.PCP else None
            pending = self._pending(Protocol.PCP, Family.IPV6, local.ipv6, port)
            intent = (
                same
                or pending
                or Lease(
                    Protocol.PCP,
                    Family.IPV6,
                    local.ipv6,
                    port,
                    None,
                    port,
                    self._lifetime,
                    self._clock(),
                    os.urandom(12).hex(),
                    local.router6,
                )
            )
            nonce = intent.handle
            if same is None:
                self._ask(intent)
            try:
                lease = await pcp.map_tcp(
                    local.router6,
                    local.ipv6,
                    port,
                    external_port=port,
                    lifetime=self._lifetime,
                    nonce=nonce,
                    port=self._ports.pcp,
                )
                self._settled(intent)
                return lease, refusals
            except NOT_MADE:
                self._settled(intent)
            except Unanswered:
                pass  # It may be made: kept to be removed, asked for again as it was
            except pcp.Refused as error:
                self._settled(intent)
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

    async def _remove_upnp(self, lease: Lease, *, granted: bool) -> None:
        """Remove a UPnP mapping only where the gateway lists it as this Host's: one granted,
        at its outside port (gone already, or another's now: left as it is); one asked for and
        unanswered, wherever the gateway put it (``_sweep``). Raises when that cannot be read."""
        async with aiohttp.ClientSession() as session:
            if lease.gateway is not None:
                gateway = await self._gateway_at(session, lease.gateway)
            else:
                gateway = await self._found_gateway(session)
            if gateway is None:
                raise NotSent("No UPnP gateway to ask")

            if lease.family == Family.IPV6:
                if lease.handle is not None:
                    await upnp.close_pinhole(session, gateway, lease.handle)
                return
            if not granted:
                await self._sweep(session, gateway, lease.internal, lease.internal_port)
                return

            found = await upnp.mapping_at(session, gateway, lease.external_port)
            if found is not None and upnp.owned(found, lease.internal, lease.internal_port):
                await upnp.unmap_tcp(session, gateway, lease.external_port)

    async def _remove_one(self, lease: Lease, *, granted: bool) -> None:
        """Ask whoever granted ``lease`` (or was asked for it) to remove it: PCP by its nonce,
        NAT-PMP by this machine's port (each the gateway's own record of this Host's), UPnP
        only where it lists it as this Host's. Raises when that is not known."""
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
        elif lease.protocol == Protocol.NAT_PMP and lease.gateway is not None:
            await natpmp.map_tcp(
                lease.gateway,
                lease.internal,
                lease.internal_port,
                external_port=0,
                lifetime=0,
                port=self._ports.natpmp,
                tries=DELETE_TRIES,
            )
        elif lease.protocol == Protocol.UPNP:
            await self._remove_upnp(lease, granted=granted)

    async def _remove(self, lease: Lease, *, granted: bool) -> bool:
        """Remove ``lease``, given a few seconds: True once removed, or shown none of this
        Host's to remove (nothing listens, the gateway refused it as unknown); False when that
        is not known, to be removed again (a mapping not removed ends with its lifetime)."""
        try:
            await asyncio.wait_for(self._remove_one(lease, granted=granted), RELEASE_WAIT)
        except (Unreachable, pcp.Refused, natpmp.Refused):
            return True
        except Exception:
            return False
        return True

    async def _release(self, family: Family) -> None:
        """Remove the lease held for ``family``: no longer held, and kept to be removed again
        when its removal is not confirmed."""
        lease = self._held.pop(family, None)
        if lease is not None and not await self._remove(lease, granted=True):
            self._leftover.append(lease)

    async def _remove_kept(self) -> None:
        """Remove, at once, what was asked for and not answered and what was not confirmed
        removed: what still is not, kept for the next time."""
        leftover, asking = self._leftover, self._asking
        removed = await asyncio.gather(
            *(self._remove(lease, granted=True) for lease in leftover),
            *(self._remove(lease, granted=False) for lease in asking),
        )
        self._leftover = [lease for lease, done in zip(leftover, removed, strict=False) if not done]
        self._asking = [
            lease for lease, done in zip(asking, removed[len(leftover) :], strict=False) if not done
        ]

    """Readings"""

    async def _read_ipv4(
        self, local: Local, port: int, facts: list[Fact]
    ) -> tuple[str | None, Reason | None, list[str]]:
        """IPv4's part of a reading: the mapping asked for again (the one held renewed), and its
        route when its outside address is public; else why there is none."""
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
        if lease.protocol == Protocol.UPNP and self._strays:
            await self._sweep_strays(lease)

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
        if held is not None and held.internal != local.ipv6:
            await self._release(Family.IPV6)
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
        """Remove every mapping held, every one asked for that may have been made, and every
        one not confirmed removed before; those whose removal still is not confirmed are kept,
        removed again at the next close."""
        for family in list(self._held):
            await self._release(family)
        await self._remove_kept()
