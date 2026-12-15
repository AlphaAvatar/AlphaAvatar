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
import time
from typing import TYPE_CHECKING

import aiohttp

from ...invitation import address_url
from ..enums import AddressKind, FactName, FactState, Family, Protocol, Reason
from ..network import classify, read_local
from ..schemas import Fact, Outcome, Ports
from . import natpmp, pcp, upnp
from .datagram import NoAnswer

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from ..schemas import Gateway, Lease, Local

LIFETIME = 7200  # Two hours, renewed halfway (RFC 6886's recommendation)
RELEASE_WAIT = 3.0
ONLY_PERMANENT = "725"  # UPnP: OnlyPermanentLeasesSupported
# What a protocol that does not answer raises: the next one is asked.
SILENT = (NoAnswer, pcp.Unsupported, aiohttp.ClientError, TimeoutError)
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

        # The UPnP gateway found last, asked again before searching anew; and the leases held,
        # one per family, each kept from when it is granted until it is removed.
        self._gateway: Gateway | None = None
        self._held: dict[Family, Lease] = {}

    @property
    def held(self) -> tuple[Lease, ...]:
        """The mappings granted and not removed: removed again by ``close``."""
        return tuple(self._held.values())

    @staticmethod
    def _found(name: FactName, at: float, value: str | None) -> Fact:
        return Fact(name, FactState.FOUND if value else FactState.NONE, at, value)

    """Gateways"""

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

    async def _pcp(self, local: Local, port: int, held: Lease | None) -> Lease:
        assert local.gateway is not None and local.ipv4 is not None
        return await pcp.map_tcp(
            local.gateway,
            local.ipv4,
            port,
            external_port=held.external_port if held is not None else port,
            lifetime=self._lifetime,
            nonce=held.handle if held is not None else None,
            port=self._ports.pcp,
        )

    async def _natpmp(self, local: Local, port: int, held: Lease | None) -> Lease:
        assert local.gateway is not None and local.ipv4 is not None
        return await natpmp.map_tcp(
            local.gateway,
            local.ipv4,
            port,
            external_port=held.external_port if held is not None else port,
            lifetime=self._lifetime,
            port=self._ports.natpmp,
        )

    async def _upnp(self, local: Local, port: int, held: Lease | None) -> Lease:
        assert local.ipv4 is not None
        external = held.external_port if held is not None else port
        async with aiohttp.ClientSession() as session:
            gateway = await self._found_gateway(session)
            if gateway is None:
                raise NoAnswer("No UPnP gateway answered")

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
                raise

    async def _ipv4(
        self, local: Local, port: int, held: Lease | None
    ) -> tuple[Lease | None, list[str]]:
        """A mapping, by the protocol that held the last one first (renewing it): the lease, or
        None and what each protocol that answered refused."""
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
            except SILENT:
                continue
            except REFUSED as error:
                refusals.append(f"{protocol.value}: {error}")
        return None, refusals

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
            try:
                lease = await pcp.map_tcp(
                    local.router6,
                    local.ipv6,
                    port,
                    external_port=port,
                    lifetime=self._lifetime,
                    nonce=same.handle if same is not None else None,
                    port=self._ports.pcp,
                )
                return lease, refusals
            except (NoAnswer, pcp.Unsupported):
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

    async def _gateway_at(
        self, session: aiohttp.ClientSession, location: str | None
    ) -> Gateway | None:
        """The UPnP gateway whose description is at ``location``: the one found last, or read
        again."""
        if self._gateway is not None and self._gateway.location == location:
            return self._gateway
        return await upnp.describe(session, location) if location is not None else None

    async def _release_one(self, lease: Lease) -> None:
        """Ask whoever granted ``lease`` to remove it."""
        if lease.protocol == Protocol.PCP and lease.gateway is not None:
            await pcp.map_tcp(
                lease.gateway,
                lease.internal,
                lease.internal_port,
                external_port=0,
                lifetime=0,
                nonce=lease.handle,
                port=self._ports.pcp,
            )
        elif lease.protocol == Protocol.NAT_PMP and lease.gateway is not None:
            await natpmp.map_tcp(
                lease.gateway,
                lease.internal,
                lease.internal_port,
                external_port=0,
                lifetime=0,
                port=self._ports.natpmp,
            )
        elif lease.protocol == Protocol.UPNP:
            async with aiohttp.ClientSession() as session:
                gateway = await self._gateway_at(session, lease.gateway)
                if gateway is None:
                    return

                if lease.family == Family.IPV6 and lease.handle is not None:
                    await upnp.close_pinhole(session, gateway, lease.handle)
                else:
                    await upnp.unmap_tcp(session, gateway, lease.external_port)

    async def _release(self, family: Family) -> None:
        """Remove the lease held for ``family``, given a few seconds: one the gateway does not
        remove ends with its lifetime. No longer held either way."""
        lease = self._held.pop(family, None)
        if lease is None:
            return

        with contextlib.suppress(Exception):
            await asyncio.wait_for(self._release_one(lease), RELEASE_WAIT)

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
        done = self._clock()
        if lease is None:
            await self._release(Family.IPV4)
            state = FactState.FAILED if refusals else FactState.NONE
            facts.append(Fact(FactName.MAPPING, state, done, None, "; ".join(refusals) or None))
            reason = Reason.MAPPING_REFUSED if refusals else Reason.GATEWAY_UNSUPPORTED
            return None, reason, refusals

        if held is not None and (held.protocol, held.gateway) != (lease.protocol, lease.gateway):
            await self._release(Family.IPV4)  # Granted anew by another: the old one removed
        self._held[Family.IPV4] = lease

        kind = classify(lease.external) if lease.external is not None else None
        facts.append(Fact(FactName.MAPPING, FactState.FOUND, done, lease.protocol.value))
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
        """Remove every mapping held, each given a few seconds."""
        for family in list(self._held):
            await self._release(family)
