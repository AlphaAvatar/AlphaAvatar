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
"""The management service's security, in one place: a policy that says what every action needs,
the API checking it for every route, and each component checking it at its entry points, so
that a caller reaching business logic without HTTP meets the same policy."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from alphaavatar.host.service.management.api import ManagementAPI
from alphaavatar.host.service.management.components.remote.schemas import Access
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import (
    ANONYMOUS,
    OWNER,
    POLICY,
    VISITOR,
    authenticate,
    permit,
)
from alphaavatar.host.service.management.security.enums import (
    Action,
    Channel,
    PrincipalKind,
    Requirement,
    Scope,
)
from alphaavatar.host.service.management.security.schemas import Principal
from alphaavatar.host.service.management.service import HostService
from alphaavatar.host.workspace.schemas import ApplicationPaths

MANAGING = Principal(PrincipalKind.DEVICE, "device-manage", (Scope.MANAGE,))
PAIRING = Principal(PrincipalKind.DEVICE, "device-pair", (Scope.PAIR,))
BOTH = Principal(PrincipalKind.DEVICE, "device-both", (Scope.MANAGE, Scope.PAIR))


def refused(call) -> str:
    with pytest.raises(ManagementError) as caught:
        call()
    return caught.value.code


async def refused_async(call) -> str:
    with pytest.raises(ManagementError) as caught:
        await call()
    return caught.value.code


@pytest.fixture
async def service(tmp_path: Path) -> HostService:
    host = HostService(
        ApplicationPaths.from_root(tmp_path / "home"),
        ManagementConfig(local_port=0, bind="127.0.0.1", port=0),
        environ={},
    )
    await host.prepare()
    await host.devices.load()
    return host


@pytest.mark.parametrize("action", list(Action))
def test_each_action_is_allowed_to_whom_the_policy_says(action):
    needs = POLICY[action]
    if needs == Requirement.PUBLIC:
        for anyone in (OWNER, ANONYMOUS, VISITOR, MANAGING, PAIRING):
            permit(anyone, action)
        return
    if needs == Requirement.VISITOR:
        # This computer's local entry alone: not the network, the Host's user or a device.
        permit(VISITOR, action)
        for other in (OWNER, ANONYMOUS, MANAGING, PAIRING, BOTH):
            assert refused(lambda other=other: permit(other, action)) == "forbidden"
        return
    if needs == Requirement.DEVICE:
        # A device's own: any paired device, whatever its scopes; the Host's user is no device.
        for device in (MANAGING, PAIRING, BOTH):
            permit(device, action)
        assert refused(lambda: permit(OWNER, action)) == "forbidden"
        assert refused(lambda: permit(ANONYMOUS, action)) == "unauthorized"
        return
    if needs == Requirement.PAIRED:
        # Anyone paired: the Host's user, and a device of any scopes; no one else.
        for paired in (OWNER, MANAGING, PAIRING, BOTH):
            permit(paired, action)
        assert refused(lambda: permit(ANONYMOUS, action)) == "unauthorized"
        assert refused(lambda: permit(VISITOR, action)) == "unauthorized"
        return

    permit(OWNER, action)  # The Host's own user: every other action.

    assert refused(lambda: permit(ANONYMOUS, action)) == "unauthorized"
    assert refused(lambda: permit(VISITOR, action)) == "unauthorized"
    for device in (MANAGING, PAIRING, BOTH):
        if needs != Requirement.OWNER and needs in device.scopes:
            permit(device, action)
        else:
            assert refused(lambda device=device: permit(device, action)) == "forbidden"


def test_a_token_names_its_device_on_the_network_and_the_local_socket_is_the_owner():
    device = SimpleNamespace(id="device-1", scopes=(Scope.PAIR,))
    lookup = SimpleNamespace(authorize=lambda token: device if token == "good" else None)

    assert authenticate(Channel.LOCAL, "", lookup) == OWNER
    assert authenticate(Channel.NETWORK, "Bearer good", lookup) == Principal(
        PrincipalKind.DEVICE, "device-1", (Scope.PAIR,)
    )
    for header in ("Bearer unknown", "Basic good", "Bearer ", ""):
        assert authenticate(Channel.NETWORK, header, lookup) == ANONYMOUS
        # Without a device's credential, the local entry's caller is a visitor: never the owner.
        assert authenticate(Channel.LOOPBACK, header, lookup) == VISITOR
    assert authenticate(Channel.LOOPBACK, "Bearer good", lookup).kind == PrincipalKind.DEVICE


async def test_every_route_is_checked_for_its_action_and_every_action_has_a_route(service):
    api = ManagementAPI(service)
    routes = api.routes()
    assert {endpoint.action for endpoint, _ in routes} == set(Action)
    app = api.application(Channel.NETWORK)
    assert len([route for route in app.router.routes() if route.method != "HEAD"]) == len(routes)
    # The local entry: the same routes, then the App's pages after them.
    here = list(api.application(Channel.LOOPBACK).router.routes())
    assert len([route for route in here if route.method != "HEAD"]) == len(routes) + 1


async def test_components_refuse_callers_the_policy_does_not_allow_without_http(service):
    assert await refused_async(lambda: service.avatar.start(PAIRING, "demo", [])) == "forbidden"
    assert await refused_async(lambda: service.avatar.stop(ANONYMOUS)) == "unauthorized"
    assert refused(lambda: service.operations.listed(ANONYMOUS)) == "unauthorized"
    assert refused(lambda: service.operations.cancel(PAIRING, "any")) == "forbidden"
    assert await refused_async(lambda: service.configuration.credentials(PAIRING)) == "forbidden"
    assert (
        await refused_async(lambda: service.configuration.check(PAIRING, None, [])) == "forbidden"
    )
    assert await refused_async(lambda: service.pairing.new_code(MANAGING)) == "forbidden"
    assert (
        await refused_async(
            lambda: service.pairing.approve(
                MANAGING,
                "any",
                comparison_code="000000",
                credential_sha256="0" * 64,
                scopes=["manage"],
            )
        )
        == "forbidden"
    )
    assert refused(lambda: service.devices.listed(MANAGING)) == "forbidden"
    assert await refused_async(lambda: service.devices.revoke(ANONYMOUS, "any")) == "unauthorized"
    assert await refused_async(lambda: service.status(ANONYMOUS)) == "unauthorized"
    assert refused(lambda: service.stop(BOTH)) == "forbidden"  # The Host's own user's alone.
    # Remote access: read by anyone paired; changed, or a change read back by its request (which
    # may seal it), by the Host's own user alone: a device, whatever it holds, reads it only.
    assert refused(lambda: service.remote.setting(ANONYMOUS)) == "unauthorized"
    assert refused(lambda: service.remote_routes.status(VISITOR)) == "unauthorized"
    for device in (MANAGING, PAIRING, BOTH):
        change = service.remote.change(
            device, access=Access(outside=True), base_revision=0, request_id="r" * 22
        )
        assert await refused_async(lambda change=change: change) == "forbidden"
        assert await refused_async(lambda d=device: service.remote.request(d, "r" * 22, 0)) == (
            "forbidden"
        )
    assert (await service.remote.request(OWNER, "r" * 22, 0))[0].access.outside is False

    # What the policy allows runs, whoever asks through whichever way.
    assert service.devices.listed(PAIRING) == []
    assert service.operations.listed(MANAGING) == []
    assert (await service.status(MANAGING))["host_id"] == service.host_id
    for device in (MANAGING, PAIRING):
        assert service.remote.setting(device).access.outside is False
        assert service.remote_routes.status(device).state == "off"
