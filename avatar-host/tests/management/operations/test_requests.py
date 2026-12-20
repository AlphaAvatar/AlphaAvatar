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
import shutil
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


async def test_a_stop_after_any_write_leaves_every_accepted_operation_kept_or_forgotten_on_disk(
    record, tmp_path
):
    # Review of 3f5fa63, P2: prunes queued behind one another wrote the ended list of a later
    # prune while only an earlier one's horizon: an operation removed from the list, its horizon
    # not written, read after a stop as never accepted. Every write here is a possible stop.
    snapshots: list[Path] = []
    accepted = []
    with pytest.MonkeyPatch.context() as patching:
        for name in ("save", "save_state", "save_ended", "remove"):
            original = getattr(Journal, name)

            def snapshotted(journal, *args, _original=original):
                _original(journal, *args)
                copy = tmp_path / f"snapshot-{len(snapshots)}"
                shutil.copytree(record, copy)
                snapshots.append(copy)

            patching.setattr(Journal, name, snapshotted)

        operations = await loaded(record, keep=1, forget=1)
        for round_ in range(3):
            gate = asyncio.Event()

            async def gated(progress, gate=gate):
                await gate.wait()

            batch = [
                await accept(operations, asking(key=f"{'R' * 19}{round_}{index:02d}"), gated)
                for index in range(3)
            ]
            accepted += batch
            gate.set()  # They end in one turn of the loop: their writes queue behind each other
            for operation in batch:
                await operations.settled(operation)
        await operations.aclose()

    assert len(snapshots) > 10
    for snapshot in snapshots:
        after = await loaded(snapshot)
        for operation in accepted:
            if operation.sequence > after.journal.sequence:
                continue  # Not accepted yet at this point
            found = after.lookup(OWNER, operation.request.key)["found"]
            assert found != "none" or after.journal.forgotten_through >= operation.sequence, (
                snapshot.name,
                operation.sequence,
            )
        await after.aclose()


def reading_of(operations: Operations) -> str:
    return f"{operations.journal.epoch}:{operations.journal.sequence}"


def against(reading, key=KEY, principal=OWNER):
    return requested(principal, key, "configs.check", {"target": "demo", "overrides": []}, reading)


async def test_a_copy_arriving_once_the_record_moved_past_its_reading_never_runs_it_twice(record):
    # Review of 3f5fa63, P2: "never accepted" was proved, then the original arrived late, ran
    # and was forgotten; the copy sent again ran it a second time. Every copy carries the
    # reading it was asked against, checked where repeats are.
    operations = await loaded(record, keep=1, forget=1)
    reading = reading_of(operations)
    runs = []

    async def counted(progress):
        runs.append(1)

    late = await accept(operations, against(reading), counted)  # Its record still proves it
    await operations.settled(late)
    for index in range(3):  # Others end meanwhile, and the record forgets the original
        other = await accept(operations, asking(key=f"{'O' * 21}{index}"), answer)
        await operations.settled(other)
    assert operations.lookup(OWNER, KEY)["found"] == "none"

    with pytest.raises(ManagementError) as refused:
        await accept(operations, against(reading), counted)
    assert refused.value.code == "request_expired"
    assert refused.value.result == {"journal": operations.journal.to_dict()}
    assert runs == [1] and operations.lookup(OWNER, KEY)["found"] == "none"

    # Against a reading taken now, a new request runs; against another record's, none does.
    fresh = await accept(operations, against(reading_of(operations), key=OTHER_KEY), counted)
    await operations.settled(fresh)
    assert runs == [1, 1]
    elsewhere = f"{'0' * 16}:{operations.journal.sequence}"
    with pytest.raises(ManagementError, match="cannot be told"):
        await accept(operations, against(elsewhere, key="E" * 22), counted)
    assert runs == [1, 1]
    await operations.aclose()


async def test_a_reading_is_part_of_its_request_and_has_one_form(record):
    operations = await loaded(record)
    reading = reading_of(operations)
    started = await accept(operations, against(reading), answer)
    # The same request ID with another reading is another request.
    with pytest.raises(ManagementError) as refused:
        await accept(operations, against(f"{operations.journal.epoch}:9"), answer)
    assert refused.value.code == "request_conflict"
    # Asked again with its own reading, even after the record moved on: the same operation.
    assert await accept(operations, against(reading), answer) is started

    for bad in ("nope", f"{operations.journal.epoch}:-1", f"{operations.journal.epoch}:01", ":1"):
        with pytest.raises(ManagementError, match="<epoch>:<sequence>"):
            against(bad)
    with pytest.raises(ManagementError, match="belongs to a request ID"):
        requested(OWNER, None, "configs.check", {}, reading)
    await operations.aclose()


async def test_a_reading_taken_after_a_failed_write_never_goes_back_with_a_restart(record):
    # Review of fca03d7, P2: a failed write still raised the sequence a reading gives; rebuilt
    # from disk after a restart it went back, so a request asked against the earlier reading
    # passed after it ran and was forgotten, and ran twice.
    operations = await loaded(record, keep=1, forget=1)
    record.chmod(0o500)  # The record cannot be written: the operation is refused
    try:
        with pytest.raises(ManagementError, match="cannot record"):
            await accept(operations, asking(key=OTHER_KEY), answer)
    finally:
        record.chmod(0o700)
    reading = reading_of(operations)  # As a client reads it now
    before = operations.journal
    await operations.aclose()

    restarted = await loaded(record, keep=1, forget=1)
    assert restarted.journal.epoch == before.epoch
    assert restarted.journal.sequence >= before.sequence  # Never back within its epoch
    runs = []

    async def counted(progress):
        runs.append(1)

    first = await accept(restarted, against(reading), counted)
    await restarted.settled(first)
    for index in range(3):  # Then it is forgotten
        other = await accept(restarted, asking(key=f"{'P' * 21}{index}"), answer)
        await restarted.settled(other)
    with pytest.raises(ManagementError) as refused:
        await accept(restarted, against(reading), counted)
    assert refused.value.code == "request_expired" and runs == [1]
    await restarted.aclose()


async def test_a_record_a_failed_write_left_never_takes_the_request_from_its_retry(record):
    # Review of 687d560, P2: a first acceptance's file was written but its write failed after
    # (the directory's flush) and could not be removed; the retry under the same request ID
    # succeeded and later was kept ended; after a restart the leftover took the request ID back,
    # read as interrupted, and a repeat answered it.
    operations = await loaded(record, keep=1, forget=8)
    leftover: list[str] = []
    with pytest.MonkeyPatch.context() as patching:
        saving = Journal.save

        def flush_fails(journal, operation_id, stored):
            saving(journal, operation_id, stored)  # Replaced on disk
            leftover.append(operation_id)
            raise OSError("the directory could not be flushed")

        def cannot_remove(journal, operation_id):
            raise OSError("the leftover could not be removed")

        patching.setattr(Journal, "save", flush_fails)
        patching.setattr(Journal, "remove", cannot_remove)
        with pytest.raises(ManagementError, match="cannot record"):
            await accept(operations, asking(), answer)
    assert (record / f"{leftover[0]}.json").exists()

    # The storage back: the same request ID asked again runs, ends, and is kept ended.
    retried = await accept(operations, asking(), answer)
    await operations.settled(retried)
    assert retried.sequence > 1
    newer = await accept(operations, asking(key=OTHER_KEY), answer)
    await operations.settled(newer)
    before = operations.lookup(OWNER, KEY)
    assert before["found"] == "ended" and before["ended"]["state"] == "succeeded"
    await operations.aclose()

    restarted = await loaded(record, keep=1, forget=8)
    after = restarted.lookup(OWNER, KEY)
    assert after["found"] == "ended" and after["ended"]["id"] == retried.id
    assert after["ended"]["state"] == "succeeded"
    assert restarted.get(leftover[0]) is None and not (record / f"{leftover[0]}.json").exists()
    with pytest.raises(ManagementError) as repeated:  # Asked again: its own end, nothing run
        await accept(restarted, asking(), answer)
    assert repeated.value.code == "operation_ended"
    assert repeated.value.result["ended"]["id"] == retried.id
    assert restarted.journal.sequence >= newer.sequence
    await restarted.aclose()


async def test_a_record_a_failed_write_left_alone_reads_as_interrupted_after_a_restart(record):
    operations = await loaded(record)
    with pytest.MonkeyPatch.context() as patching:
        saving = Journal.save

        def flush_fails(journal, operation_id, stored):
            saving(journal, operation_id, stored)
            raise OSError("the directory could not be flushed")

        def cannot_remove(journal, operation_id):
            raise OSError("the leftover could not be removed")

        patching.setattr(Journal, "save", flush_fails)
        patching.setattr(Journal, "remove", cannot_remove)
        with pytest.raises(ManagementError, match="cannot record"):
            await accept(operations, asking(), answer)
    await operations.aclose()

    # Nothing asked again: what it left is all the record has of it, and whether it ran cannot
    # be told from the record, so it reads as interrupted, never as succeeded or never accepted.
    restarted = await loaded(record)
    looked = restarted.lookup(OWNER, KEY)
    assert looked["found"] == "operation" and looked["operation"]["state"] == "interrupted"
    await restarted.aclose()


async def test_an_end_a_summary_kept_is_never_hidden_by_a_whole_record_that_missed_its_end(record):
    # Review of e36d5d9, P2: an operation's end was not written to its whole record, a prune
    # then kept its summary (succeeded) and could not remove the whole one (still queued);
    # after a restart the whole one won, read as interrupted.
    operations = await loaded(record, keep=1, forget=8)
    with pytest.MonkeyPatch.context() as patching:
        saving = Journal.save

        def end_not_written(journal, operation_id, stored):
            if stored["state"] != "queued" and stored["request"]["key"] == KEY:
                raise OSError("its end could not be written")
            saving(journal, operation_id, stored)

        def cannot_remove(journal, operation_id):
            raise OSError("the whole record could not be removed")

        patching.setattr(Journal, "save", end_not_written)
        patching.setattr(Journal, "remove", cannot_remove)
        ran = await accept(operations, asking(), answer)
        await operations.settled(ran)
        newer = await accept(operations, asking(key=OTHER_KEY), answer)
        await operations.settled(newer)  # The first given up: its summary kept, its file not
        await operations.aclose()
    assert recorded(record)[ran.id]["state"] == "queued"
    ended = json.loads((record / "ended.json").read_text())["ended"]
    assert [item["state"] for item in ended if item["id"] == ran.id] == ["succeeded"]

    restarted = await loaded(record, keep=1, forget=8)
    looked = restarted.lookup(OWNER, KEY)
    assert looked["found"] == "ended" and looked["ended"]["id"] == ran.id
    assert looked["ended"]["state"] == "succeeded"
    assert restarted.get(ran.id) is None and not (record / f"{ran.id}.json").exists()
    with pytest.raises(ManagementError) as found:  # Read by its ID: its end, its result gone
        restarted.find(OWNER, ran.id)
    assert found.value.result["ended"]["state"] == "succeeded"
    with pytest.raises(ManagementError) as repeated:
        await accept(restarted, asking(), answer)
    assert repeated.value.code == "operation_ended"
    await restarted.aclose()


async def test_an_operation_whose_whole_record_holds_its_end_is_kept_whole_beside_its_summary(
    record,
):
    # A stop between writing the summary and removing the whole record: both hold its end,
    # and the whole one keeps its result.
    operations = await loaded(record, keep=1, forget=8)
    with pytest.MonkeyPatch.context() as patching:

        def cannot_remove(journal, operation_id):
            raise OSError("the whole record could not be removed")

        patching.setattr(Journal, "remove", cannot_remove)
        ran = await accept(operations, asking(), answer)
        await operations.settled(ran)
        newer = await accept(operations, asking(key=OTHER_KEY), answer)
        await operations.settled(newer)
        await operations.aclose()

    restarted = await loaded(record, keep=8, forget=8)
    looked = restarted.lookup(OWNER, KEY)
    assert looked["found"] == "operation" and looked["operation"]["state"] == "succeeded"
    assert looked["operation"]["result"] == {"answer": 42}
    await restarted.aclose()
