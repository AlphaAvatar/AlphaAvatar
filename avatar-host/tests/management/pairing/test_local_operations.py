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
"""Opening and closing the local window, checked by the operation that asked (review of
6690486b, item 5): one reading of the window as it is now proves nothing of an open or a close
whose answer was lost (it may still wait for the decision lock), and a window that ended says how
(its request approved, expired unused, closed), so that neither is taken for the other. A Host
restarted keeps no history: it says it does not know the operation, never that nothing happened.
"""

from __future__ import annotations

import asyncio
import time

import pytest

from alphaavatar.host.service.management.components.devices import Devices, digest
from alphaavatar.host.service.management.components.pairing import Pairing, pairing as module
from alphaavatar.host.service.management.components.pairing.schemas import Replacing
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER, VISITOR
from alphaavatar.host.workspace.schemas import ApplicationPaths

FIRST = "Zm9yLXRoZS10ZXN0LTAwMQ"
SECOND = "Zm9yLXRoZS10ZXN0LTAwMg"
OPEN = "b3Blbi1vcGVyYXRpb24tMQ"
OPEN_AGAIN = "b3Blbi1vcGVyYXRpb24tMg"
CLOSE = "Y2xvc2Utb3BlcmF0aW9uLQ"
BOTH = ["manage", "pair"]


@pytest.fixture
async def devices(tmp_path) -> Devices:
    kept = Devices(ApplicationPaths.from_root(tmp_path / "home"))
    await kept.load()
    return kept


@pytest.fixture
async def pairing(devices) -> Pairing:
    """A Host whose first authorization closed: a device holds ``pair``."""
    made = Pairing(devices)
    local(made, FIRST, "synthetic-device-credential-of-the-first-0000")
    await approve(made, FIRST)
    return made


def local(pairing, request_id, credential):
    return pairing.submit_local(
        VISITOR,
        request_id,
        device_name="A browser",
        scopes=BOTH,
        credential_sha256=digest(credential),
    )


def approve(pairing, request_id):
    shown = pairing._requests[request_id]
    return pairing.approve(
        OWNER,
        request_id,
        comparison_code=shown.comparison_code,
        credential_sha256=shown.credential_sha256,
        scopes=[scope.value for scope in shown.scopes],
    )


async def test_an_open_waiting_for_the_decision_lock_is_pending_though_no_window_is_open_yet(
    pairing,
):
    async with pairing._deciding:  # A decision under way: the open waits for it
        opening = asyncio.create_task(pairing.open_local(OWNER, operation=OPEN))
        await asyncio.sleep(0)
        assert pairing.view(OWNER)["local_window"] is None  # One reading proves nothing
        found = pairing.local_operation(OWNER, OPEN)
        assert (found["state"], found["window"]) == ("pending", None)
    window = await opening
    found = pairing.local_operation(OWNER, OPEN)
    assert found["state"] == "done" and found["kind"] == "open"
    assert found["window"]["generation"] == window.generation and found["window"]["ended"] is None
    assert found["request"] is None


async def test_a_window_whose_request_was_approved_says_so_never_that_it_expired(
    pairing, monkeypatch
):
    await pairing.open_local(OWNER, operation=OPEN)
    local(pairing, SECOND, "synthetic-device-credential-of-the-second-000")
    device = await approve(pairing, SECOND)
    assert pairing.view(OWNER)["local_window"] is None  # Gone from the view once taken
    later = time.time() + module.LOCAL_SECONDS + 1
    monkeypatch.setattr(module.time, "time", lambda: later)
    found = pairing.local_operation(OWNER, OPEN)
    assert found["window"]["ended"] == "taken"
    assert found["request"]["id"] == SECOND and found["request"]["state"] == "approved"
    assert found["request"]["device_id"] == device.id


async def test_a_window_that_took_a_rejected_request_says_so(pairing):
    await pairing.open_local(OWNER, operation=OPEN)
    local(pairing, SECOND, "synthetic-device-credential-of-the-second-000")
    await pairing.reject(OWNER, SECOND)
    found = pairing.local_operation(OWNER, OPEN)
    assert found["request"]["state"] == "rejected"
    assert found["window"]["ended"] is None  # Spent, until its time ends


async def test_a_window_unused_ends_expired_or_closed_and_a_close_is_found_by_its_operation(
    pairing, monkeypatch
):
    await pairing.open_local(OWNER, operation=OPEN)
    later = time.time() + module.LOCAL_SECONDS + 1
    monkeypatch.setattr(module.time, "time", lambda: later)
    expired = pairing.local_operation(OWNER, OPEN)
    assert (expired["window"]["ended"], expired["request"]) == ("expired", None)

    await pairing.open_local(OWNER, operation=OPEN_AGAIN)
    assert await pairing.close_local(OWNER, operation=CLOSE) is None
    assert pairing.local_operation(OWNER, OPEN_AGAIN)["window"]["ended"] == "closed"
    closed = pairing.local_operation(OWNER, CLOSE)
    assert (closed["kind"], closed["state"], closed["window"]) == ("close", "done", None)


async def test_the_same_operation_asked_again_answers_what_it_did_never_a_second_window(pairing):
    window = await pairing.open_local(OWNER, operation=OPEN)
    local(pairing, SECOND, "synthetic-device-credential-of-the-second-000")
    await approve(pairing, SECOND)  # Its window taken
    assert await pairing.open_local(OWNER, operation=OPEN) is window  # Not a new one
    assert pairing.view(OWNER)["local_window"] is None
    with pytest.raises(ManagementError) as other:
        await pairing.close_local(OWNER, operation=OPEN)  # Another kind under the same ID
    assert other.value.code == "request_conflict"


async def test_an_operation_is_the_host_s_own_user_s_and_unknown_after_a_restart(pairing, devices):
    await pairing.open_local(OWNER, operation=OPEN)
    for principal, code in ((VISITOR, "unauthorized"),):
        with pytest.raises(ManagementError) as refused:
            pairing.local_operation(principal, OPEN)
        assert refused.value.code == code
    with pytest.raises(ManagementError) as malformed:
        await pairing.open_local(OWNER, operation="not one")
    assert malformed.value.code == "invalid_request"
    restarted = Pairing(devices)
    with pytest.raises(ManagementError) as unknown:
        restarted.local_operation(OWNER, OPEN)
    assert unknown.value.code == "not_found"


CODE = "Y29kZS1vcGVyYXRpb24tMQ"
CODE_AGAIN = "Y29kZS1vcGVyYXRpb24tMg"


async def test_a_new_code_asked_again_by_its_operation_is_the_same_code_never_a_second(pairing):
    """Stage 2 review of 69161a32, item 3: an invitation whose answer was lost is asked again by
    its operation, which answers the code it made; a reading of the pairing proves nothing."""
    code, made = await pairing.new_code(OWNER, operation=CODE)
    again, same = await pairing.new_code(OWNER, operation=CODE)
    assert (again, same.generation) == (code, made.generation)
    assert pairing.view(OWNER)["code"]["generation"] == made.generation  # Nothing replaced it


async def test_a_new_code_still_waiting_for_the_decision_lock_and_asked_again_makes_one_code(
    pairing,
):
    async with pairing._deciding:  # A decision under way: both wait for it
        first = asyncio.create_task(pairing.new_code(OWNER, operation=CODE))
        second = asyncio.create_task(pairing.new_code(OWNER, operation=CODE))
        await asyncio.sleep(0)
        assert pairing.view(OWNER)["code"] is None  # One reading proves nothing
    (code, made), (again, same) = await asyncio.gather(first, second)
    assert (again, same.generation) == (code, made.generation)


async def test_a_code_its_operation_made_is_answered_as_it_is_now_replaced_or_used(pairing):
    code, made = await pairing.new_code(OWNER, operation=CODE)
    await pairing.new_code(OWNER, operation=CODE_AGAIN)  # Another invitation since
    _, replaced = await pairing.new_code(OWNER, operation=CODE)
    assert replaced.generation == made.generation and replaced.state.value == "invalidated"
    assert pairing.view(OWNER)["code"]["generation"] != made.generation  # The newer one stands

    _, other = await pairing.new_code(OWNER, operation="b3RoZXItY29kZS1vcGVyYQ")
    with pytest.raises(ManagementError) as refused:
        await pairing.open_local(OWNER, operation="b3RoZXItY29kZS1vcGVyYQ")
    assert refused.value.code == "request_conflict"  # One ID, one kind of operation
    assert other.state.value == "active"


async def test_recovering_a_code_never_makes_one_after_a_restart_or_once_it_is_no_longer_kept(
    pairing, devices, monkeypatch
):
    """Review of 4e7903e3, item 1: invitation A's answer lost, the Host restarted, B made since
    with a request waiting for it: recovering A says the Host knows none, and B and its request
    are left as they are. The same once A's operation is no longer kept."""
    await pairing.new_code(OWNER, operation=CODE)
    restarted = Pairing(devices)
    code, made = await restarted.new_code(OWNER, operation=CODE_AGAIN)
    waiting = restarted.submit(
        "d2FpdGluZy1yZXF1ZXN0LQ",
        code=code,
        device_name="Kitchen iPad",
        scopes=["manage"],
        credential_sha256=digest("synthetic-device-credential-of-the-waiting-0"),
    )
    with pytest.raises(ManagementError) as unknown:
        restarted.code_operation(OWNER, CODE)
    assert unknown.value.code == "not_found"
    assert restarted.view(OWNER)["code"] == made.to_dict() | {"state": "active"}
    assert waiting.state.value == "pending"

    monkeypatch.setattr(module, "OPERATIONS_KEPT", 2)
    for kept in ("a2VwdC1vcGVyYXRpb24tMQ", "a2VwdC1vcGVyYXRpb24tMg"):
        await restarted.open_local(OWNER, operation=kept)  # Two later operations: B's not kept
    with pytest.raises(ManagementError) as evicted:
        restarted.code_operation(OWNER, CODE_AGAIN)
    assert evicted.value.code == "not_found"
    assert restarted.view(OWNER)["code"]["generation"] == made.generation  # Still B


async def test_a_code_is_recovered_as_its_operation_made_it_pending_meanwhile(pairing):
    async with pairing._deciding:  # A decision under way: the code waits for it
        making = asyncio.create_task(pairing.new_code(OWNER, operation=CODE))
        await asyncio.sleep(0)
        assert pairing.code_operation(OWNER, CODE).state == "pending"
    code, made = await making
    found = pairing.code_operation(OWNER, CODE)
    assert (found.state, found.code, found.issued.generation) == ("done", code, made.generation)
    await pairing.new_code(OWNER, operation=CODE_AGAIN)
    replaced = pairing.code_operation(OWNER, CODE)
    assert replaced.issued.state.value == "invalidated"  # As it is now


async def test_an_operation_of_another_kind_is_not_a_code_nor_a_window(pairing):
    await pairing.open_local(OWNER, operation=OPEN)
    with pytest.raises(ManagementError) as window:
        pairing.code_operation(OWNER, OPEN)
    assert window.value.code == "not_found"
    await pairing.new_code(OWNER, operation=CODE)
    with pytest.raises(ManagementError) as code:
        pairing.local_operation(OWNER, CODE)
    assert code.value.code == "not_found"


async def test_a_late_creation_never_ends_the_code_made_after_it_nor_its_waiting_request(pairing):
    """Review of df350c15, item 1: A not yet arrived, asked about (no record), B made, a phone
    asking with B; A arriving then is refused, and B and its request stand."""
    with pytest.raises(ManagementError) as nothing:
        pairing.code_operation(OWNER, CODE)  # A not arrived yet: no record, nothing made
    assert nothing.value.code == "not_found"
    code_b, made_b = await pairing.new_code(OWNER, operation=CODE_AGAIN, replacing=Replacing(None))
    waiting = pairing.submit(
        "d2FpdGluZy1yZXF1ZXN0LQ",
        code=code_b,
        device_name="Kitchen iPad",
        scopes=["manage"],
        credential_sha256=digest("synthetic-device-credential-of-the-waiting-0"),
    )
    with pytest.raises(ManagementError) as late:
        await pairing.new_code(OWNER, operation=CODE, replacing=Replacing(None))  # A, late
    assert late.value.code == "pairing_code_changed"
    assert pairing.view(OWNER)["code"]["generation"] == made_b.generation
    assert waiting.state.value == "pending"
    assert pairing.code_operation(OWNER, CODE).state == "failed"  # A ended, not made


async def test_the_other_order_a_first_then_b_made_as_if_a_had_not_arrived_is_refused(pairing):
    _, made_a = await pairing.new_code(OWNER, operation=CODE, replacing=Replacing(None))
    with pytest.raises(ManagementError) as refused:
        await pairing.new_code(OWNER, operation=CODE_AGAIN, replacing=Replacing(None))
    assert refused.value.code == "pairing_code_changed"
    assert pairing.view(OWNER)["code"]["generation"] == made_a.generation  # A stands
    _, made_b = await pairing.new_code(
        OWNER, operation="c2VwYXJhdGUtb3BlcmF0aQ", replacing=Replacing(made_a.generation)
    )
    assert pairing.view(OWNER)["code"]["generation"] == made_b.generation  # Asked knowing A
    again, same = await pairing.new_code(OWNER, operation=CODE, replacing=Replacing(None))
    assert same.generation == made_a.generation  # A's own operation: the code it made, as it is
