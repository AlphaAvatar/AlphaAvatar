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
"""A request ID names one request of one caller, for as long as the Host's record of operations
keeps it, across its restarts: asked again it answers the same operation and never runs it again;
another caller or another request under it is refused; what became of it is read back, and
"never accepted" is said only when the record proves it. A Host that stopped under an operation
says it was interrupted, never that it did not run."""

from __future__ import annotations

import asyncio
import json
import os
import stat
import threading
from pathlib import Path

import pytest

from alphaavatar.host.service.management.components.operations import Operations, requested
from alphaavatar.host.service.management.components.operations.enums import OperationState
from alphaavatar.host.service.management.components.operations.journal import Journal
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.service.management.security.enums import PrincipalKind, Scope
from alphaavatar.host.service.management.security.schemas import Principal

KEY = "UmVxdWVzdC1JRC1PbmUtMA"
OTHER_KEY = "UmVxdWVzdC1JRC1Ud28tMA"
PHONE = Principal(PrincipalKind.DEVICE, "phone", (Scope.MANAGE,))
TABLET = Principal(PrincipalKind.DEVICE, "tablet", (Scope.MANAGE,))
PAIR_ONLY = Principal(PrincipalKind.DEVICE, "watch", (Scope.PAIR,))


def asking(principal=OWNER, key=KEY, body=None):
    return requested(principal, key, "configs.check", body or {"target": "demo", "overrides": []})


async def accept(operations: Operations, request, work, kind="config.check"):
    return await operations.start(kind, work, target={"t": 1}, request=request)


async def answer(progress):
    return {"answer": 42}


def recorded(directory: Path) -> dict[str, dict]:
    files = {}
    for path in directory.glob("*.json"):
        if path.name not in ("journal.json", "ended.json"):
            files[path.stem] = json.loads(path.read_text())["operation"]
    return files


@pytest.fixture
def record(tmp_path: Path) -> Path:
    return tmp_path / "settings" / "host" / "operations"


async def loaded(record: Path, **bounds) -> Operations:
    operations = Operations(**bounds)
    await operations.load(record)
    return operations


async def test_a_request_asked_again_answers_its_operation_and_runs_it_once(record):
    operations = await loaded(record)
    runs = []

    async def work(progress):
        runs.append(1)
        return {"answer": len(runs)}

    first = await accept(operations, asking(), work)
    again = await accept(operations, asking(), work)
    assert again is first
    await operations.settled(first)
    after = await accept(operations, asking(), work)  # Ended, it is still the same one.
    assert after is first and runs == [1] and first.result == {"answer": 1}

    # Two at once: one operation, as accepting is one at a time.
    both = await asyncio.gather(
        accept(operations, asking(key=OTHER_KEY), work),
        accept(operations, asking(key=OTHER_KEY), work),
    )
    assert both[0] is both[1] and both[0] is not first
    await operations.aclose()


async def test_a_request_id_of_another_caller_or_another_request_is_refused_and_nothing_runs(
    record,
):
    operations = await loaded(record)
    started = await accept(operations, asking(PHONE), answer)

    for refused_request in (
        asking(TABLET),  # Another device
        asking(OWNER),  # The Host's own user
        asking(PHONE, body={"target": "other", "overrides": []}),  # Another request
        requested(PHONE, KEY, "doctor.run", {"target": "demo", "overrides": []}),
    ):
        with pytest.raises(ManagementError) as refused:
            await accept(operations, refused_request, answer)
        assert refused.value.code == "request_conflict"
        assert refused.value.result == {"operation": started.id}
    assert [o.id for o in operations.recent()] == [started.id]

    # A body's defaults count as given: the same request parsed alike is the same request.
    assert asking(PHONE) == asking(PHONE, body={"overrides": [], "target": "demo"})
    with pytest.raises(ManagementError, match="22 base64url"):
        requested(PHONE, "short", "configs.check", {})
    await operations.aclose()


async def test_an_operation_is_written_down_before_it_is_answered_and_its_end_too(record):
    operations = await loaded(record)
    gate = asyncio.Event()

    async def gated(progress):
        await gate.wait()
        return {"done": True}

    operation = await accept(operations, asking(PHONE), gated)
    # Answered: its record is on disk already, the request with it; private.
    stored = recorded(record)[operation.id]
    assert stored["state"] == "queued" and stored["request"]["key"] == KEY
    assert (
        stored["request"]["caller"] == "device:phone"
        and len(stored["request"]["fingerprint"]) == 64
    )
    assert stat.S_IMODE(os.stat(record).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(record / f"{operation.id}.json").st_mode) == 0o600

    gate.set()
    await operations.settled(operation)
    await operations.aclose()
    stored = recorded(record)[operation.id]
    assert stored["state"] == "succeeded" and stored["result"] == {"done": True}


async def test_after_a_restart_a_request_finds_its_operation_and_one_cut_short_is_interrupted(
    record,
):
    first = await loaded(record)
    ended = await accept(first, asking(PHONE), answer)
    await first.settled(ended)
    hanging = await accept(first, asking(PHONE, key=OTHER_KEY), lambda p: asyncio.sleep(60))
    position = first.journal

    # As after a kill: the next Host reads the record while nothing settled the one under way.
    second = await loaded(record)
    again = second.get(ended.id)
    assert again.state == OperationState.SUCCEEDED and again.result == {"answer": 42}
    cut = second.get(hanging.id)
    assert cut.state == OperationState.INTERRUPTED and cut.error["code"] == "interrupted"
    assert cut.to_dict()["cancellable"] is False
    assert recorded(record)[hanging.id]["state"] == "interrupted"

    # Asked again, neither runs again; the same request ID for something else is refused.
    async def never(progress):
        raise AssertionError("ran again")

    assert await accept(second, asking(PHONE), never) is again
    assert await accept(second, asking(PHONE, key=OTHER_KEY), never) is cut
    with pytest.raises(ManagementError, match="another request"):
        await accept(second, asking(TABLET), never)

    # The record goes on where it was: the same epoch, later sequences.
    assert second.journal.epoch == position.epoch
    assert second.journal.sequence == position.sequence
    looked = second.lookup(PHONE, OTHER_KEY)
    assert looked["found"] == "operation" and looked["operation"]["state"] == "interrupted"
    await second.aclose()
    await first.aclose()  # The first Host's leftover work, ended for the test


async def test_an_ended_operation_is_kept_whole_then_without_its_result_then_forgotten(record):
    operations = await loaded(record, keep=1, forget=1)
    keys = ["A" * 21 + str(index) for index in range(3)]
    ran = []
    for key in keys:
        operation = await accept(operations, asking(key=key), answer)
        await operations.settled(operation)
        ran.append(operation)
    await operations.aclose()  # Every write done

    # The newest whole; the one before kept ended, without its result; the oldest forgotten.
    newest, ended, oldest = (operations.lookup(OWNER, key) for key in reversed(keys))
    assert newest["found"] == "operation" and newest["operation"]["result"] == {"answer": 42}
    assert ended["found"] == "ended" and ended["ended"]["state"] == "succeeded"
    assert "result" not in ended["ended"] and ended["ended"]["key"] == keys[1]
    assert oldest == {**oldest, "found": "none", "operation": None, "ended": None}

    # A repeat of the ended one runs nothing and says how it ended; reading it by ID too.
    with pytest.raises(ManagementError) as refused:
        await accept(operations, asking(key=keys[1]), answer)
    assert refused.value.code == "operation_ended"
    assert refused.value.result["ended"]["id"] == ran[1].id
    with pytest.raises(ManagementError) as missing:
        operations.find(OWNER, ran[1].id)
    assert missing.value.code == "not_found" and missing.value.result["ended"]["id"] == ran[1].id

    # Forgotten: the record says how far it reaches; the files hold the same after a restart.
    assert operations.journal.forgotten_through == ran[0].sequence
    assert set(recorded(record)) == {ran[2].id}
    again = await loaded(record, keep=1, forget=1)
    assert again.lookup(OWNER, keys[1])["found"] == "ended"
    assert again.lookup(OWNER, keys[0])["found"] == "none"
    assert again.journal == operations.journal


async def test_none_proves_never_accepted_only_against_an_earlier_reading_of_the_same_record(
    record,
):
    operations = await loaded(record, keep=1, forget=1)
    before = operations.journal
    # Never sent: none, and the record forgot nothing since the reading: never accepted.
    unknown = operations.lookup(OWNER, KEY)
    assert unknown["found"] == "none"
    assert unknown["journal"]["epoch"] == before.epoch
    assert unknown["journal"]["forgotten_through"] <= before.sequence

    # Three more accepted and ended meanwhile: what a reading from before would need is gone.
    for index in range(3):
        operation = await accept(operations, asking(key="B" * 21 + str(index)), answer)
        await operations.settled(operation)
    after = operations.lookup(OWNER, KEY)["journal"]
    assert after["forgotten_through"] > before.sequence  # Not known: it may have been forgotten
    await operations.aclose()


async def test_a_record_that_cannot_be_read_is_set_aside_and_proves_nothing_after(record):
    operations = await loaded(record)
    operation = await accept(operations, asking(), answer)
    await operations.settled(operation)
    await operations.aclose()
    before = operations.journal
    (record / f"{operation.id}.json").write_text("{not json")

    again = await loaded(record)
    assert (record / f"{operation.id}.json.unreadable").exists()
    assert again.get(operation.id) is None
    # A new epoch: no reading from before proves anything, so a lost answer is never taken for
    # a request never accepted.
    assert again.journal.epoch != before.epoch
    assert again.lookup(OWNER, KEY)["found"] == "none"


async def test_an_operation_that_cannot_be_written_down_is_refused_and_never_runs(record):
    operations = await loaded(record)
    record.chmod(0o500)  # Read only: nothing new can be written
    runs = []

    async def work(progress):
        runs.append(1)

    try:
        with pytest.raises(ManagementError) as refused:
            await accept(operations, asking(), work)
    finally:
        record.chmod(0o700)
    assert refused.value.code == "operations_unavailable"
    await asyncio.sleep(0.05)
    assert runs == [] and operations.recent() == []
    assert operations.lookup(OWNER, KEY)["found"] == "none"  # Not accepted, so not kept
    started = await accept(operations, asking(), work)  # Writable again: this one runs
    await operations.settled(started)
    assert runs == [1]
    await operations.aclose()


async def test_reading_back_needs_the_scope_operations_need(record):
    operations = await loaded(record)
    await accept(operations, asking(PHONE), answer)
    assert operations.lookup(TABLET, KEY)["found"] == "operation"  # Any manager reads it
    with pytest.raises(ManagementError) as refused:
        operations.lookup(PAIR_ONLY, KEY)
    assert refused.value.code == "forbidden"
    anyone = Principal(PrincipalKind.ANONYMOUS)
    with pytest.raises(ManagementError) as refused:
        operations.lookup(anyone, KEY)
    assert refused.value.code == "unauthorized"
    await operations.aclose()


async def test_an_operation_accepted_as_the_host_closes_is_recorded_canceled_never_begun(
    record, monkeypatch
):
    operations = await loaded(record)
    release, saving = threading.Event(), Journal.save

    def slow(journal, operation_id, stored):
        release.wait(5)
        saving(journal, operation_id, stored)

    monkeypatch.setattr(Journal, "save", slow)
    runs = []

    async def work(progress):
        runs.append(1)

    starting = asyncio.create_task(accept(operations, asking(), work))
    await asyncio.sleep(0.05)  # Its record being written
    closing = asyncio.create_task(operations.aclose())
    await asyncio.sleep(0.05)
    release.set()
    operation = await starting
    await closing

    assert operation.state == OperationState.CANCELED and runs == []
    assert operation.error["message"] == "the Host is stopping"
    assert recorded(record)[operation.id]["state"] == "canceled"


async def test_a_cancel_and_the_work_s_end_settle_one_way_and_a_late_cancel_is_refused(record):
    operations = await loaded(record)
    finish = asyncio.get_running_loop().create_future()

    async def work(progress):
        return await finish

    operation = await accept(operations, asking(), work)
    await asyncio.sleep(0)  # Its work waits
    finish.set_result({"done": True})  # Its end and a cancel, in the same turn of the loop
    operations.cancel(OWNER, operation.id)
    await operations.settled(operation)
    # One end, said as it is: canceled before its work saw its answer, or succeeded with it.
    assert operation.state in (OperationState.CANCELED, OperationState.SUCCEEDED)
    assert (operation.result == {"done": True}) == (operation.state == OperationState.SUCCEEDED)
    with pytest.raises(ManagementError) as late:
        operations.cancel(OWNER, operation.id)
    assert late.value.code == "operation_ended"
    await operations.aclose()
    assert recorded(record)[operation.id]["state"] == operation.state.value
