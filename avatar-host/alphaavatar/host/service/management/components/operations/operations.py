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
"""Long operations of the Host management service: one record each, from accepted to a
terminal state, whoever asked for it and however it ends.

A record says what runs (``kind``, ``target``), where it is (``phase``, ``progress`` when the
work can count), and how it ended: ``succeeded`` with its result, ``failed`` with a stable code
and a message safe to show, ``canceled``, or ``interrupted`` when the Host stopped without
settling it. Asking to cancel marks ``cancel_requested``; only the work settling makes it
``canceled``, so a caller never mistakes the request for the end. Each change raises
``revision``, which ``wait`` blocks on. The work belongs to the Host: a caller leaving, or its
connection ending, changes nothing.

A request ID names what a caller asked for. Asked again by the same caller for the same thing, it
answers the operation it started, whatever that operation's state; for another caller or another
request it is refused (``request_conflict``) and nothing runs. ``start`` accepts one request
at a time, to its end once begun: the repeat check, the caller's own check, then the operation
recorded before its work begins and before anyone is answered.

With its record (``load``), operations and their request IDs outlive the Host. Ended ones are kept
whole up to ``keep``, then without their result up to ``forget``; ``journal`` says how far back
the record goes, so a caller can tell an operation never accepted from one no longer kept.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import secrets
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from functools import partial
from typing import TYPE_CHECKING, Any

from alphaavatar.core.log.records import Redactor

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from .enums import OperationState
from .journal import Journal
from .schemas import EndedOperation, JournalPosition, Operation, OperationRequest

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path

    from ...security.schemas import Principal

logger = logging.getLogger(__name__)

REQUEST_KEY = re.compile(r"[A-Za-z0-9_-]{22}")  # A request ID: 128 bits, base64url, the caller's
READING = re.compile(r"([0-9a-f]{16}):(0|[1-9][0-9]{0,17})")  # The record's epoch and sequence
INTERRUPTED = {
    "code": "interrupted",
    "message": "The Host stopped before this operation ended: what it changed is not known; "
    "read what it acts on as it is now",
}


class Progress:
    """What running work reports about itself: its phase, and its count when it has one."""

    def __init__(self, operation: Operation, change: Callable[..., None]) -> None:
        self._operation = operation
        self._change = change

    @property
    def operation(self) -> Operation:
        return self._operation

    def phase(self, name: str) -> None:
        self._change(phase=name, progress=None)

    def count(self, completed: int, total: int | None, unit: str, item: str | None = None) -> None:
        """``completed`` of ``total`` in ``unit``, ``item`` the one it is at (None: none named)."""
        progress = {"completed": completed, "total": total, "unit": unit, "item": item}
        self._change(progress=progress)

    def _checks(self) -> dict[str, Any]:
        return self._operation.checks or {"total": None, "sequence": 0, "items": []}

    def checks_total(self, total: int) -> None:
        """How many checks the work runs, once it knows."""
        self._change(checks=self._checks() | {"total": total})

    def check(self, item: dict[str, Any]) -> None:
        """One of the work's checks as it now stands (its ``id``, its ``sequence``): in place of
        its earlier state, where it was first reported; one older than the state it has is not
        taken."""
        checks = self._checks()
        items = {found["id"]: found for found in checks["items"]}
        if (known := items.get(item["id"])) is not None and known["sequence"] >= item["sequence"]:
            return
        items[item["id"]] = item
        sequence = max(checks["sequence"], item["sequence"])
        self._change(checks=checks | {"sequence": sequence, "items": list(items.values())})


Work = Callable[[Progress], Awaitable[Any]]


def requested(
    principal: Principal,
    key: str | None,
    endpoint: str,
    body: Any,
    reading: str | None = None,
    params: Mapping[str, str] | None = None,
) -> OperationRequest | None:
    """The request ID ``key`` a caller named, with who calls, the reading of the Host's record
    it was asked against (``reading``: ``<epoch>:<sequence>``, the same on every attempt) and
    the SHA-256 of what it asks (the endpoint, what its path names, ``params``, such as the file
    a text is saved as, its body as parsed, defaults included, and the reading): what a repeat
    is compared with, so that the same ID and body for another target is another request. An
    endpoint whose path names nothing is hashed as before paths were. Only the hash is kept,
    whatever the body holds."""
    if key is None:
        if reading is not None:
            raise ManagementError("invalid_request", "A reading belongs to a request ID")
        return None
    if not REQUEST_KEY.fullmatch(key):
        raise ManagementError("invalid_request", "A request ID is 22 base64url characters")
    read = None
    if reading is not None:
        if (matched := READING.fullmatch(reading)) is None:
            raise ManagementError("invalid_request", "A reading is <epoch>:<sequence>")
        read = (matched[1], int(matched[2]))

    caller = principal.kind.value
    if principal.device_id is not None:
        caller = f"device:{principal.device_id}"
    asked = {"endpoint": endpoint, "body": body, "reading": list(read) if read else None}
    if params:
        asked["params"] = dict(params)
    text = json.dumps(asked, sort_keys=True, separators=(",", ":"))
    return OperationRequest(caller, key, hashlib.sha256(text.encode()).hexdigest(), read)


async def to_its_end[Result](blocking: Callable[..., Result], *arguments: Any) -> Result:
    """``blocking`` run off the event loop to its end, whatever cancels its caller meanwhile,
    the Host closing included: a thread is never stopped by canceling the task awaiting it, so
    work that changes files, once begun, is waited for, and the operation ends as what that
    work did (its result, or its failure), never as canceled while its writes go on."""
    running = asyncio.ensure_future(asyncio.to_thread(blocking, *arguments))
    while True:
        try:
            return await asyncio.shield(running)
        except asyncio.CancelledError:
            if running.done():
                return running.result()


class Operations:
    """Every long operation of one Host: started here, awaited here, closed with the Host."""

    def __init__(self, *, keep: int = 64, forget: int = 1024) -> None:
        # How many ended operations stay whole, then without their result; what redacts
        # their messages.
        self._keep, self._forget = keep, forget
        self._redact = Redactor()

        # The operations kept whole, newest last; the ended ones kept without their result,
        # oldest first; the tasks of those still running; each request ID's operation.
        self._records: OrderedDict[str, Operation] = OrderedDict()
        self._ended: OrderedDict[str, EndedOperation] = OrderedDict()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._keys: dict[str, Operation | EndedOperation] = {}

        # The record kept across restarts (none until loaded: memory only) and where it stands;
        # what serializes accepting and the record's writes; the work on the record under way.
        self._journal: Journal | None = None
        self._epoch = secrets.token_hex(8)
        # The newest sequence published (``journal``), only ever one whose operation the record
        # holds, so that a restart rebuilds at least as much; and the newest given out, never
        # given again in this process, written or not.
        self._sequence = 0
        self._issued = 0
        self._forgotten = 0
        self._recorded_through = 0  # The horizon as the record holds it
        self._accepting = asyncio.Lock()
        self._writing = asyncio.Lock()
        self._writes: set[asyncio.Task[None]] = set()

        # Lifecycle: what waiters block on, whether the Host is closing, and why no new work is
        # accepted meanwhile (a restart's, from its acceptance until it ends; None: accepted).
        self._changed = asyncio.Condition()
        self._closing = False
        self._draining: str | None = None

    @property
    def journal(self) -> JournalPosition:
        return JournalPosition(self._epoch, self._sequence, self._forgotten)

    @staticmethod
    def _observe(task: asyncio.Future[Any]) -> None:
        if not task.cancelled():
            task.exception()

    def _notify(self) -> None:
        async def notify() -> None:
            async with self._changed:
                self._changed.notify_all()

        # Waiters are woken on the loop; a change made from work never blocks on them.
        task = asyncio.get_running_loop().create_task(notify())
        task.add_done_callback(self._observe)

    def _change(self, operation: Operation, **values: Any) -> None:
        for name, value in values.items():
            setattr(operation, name, value)
        operation.revision += 1
        self._notify()

    def _canceled(self) -> dict[str, str]:
        reason = "the Host is stopping" if self._closing else "canceled on request"
        return {"code": "canceled", "message": reason}

    """Record"""

    async def _locked(self, work: Callable[[], Awaitable[None]]) -> None:
        # One write at a time, its snapshot taken under the lock: the last holds the latest.
        async with self._writing:
            await work()

    async def _write(self, work: Callable[[], Awaitable[None]]) -> None:
        """Run ``work`` on the record, alone, to the end however the caller is canceled; a
        failure is the caller's."""
        task = asyncio.ensure_future(self._locked(work))
        self._writes.add(task)
        task.add_done_callback(self._writes.discard)
        await asyncio.shield(task)

    async def _saved(self, operation: Operation) -> None:
        if self._journal is not None:
            await asyncio.to_thread(self._journal.save, operation.id, operation.stored())

    async def _unwritten(self, operation: Operation) -> None:
        if self._journal is None:
            return
        try:
            await asyncio.to_thread(self._journal.remove, operation.id)
        except OSError as error:
            logger.error("Cannot remove a partial record id=%s error=%r", operation.id, error)

    async def _save(self, operation: Operation) -> None:
        """The operation as it is now, written; a failure is logged: it runs on regardless."""
        if self._journal is None:
            return
        try:
            await self._write(lambda: self._saved(operation))
        except Exception as error:
            logger.error("Cannot record operation id=%s error=%r", operation.id, error)

    def _prune(self) -> tuple[list[Operation], list[EndedOperation]]:
        """Keep the newest ended operations whole, the longest ended first given up, then
        forget the oldest of those kept without their result: what was given up and forgotten.
        One that just ended stays whole, however long ago it started, for whoever waits on it."""
        ended = sorted(
            (record for record in self._records.values() if record.terminal),
            key=lambda record: record.ended_at or 0.0,
        )
        given_up = ended[: max(0, len(ended) - self._keep)]
        for record in given_up:
            del self._records[record.id]
            self._ended[record.id] = summary = record.ended()
            if record.request is not None and self._keys.get(record.request.key) is record:
                self._keys[record.request.key] = summary

        forgotten = []
        while len(self._ended) > self._forget:
            _, summary = self._ended.popitem(last=False)
            forgotten.append(summary)
            if summary.request is not None and self._keys.get(summary.request.key) is summary:
                del self._keys[summary.request.key]
            self._forgotten = max(self._forgotten, summary.sequence)
        return given_up, forgotten

    async def _pruning(self, given_up: list[Operation]) -> None:
        """Write the ended operations as they are now, then remove the files ``given_up``. One
        snapshot, taken under the lock, holds both the horizon and the ended ones; the horizon
        is written first whenever it moved past what the record holds, whichever prune moved
        it: a stop between two steps leaves every accepted operation kept in some form, or at
        or below the horizon on disk, never neither."""
        assert self._journal is not None
        journal, epoch, through = self._journal, self._epoch, self._forgotten
        kept = list(self._ended.values())
        if through > self._recorded_through:
            await asyncio.to_thread(journal.save_state, epoch, through)
            self._recorded_through = through
        await asyncio.to_thread(journal.save_ended, kept)
        for record in given_up:
            await asyncio.to_thread(journal.remove, record.id)

    async def _pruned(self, given_up: list[Operation], forgotten: list[EndedOperation]) -> None:
        if self._journal is None or not (given_up or forgotten):
            return
        try:
            await self._write(lambda: self._pruning(given_up))
        except Exception as error:
            logger.error("Cannot record ended operations error=%r", error)

    async def _recorded(
        self, operation: Operation, given_up: list[Operation], forgotten: list[EndedOperation]
    ) -> None:
        await self._save(operation)
        await self._pruned(given_up, forgotten)

    def _spawn(self, work: Awaitable[Any]) -> asyncio.Future[Any]:
        """Work on the record that runs to its end whoever awaits it; ``aclose`` waits for it."""
        task = asyncio.ensure_future(work)
        self._writes.add(task)
        task.add_done_callback(self._writes.discard)
        task.add_done_callback(self._observe)
        return task

    def _settle(self, operation: Operation) -> asyncio.Future[Any]:
        """An operation that just ended: the kept ones pruned at once, then both written, to the
        end whatever cancels its caller."""
        given_up, forgotten = self._prune()
        return self._spawn(self._recorded(operation, given_up, forgotten))

    async def _dropping(self, dropped: list[Operation]) -> None:
        """Remove the records ``dropped`` from the record: the ended ones as they are now, then
        their files."""
        assert self._journal is not None
        await asyncio.to_thread(self._journal.save_ended, list(self._ended.values()))
        for record in dropped:
            await asyncio.to_thread(self._journal.remove, record.id)

    async def load(self, directory: Path) -> None:
        """Read the Host's record and keep it from now on. An operation it holds that had not
        ended is ``interrupted``: the Host that ran it stopped without settling it, so whether
        its work changed anything is not known.

        An operation kept both whole and ended is its whole record when that has ended, else
        its summary: a whole record that never had its end written never hides the end a
        summary kept.

        Each request ID is its newest record's, kept whole or ended. A request ID is accepted
        once while any record of it is kept, so an older record under the same ID can only be
        what an acceptance left when its write failed and could not be undone: its caller was
        refused, it never ran, and the retry that followed is the request's. It is dropped from
        the record, never taken for the request (nor counted interrupted)."""
        journal = Journal(directory)
        contents = await asyncio.to_thread(journal.load)
        self._journal = journal
        self._epoch, self._forgotten = contents.epoch, contents.forgotten_through
        self._recorded_through = contents.forgotten_through

        # One operation kept twice (a stop, or a failed write, between two writes): its whole
        # record when that holds its end (and its result); else the summary, which does (the
        # whole one's end was never written), the whole one dropped.
        ended_ids = {item.id for item in contents.ended}
        stale = [o for o in contents.operations if o.id in ended_ids and not o.terminal]
        wholes = {o.id: o for o in contents.operations if o not in stale}
        summaries = [item for item in contents.ended if item.id not in wholes]
        newest: dict[str, Operation | EndedOperation] = {}
        for item in sorted([*wholes.values(), *summaries], key=lambda record: record.sequence):
            if item.request is not None:
                newest[item.request.key] = item
        superseded = {
            item.id
            for item in [*wholes.values(), *summaries]
            if item.request is not None and newest[item.request.key] is not item
        }

        now, interrupted, dropped = time.time(), [], list(stale)
        for operation in sorted(wholes.values(), key=lambda record: record.sequence):
            if operation.id in superseded:
                dropped.append(operation)
                continue
            if not operation.terminal:
                operation.state, operation.phase = OperationState.INTERRUPTED, "interrupted"
                operation.error, operation.ended_at = dict(INTERRUPTED), now
                interrupted.append(operation)
            self._records[operation.id] = operation
        for summary in sorted(summaries, key=lambda item: item.sequence):
            if summary.id not in superseded:
                self._ended[summary.id] = summary
        self._keys.update((key, item) for key, item in newest.items() if item.id not in superseded)

        # Every sequence the record held counts, the dropped included: none is given again.
        sequences = [o.sequence for o in contents.operations] + [e.sequence for e in contents.ended]
        self._sequence = self._issued = max([self._forgotten, *sequences])
        if dropped or superseded:
            ids = sorted({*superseded, *(record.id for record in stale)})
            logger.warning("Operation records left by failed writes dropped ids=%s", ids)
            try:
                await self._write(lambda: self._dropping(dropped))
            except Exception as error:
                logger.error("Cannot drop superseded records error=%r", error)
        for operation in interrupted:
            logger.warning("Operation interrupted id=%s kind=%s", operation.id, operation.kind)
            await self._save(operation)
        await self._pruned(*self._prune())

    """Work"""

    async def _run(self, operation: Operation, work: Work) -> None:
        try:
            # Not written: begun or not, one the Host stops under is interrupted all the same.
            self._change(
                operation, state=OperationState.RUNNING, phase="running", started_at=time.time()
            )
            result = await work(Progress(operation, partial(self._change, operation)))
        except asyncio.CancelledError:
            # Cancellation is this operation's outcome, not its caller's: nothing awaits it.
            self._change(
                operation,
                state=OperationState.CANCELED,
                error=self._canceled(),
                ended_at=time.time(),
            )
        except ManagementError as error:
            # Work that stops on cancellation says so with code "canceled", keeping its result.
            canceled = error.code == "canceled"
            message = self._redact(error.message, limit=None)
            self._change(
                operation,
                state=OperationState.CANCELED if canceled else OperationState.FAILED,
                result=error.result,
                error=self._canceled() if canceled else {"code": error.code, "message": message},
                ended_at=time.time(),
            )
        except Exception as error:
            logger.error("Operation failed id=%s kind=%s", operation.id, operation.kind)
            message = f"{type(error).__name__}: {self._redact(str(error), limit=None)}"
            error = {"code": "internal", "message": message}
            self._change(operation, state=OperationState.FAILED, error=error, ended_at=time.time())
        else:
            self._change(
                operation, state=OperationState.SUCCEEDED, result=result, ended_at=time.time()
            )
        # Its end is written whatever cancels this task now, the Host closing included.
        await asyncio.shield(self._settle(operation))

    def _run_done(self, operation: Operation, task: asyncio.Task[None]) -> None:
        self._tasks.pop(operation.id, None)
        self._observe(task)
        if not operation.terminal:
            # Canceled before its work began (or as its end was written): it ends canceled.
            self._change(
                operation,
                state=OperationState.CANCELED,
                error=self._canceled(),
                ended_at=time.time(),
            )
            self._settle(operation)

    def _repeat(self, request: OperationRequest | None) -> Operation | None:
        """The operation ``request`` started, when it asks again what it asked (the same caller,
        the same request). Refused, and nothing started: a request ID another caller or another
        request used, and a repeat of an operation that ended and is kept only without its result
        (``details``: how it ended)."""
        known = None if request is None else self._keys.get(request.key)
        if known is None:
            return None
        if known.request != request:
            raise ManagementError(
                "request_conflict",
                "This request ID was used for another request",
                result={"operation": known.id},
            )
        if isinstance(known, EndedOperation):
            raise ManagementError(
                "operation_ended",
                f"This request's operation already {known.state.value}; its result is no longer "
                "kept",
                result={"ended": known.to_dict()},
            )
        return known

    def _provable(self, reading: tuple[str, int]) -> None:
        """Refuse a request ID found nowhere whose reading the record has since moved past:
        whether an earlier copy of it was accepted, then forgotten, cannot be told, so it does
        not run (``request_expired``). Checked where repeats are, under the same lock, for the
        first copy and every one after."""
        epoch, sequence = reading
        if epoch != self._epoch or self._forgotten > sequence:
            raise ManagementError(
                "request_expired",
                "The Host's record has forgotten requests since this one was asked: whether it "
                "already ran cannot be told, so it did not run now",
                result={"journal": self.journal.to_dict()},
            )

    async def _accepted(
        self,
        operation: Operation,
        work: Work,
        check: Callable[[], None] | None,
        started: Callable[[Operation], None] | None,
    ) -> Operation:
        async with self._accepting:
            if (known := self._repeat(operation.request)) is not None:
                return known
            if (request := operation.request) is not None and request.reading is not None:
                self._provable(request.reading)
            if self._closing:
                raise ManagementError("host_stopping", "The Host is stopping")
            if self._draining is not None:
                raise ManagementError("host_stopping", self._draining)
            if check is not None:
                check()

            self._issued += 1
            operation.sequence = self._issued
            try:
                await self._write(lambda: self._saved(operation))
            except Exception as error:
                # Not published: a reading never names a sequence the record may not hold. What
                # the write left is removed if it can be; if it stays, a restart reads it (as
                # interrupted, as the caller was answered with no outcome it can rely on).
                logger.error("Cannot record operation kind=%s error=%r", operation.kind, error)
                await self._unwritten(operation)
                raise ManagementError(
                    "operations_unavailable",
                    "The Host cannot record the operation, so it did not start it",
                ) from None
            self._sequence = max(self._sequence, operation.sequence)

            self._records[operation.id] = operation
            if operation.request is not None:
                self._keys[operation.request.key] = operation
            if started is not None:
                started(operation)
            if self._closing:  # Closed while it was written: recorded, it never begins.
                self._change(
                    operation,
                    state=OperationState.CANCELED,
                    error=self._canceled(),
                    ended_at=time.time(),
                )
                self._settle(operation)
                return operation

            name = f"operation_{operation.kind}"
            task = asyncio.create_task(self._run(operation, work), name=name)
            task.add_done_callback(partial(self._run_done, operation))
            self._tasks[operation.id] = task
            return operation

    async def start(
        self,
        kind: str,
        work: Work,
        *,
        target: dict[str, Any] | None = None,
        request: OperationRequest | None = None,
        cancellable: bool = True,
        check: Callable[[], None] | None = None,
        started: Callable[[Operation], None] | None = None,
    ) -> Operation:
        """Accept a request for ``work``: the operation ``request`` already started, when it
        repeats one; else, once ``check`` refused nothing (it raises to refuse), a new
        operation, recorded before its work begins and before anyone is answered, ``started``
        told of it before its work's first step. One acceptance at a time, each finished once
        begun, however its caller is canceled. Refused when it cannot be recorded."""
        operation = Operation(secrets.token_hex(8), kind, target or {}, cancellable, request)
        return await asyncio.shield(self._spawn(self._accepted(operation, work, check, started)))

    def drain(self, reason: str) -> None:
        """Accept no new operation (``host_stopping``, ``reason``) until ``admit``: what the Host
        does next would end it unfinished. Called as that work is accepted (``started``), under the
        same acceptance: nothing is accepted between them."""
        self._draining = reason

    def admit(self) -> None:
        """Accept new operations again, the work that drained them ended without its effect."""
        self._draining = None

    def repeated(self, request: OperationRequest | None) -> Operation | None:
        """The operation ``request`` started, when it repeats one, else None; refused as a
        repeat is (``request_conflict``, ``operation_ended``). For work that checks what it asks
        before it is accepted: a repeat answers its operation without checking again what that
        operation has since changed. ``start`` looks again, under its lock."""
        return self._repeat(request)

    def get(self, operation_id: str) -> Operation | None:
        return self._records.get(operation_id)

    def recent(self) -> list[Operation]:
        return list(reversed(self._records.values()))

    def running(self, kind: str) -> Operation | None:
        return next((r for r in self._records.values() if r.kind == kind and not r.terminal), None)

    def _found(self, operation_id: str) -> Operation:
        operation = self._records.get(operation_id)
        if operation is not None:
            return operation
        if (summary := self._ended.get(operation_id)) is not None:
            raise ManagementError(
                "not_found",
                f"The operation {summary.state.value} and is no longer kept whole",
                result={"ended": summary.to_dict()},
            )
        raise ManagementError("not_found", "No such operation (or no longer kept)")

    def listed(self, principal: Principal, kind: str | None = None) -> list[Operation]:
        """The operations kept whole, newest first, of ``kind`` if given."""
        permit(principal, Action.OPERATIONS_READ)
        return [operation for operation in self.recent() if kind in (None, operation.kind)]

    def find(self, principal: Principal, operation_id: str) -> Operation:
        """The operation ``operation_id``, while it is kept; ``wait`` follows its changes."""
        permit(principal, Action.OPERATIONS_READ)
        return self._found(operation_id)

    def lookup(self, principal: Principal, key: str) -> dict[str, Any]:
        """What became of the request named ``key``: its operation, kept whole or ended without
        its result, or none, with where the record stands. None proves the request was never
        accepted only to a caller whose reading of the record, taken before it asked, has this
        ``epoch`` and a ``sequence`` at or above ``forgotten_through``; else it is not known."""
        permit(principal, Action.OPERATIONS_READ)
        known = self._keys.get(key)
        found = "operation" if isinstance(known, Operation) else "ended" if known else "none"
        return {
            "key": key,
            "found": found,
            "operation": known.to_dict() if isinstance(known, Operation) else None,
            "ended": known.to_dict() if isinstance(known, EndedOperation) else None,
            "journal": self.journal.to_dict(),
        }

    def cancel(self, principal: Principal, operation_id: str) -> Operation:
        """Ask the operation to stop: ``cancel_requested`` until its work settles."""
        permit(principal, Action.OPERATIONS_CANCEL)
        operation = self._found(operation_id)
        if operation.terminal:
            raise ManagementError("operation_ended", f"The operation already {operation.state}")
        if not operation.cancellable:
            raise ManagementError("not_cancellable", f"A {operation.kind} operation cannot cancel")

        if operation.state != OperationState.CANCEL_REQUESTED:
            self._change(operation, state=OperationState.CANCEL_REQUESTED, phase="canceling")
            self._spawn(self._save(operation))
            if (task := self._tasks.get(operation_id)) is not None:
                task.cancel()
        return operation

    async def wait(self, operation_id: str, *, after: int, timeout: float) -> Operation:
        """The operation once its revision passes ``after``, or as it is when ``timeout`` ends."""
        operation = self._records.get(operation_id)
        if operation is None:
            raise KeyError(operation_id)

        async def changed() -> None:
            async with self._changed:
                await self._changed.wait_for(lambda: operation.revision > after)

        try:
            await asyncio.wait_for(changed(), timeout)
        except TimeoutError:
            pass
        return operation

    async def settled(self, operation: Operation) -> Operation:
        """The operation once terminal."""
        while not operation.terminal:
            await self.wait(operation.id, after=operation.revision, timeout=60)
        return operation

    async def aclose(self) -> None:
        """Cancel what still runs, wait for every operation to reach its terminal state, and
        for the record to hold it."""
        self._closing = True
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

        # Then every write to its end, those begun meanwhile included. The loop runs before each
        # look: what a finished task still has due runs then (its removal from the writes, an
        # operation's end to write). Waiting on finished tasks returns at once without letting
        # it run, so a look at finished ones alone would see the same set forever.
        while True:
            await asyncio.sleep(0)
            if not (running := [task for task in self._writes if not task.done()]):
                break
            await asyncio.gather(*running, return_exceptions=True)
