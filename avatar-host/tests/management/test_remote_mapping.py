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
"""Letting connections in from outside: PCP, NAT-PMP and UPnP-IGD as gateways on loopback answer
them, and the mapper's lifecycle over them (the protocol order, renewal with the same mapping,
removal, a changed address, outside addresses that reach nothing). No real network: the gateways
are the tests' own."""

from __future__ import annotations

import asyncio
import contextlib

import aiohttp
import pytest
from gateway_doubles import IGD2, Igd, PortGateway, closed_port, igd, port_gateway

from alphaavatar.host.service.management.access.remote.enums import (
    AddressKind,
    FactName,
    FactState,
    Family,
    Protocol,
    Reason,
)
from alphaavatar.host.service.management.access.remote.mapping import Mapper, datagram, pcp, upnp
from alphaavatar.host.service.management.access.remote.network import classify
from alphaavatar.host.service.management.access.remote.schemas import Local, Ports

HERE = Local(ipv4="127.0.0.1", gateway="127.0.0.1", ipv6=None, router6=None)


def mapper(ports: Ports, *, local: Local = HERE, lifetime: int = 7200) -> Mapper:
    async def read() -> Local:
        return reads[-1]

    reads = [local]
    made = Mapper(ports=ports, local=read, lifetime=lifetime)
    made.reads = reads  # The tests move this machine by appending to it
    return made


def facts(outcome) -> dict:
    return {fact.name: fact for fact in outcome.facts}


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(datagram, "FIRST_WAIT", 0.01)


def test_an_outside_address_is_told_by_what_it_reaches():
    assert classify("203.0.113.7") == AddressKind.PRIVATE  # Documentation space: not global
    assert classify("8.8.8.8") == AddressKind.PUBLIC
    assert classify("100.64.1.2") == AddressKind.CGNAT
    assert classify("192.168.1.1") == AddressKind.PRIVATE
    assert classify("10.0.0.1") == AddressKind.PRIVATE


async def test_pcp_maps_and_renews_and_removes_by_the_same_mapping_nonce(owned_addresses):
    gateway = PortGateway(owned_addresses, external="8.8.4.4")
    running = await port_gateway(owned_addresses, gateway)
    try:
        lease = await pcp.map_tcp(
            "127.0.0.1", "127.0.0.1", 8092, external_port=8092, lifetime=7200, port=running.port
        )
        assert (lease.protocol, lease.family, lease.external, lease.external_port) == (
            Protocol.PCP,
            Family.IPV4,
            "8.8.4.4",
            8092,
        )
        assert lease.handle == gateway.asked[0].nonce.hex()
        assert lease.gateway == "127.0.0.1"

        # Renewed with its nonce; another nonce for the same port is refused, as RFC 6887 says.
        renewed = await pcp.map_tcp(
            "127.0.0.1",
            "127.0.0.1",
            8092,
            external_port=8092,
            lifetime=7200,
            nonce=lease.handle,
            port=running.port,
        )
        assert renewed.handle == lease.handle
        with pytest.raises(pcp.Refused, match="not authorized"):
            await pcp.map_tcp(
                "127.0.0.1", "127.0.0.1", 8092, external_port=8092, lifetime=7200, port=running.port
            )

        removed = await pcp.map_tcp(
            "127.0.0.1",
            "127.0.0.1",
            8092,
            external_port=0,
            lifetime=0,
            nonce=lease.handle,
            port=running.port,
        )
        assert removed.external is None and gateway.asked[-1].lifetime == 0
        assert 8092 not in gateway.nonces
    finally:
        await running.close()


async def test_a_nat_pmp_only_gateway_is_no_pcp_server_and_the_mapper_asks_nat_pmp(owned_addresses):
    gateway = PortGateway(owned_addresses, pcp=False, external="8.8.4.4", lifetime=3600)
    running = await port_gateway(owned_addresses, gateway)
    try:
        with pytest.raises(pcp.Unsupported):
            await pcp.map_tcp(
                "127.0.0.1", "127.0.0.1", 8092, external_port=8092, lifetime=7200, port=running.port
            )

        made = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=running.ssdp, ssdp_wait=0.05)
        )
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == ("https://8.8.4.4:8092",)
        assert outcome.reason is None
        (lease,) = outcome.leases
        assert (lease.protocol, lease.lifetime) == (Protocol.NAT_PMP, 3600)  # The gateway's own
        assert facts(outcome)[FactName.MAPPING].value == "nat-pmp"
        assert facts(outcome)[FactName.EXTERNAL_IPV4].detail == AddressKind.PUBLIC

        await made.close()
        assert gateway.asked[-1].lifetime == 0 and made.held == ()
    finally:
        await running.close()


async def test_the_protocol_that_held_the_mapping_is_asked_first_and_keeps_it(owned_addresses):
    gateway = PortGateway(owned_addresses, external="8.8.4.4")
    running = await port_gateway(owned_addresses, gateway)
    try:
        made = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=running.ssdp, ssdp_wait=0.05)
        )
        first = await made.establish(8092, ipv4=True, ipv6=False)
        second = await made.establish(8092, ipv4=True, ipv6=False)
        assert [asked.protocol for asked in gateway.asked] == ["pcp", "pcp"]
        assert gateway.asked[0].nonce == gateway.asked[1].nonce  # Renewed, not a new mapping
        assert first.leases[0].handle == second.leases[0].handle
        await made.close()
    finally:
        await running.close()


@pytest.mark.parametrize(
    ("outside", "reason", "kind"),
    [
        ("100.64.0.9", Reason.CGNAT, AddressKind.CGNAT),
        ("192.168.0.2", Reason.DOUBLE_NAT, AddressKind.PRIVATE),
    ],
)
async def test_an_outside_address_that_reaches_nothing_publishes_nothing_and_its_mapping_goes(
    owned_addresses, outside, reason, kind
):
    gateway = PortGateway(owned_addresses, external=outside)
    running = await port_gateway(owned_addresses, gateway)
    try:
        made = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=running.ssdp, ssdp_wait=0.05)
        )
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == () and outcome.reason == reason
        assert facts(outcome)[FactName.EXTERNAL_IPV4].detail == kind
        assert made.held == () and gateway.asked[-1].lifetime == 0  # Removed again
    finally:
        await running.close()


async def test_no_gateway_answering_is_unsupported_and_one_refusing_is_refused(
    owned_addresses, quick
):
    closed = await closed_port(owned_addresses)
    nothing = mapper(Ports(pcp=closed, natpmp=closed, ssdp=("127.0.0.1", closed), ssdp_wait=0.05))
    outcome = await nothing.establish(8092, ipv4=True, ipv6=False)
    assert outcome.reason == Reason.GATEWAY_UNSUPPORTED and outcome.routes == ()
    assert facts(outcome)[FactName.MAPPING].state == FactState.NONE

    gateway = PortGateway(owned_addresses, refuse=2)
    running = await port_gateway(owned_addresses, gateway)
    try:
        refusing = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=("127.0.0.1", closed), ssdp_wait=0.05)
        )
        outcome = await refusing.establish(8092, ipv4=True, ipv6=False)
        assert outcome.reason == Reason.MAPPING_REFUSED
        mapping = facts(outcome)[FactName.MAPPING]
        assert mapping.state == FactState.FAILED and "not authorized" in mapping.detail
    finally:
        await running.close()


async def test_a_changed_address_removes_the_mapping_that_leads_nowhere_then_maps_again(
    owned_addresses,
):
    gateway = PortGateway(owned_addresses, external="8.8.4.4")
    running = await port_gateway(owned_addresses, gateway)
    try:
        made = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=running.ssdp, ssdp_wait=0.05)
        )
        await made.establish(8092, ipv4=True, ipv6=False)
        made.reads.append(Local("127.0.0.2", "127.0.0.1", None, None))  # A new DHCP lease
        outcome = await made.establish(8092, ipv4=True, ipv6=False)

        removal, again = gateway.asked[1], gateway.asked[2]
        assert (removal.internal, removal.lifetime) == ("127.0.0.1", 0)
        assert again.internal == "127.0.0.2" and again.nonce != removal.nonce
        assert outcome.leases[0].internal == "127.0.0.2"

        # Off the network: nothing to map, and what was held removed.
        made.reads.append(Local(None, None, None, None))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.reason == Reason.NO_NETWORK and made.held == ()
        assert gateway.asked[-1].lifetime == 0
    finally:
        await running.close()


async def test_upnp_maps_through_the_gateway_ssdp_finds_and_removes_it_after(
    owned_addresses, quick
):
    closed = await closed_port(owned_addresses)
    gateway = Igd(owned_addresses, external="8.8.4.4")
    running = await igd(owned_addresses, gateway)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == ("https://8.8.4.4:8092",)
        actions = [action for action, _ in gateway.calls]
        # The mapping asked for, then a pass through the list for what an earlier run left
        # (the one held, then the end, its entry before read again: none beside it), then the
        # outside address.
        assert actions == [
            "AddPortMapping",
            *["GetGenericPortMappingEntry"] * 3,
            "GetExternalIPAddress",
        ]
        added = gateway.calls[0][1]
        assert (added["NewInternalClient"], added["NewInternalPort"], added["NewProtocol"]) == (
            "127.0.0.1",
            "8092",
            "TCP",
        )
        assert added["NewLeaseDuration"] == "7200"

        await made.close()
        # Removed once the gateway lists it as this Host's, never by the port asked alone.
        assert [action for action, _ in gateway.calls[-2:]] == [
            "GetSpecificPortMappingEntry",
            "DeletePortMapping",
        ]
        assert gateway.calls[-1][1] == {
            "NewRemoteHost": "",
            "NewExternalPort": "8092",
            "NewProtocol": "TCP",
        }
        assert gateway.table == {}
    finally:
        await running.close()


async def test_upnp_igd2_takes_the_port_the_gateway_reserves_and_v1_permanent_only_is_asked_again(
    owned_addresses, quick
):
    closed = await closed_port(owned_addresses)
    second = Igd(owned_addresses, service=IGD2, external="8.8.4.4", reserved=40123)
    running = await igd(owned_addresses, second)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == ("https://8.8.4.4:40123",)
        assert [action for action, _ in second.calls][0] == "AddAnyPortMapping"
        await made.close()
    finally:
        await running.close()

    permanent = Igd(owned_addresses, permanent_only=True, external="8.8.4.4")
    running = await igd(owned_addresses, permanent)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        durations = [
            args["NewLeaseDuration"]
            for action, args in permanent.calls
            if action == "AddPortMapping"
        ]
        assert durations == ["7200", "0"] and outcome.leases[0].lifetime == 0
        await made.close()
    finally:
        await running.close()


async def test_ipv6_is_published_as_it_is_and_its_router_asked_to_let_connections_in(
    owned_addresses, quick
):
    closed = await closed_port(owned_addresses)
    gateway = Igd(owned_addresses, firewall=True)
    running = await igd(owned_addresses, gateway)
    here = Local(ipv4=None, gateway="127.0.0.1", ipv6="2001:db8::5", router6=None)
    try:
        made = mapper(
            Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1), local=here
        )
        outcome = await made.establish(8092, ipv4=False, ipv6=True)
        assert outcome.routes == ("https://[2001:db8::5]:8092",)
        assert gateway.calls[0][0] == "AddPinhole"
        assert gateway.calls[0][1]["InternalClient"] == "2001:db8::5"
        assert facts(outcome)[FactName.IPV6_INBOUND].state == FactState.FOUND

        await made.establish(8092, ipv4=False, ipv6=True)
        assert gateway.calls[1] == ("UpdatePinhole", {"UniqueID": "17", "NewLeaseTime": "7200"})
        await made.close()
        assert gateway.calls[-1] == ("DeletePinhole", {"UniqueID": "17"})
    finally:
        await running.close()


async def test_an_ipv6_router_that_is_not_asked_successfully_still_leaves_the_route_a_candidate(
    owned_addresses, quick
):
    closed = await closed_port(owned_addresses)
    here = Local(ipv4=None, gateway=None, ipv6="2001:db8::5", router6="127.0.0.1")
    made = mapper(
        Ports(pcp=closed, natpmp=closed, ssdp=("127.0.0.1", closed), ssdp_wait=0.05), local=here
    )
    outcome = await made.establish(8092, ipv4=False, ipv6=True)
    assert outcome.routes == ("https://[2001:db8::5]:8092",) and outcome.reason is None
    assert facts(outcome)[FactName.IPV6_INBOUND].state == FactState.NONE


def test_a_description_names_control_only_on_the_gateway_itself():
    location = "http://192.168.1.1:5000/description.xml"

    def description(control: str) -> bytes:
        return (
            "<root><device><serviceList><service>"
            "<serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>"
            f"<controlURL>{control}</controlURL></service></serviceList></device></root>"
        ).encode()

    found = upnp.parse_description(location, description("/ctl"))
    assert found is not None and found.control == "http://192.168.1.1:5000/ctl"
    assert upnp.parse_description(location, description("http://198.51.100.1/ctl")) is None
    assert upnp.parse_description(location, description("https://192.168.1.1/ctl")) is None
    assert upnp.parse_description(location, b"<not xml") is None


async def test_an_answer_too_large_and_an_argument_with_markup_are_kept_in_their_place(
    owned_addresses,
):
    from aiohttp import web

    received: list[bytes] = []

    async def large(request: web.Request) -> web.Response:
        received.append(await request.read())
        return web.Response(body=b"x" * (upnp.LIMIT + 10))

    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", large)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 0).start()
    port = runner.addresses[0][1]
    owned_addresses.add(("127.0.0.1", port))
    try:
        async with aiohttp.ClientSession() as session:
            with pytest.raises(upnp.Refused, match="too large"):
                await upnp.describe(session, f"http://127.0.0.1:{port}/d.xml")
            with pytest.raises(upnp.Refused):
                await upnp.call(
                    session, f"http://127.0.0.1:{port}/c", "urn:x", "Act", {"A": "<b>&"}
                )
        assert b"<A>&lt;b&gt;&amp;</A>" in received[-1]
    finally:
        await runner.cleanup()


"""Review of 074984cd"""


async def test_a_mapping_whose_outside_address_cannot_be_read_is_still_removed(
    owned_addresses, quick
):
    """R05: a mapping is held from when the gateway grants it: its outside address unreadable
    (NAT-PMP's never answered; UPnP's refused, on a router of permanent leases only), it is
    removed, never left on the gateway."""
    closed = await closed_port(owned_addresses)
    nat = PortGateway(owned_addresses, pcp=False, no_external=True)
    running = await port_gateway(owned_addresses, nat)
    try:
        made = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=("127.0.0.1", closed), ssdp_wait=0.05)
        )
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.reason == Reason.ADDRESS_UNKNOWN and outcome.routes == ()
        assert [(asked.protocol, asked.lifetime) for asked in nat.asked] == [
            ("nat-pmp", 7200),
            ("nat-pmp", 0),
        ]
        assert made.held == ()
    finally:
        await running.close()

    permanent = Igd(owned_addresses, permanent_only=True, no_external=True)
    running = await igd(owned_addresses, permanent)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.reason == Reason.ADDRESS_UNKNOWN
        actions = [action for action, _ in permanent.calls]
        assert actions[-1] == "DeletePortMapping" and made.held == ()
    finally:
        await running.close()


async def test_a_mapping_asked_for_and_canceled_before_its_answer_is_removed_on_close(
    owned_addresses,
):
    """R05: the gateway made the mapping, the reading was canceled before its answer came:
    closing removes it, by the nonce it was asked with."""
    gateway = PortGateway(owned_addresses, external="8.8.4.4", hold=asyncio.Event())
    running = await port_gateway(owned_addresses, gateway)
    try:
        made = mapper(
            Ports(pcp=running.port, natpmp=running.port, ssdp=running.ssdp, ssdp_wait=0.05)
        )
        reading = asyncio.create_task(made.establish(8092, ipv4=True, ipv6=False))
        while not gateway.asked:
            await asyncio.sleep(0.01)
        reading.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reading
        assert 8092 in gateway.nonces  # Made on the gateway, its answer never read

        held, gateway.hold = gateway.hold, None
        held.set()  # The answer it held goes to a reading no longer there
        await asyncio.sleep(0.05)
        await made.close()
        removal = gateway.asked[-1]
        assert (removal.lifetime, removal.nonce) == (0, gateway.asked[0].nonce)
        assert 8092 not in gateway.nonces and made.held == ()
    finally:
        await running.close()


async def test_a_description_sent_in_parts_is_read_whole(owned_addresses, quick):
    """R06: an answer arriving in parts (a moment apart) is read to its end, within the limit
    and the time."""
    closed = await closed_port(owned_addresses)
    gateway = Igd(owned_addresses, external="8.8.4.4", parts=True)
    running = await igd(owned_addresses, gateway)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == ("https://8.8.4.4:8092",)
        await made.close()
    finally:
        await running.close()


async def test_a_pcp_answer_for_another_protocol_is_no_answer_to_a_tcp_map(owned_addresses, quick):
    """R07: an answer with the request's nonce and port but naming UDP answers no TCP MAP."""
    gateway = PortGateway(owned_addresses, external="8.8.4.4", protocol=17)
    running = await port_gateway(owned_addresses, gateway)
    try:
        with pytest.raises(datagram.NoAnswer):
            await pcp.map_tcp(
                "127.0.0.1", "127.0.0.1", 8092, external_port=8092, lifetime=7200, port=running.port
            )
    finally:
        await running.close()


"""Review of 7206f47c"""

OTHER = ("192.0.2.77", 8092, "other-device")  # Another device's mapping at the port asked for


async def test_an_unanswered_upnp_mapping_is_removed_where_the_gateway_put_it_never_by_the_port_asked(
    owned_addresses, quick
):
    """F1: 8092 is another device's; IGDv2 gives this Host 40000 and the answer is lost (or the
    reading canceled). Closing removes 40000, found as this Host's in the gateway's list, and
    leaves 8092; a close that cannot read the list keeps it, and the next one removes it."""
    closed = await closed_port(owned_addresses)
    for cancel in (False, True):
        gateway = Igd(owned_addresses, service=IGD2, table={8092: OTHER}, drop=True)
        running = await igd(owned_addresses, gateway)
        try:
            made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
            reading = asyncio.create_task(made.establish(8092, ipv4=True, ipv6=False))
            if cancel:
                while not any(action == "AddAnyPortMapping" for action, _ in gateway.calls):
                    await asyncio.sleep(0.01)
                reading.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await reading
            assert gateway.table == {8092: OTHER, 40000: ("127.0.0.1", 8092, "AlphaAvatar")}
            assert made.held != ()  # Kept: it may be made

            gateway.unlisted = 1
            await made.close()
            assert 40000 in gateway.table and made.held != ()  # Not known: kept, nothing guessed
            await made.close()
            assert gateway.table == {8092: OTHER} and made.held == ()
            deleted = [
                args["NewExternalPort"]
                for action, args in gateway.calls
                if action == "DeletePortMapping"
            ]
            assert deleted == ["40000"]
        finally:
            await running.close()


async def test_a_pcp_mapping_made_with_its_answers_lost_is_removed_by_its_nonce(
    owned_addresses, quick
):
    """F2: the gateway makes the mapping and never answers (IPv4 and IPv6): sent and
    unanswered is not "not made". It is kept, asked for again by the same nonce, and closing
    asks for its removal by that nonce; a removal still unanswered stays kept."""
    for here, ipv4 in (
        (Local("127.0.0.1", "127.0.0.1", None, None), True),
        (Local(None, None, "::ffff:127.0.0.1", "127.0.0.1"), False),
    ):
        silent = asyncio.Event()
        gateway = PortGateway(owned_addresses, natpmp=False, hold=silent)
        running = await port_gateway(owned_addresses, gateway)
        try:
            nowhere = ("127.0.0.1", await closed_port(owned_addresses))
            made = mapper(
                Ports(pcp=running.port, natpmp=running.port, ssdp=nowhere, ssdp_wait=0.01),
                local=here,
            )
            await made.establish(8092, ipv4=ipv4, ipv6=not ipv4)
            await made.establish(8092, ipv4=ipv4, ipv6=not ipv4)
            nonces = {asked.nonce for asked in gateway.asked if asked.protocol == "pcp"}
            assert len(nonces) == 1 and 8092 in gateway.nonces  # One mapping, asked for again

            def pcp_held(made: Mapper = made) -> list:
                return [lease for lease in made.held if lease.protocol == Protocol.PCP]

            assert len(pcp_held()) == 1  # Kept (NAT-PMP's request, unanswered too, kept beside)

            await made.close()  # Its removal is applied, and unanswered too
            removal = gateway.asked[-1]
            assert (removal.lifetime, removal.nonce) == (0, next(iter(nonces)))
            assert 8092 not in gateway.nonces and len(pcp_held()) == 1

            gateway.hold = None
            silent.set()
            await asyncio.sleep(0.05)
            await made.close()
            assert pcp_held() == []
        finally:
            silent.set()
            await running.close()


"""Review of bc9582e8"""


@pytest.mark.parametrize("before", [127, 128, 129])
async def test_a_list_read_to_its_bound_proves_nothing_and_the_next_pass_goes_on_from_there(
    owned_addresses, quick, monkeypatch, before
):
    """G1: this Host's unanswered mapping sits just before, at or just after the bound of one
    step of a pass (128 entries here): a step that did not read the list's end keeps what is
    owed, and the next goes on from where it stopped until the end proves nothing is left.
    The other devices' mappings stay."""
    from alphaavatar.host.service.management.access.remote.mapping import mapper as mapping

    monkeypatch.setattr(mapping, "PASS_ENTRIES", 128)
    closed = await closed_port(owned_addresses)
    others = {1000 + n: ("192.0.2.77", 1000 + n, "other-device") for n in range(before)}
    gateway = Igd(owned_addresses, service=IGD2, table=dict(others), drop=True)
    running = await igd(owned_addresses, gateway)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        await made.establish(8092, ipv4=True, ipv6=False)
        assert gateway.table[8092][0] == "127.0.0.1"  # Made, its answer lost: at index `before`

        await made.close()  # One step: 128 entries, never the list's end
        assert made.held != ()
        await made.close()  # The next step goes on, reads the end
        assert made.held == ()
        assert gateway.table == others
    finally:
        await running.close()


async def test_a_canceled_upnp_request_stays_owed_across_a_failed_close_and_another_mapping(
    owned_addresses, quick
):
    """G2: AddAnyPortMapping makes 40000 (8092 is another's) and the reading is canceled; the
    first close cannot read the list (kept); enabled again, the gateway gives 40001; the old
    one is removed by a pass, the new one at the end, the other device's left."""
    closed = await closed_port(owned_addresses)
    held = asyncio.Event()
    gateway = Igd(owned_addresses, service=IGD2, external="8.8.4.4", table={8092: OTHER}, hold=held)
    running = await igd(owned_addresses, gateway)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        reading = asyncio.create_task(made.establish(8092, ipv4=True, ipv6=False))
        while 40000 not in gateway.table:
            await asyncio.sleep(0.01)
        reading.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reading
        gateway.hold = None
        held.set()

        gateway.unlisted = 1
        await made.close()
        assert 40000 in gateway.table and made.held != ()

        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.leases[0].external_port == 40001
        assert 40000 not in gateway.table and 40001 in gateway.table
        await made.close()
        assert gateway.table == {8092: OTHER} and made.held == ()
    finally:
        held.set()
        await running.close()


@pytest.mark.parametrize("code", [2, 7], ids=["not-authorized", "network-failure"])
async def test_a_refusal_proves_nothing_of_a_mapping_and_what_is_owed_stays(
    owned_addresses, quick, code
):
    """G3, H1: a PCP refusal answers its request only. "Not authorized" may be the server's
    policy (RFC 6887 §7.4), "network failure" its own failure: (A) a mapping granted, its
    removal refused, stays owed and is removed by its nonce once the gateway allows it; (B) a
    request unanswered, then the same nonce refused: still owed, removed once allowed."""
    gateway = PortGateway(owned_addresses, natpmp=False, external="8.8.4.4")
    running = await port_gateway(owned_addresses, gateway)
    nowhere = ("127.0.0.1", await closed_port(owned_addresses))
    try:
        made = mapper(Ports(pcp=running.port, natpmp=running.port, ssdp=nowhere, ssdp_wait=0.01))
        await made.establish(8092, ipv4=True, ipv6=False)
        assert 8092 in gateway.nonces
        gateway.refuse = code  # Every request refused, removal included
        await made.close()
        assert 8092 in gateway.nonces and len(made.held) == 1
        gateway.refuse = 0
        await made.close()
        assert 8092 not in gateway.nonces and made.held == ()

        silent = asyncio.Event()
        gateway.hold = silent
        await made.establish(8092, ipv4=True, ipv6=False)  # Made, unanswered
        nonce = gateway.nonces[8092]
        gateway.hold, gateway.refuse = None, code
        silent.set()
        await made.establish(8092, ipv4=True, ipv6=False)  # The same nonce, refused
        pcp_owed = [lease for lease in made.held if lease.protocol == Protocol.PCP]
        assert [lease.handle for lease in pcp_owed] == [nonce.hex()]
        gateway.refuse = 0
        await made.close()
        assert 8092 not in gateway.nonces
        assert [lease for lease in made.held if lease.protocol == Protocol.PCP] == []
    finally:
        await running.close()


async def test_another_gateway_s_answer_never_settles_what_the_first_is_owed(
    owned_addresses, quick
):
    """G4: gateway A makes the mapping, its answer lost; this machine's address stays, its
    gateway becomes B, which answers. B's answer settles B's only: A's is still owed, removed
    at A by its own nonce once A answers again."""
    first_silent = asyncio.Event()
    a = PortGateway(owned_addresses, natpmp=False, external="8.8.4.4", hold=first_silent)
    first = await port_gateway(owned_addresses, a)
    b = PortGateway(owned_addresses, natpmp=False, external="9.9.9.9")
    second = await port_gateway(owned_addresses, b, host="::1", port=first.port)
    nowhere = ("127.0.0.1", await closed_port(owned_addresses))
    try:
        made = mapper(Ports(pcp=first.port, natpmp=first.port, ssdp=nowhere, ssdp_wait=0.01))
        await made.establish(8092, ipv4=True, ipv6=False)
        assert 8092 in a.nonces

        made.reads.append(Local("127.0.0.1", "::1", None, None))  # Another gateway, same address
        await made.establish(8092, ipv4=True, ipv6=False)
        assert 8092 in b.nonces and a.nonces[8092] != b.nonces[8092]
        owed = {lease.gateway for lease in made.held if lease.protocol == Protocol.PCP}
        assert owed == {"127.0.0.1", "::1"}

        a.hold = None
        first_silent.set()
        await asyncio.sleep(0.05)
        await made.close()
        assert a.nonces == {} and b.nonces == {}
        assert a.asked[-1].lifetime == 0 and b.asked[-1].lifetime == 0
        assert [lease for lease in made.held if lease.protocol == Protocol.PCP] == []
    finally:
        first_silent.set()
        await second.close()
        await first.close()


"""Review of 544df8a2"""


@pytest.mark.parametrize("change", ["own-removal", "another-between-steps", "another-in-a-step"])
async def test_a_pass_whose_list_moved_behind_it_starts_again_and_never_takes_the_end_for_proof(
    owned_addresses, quick, monkeypatch, change
):
    """H2: a pass stands at index 4 (the entry before it 8092, held) with an earlier run's 40000
    just after it, when an entry behind it goes and 40000 moves up where the pass already was:
    this Host's own removal of 8092 at close, another device's mapping removed between two
    steps, or during one. The list's end read from there proves nothing: the pass starts again,
    and what is owed stays until 40000 is removed. The other devices' mappings stay."""
    from alphaavatar.host.service.management.access.remote.mapping import mapper as mapping

    monkeypatch.setattr(mapping, "PASS_ENTRIES", 64 if change == "another-in-a-step" else 4)
    closed = await closed_port(owned_addresses)
    others = {port: ("192.0.2.77", port, "other-device") for port in (1000, 1001, 1002)}
    left = ("127.0.0.1", 8092, "AlphaAvatar")  # What an earlier run of this Host left
    table = {**others, 40000: left}
    gateway = Igd(owned_addresses, service=IGD2, external="8.8.4.4", table=table)
    if change == "another-in-a-step":

        def another(index: int) -> None:
            if index == 4:
                gateway.table.pop(1000, None)

        gateway.listing = another
    running = await igd(owned_addresses, gateway)
    try:
        made = mapper(Ports(pcp=closed, natpmp=closed, ssdp=running.ssdp, ssdp_wait=0.1))
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == ("https://8.8.4.4:8092",)
        if change == "another-between-steps":
            del gateway.table[1000]

        owed = len(made.held) - 1  # Beside the mapping held
        for _ in range(3):
            assert owed or 40000 not in gateway.table  # Never cleared while it is there
            if change == "own-removal":
                await made.close()
                owed = len(made.held)
            else:
                await made.establish(8092, ipv4=True, ipv6=False)
                owed = len(made.held) - 1
        assert 40000 not in gateway.table and owed == 0

        await made.close()
        kept = others if change == "own-removal" else {p: m for p, m in others.items() if p != 1000}
        assert gateway.table == kept and made.held == ()
    finally:
        await running.close()


async def test_a_gateway_returned_to_is_asked_by_the_nonce_it_still_holds(owned_addresses, quick):
    """H3: gateway A grants nonce N; this machine moves to gateway B while A hears nothing (its
    removal unanswered: owed still, A still maps it), and B maps by a nonce of its own. Back at
    A, A is asked by N, the one it holds: renewed, the route published again, nothing more owed
    there; B's is removed on the way, and N at the close."""
    a = PortGateway(owned_addresses, natpmp=False, external="8.8.4.4")
    first = await port_gateway(owned_addresses, a)
    b = PortGateway(owned_addresses, natpmp=False, external="9.9.9.9")
    second = await port_gateway(owned_addresses, b, host="::1", port=first.port)
    nowhere = ("127.0.0.1", await closed_port(owned_addresses))
    try:
        made = mapper(Ports(pcp=first.port, natpmp=first.port, ssdp=nowhere, ssdp_wait=0.01))
        await made.establish(8092, ipv4=True, ipv6=False)
        nonce = a.nonces[8092]

        a.deaf = True
        made.reads.append(Local("127.0.0.1", "::1", None, None))
        for _ in range(3):
            outcome = await made.establish(8092, ipv4=True, ipv6=False)
            assert outcome.routes == ("https://9.9.9.9:8092",)
        assert a.nonces == {8092: nonce} and b.nonces[8092] != nonce
        assert [lease.handle for lease in made.held if lease.gateway == "127.0.0.1"] == [
            nonce.hex()
        ]

        a.deaf = False
        made.reads.append(HERE)
        outcome = await made.establish(8092, ipv4=True, ipv6=False)
        assert outcome.routes == ("https://8.8.4.4:8092",)
        assert {asked.nonce for asked in a.asked} == {nonce}  # Never another nonce
        assert b.nonces == {} and [lease.handle for lease in made.held] == [nonce.hex()]

        await made.close()
        assert a.nonces == {} and made.held == ()
    finally:
        await second.close()
        await first.close()
