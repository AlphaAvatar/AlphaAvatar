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
"""Pairing v2 and the devices it authorizes: a device's own request ID and credential, only
the credential's hash kept; a repeat finds the same request, another under its ID is refused;
the first of approval, rejection, withdrawal and lapse decides it; no secret is ever handed
out; a device confirms and revokes itself; and an earlier build's store is not kept."""

from __future__ import annotations

import asyncio
import json
import stat
import threading
from pathlib import Path
from unittest import mock

import pytest

from alphaavatar.host.service.management.components.devices import Devices, digest, fingerprint
from alphaavatar.host.service.management.components.pairing import Pairing
from alphaavatar.host.service.management.components.pairing.enums import (
    PairingCodeState,
    PairingRequestState,
)
from alphaavatar.host.service.management.components.pairing.pairing import CODE_FAILURES
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.security.enums import PrincipalKind, Scope
from alphaavatar.host.service.management.security.schemas import Principal
from alphaavatar.host.workspace import ApplicationPaths

CREDENTIAL = "synthetic-device-credential-0123456789abcdefghijk"
OTHER = "synthetic-device-credential-of-another-device-0000"
REQUEST = "Zm9yLXRoZS10ZXN0LTAwMQ"  # 22 base64url characters


def as_device(device) -> Principal:
    return Principal(PrincipalKind.DEVICE, device.id, device.scopes)


@pytest.fixture
async def devices(tmp_path: Path) -> Devices:
    kept = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await kept.load()
    return kept


@pytest.fixture
def pairing(devices: Devices) -> Pairing:
    return Pairing(devices)


def submit(pairing, code, request_id=REQUEST, credential=CREDENTIAL, **more):
    given = {"device_name": "Phone", "scopes": ["manage"], **more}
    return pairing.submit(request_id, code=code, credential_sha256=digest(credential), **given)


def approve_shown(pairing, request_id=REQUEST, principal=OWNER):
    """Approve a request as its approver saw it: its comparison code, credential hash and
    scopes (none known here: values no request has)."""
    shown = pairing._requests.get(request_id)
    named = {
        "comparison_code": shown.comparison_code if shown else "000000",
        "credential_sha256": shown.credential_sha256 if shown else "0" * 64,
        "scopes": [scope.value for scope in shown.scopes] if shown else ["manage"],
    }
    return pairing.approve(principal, request_id, **named)


def held_write(devices, monkeypatch):
    """The devices store's writes, each held until the returned event is set: writing is set
    once one began."""
    writing, release = threading.Event(), threading.Event()
    real = devices._write

    def slow(*kept):
        writing.set()
        release.wait(10)
        real(*kept)

    monkeypatch.setattr(devices, "_write", slow)
    return writing, release


def reloaded(devices) -> Devices:
    """The same store as a restarted Host reads it."""
    again = Devices(ApplicationPaths.from_root(devices._path.parents[2]))
    again._load()
    return again


async def test_a_device_pairs_with_its_own_credential_which_the_host_only_ever_hashes(
    devices, pairing, tmp_path
):
    code, generation = await pairing.new_code(OWNER)
    request = submit(pairing, code.lower().replace("-", " "))
    assert request.fingerprint == fingerprint(digest(CREDENTIAL))
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING

    device = await approve_shown(pairing, REQUEST)
    polled = pairing.poll(REQUEST, CREDENTIAL)
    assert polled.state == PairingRequestState.APPROVED and polled.device_id == device.id
    assert devices.authorize(CREDENTIAL) is device and device.scopes == (Scope.MANAGE,)
    assert devices.authorize(OTHER) is None and device.confirmed_at is None
    assert generation.state == PairingCodeState.CONSUMED

    # The device confirms it holds its credential: the request is completed, and kept so.
    confirmed = await devices.confirm_self(as_device(device))
    pairing.complete(device.id)
    assert confirmed.confirmed_at is not None
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.COMPLETED
    assert (await devices.confirm_self(as_device(device))).confirmed_at == confirmed.confirmed_at

    # Kept with its credential's hash alone, privately, across a restart.
    store = ApplicationPaths.from_root(tmp_path / "home").host.settings_dir / "management.json"
    assert CREDENTIAL not in store.read_text() and stat.S_IMODE(store.stat().st_mode) == 0o600
    kept = json.loads(store.read_text())
    assert kept["version"] == 3 and kept["devices"][0]["credential_sha256"] == digest(CREDENTIAL)
    assert kept["first_authorization"] == "open"  # Granted manage only: no owner yet
    again = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await again.load()
    assert again.authorize(CREDENTIAL).confirmed_at == confirmed.confirmed_at

    # It revokes itself: its credential is refused from now on.
    await again.revoke_self(as_device(again.authorize(CREDENTIAL)))
    assert again.authorize(CREDENTIAL) is None and json.loads(store.read_text())["devices"] == []


async def test_a_repeat_finds_the_same_request_and_another_under_its_id_is_refused(pairing):
    code, _ = await pairing.new_code(OWNER)
    first = submit(pairing, code)
    assert submit(pairing, code) is first  # A retry after an answer lost

    for other in (
        {"credential": OTHER},
        {"device_name": "Another"},
        {"scopes": ["pair"]},
        {"code": "OTHER-CODE"},
    ):
        given = {"code": code, **other}
        with pytest.raises(ManagementError) as refused:
            submit(pairing, **given)
        assert refused.value.code == "request_conflict"

    # Its code consumed meanwhile: the repeat still finds it, and is not a wrong code.
    await approve_shown(pairing, REQUEST)
    assert submit(pairing, code).state == PairingRequestState.APPROVED


async def test_a_request_is_its_device_s_alone(pairing):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    for wrong in (OTHER, ""):
        with pytest.raises(ManagementError) as refused:
            pairing.poll(REQUEST, wrong)
        assert refused.value.code == "not_found"  # As one that does not exist
        with pytest.raises(ManagementError):
            await pairing.withdraw(REQUEST, wrong)


async def test_the_first_of_withdrawal_and_approval_decides_for_good(pairing, devices):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    assert (await pairing.withdraw(REQUEST, CREDENTIAL)).state == PairingRequestState.WITHDRAWN
    assert (await pairing.withdraw(REQUEST, CREDENTIAL)).state == PairingRequestState.WITHDRAWN
    with pytest.raises(ManagementError) as refused:
        await approve_shown(pairing, REQUEST)
    assert refused.value.code == "pairing_decided" and devices.listed(OWNER) == []

    # Approved first: withdrawal is refused, naming the device to revoke.
    code, _ = await pairing.new_code(OWNER)
    second = "Zm9yLXRoZS10ZXN0LTAwMg"
    submit(pairing, code, request_id=second, credential=OTHER)
    device = await approve_shown(pairing, second)
    with pytest.raises(ManagementError) as refused:
        await pairing.withdraw(second, OTHER)
    assert refused.value.code == "already_approved" and refused.value.result == {
        "device_id": device.id
    }


async def test_a_withdrawal_during_an_approval_s_write_waits_and_is_refused(
    pairing, devices, monkeypatch
):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    writing, release = held_write(devices, monkeypatch)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)
    withdrawing = asyncio.create_task(pairing.withdraw(REQUEST, CREDENTIAL))
    await asyncio.sleep(0.05)
    assert not withdrawing.done()  # The approval decides first
    release.set()
    device = await approving
    with pytest.raises(ManagementError) as refused:
        await withdrawing
    assert refused.value.code == "already_approved" and devices.authorize(CREDENTIAL) is device


async def test_rejecting_invalidates_the_code_and_every_request_made_with_it(pairing):
    code, generation = await pairing.new_code(OWNER)
    submit(pairing, code)
    second = submit(pairing, code, request_id="Zm9yLXRoZS10ZXN0LTAwMg", credential=OTHER)
    await pairing.reject(OWNER, REQUEST)
    assert generation.state == PairingCodeState.INVALIDATED
    assert pairing.poll(second.id, OTHER).state == PairingRequestState.INVALIDATED
    with pytest.raises(ManagementError) as refused:
        await approve_shown(pairing, second.id)
    assert refused.value.code == "pairing_decided"
    with pytest.raises(ManagementError) as refused:
        submit(pairing, code, request_id="Zm9yLXRoZS10ZXN0LTAwMw")
    assert refused.value.code == "pairing_unavailable"


async def test_a_new_code_invalidates_the_last_and_its_undecided_requests(pairing):
    old, _ = await pairing.new_code(OWNER)
    submit(pairing, old)
    await pairing.new_code(OWNER)
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.INVALIDATED
    with pytest.raises(ManagementError) as refused:
        submit(pairing, old, request_id="Zm9yLXRoZS10ZXN0LTAwMg")
    assert refused.value.code == "pairing_refused"  # Not the current code


async def test_wrong_codes_invalidate_the_code_and_expired_ones_lapse(pairing):
    _, generation = await pairing.new_code(OWNER)
    for index in range(CODE_FAILURES):
        with pytest.raises(ManagementError):
            submit(pairing, "WRONG-CODE", request_id=f"Zm9yLXRoZS10ZXN0LT{index:04d}")
    assert generation.state == PairingCodeState.INVALIDATED

    code, generation = await pairing.new_code(OWNER)
    submit(pairing, code)
    with mock.patch("time.time", return_value=generation.expires_at + 1):
        assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.EXPIRED
        assert generation.state == PairingCodeState.EXPIRED
        with pytest.raises(ManagementError) as refused:
            await approve_shown(pairing, REQUEST)  # Approval after expiry fails closed.
    assert refused.value.code == "pairing_decided"


async def test_bad_ids_hashes_scopes_and_names_are_refused(pairing):
    code, _ = await pairing.new_code(OWNER)
    for details in (
        {"request_id": "too-short"},
        {"request_id": "Zm9yLXRoZS10ZXN0LTAw!"},
        {"scopes": ["everything"]},
        {"device_name": ""},
    ):
        with pytest.raises(ManagementError) as refused:
            submit(pairing, code, **details)
        assert refused.value.code == "invalid_request"
    with pytest.raises(ManagementError) as refused:
        pairing.submit(REQUEST, code=code, device_name="A", scopes=[], credential_sha256="not-hex")
    assert refused.value.code == "invalid_request"


async def test_a_new_code_waits_for_an_approval_being_kept_and_leaves_it_valid(
    devices, pairing, monkeypatch
):
    code, first = await pairing.new_code(OWNER)
    submit(pairing, code)
    writing, release = held_write(devices, monkeypatch)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)
    replacing = asyncio.create_task(pairing.new_code(OWNER))  # During the approval's write
    await asyncio.sleep(0.05)
    assert not replacing.done()  # It waits for the decision
    release.set()
    device = await approving
    _, second = await replacing

    assert first.state == PairingCodeState.CONSUMED and second.state == PairingCodeState.ACTIVE
    assert devices.authorize(CREDENTIAL) is device


async def test_an_approval_begun_is_not_undone_by_wrong_codes_or_lapse_as_its_device_is_stored(
    devices, pairing, monkeypatch
):
    code, generation = await pairing.new_code(OWNER)
    submit(pairing, code)
    writing, release = held_write(devices, monkeypatch)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)

    # As its device is stored: enough wrong codes to invalidate the code, and its time up.
    for _ in range(CODE_FAILURES):
        with pytest.raises(ManagementError):
            submit(pairing, "WRONG-CODE", request_id="Zm9yLXRoZS10ZXN0LTk5OQ", credential=OTHER)
    pairing._requests[REQUEST].expires_at = 0
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING  # Still decided
    release.set()
    device = await approving

    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.APPROVED
    assert generation.state == PairingCodeState.CONSUMED
    assert devices.authorize(CREDENTIAL) is device
    assert reloaded(devices).authorize(CREDENTIAL) is not None  # As stored: the same decision


async def test_an_approval_whose_store_fails_then_takes_what_was_held_off_and_is_not_approved_again(
    devices, pairing, monkeypatch
):
    code, generation = await pairing.new_code(OWNER)
    submit(pairing, code)
    writing, release = threading.Event(), threading.Event()

    def failing(*kept):
        writing.set()
        release.wait(10)
        raise OSError("disk full")

    monkeypatch.setattr(devices, "_write", failing)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)
    for _ in range(CODE_FAILURES):  # Its code invalidated meanwhile: held off it, for now.
        with pytest.raises(ManagementError):
            submit(pairing, "WRONG-CODE", request_id="Zm9yLXRoZS10ZXN0LTk5OQ", credential=OTHER)
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING
    release.set()
    with pytest.raises(OSError):
        await approving

    # Not approved after all: what was held off applies, and it cannot be approved again.
    assert generation.state == PairingCodeState.INVALIDATED
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.INVALIDATED
    with pytest.raises(ManagementError) as refused:
        await approve_shown(pairing, REQUEST)
    assert refused.value.code == "pairing_decided"
    assert devices.authorize(CREDENTIAL) is None and reloaded(devices).authorize(CREDENTIAL) is None


@pytest.mark.parametrize("polled", [False, True], ids=["not-polled", "polled-meanwhile"])
async def test_an_approval_whose_store_fails_past_its_time_ends_expired_however_it_was_polled(
    devices, pairing, monkeypatch, polled
):
    code, generation = await pairing.new_code(OWNER)
    submit(pairing, code)
    writing, release = threading.Event(), threading.Event()

    def failing(*kept):
        writing.set()
        release.wait(10)
        raise OSError("disk full")

    monkeypatch.setattr(devices, "_write", failing)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)
    pairing._requests[REQUEST].expires_at = generation.expires_at = (
        0  # Its time up, as it is stored
    )
    if polled:  # Asked meanwhile: the code expires then; the request being approved does not.
        assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING
        assert generation.state == PairingCodeState.EXPIRED
    release.set()
    with pytest.raises(OSError):
        await approving

    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.EXPIRED
    with pytest.raises(ManagementError) as refused:
        await approve_shown(pairing, REQUEST)
    assert refused.value.code == "pairing_decided"


async def test_an_approval_whose_caller_is_cancelled_finishes_before_anything_else_decides(
    devices, pairing, monkeypatch
):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    writing, release = held_write(devices, monkeypatch)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)
    approving.cancel()  # Its caller goes (a request dropped, say) as the device is stored.
    withdrawing = asyncio.create_task(pairing.withdraw(REQUEST, CREDENTIAL))
    await asyncio.sleep(0.05)
    assert not approving.done() and not withdrawing.done()  # The approval is finished first
    release.set()

    with pytest.raises(asyncio.CancelledError):
        await approving
    with pytest.raises(ManagementError) as refused:
        await withdrawing
    assert refused.value.code == "already_approved"
    stored = reloaded(devices)
    assert devices.authorize(CREDENTIAL) is not None and stored.authorize(CREDENTIAL) is not None
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.APPROVED


async def test_a_store_that_fails_changes_nothing_and_a_cancelled_revocation_still_holds(
    devices, pairing, monkeypatch
):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    real = devices._write
    monkeypatch.setattr(devices, "_write", mock.Mock(side_effect=OSError("disk full")))
    with pytest.raises(OSError):
        await approve_shown(pairing, REQUEST)
    assert pairing.poll(REQUEST, CREDENTIAL).state == PairingRequestState.PENDING
    assert devices.authorize(CREDENTIAL) is None and reloaded(devices).authorize(CREDENTIAL) is None

    monkeypatch.setattr(devices, "_write", real)
    device = await approve_shown(pairing, REQUEST)
    writing, release = held_write(devices, monkeypatch)
    revoking = asyncio.create_task(devices.revoke(OWNER, device.id))
    await asyncio.to_thread(writing.wait, 10)
    revoking.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await revoking
    assert devices.authorize(CREDENTIAL) is None and reloaded(devices).authorize(CREDENTIAL) is None


async def test_an_earlier_build_s_devices_are_not_kept(tmp_path):
    paths = ApplicationPaths.from_root(tmp_path / "home")
    store = paths.host.settings_dir / "management.json"
    store.parent.mkdir(parents=True)
    earlier = {"host_id": "abc", "devices": [{"id": "d1", "token_sha256": digest("old-token")}]}
    store.write_text(json.dumps(earlier))

    devices = Devices(paths)
    await devices.load()
    assert devices.listed(OWNER) == [] and devices.authorize("old-token") is None
    kept = json.loads(store.read_text())
    assert kept == {"version": 3, "first_authorization": "open", "devices": []}  # No old hash stays


async def test_a_request_sent_again_under_a_code_that_ended_is_told_so_never_counted(pairing):
    # Its code made, it was asked under it; the Host restarted (a new Pairing) and made another.
    old, generation = await pairing.new_code(OWNER)
    restarted = Pairing(pairing._devices)
    current, made = await restarted.new_code(OWNER)
    for _ in range(CODE_FAILURES + 2):  # As often as a device sends it again: never counted
        with pytest.raises(ManagementError) as refused:
            submit(restarted, old, generation=generation.generation)
        assert refused.value.code == "pairing_unavailable"
    assert made.failures == 0 and made.state == PairingCodeState.ACTIVE
    # The current code under its own generation pairs; a wrong code under it still counts.
    with pytest.raises(ManagementError) as refused:
        submit(
            restarted, "WRONG-CODE", request_id="Zm9yLXRoZS10ZXN0LTAwMg", generation=made.generation
        )
    assert refused.value.code == "pairing_refused" and made.failures == 1
    assert (
        submit(restarted, current, generation=made.generation).state == PairingRequestState.PENDING
    )
    # A code entered by hand names no generation: a wrong one counts, as before.
    with pytest.raises(ManagementError):
        submit(restarted, old, request_id="Zm9yLXRoZS10ZXN0LTAwMw")
    assert made.failures == 2


async def test_a_credential_a_device_holds_asks_for_nothing_more_it_confirms(pairing, devices):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    device = await approve_shown(pairing, REQUEST)
    # The Host restarted: its request gone, its device kept. Sent again, it is told to confirm.
    restarted = Pairing(devices)
    current, _ = await restarted.new_code(OWNER)
    with pytest.raises(ManagementError) as refused:
        submit(restarted, current)
    assert refused.value.code == "already_paired"
    assert restarted.view(OWNER)["requests"] == [] and devices.listed(OWNER) == [device]


async def test_what_became_of_a_request_is_read_by_who_decides_never_decided_again(
    pairing, devices
):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    hashed = digest(CREDENTIAL)

    def decision(of=pairing, request_id=REQUEST, credential_sha256=hashed, principal=OWNER):
        return of.decision(principal, request_id, credential_sha256)

    # Waiting: the request, no device. Another credential's hash finds neither.
    assert decision()["request"]["state"] == "pending" and decision()["device"] is None
    assert decision(credential_sha256=digest(OTHER)) == {"request": None, "device": None}

    # Approved, its answer lost: the request approved and the device holding its credential.
    device = await approve_shown(pairing, REQUEST)
    found = decision()
    assert found["request"]["state"] == "approved" and found["device"]["id"] == device.id

    # The Host restarted (no request in memory): the device alone says it was approved; reading
    # it again changes nothing (never a second device, never an approval made again).
    restarted = Pairing(reloaded(devices))
    found = decision(restarted)
    assert found["request"] is None and found["device"]["id"] == device.id
    assert len(restarted._devices.listed(OWNER)) == 1

    # Rejected: the request rejected and no device; after a restart neither: not approved.
    fresh, _ = await pairing.new_code(OWNER)
    submit(pairing, fresh, request_id="Zm9yLXRoZS10ZXN0LTAwNA", credential=OTHER)
    await pairing.reject(OWNER, "Zm9yLXRoZS10ZXN0LTAwNA")
    rejected = decision(request_id="Zm9yLXRoZS10ZXN0LTAwNA", credential_sha256=digest(OTHER))
    assert rejected["request"]["state"] == "rejected" and rejected["device"] is None
    again = Pairing(reloaded(devices))
    gone = decision(again, "Zm9yLXRoZS10ZXN0LTAwNA", digest(OTHER))
    assert gone == {"request": None, "device": None}

    # Only who decides requests reads it: a device without `pair` is refused; with it, allowed.
    manage = Principal(PrincipalKind.DEVICE, "other-device", (Scope.MANAGE,))
    with pytest.raises(ManagementError) as refused:
        decision(principal=manage)
    assert refused.value.code == "forbidden"
    pair = Principal(PrincipalKind.DEVICE, "other-device", (Scope.MANAGE, Scope.PAIR))
    assert decision(principal=pair)["device"]["id"] == device.id
    with pytest.raises(ManagementError) as refused:
        decision(credential_sha256="not-a-hash")
    assert refused.value.code == "invalid_request"


async def test_an_approval_revoked_since_stays_recorded_while_its_access_is_gone(pairing, devices):
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    device = await approve_shown(pairing, REQUEST)
    hashed = digest(CREDENTIAL)

    # Revoked since (by itself, or by another device): the request's record still says approved,
    # and no device holds its access now. Two facts, neither taken for the other.
    await devices.revoke(OWNER, device.id)
    found = pairing.decision(OWNER, REQUEST, hashed)
    assert found["request"]["state"] == "approved" and found["device"] is None

    # A Host restarted keeps no request: neither then, which says nothing of before.
    assert Pairing(reloaded(devices)).decision(OWNER, REQUEST, hashed) == {
        "request": None,
        "device": None,
    }


async def test_an_approval_being_written_reads_as_pending_until_it_is(
    pairing, devices, monkeypatch
):
    # What the Host window's check meets after an unknown result: pending proves nothing was
    # decided only once the decision is over; while the approval is written, it reads pending.
    code, _ = await pairing.new_code(OWNER)
    submit(pairing, code)
    hashed = digest(CREDENTIAL)
    writing, release = held_write(devices, monkeypatch)
    approving = asyncio.create_task(approve_shown(pairing, REQUEST))
    await asyncio.to_thread(writing.wait, 10)

    during = pairing.decision(OWNER, REQUEST, hashed)
    assert during["request"]["state"] == "pending" and during["device"] is None
    release.set()
    device = await approving
    after = pairing.decision(OWNER, REQUEST, hashed)
    assert after["request"]["state"] == "approved" and after["device"]["id"] == device.id
