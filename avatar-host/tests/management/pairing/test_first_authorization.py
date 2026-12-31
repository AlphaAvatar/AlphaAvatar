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
"""A first device's authorization without a code, through this computer's local entry: open
until a device is granted ``pair``, stored with the devices in one write, closed for good until
the Host's own user reopens a window for one request; a request already made still found,
repeated and confirmed after it closed; approvals that name the request (its comparison code,
credential hash and scopes) in full; and the store's new state migrated, never taken as open
when it cannot be read."""

from __future__ import annotations

import asyncio
import json
import secrets
import time
from pathlib import Path

import pytest

from alphaavatar.host.service.management.components.devices import Devices, digest
from alphaavatar.host.service.management.components.pairing import Pairing, pairing as module
from alphaavatar.host.service.management.components.pairing.enums import PairingRequestState
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER, VISITOR
from alphaavatar.host.service.management.security.enums import PrincipalKind, Scope
from alphaavatar.host.service.management.security.schemas import Principal
from alphaavatar.host.workspace.schemas import ApplicationPaths

CREDENTIAL = "synthetic-device-credential-0123456789abcdefghijk"
OTHER = "synthetic-device-credential-of-another-device-0000"
THIRD = "synthetic-device-credential-of-a-third-device-0000"
REQUEST = "Zm9yLXRoZS10ZXN0LTAwMQ"
SECOND = "Zm9yLXRoZS10ZXN0LTAwMg"
THIRD_ID = "Zm9yLXRoZS10ZXN0LTAwMw"
BOTH = ["manage", "pair"]


def operation() -> str:
    """A new operation ID, as the Host application makes one for each open or close."""
    return secrets.token_urlsafe(16)


def store_of(devices: Devices) -> dict:
    return json.loads(devices._path.read_text())


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


@pytest.fixture
async def devices(paths) -> Devices:
    kept = Devices(paths)
    await kept.load()
    return kept


@pytest.fixture
def pairing(devices: Devices) -> Pairing:
    return Pairing(devices)


def local(pairing, request_id=REQUEST, credential=CREDENTIAL, scopes=BOTH, name="This browser"):
    return pairing.submit_local(
        VISITOR, request_id, device_name=name, scopes=scopes, credential_sha256=digest(credential)
    )


def approve(pairing, request_id=REQUEST, principal=OWNER, **changed):
    """Approve a request as its approver saw it, with ``changed`` in place of what it saw."""
    shown = pairing._requests[request_id]
    named = {
        "comparison_code": shown.comparison_code,
        "credential_sha256": shown.credential_sha256,
        "scopes": [scope.value for scope in shown.scopes],
        **changed,
    }
    return pairing.approve(principal, request_id, **named)


def refusal(call) -> str:
    with pytest.raises(ManagementError) as caught:
        call()
    return caught.value.code


async def refusal_async(call) -> str:
    with pytest.raises(ManagementError) as caught:
        await call()
    return caught.value.code


def reloaded(paths) -> Devices:
    again = Devices(paths)
    again._load()
    return again


async def test_a_first_device_asks_here_and_its_approval_closes_the_first_authorization_with_it(
    pairing, devices, paths
):
    assert devices.first_open and pairing.local_state(VISITOR)["open"]
    request = local(pairing)
    assert request.state == PairingRequestState.PENDING
    assert len(request.comparison_code) == 6 and request.comparison_code.isdigit()
    state = pairing.local_state(VISITOR)
    assert (state["open"], state["waiting"]) == (False, True)  # One waits: none other now

    device = await approve(pairing)
    assert device.scopes == (Scope.MANAGE, Scope.PAIR) and not devices.first_open
    # The device and the closed state in one write, as a restarted Host reads them.
    kept = store_of(devices)
    assert kept["first_authorization"] == "closed" and kept["devices"][0]["id"] == device.id
    assert not reloaded(paths).first_open
    assert pairing.poll(REQUEST, CREDENTIAL).device_id == device.id
    assert refusal(lambda: local(pairing, SECOND, OTHER)) == "bootstrap_closed"
    assert pairing.local_state(VISITOR) == {
        "open": False,
        "waiting": False,
        "expires_at": None,
        "host_window": None,
    }


async def test_closing_refuses_new_requests_only_a_request_made_is_still_repeated_and_found(
    pairing, devices, paths
):
    first = local(pairing)
    await approve(pairing)
    # Its device asks again (an answer lost): the same request, the same code, approved.
    again = local(pairing)
    assert again is first and again.state == PairingRequestState.APPROVED
    assert pairing.poll(REQUEST, CREDENTIAL).comparison_code == first.comparison_code
    with pytest.raises(ManagementError) as refused:
        await pairing.withdraw(REQUEST, CREDENTIAL)
    assert refused.value.code == "already_approved"  # Found, and decided

    # Another request under its ID is still refused as a conflict, not as closed.
    assert refusal(lambda: local(pairing, credential=OTHER)) == "request_conflict"

    # A Host restarted (nothing in memory): the same request sent again is refused as its
    # credential is a device's already, which confirms by it alone (never a second request).
    restarted = Pairing(reloaded(paths))
    assert refusal(lambda: local(restarted)) == "already_paired"
    assert restarted._devices.authorize(CREDENTIAL) is not None


async def test_one_local_request_waits_at_a_time_and_rejection_keeps_the_first_authorization_open(
    pairing, devices
):
    first = local(pairing)
    assert refusal(lambda: local(pairing, SECOND, OTHER)) == "local_request_pending"
    rejected = await pairing.reject(OWNER, REQUEST)
    assert rejected.state == PairingRequestState.REJECTED and devices.first_open
    # Another may ask now; a withdrawn one leaves it open too.
    second = local(pairing, SECOND, OTHER)
    assert second.comparison_code != first.comparison_code or second is not first
    await pairing.withdraw(SECOND, OTHER)
    assert local(pairing, THIRD_ID, THIRD).state == PairingRequestState.PENDING


async def test_a_local_request_is_decided_by_the_host_s_own_user_alone(pairing, devices):
    local(pairing)
    pairing_device = Principal(PrincipalKind.DEVICE, "d", (Scope.PAIR,))
    assert await refusal_async(lambda: approve(pairing, principal=pairing_device)) == "forbidden"
    assert await refusal_async(lambda: pairing.reject(pairing_device, REQUEST)) == "forbidden"
    # Nor asked by anyone but a visitor of the local entry.
    for other in (OWNER, pairing_device):
        assert (
            refusal(
                lambda other=other: pairing.submit_local(
                    other, SECOND, device_name="X", scopes=BOTH, credential_sha256=digest(OTHER)
                )
            )
            == "forbidden"
        )
    assert devices.listed(OWNER) == []


@pytest.mark.parametrize(
    "changed",
    [
        {"comparison_code": "000000"},
        {"credential_sha256": digest(OTHER)},
        {"scopes": ["manage"]},
        {"scopes": ["manage", "pair", "manage"]},  # The same set: approved
    ],
    ids=["code", "credential", "scopes", "same-scopes"],
)
async def test_an_approval_names_the_request_as_its_approver_saw_it(pairing, devices, changed):
    request = local(pairing)
    if changed.get("comparison_code") == request.comparison_code:
        changed = {"comparison_code": "999999" if request.comparison_code != "999999" else "000000"}
    if changed.get("scopes") == ["manage", "pair", "manage"]:
        assert (await approve(pairing, **changed)).scopes == (Scope.MANAGE, Scope.PAIR)
        return
    assert await refusal_async(lambda: approve(pairing, **changed)) == "pairing_mismatch"
    assert devices.listed(OWNER) == [] and devices.first_open
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING


async def test_an_invitation_granting_pair_closes_it_and_invalidates_the_local_request_waiting(
    pairing, devices
):
    local(pairing)
    code, _ = await pairing.new_code(OWNER)
    pairing.submit(
        SECOND, code=code, device_name="Phone", scopes=BOTH, credential_sha256=digest(OTHER)
    )
    await approve(pairing, SECOND)
    assert not devices.first_open and store_of(devices)["first_authorization"] == "closed"
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.INVALIDATED
    assert await refusal_async(lambda: approve(pairing)) == "pairing_decided"
    assert devices.authorize(CREDENTIAL) is None


async def test_a_device_granted_manage_only_leaves_it_open(pairing, devices):
    local(pairing, scopes=["manage"])
    await approve(pairing)
    assert devices.first_open and store_of(devices)["first_authorization"] == "open"
    assert local(pairing, SECOND, OTHER).state == PairingRequestState.PENDING


async def test_revoking_every_device_never_reopens_it(pairing, devices, paths):
    local(pairing)
    device = await approve(pairing)
    await devices.revoke(OWNER, device.id)
    assert devices.listed(OWNER) == [] and not devices.first_open
    assert store_of(devices)["first_authorization"] == "closed"
    assert not reloaded(paths).first_open
    assert refusal(lambda: local(pairing, SECOND, OTHER)) == "bootstrap_closed"


async def test_confirming_and_revoking_keep_the_state_stored(pairing, devices):
    local(pairing)
    device = await approve(pairing)
    await devices.confirm_self(Principal(PrincipalKind.DEVICE, device.id, device.scopes))
    assert store_of(devices)["first_authorization"] == "closed"
    local_manage = Pairing(devices)
    assert local_manage.local_state(VISITOR)["open"] is False


async def test_the_owner_reopens_a_window_for_one_request_until_it_ends(
    pairing, devices, monkeypatch
):
    local(pairing)
    await approve(pairing)
    both = Principal(PrincipalKind.DEVICE, "d", (Scope.PAIR, Scope.MANAGE))
    assert (
        await refusal_async(lambda: pairing.open_local(VISITOR, operation=operation()))
        == "unauthorized"
    )
    assert (
        await refusal_async(lambda: pairing.open_local(both, operation=operation())) == "forbidden"
    )

    window = await pairing.open_local(OWNER, operation=operation())
    assert window.reopened and window.expires_at is not None
    assert (
        await pairing.open_local(OWNER, operation=operation()) is window
    )  # Asked again before it took one: the same
    assert pairing.local_state(VISITOR)["open"]
    second = local(pairing, SECOND, OTHER)
    assert second.expires_at <= window.expires_at
    # One request: rejected, the window took it, and none other is taken.
    await pairing.reject(OWNER, SECOND)
    assert refusal(lambda: local(pairing, THIRD_ID, THIRD)) == "bootstrap_closed"
    assert not devices.first_open  # Never opened as the first authorization

    # Reopened again: a new window; approved, it ends, the first authorization still closed.
    again = await pairing.open_local(OWNER, operation=operation())
    assert again is not window
    local(pairing, THIRD_ID, THIRD)
    device = await approve(pairing, THIRD_ID)
    assert (
        device.scopes == (Scope.MANAGE, Scope.PAIR)
        and pairing.local_state(VISITOR)["open"] is False
    )

    # One left open ends at its time: neither a request nor the window outlives it.
    late = await pairing.open_local(OWNER, operation=operation())
    later = time.time() + module.LOCAL_SECONDS + 1
    monkeypatch.setattr(module.time, "time", lambda: later)
    assert pairing.local_state(VISITOR)["open"] is False
    assert refusal(lambda: local(pairing, "Zm9yLXRoZS10ZXN0LTAwNA", "x" * 40)) == "bootstrap_closed"
    assert late.expires_at < later


async def test_reopening_again_answers_the_window_open_never_one_replacing_a_request_waiting(
    pairing, devices
):
    local(pairing)
    await approve(pairing)
    window = await pairing.open_local(OWNER, operation=operation())
    # A second click, a retry after an answer lost, two at once: the same window, its end kept.
    again, twice = await asyncio.gather(
        pairing.open_local(OWNER, operation=operation()),
        pairing.open_local(OWNER, operation=operation()),
    )
    assert again is window and twice is window
    local(pairing, SECOND, OTHER)
    # Asked again while its request waits: the same window still; the request stays decidable.
    assert await pairing.open_local(OWNER, operation=operation()) is window
    assert refusal(lambda: local(pairing, THIRD_ID, THIRD)) == "bootstrap_closed"
    device = await approve(pairing, SECOND)
    assert device.scopes == (Scope.MANAGE, Scope.PAIR)
    assert pairing.poll(SECOND, OTHER).state == PairingRequestState.APPROVED

    # Its request decided: a new window may open, for one request again.
    fresh = await pairing.open_local(OWNER, operation=operation())
    assert fresh is not window and fresh.requests == []
    assert local(pairing, THIRD_ID, THIRD).state == PairingRequestState.PENDING


async def _reopened_with_an_invitation_waiting(pairing, phone_scopes):
    """The first authorization closed by its own approval; a phone asking with an invitation;
    then the owner reopens a window, and a browser here asks in it."""
    local(pairing)
    await approve(pairing)
    code, _ = await pairing.new_code(OWNER)
    pairing.submit(
        SECOND, code=code, device_name="Phone", scopes=phone_scopes, credential_sha256=digest(OTHER)
    )
    window = await pairing.open_local(OWNER, operation=operation())
    local(pairing, THIRD_ID, THIRD, name="A browser here")
    return window


@pytest.mark.parametrize("phone_scopes", [["manage"], BOTH])
async def test_an_invitation_approved_leaves_a_reopened_window_and_its_request(
    pairing, devices, phone_scopes
):
    window = await _reopened_with_an_invitation_waiting(pairing, phone_scopes)
    await approve(pairing, SECOND)  # Nothing of the window's: the first authorization long closed
    assert pairing.poll(THIRD_ID, THIRD).state == PairingRequestState.PENDING
    assert pairing._window() is window  # Still its own, its one request taken
    await approve(pairing, THIRD_ID)  # Its own user decides the window's one request
    assert pairing.poll(THIRD_ID, THIRD).state == PairingRequestState.APPROVED
    assert pairing.local_state(VISITOR)["open"] is False and not devices.first_open


@pytest.mark.parametrize("phone_scopes", [["manage"], BOTH])
async def test_a_reopened_window_s_request_approved_first_leaves_the_invitation_s_request(
    pairing, devices, phone_scopes
):
    await _reopened_with_an_invitation_waiting(pairing, phone_scopes)
    await approve(pairing, THIRD_ID)
    assert pairing.poll(SECOND, OTHER).state == PairingRequestState.PENDING
    await approve(pairing, SECOND)
    assert pairing.poll(SECOND, OTHER).state == PairingRequestState.APPROVED
    assert pairing.poll(THIRD_ID, THIRD).state == PairingRequestState.APPROVED


async def test_a_reopened_window_ends_with_the_host(pairing, devices, paths):
    local(pairing)
    await approve(pairing)
    await pairing.open_local(OWNER, operation=operation())
    restarted = Pairing(reloaded(paths))
    assert refusal(lambda: local(restarted, SECOND, OTHER)) == "bootstrap_closed"


async def test_an_approval_whose_write_fails_approves_nothing_and_leaves_it_open(
    pairing, devices, paths, monkeypatch
):
    local(pairing)

    def failing(*kept):
        raise OSError("disk full")

    monkeypatch.setattr(devices, "_write", failing)
    with pytest.raises(OSError):
        await approve(pairing)
    assert devices.first_open and devices.listed(OWNER) == []
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING
    assert not devices._path.exists() and reloaded(paths).first_open


async def test_concurrent_approvals_serialize_and_the_second_finds_it_closed(
    pairing, devices, monkeypatch
):
    local(pairing)
    code, _ = await pairing.new_code(OWNER)
    pairing.submit(
        SECOND, code=code, device_name="Phone", scopes=BOTH, credential_sha256=digest(OTHER)
    )
    first, second = approve(pairing, SECOND), approve(pairing)
    results = await asyncio.gather(first, second, return_exceptions=True)
    assert not isinstance(results[0], BaseException)
    assert isinstance(results[1], ManagementError) and results[1].code == "pairing_decided"
    assert [device.name for device in devices.listed(OWNER)] == ["Phone"]


async def test_comparison_codes_are_random_and_never_one_another_s_while_undecided(
    pairing, monkeypatch
):
    drawn = iter([123456, 123456, 654321])
    monkeypatch.setattr(module.secrets, "randbelow", lambda bound: next(drawn))
    code, _ = await pairing.new_code(OWNER)
    first = pairing.submit(
        REQUEST, code=code, device_name="A", scopes=[], credential_sha256=digest(CREDENTIAL)
    )
    second = pairing.submit(
        SECOND, code=code, device_name="B", scopes=[], credential_sha256=digest(OTHER)
    )
    assert (first.comparison_code, second.comparison_code) == ("123456", "654321")
    assert (
        pairing.submit(
            REQUEST, code=code, device_name="A", scopes=[], credential_sha256=digest(CREDENTIAL)
        ).comparison_code
        == "123456"
    )  # A repeat keeps its code


async def test_version_2_is_read_with_its_devices_and_its_state_found_once(paths):
    store = paths.host.settings_dir / "management.json"
    store.parent.mkdir(parents=True)
    device = {
        "id": "d1",
        "name": "Phone",
        "fingerprint": "AAAA-BBBB-CCCC-DDDD",
        "scopes": ["manage", "pair"],
        "credential_sha256": digest(CREDENTIAL),
        "created_at": 0.0,
        "confirmed_at": 1.0,
    }
    store.write_text(json.dumps({"version": 2, "devices": [device]}))
    devices = Devices(paths)
    await devices.load()
    assert devices.authorize(CREDENTIAL) is not None and not devices.first_open
    assert json.loads(store.read_text()) == {
        "version": 3,
        "first_authorization": "closed",
        "devices": [device],
    }
    store.write_text(json.dumps({"version": 2, "devices": [{**device, "scopes": ["manage"]}]}))
    again = Devices(paths)
    await again.load()
    assert again.first_open and again.authorize(CREDENTIAL) is not None


@pytest.mark.parametrize(
    "text",
    [
        "{not json",
        json.dumps([]),
        json.dumps({"version": 4, "first_authorization": "open", "devices": []}),
        json.dumps({"version": 3, "devices": []}),
        json.dumps({"version": 3, "first_authorization": "maybe", "devices": []}),
        json.dumps({"version": 3, "first_authorization": "open", "devices": [{"id": "x"}]}),
        json.dumps({"version": 2, "devices": "none"}),
    ],
    ids=["not-json", "not-a-mapping", "newer", "no-state", "bad-state", "bad-device", "no-list"],
)
async def test_a_store_that_cannot_be_read_is_refused_never_taken_for_an_open_one(paths, text):
    store = paths.host.settings_dir / "management.json"
    store.parent.mkdir(parents=True)
    store.write_text(text)
    devices = Devices(paths)
    with pytest.raises(ManagementError) as refused:
        await devices.load()
    assert refused.value.code == "unreadable"
    assert store.read_text() == text  # Left as it was


async def test_a_migration_that_cannot_write_refuses_to_start(paths, monkeypatch):
    store = paths.host.settings_dir / "management.json"
    store.parent.mkdir(parents=True)
    store.write_text(json.dumps({"version": 2, "devices": []}))
    devices = Devices(paths)

    def failing(*kept):
        raise OSError("read-only")

    monkeypatch.setattr(devices, "_write", failing)
    with pytest.raises(OSError):
        await devices.load()
    assert json.loads(store.read_text())["version"] == 2


async def test_closing_a_reopened_window_refuses_new_requests_never_one_received(pairing, devices):
    local(pairing)
    await approve(pairing)  # Closed now: a device holds pair
    await pairing.open_local(OWNER, operation=operation())
    # Closed before any request: none comes in it; closing again answers the same.
    assert await pairing.close_local(OWNER, operation=operation()) is None
    assert await pairing.close_local(OWNER, operation=operation()) is None
    assert refusal(lambda: local(pairing, SECOND, OTHER)) == "bootstrap_closed"
    assert pairing.local_state(VISITOR)["open"] is False

    # Reopened, a request received: closing leaves it, still to be decided.
    window = await pairing.open_local(OWNER, operation=operation())
    local(pairing, SECOND, OTHER)
    assert await pairing.close_local(OWNER, operation=operation()) is window
    device = await approve(pairing, SECOND)
    assert device.scopes == (Scope.MANAGE, Scope.PAIR)
    # Decided, the window it was in closes.
    assert await pairing.close_local(OWNER, operation=operation()) is None

    # Only the Host's own user closes one.
    with pytest.raises(ManagementError) as refused:
        await pairing.close_local(VISITOR, operation=operation())
    assert refused.value.code == "unauthorized"


async def test_the_first_authorization_s_window_is_not_closed_by_anyone(pairing):
    window = await pairing.close_local(OWNER, operation=operation())
    assert window is not None and window.reopened is False
    assert local(pairing).state == PairingRequestState.PENDING


async def test_a_first_device_waiting_is_told_whether_the_host_window_is_shown(pairing, paths):
    assert pairing.local_state(VISITOR)["host_window"] is None  # No application said so yet
    pairing.window_shown(OWNER, True)
    assert pairing.local_state(VISITOR)["host_window"] == "shown"
    pairing.window_shown(OWNER, False)
    assert pairing.local_state(VISITOR)["host_window"] == "closed"
    with pytest.raises(ManagementError) as refused:
        pairing.window_shown(VISITOR, True)
    assert refused.value.code == "unauthorized"
    # A Host started again knows nothing of a window until its application says so.
    assert Pairing(reloaded(paths)).local_state(VISITOR)["host_window"] is None
