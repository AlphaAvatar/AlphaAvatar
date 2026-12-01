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
"""Pairing a device and authorizing it: one code, one decision, a token handed over once."""

from __future__ import annotations

import asyncio
import json
import stat
import threading
from pathlib import Path
from unittest import mock

import pytest

from alphaavatar.host.service.management.components.devices import Devices, fingerprint
from alphaavatar.host.service.management.components.pairing import Pairing
from alphaavatar.host.service.management.components.pairing.enums import PairingCodeState
from alphaavatar.host.service.management.components.pairing.pairing import CODE_FAILURES
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.security.enums import Scope
from alphaavatar.host.workspace import ApplicationPaths

KEY = "device-key-of-sixteen-or-more"


@pytest.fixture
async def devices(tmp_path: Path) -> Devices:
    kept = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await kept.load()
    return kept


@pytest.fixture
def pairing(devices: Devices) -> Pairing:
    return Pairing(devices)


async def test_an_approved_device_gets_its_token_once_and_the_code_is_consumed(
    devices, pairing, tmp_path
):
    code, generation = await pairing.new_code(OWNER)
    request = pairing.request(
        code.lower().replace("-", " "), device_name="Phone", device_key=KEY, scopes=["manage"]
    )
    assert request.fingerprint == fingerprint(KEY)
    assert pairing.poll(request.id, KEY)["state"] == "pending"

    device = await pairing.approve(OWNER, request.id)
    answer = pairing.poll(request.id, KEY)
    assert answer["state"] == "approved" and answer["device_id"] == device.id
    token = answer["token"]
    assert "token" not in pairing.poll(request.id, KEY)  # Handed over once.
    assert devices.authorize(token) is device and device.scopes == (Scope.MANAGE,)
    assert devices.authorize("another token") is None
    assert generation.state == PairingCodeState.CONSUMED

    # Kept with its token's hash alone, privately, across a restart.
    store = tmp_path / "home" / "settings" / "management.json"
    assert token not in store.read_text() and stat.S_IMODE(store.stat().st_mode) == 0o600
    again = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await again.load()
    assert again.host_id == devices.host_id and again.authorize(token).id == device.id

    await again.revoke(OWNER, device.id)
    assert again.authorize(token) is None
    assert json.loads(store.read_text())["devices"] == []


async def test_a_request_needs_the_device_key_it_was_made_with(devices, pairing):
    code, _ = await pairing.new_code(OWNER)
    request = pairing.request(code, device_name="Phone", device_key=KEY, scopes=[])
    with pytest.raises(ManagementError, match="No such"):
        pairing.poll(request.id, "someone else's key here")
    assert request.scopes == (Scope.MANAGE,)  # None asked for: manage


async def test_rejecting_invalidates_the_code_and_every_request_made_with_it(devices, pairing):
    code, generation = await pairing.new_code(OWNER)
    first = pairing.request(code, device_name="A", device_key=KEY, scopes=[])
    second = pairing.request(code, device_name="B", device_key=KEY + "2", scopes=[])
    await pairing.reject(OWNER, first.id)
    assert generation.state == PairingCodeState.INVALIDATED
    assert pairing.poll(second.id, KEY + "2")["state"] == "invalidated"
    with pytest.raises(ManagementError) as refused:
        await pairing.approve(OWNER, second.id)
    assert refused.value.code == "pairing_decided"
    with pytest.raises(ManagementError) as refused:
        pairing.request(code, device_name="C", device_key=KEY, scopes=[])
    assert refused.value.code == "pairing_unavailable"


async def test_a_new_code_invalidates_the_last_and_its_undecided_requests(devices, pairing):
    old, _ = await pairing.new_code(OWNER)
    pending = pairing.request(old, device_name="A", device_key=KEY, scopes=[])
    await pairing.new_code(OWNER)
    assert pairing.poll(pending.id, KEY)["state"] == "invalidated"
    with pytest.raises(ManagementError) as refused:
        pairing.request(old, device_name="A", device_key=KEY, scopes=[])
    assert refused.value.code == "pairing_refused"  # Not the current code


async def test_wrong_codes_invalidate_the_code_and_expired_ones_lapse(devices, pairing):
    _, generation = await pairing.new_code(OWNER)
    for _ in range(CODE_FAILURES):
        with pytest.raises(ManagementError):
            pairing.request("WRONG-CODE", device_name="A", device_key=KEY, scopes=[])
    assert generation.state == PairingCodeState.INVALIDATED

    code, generation = await pairing.new_code(OWNER)
    request = pairing.request(code, device_name="A", device_key=KEY, scopes=[])
    with mock.patch("time.time", return_value=generation.expires_at + 1):
        assert pairing.poll(request.id, KEY)["state"] == "expired"
        assert generation.state == PairingCodeState.EXPIRED
        with pytest.raises(ManagementError) as refused:
            await pairing.approve(OWNER, request.id)  # Approval after expiry fails closed.
    assert refused.value.code == "pairing_decided"


async def test_unknown_scopes_and_bad_device_details_are_refused(devices, pairing):
    code, _ = await pairing.new_code(OWNER)
    for details in (
        {"device_name": "A", "device_key": KEY, "scopes": ["everything"]},
        {"device_name": "", "device_key": KEY, "scopes": []},
        {"device_name": "A", "device_key": "short", "scopes": []},
    ):
        with pytest.raises(ManagementError) as refused:
            pairing.request(code, **details)
        assert refused.value.code == "invalid_request"


async def test_a_new_code_waits_for_an_approval_being_kept_and_leaves_it_valid(
    devices, pairing, monkeypatch
):
    code, first = await pairing.new_code(OWNER)
    request = pairing.request(code, device_name="Phone", device_key=KEY, scopes=[])
    writing, release = threading.Event(), threading.Event()
    real = devices._write

    def slow(kept):
        writing.set()
        release.wait(10)
        real(kept)

    monkeypatch.setattr(devices, "_write", slow)
    approving = asyncio.create_task(pairing.approve(OWNER, request.id))
    await asyncio.to_thread(writing.wait, 10)
    replacing = asyncio.create_task(pairing.new_code(OWNER))  # During the approval's write
    await asyncio.sleep(0.05)
    assert not replacing.done()  # It waits for the decision
    release.set()
    device = await approving
    _, second = await replacing

    assert first.state == PairingCodeState.CONSUMED and second.state == PairingCodeState.ACTIVE
    assert devices.authorize(pairing.poll(request.id, KEY)["token"]) is device


async def test_an_approval_its_code_lost_while_it_was_kept_is_refused(
    devices, pairing, monkeypatch
):
    code, generation = await pairing.new_code(OWNER)
    request = pairing.request(code, device_name="Phone", device_key=KEY, scopes=[])
    real = devices._write
    calls = []

    def wrong_codes_meanwhile(kept):
        calls.append(len(kept))
        if len(calls) == 1:  # As the device is kept, wrong codes invalidate the code.
            generation.state = PairingCodeState.INVALIDATED
            pairing._invalidate(generation)
        real(kept)

    monkeypatch.setattr(devices, "_write", wrong_codes_meanwhile)
    with pytest.raises(ManagementError) as refused:
        await pairing.approve(OWNER, request.id)
    assert refused.value.code == "pairing_decided"
    assert calls == [1, 0] and devices.listed(OWNER) == []  # Written, then taken back
    assert "token" not in pairing.poll(request.id, KEY)
