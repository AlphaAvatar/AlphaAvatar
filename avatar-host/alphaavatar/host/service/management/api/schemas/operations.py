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
"""Long operations: their records, lists and queries."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from ...components.operations.enums import OperationState
from .base import Answer, Query

OperationKind = Literal[
    "avatar.start",
    "avatar.stop",
    "config.check",
    "config.write",
    "setup.save",
    "setup.install",
    "credentials.write",
    "credentials.sign_in",
    "credentials.sign_in_cleanup",
    "host.restart",
    "doctor",
]


class Progress(Answer):
    """Counted work: ``completed`` of ``total`` (null when unknown) in ``unit``; ``item``, the
    one it is at, such as the package being downloaded (null: none named)."""

    completed: int
    total: int | None
    unit: str
    item: str | None = None


class OperationError(Answer):
    code: str
    message: str


class RequestedBy(Answer):
    """Who asked for an operation: the Host's own user, or a paired device by its ID."""

    kind: Literal["owner", "device"]
    device: str | None


class OperationSummary(Answer):
    """An operation without its result, as lists show it: a report can be large. ``target``
    is what was asked for, its kind's own; ``progress`` null is indeterminate, not none.
    ``key`` is the request ID it was asked with (null: none), ``requested_by`` who asked."""

    id: str
    kind: OperationKind
    target: dict[str, Any]
    state: OperationState
    phase: str
    progress: Progress | None
    cancellable: bool
    error: OperationError | None
    key: str | None
    requested_by: RequestedBy | None
    created_at: str
    started_at: str | None
    ended_at: str | None
    revision: int


class OperationView(OperationSummary):
    """An operation with its result, its kind's own (a run, a check's answer, a report)."""

    result: Any


class OperationAnswer(Answer):
    operation: OperationView


class Journal(Answer):
    """Where the Host's record of operations stands. An operation accepted after a reading of
    the same ``epoch`` is still kept, at least ended, while ``forgotten_through`` is at or below
    that reading's ``sequence``: a request ID found in neither was then never accepted."""

    epoch: str
    sequence: int
    forgotten_through: int


class OperationList(Answer):
    operations: list[OperationSummary]
    journal: Journal


class EndedOperationView(Answer):
    """An ended operation kept without its result: how it ended and who asked for it."""

    id: str
    kind: OperationKind
    state: OperationState
    error: OperationError | None
    key: str | None
    requested_by: RequestedBy | None
    created_at: str
    ended_at: str | None


class OperationRequestAnswer(Answer):
    """What became of the request named ``key``: its ``operation`` kept whole, or ``ended``
    without its result, or ``none``. None proves it was never accepted only beside a reading
    of ``journal`` taken before the request, as ``Journal`` says; else it is not known."""

    key: str
    found: Literal["operation", "ended", "none"]
    operation: OperationView | None
    ended: EndedOperationView | None
    journal: Journal


class OperationsQuery(Query):
    kind: OperationKind | None = None


class OperationWait(Query):
    """Wait up to ``wait`` seconds for the operation's revision to pass ``after`` (its current
    one when not given)."""

    wait: float = Field(0, ge=0, le=60)
    after: int | None = None
