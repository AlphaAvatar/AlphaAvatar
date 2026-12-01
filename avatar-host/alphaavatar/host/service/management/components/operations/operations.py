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
and a message safe to show, or ``canceled``. Asking to cancel marks ``cancel_requested``; only
the work settling makes it ``canceled``, so a caller never mistakes the request for the end.
Each change raises ``revision``, which ``wait`` blocks on. Terminal records are kept, the most
recent first, up to a bound.
"""

from __future__ import annotations

import asyncio
import logging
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
from .schemas import Operation

if TYPE_CHECKING:
    from ...security.schemas import Principal

logger = logging.getLogger(__name__)


class Progress:
    """What running work reports about itself: its phase, and its count when it has one."""

    def __init__(self, operation: Operation, change: Callable[..., None]) -> None:
        self._operation, self._change = operation, change

    @property
    def operation(self) -> Operation:
        return self._operation

    def phase(self, name: str) -> None:
        self._change(phase=name, progress=None)

    def count(self, completed: int, total: int | None, unit: str) -> None:
        self._change(progress={"completed": completed, "total": total, "unit": unit})


Work = Callable[[Progress], Awaitable[Any]]


class Operations:
    """Every long operation of one Host: started here, awaited here, closed with the Host."""

    def __init__(self, *, keep: int = 64) -> None:
        # How many ended operations stay listed, and what redacts their messages.
        self._keep = keep
        self._redact = Redactor()

        # The operations, newest last; the tasks of those still running; idempotency keys.
        self._records: OrderedDict[str, Operation] = OrderedDict()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._keys: dict[tuple[str, str], str] = {}  # (kind, key) -> operation ID

        # Lifecycle: what waiters block on, and whether the Host is closing.
        self._changed = asyncio.Condition()
        self._closing = False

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

    def _prune(self) -> None:
        """Forget the ended operations past the bound, the longest ended first: one that just
        ended stays, however long ago it started, for whoever waits on its result."""
        ended = sorted(
            (record for record in self._records.values() if record.terminal),
            key=lambda record: record.ended_at or 0.0,
        )
        for record in ended[: max(0, len(ended) - self._keep)]:
            del self._records[record.id]
            self._keys = {k: v for k, v in self._keys.items() if v != record.id}

    async def _run(self, operation: Operation, work: Work) -> None:
        self._change(
            operation, state=OperationState.RUNNING, phase="running", started_at=time.time()
        )
        try:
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
        finally:
            self._tasks.pop(operation.id, None)
            self._prune()

    def start(
        self,
        kind: str,
        work: Work,
        *,
        target: dict[str, Any] | None = None,
        key: str | None = None,
        cancellable: bool = True,
    ) -> Operation:
        """Accept ``work`` as a new operation, or return the one ``key`` already started."""
        if self._closing:
            raise ManagementError("host_stopping", "The Host is stopping")
        if key is not None and (known := self._keys.get((kind, key))) in self._records:
            return self._records[known]

        operation = Operation(secrets.token_hex(8), kind, target or {}, cancellable)
        self._records[operation.id] = operation
        if key is not None:
            self._keys[(kind, key)] = operation.id
        task = asyncio.create_task(self._run(operation, work), name=f"operation_{kind}")
        task.add_done_callback(self._observe)
        self._tasks[operation.id] = task
        return operation

    def keyed(self, kind: str, key: str) -> Operation | None:
        """The operation of ``kind`` that idempotency key ``key`` started, while it is kept."""
        return self._records.get(self._keys.get((kind, key), ""))

    def get(self, operation_id: str) -> Operation | None:
        return self._records.get(operation_id)

    def recent(self) -> list[Operation]:
        return list(reversed(self._records.values()))

    def running(self, kind: str) -> Operation | None:
        return next((r for r in self._records.values() if r.kind == kind and not r.terminal), None)

    def _found(self, operation_id: str) -> Operation:
        operation = self._records.get(operation_id)
        if operation is None:
            raise ManagementError("not_found", "No such operation (or no longer kept)")
        return operation

    def listed(self, principal: Principal, kind: str | None = None) -> list[Operation]:
        """The operations kept, newest first, of ``kind`` if given."""
        permit(principal, Action.OPERATIONS_READ)
        return [operation for operation in self.recent() if kind in (None, operation.kind)]

    def find(self, principal: Principal, operation_id: str) -> Operation:
        """The operation ``operation_id``, while it is kept; ``wait`` follows its changes."""
        permit(principal, Action.OPERATIONS_READ)
        return self._found(operation_id)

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
        """Cancel what still runs and wait for every operation to reach its terminal state."""
        self._closing = True
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
