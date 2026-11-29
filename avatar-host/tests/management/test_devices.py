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

import json
import stat
from pathlib import Path
from unittest import mock

import pytest

from alphaavatar.host.service.management import devices as pairing
from alphaavatar.host.service.management.devices import Devices
from alphaavatar.host.service.management.enums import PairingCodeState, Scope
from alphaavatar.host.service.management.operations import ManagementError
from alphaavatar.host.workspace import ApplicationPaths

KEY = "device-key-of-sixteen-or-more"


@pytest.fixture
async def devices(tmp_path: Path) -> Devices:
    kept = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await kept.load()
    return kept


async def test_an_approved_device_gets_its_token_once_and_the_code_is_consumed(devices, tmp_path):
    code, generation = devices.new_code()
    request = devices.request(
        code.lower().replace("-", " "), device_name="Phone", device_key=KEY, scopes=["manage"]
    )
    assert request.fingerprint == pairing.fingerprint(KEY)
    assert devices.poll(request.id, KEY)["state"] == "pending"

    device = await devices.approve(request.id)
    answer = devices.poll(request.id, KEY)
    assert answer["state"] == "approved" and answer["device_id"] == device.id
    token = answer["token"]
    assert "token" not in devices.poll(request.id, KEY)  # Handed over once.
    assert devices.authorize(token) is device and device.scopes == (Scope.MANAGE,)
    assert devices.authorize("another token") is None
    assert generation.state == PairingCodeState.CONSUMED

    # Kept with its token's hash alone, privately, across a restart.
    store = tmp_path / "home" / "settings" / "management.json"
    assert token not in store.read_text() and stat.S_IMODE(store.stat().st_mode) == 0o600
    again = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await again.load()
    assert again.host_id == devices.host_id and again.authorize(token).id == device.id

    await again.revoke(device.id)
    assert again.authorize(token) is None
    assert json.loads(store.read_text())["devices"] == []


async def test_a_request_needs_the_device_key_it_was_made_with(devices):
    code, _ = devices.new_code()
    request = devices.request(code, device_name="Phone", device_key=KEY, scopes=[])
    with pytest.raises(ManagementError, match="No such"):
        devices.poll(request.id, "someone else's key here")
    assert request.scopes == (Scope.MANAGE,)  # None asked for: manage


async def test_rejecting_invalidates_the_code_and_every_request_made_with_it(devices):
    code, generation = devices.new_code()
    first = devices.request(code, device_name="A", device_key=KEY, scopes=[])
    second = devices.request(code, device_name="B", device_key=KEY + "2", scopes=[])
    await devices.reject(first.id)
    assert generation.state == PairingCodeState.INVALIDATED
    assert devices.poll(second.id, KEY + "2")["state"] == "invalidated"
    with pytest.raises(ManagementError) as refused:
        await devices.approve(second.id)
    assert refused.value.code == "pairing_decided"
    with pytest.raises(ManagementError) as refused:
        devices.request(code, device_name="C", device_key=KEY, scopes=[])
    assert refused.value.code == "pairing_unavailable"


async def test_a_new_code_invalidates_the_last_and_its_undecided_requests(devices):
    old, _ = devices.new_code()
    pending = devices.request(old, device_name="A", device_key=KEY, scopes=[])
    devices.new_code()
    assert devices.poll(pending.id, KEY)["state"] == "invalidated"
    with pytest.raises(ManagementError) as refused:
        devices.request(old, device_name="A", device_key=KEY, scopes=[])
    assert refused.value.code == "pairing_refused"  # Not the current code


async def test_wrong_codes_invalidate_the_code_and_expired_ones_lapse(devices):
    _, generation = devices.new_code()
    for _ in range(pairing.CODE_FAILURES):
        with pytest.raises(ManagementError):
            devices.request("WRONG-CODE", device_name="A", device_key=KEY, scopes=[])
    assert generation.state == PairingCodeState.INVALIDATED

    code, generation = devices.new_code()
    request = devices.request(code, device_name="A", device_key=KEY, scopes=[])
    with mock.patch("time.time", return_value=generation.expires_at + 1):
        assert devices.poll(request.id, KEY)["state"] == "expired"
        assert generation.state == PairingCodeState.EXPIRED
        with pytest.raises(ManagementError) as refused:
            await devices.approve(request.id)  # Approval after expiry fails closed.
    assert refused.value.code == "pairing_decided"


async def test_unknown_scopes_and_bad_device_details_are_refused(devices):
    code, _ = devices.new_code()
    for details in (
        {"device_name": "A", "device_key": KEY, "scopes": ["everything"]},
        {"device_name": "", "device_key": KEY, "scopes": []},
        {"device_name": "A", "device_key": "short", "scopes": []},
    ):
        with pytest.raises(ManagementError) as refused:
            devices.request(code, **details)
        assert refused.value.code == "invalid_request"
