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
from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from ....timestamps import stamp
from ..enums import OperationState


@dataclass(frozen=True, slots=True)
class OperationRequest:
    """Who asked for an operation and how, as a repeat is compared with it: the caller
    (``owner``, or ``device:<id>``), the request ID it chose (``Idempotency-Key``), the
    SHA-256 of what it asked (the endpoint, its body as parsed, and its reading), and the
    reading of the Host's record it was asked against (``epoch``, ``sequence``), the same on
    every attempt; None: none was given."""

    caller: str
    key: str
    fingerprint: str
    reading: tuple[str, int] | None = None

    def requested_by(self) -> dict[str, str | None]:
        kind, _, device = self.caller.partition(":")
        return {"kind": kind, "device": device or None}

    def stored(self) -> dict[str, Any]:
        reading = list(self.reading) if self.reading is not None else None
        return {
            "caller": self.caller,
            "key": self.key,
            "fingerprint": self.fingerprint,
            "reading": reading,
        }

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> OperationRequest:
        reading = data.get("reading")
        return cls(
            data["caller"],
            data["key"],
            data["fingerprint"],
            (str(reading[0]), int(reading[1])) if reading else None,
        )


@dataclass(frozen=True, slots=True)
class JournalPosition:
    """Where the Host's record of operations stands: its ``epoch`` (a new one when the record
    began again), the ``sequence`` of the newest operation, and ``forgotten_through``, the
    newest sequence no longer kept in any form. An operation accepted after a reading of the
    same epoch is kept, at least as ended, while ``forgotten_through`` stays at or below that
    reading's ``sequence``."""

    epoch: str
    sequence: int
    forgotten_through: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "epoch": self.epoch,
            "sequence": self.sequence,
            "forgotten_through": self.forgotten_through,
        }


@dataclass(frozen=True, slots=True)
class EndedOperation:
    """An ended operation whose full record (its result) is no longer kept: how it ended, and
    the request that started it, so that a repeat or a reading still finds it."""

    id: str
    kind: str
    state: OperationState
    error: dict[str, str] | None
    sequence: int
    created_at: float
    ended_at: float | None
    request: OperationRequest | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "state": self.state.value,
            "error": self.error,
            "key": self.request.key if self.request else None,
            "requested_by": self.request.requested_by() if self.request else None,
            "created_at": stamp(self.created_at),
            "ended_at": stamp(self.ended_at),
        }

    def stored(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "state": self.state.value,
            "error": self.error,
            "sequence": self.sequence,
            "created_at": self.created_at,
            "ended_at": self.ended_at,
            "request": self.request.stored() if self.request else None,
        }

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> EndedOperation:
        request = data.get("request")
        return cls(
            data["id"],
            data["kind"],
            OperationState(data["state"]),
            data.get("error"),
            int(data["sequence"]),
            float(data["created_at"]),
            data.get("ended_at"),
            OperationRequest.from_stored(request) if request else None,
        )


# What an operation's summary leaves out of it.
SUMMARY_LEAVES = ("result", "checks")


@dataclass(slots=True)
class Operation:
    """One long operation's record, as the management API shows it."""

    # What runs, for whom to see, and the request that started it (None: no request ID).
    id: str
    kind: str
    target: dict[str, Any]
    cancellable: bool
    request: OperationRequest | None = None

    # Where it is, and how it ended.
    state: OperationState = OperationState.QUEUED
    phase: str = "queued"
    # Counted work: ``completed`` of ``total`` (None when unknown) in ``unit``; None when the
    # work cannot count at all, which is indeterminate progress, not none. Work that runs checks
    # reports each as it stands (``checks``: ``total`` once known, ``sequence`` the count of
    # their changes, ``items`` in the order first reported); None for work that runs none.
    progress: dict[str, Any] | None = None
    checks: dict[str, Any] | None = None
    result: Any = None
    error: dict[str, str] | None = None

    # When, in wall time for display; the count of changes ``wait`` follows; its place in the
    # Host's record of operations (0: not recorded).
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    ended_at: float | None = None
    revision: int = 0
    sequence: int = 0

    @property
    def terminal(self) -> bool:
        return self.state.terminal

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "target": self.target,
            "state": self.state.value,
            "phase": self.phase,
            "progress": self.progress,
            "checks": None if self.terminal else self.checks,
            "cancellable": self.cancellable and not self.terminal,
            "result": self.result,
            "error": self.error,
            "key": self.request.key if self.request else None,
            "requested_by": self.request.requested_by() if self.request else None,
            "created_at": stamp(self.created_at),
            "started_at": stamp(self.started_at),
            "ended_at": stamp(self.ended_at),
            "revision": self.revision,
        }

    def summary(self) -> dict[str, Any]:
        """As lists show it: without its result or its checks, either of which may be large."""
        return {key: value for key, value in self.to_dict().items() if key not in SUMMARY_LEAVES}

    def ended(self) -> EndedOperation:
        """This operation, ended, without its result."""
        return EndedOperation(
            self.id,
            self.kind,
            self.state,
            self.error,
            self.sequence,
            self.created_at,
            self.ended_at,
            self.request,
        )

    def stored(self) -> dict[str, Any]:
        """As the Host's record keeps it: everything but its live phase, progress and checks
        (what checks a result holds stays with it)."""
        return {
            "id": self.id,
            "kind": self.kind,
            "target": self.target,
            "cancellable": self.cancellable,
            "request": self.request.stored() if self.request else None,
            "state": self.state.value,
            "result": self.result,
            "error": self.error,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "ended_at": self.ended_at,
            "sequence": self.sequence,
        }

    @classmethod
    def from_stored(cls, data: dict[str, Any]) -> Operation:
        request = data.get("request")
        state = OperationState(data["state"])
        return cls(
            data["id"],
            data["kind"],
            data.get("target") or {},
            bool(data.get("cancellable")),
            OperationRequest.from_stored(request) if request else None,
            state=state,
            phase=state.value,
            result=data.get("result"),
            error=data.get("error"),
            created_at=float(data["created_at"]),
            started_at=data.get("started_at"),
            ended_at=data.get("ended_at"),
            sequence=int(data["sequence"]),
        )


@dataclass(frozen=True, slots=True)
class JournalContents:
    """What the Host's record of operations holds as it is read at the Host's start: its
    epoch and forgotten sequence, the operations kept whole (as last written), the ended ones
    kept without their result, and whether anything could not be read."""

    epoch: str
    forgotten_through: int
    operations: list[Operation]
    ended: list[EndedOperation]
    damaged: bool
