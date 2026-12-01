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

OperationKind = Literal["avatar.start", "avatar.stop", "config.check", "doctor"]


class Progress(Answer):
    """Counted work: ``completed`` of ``total`` (null when unknown) in ``unit``."""

    completed: int
    total: int | None
    unit: str


class OperationError(Answer):
    code: str
    message: str


class OperationSummary(Answer):
    """An operation without its result, as lists show it: a report can be large. ``target``
    is what was asked for, its kind's own; ``progress`` null is indeterminate, not none."""

    id: str
    kind: OperationKind
    target: dict[str, Any]
    state: OperationState
    phase: str
    progress: Progress | None
    cancellable: bool
    error: OperationError | None
    created_at: str
    started_at: str | None
    ended_at: str | None
    revision: int


class OperationView(OperationSummary):
    """An operation with its result, its kind's own (a run, a check's answer, a report)."""

    result: Any


class OperationAnswer(Answer):
    operation: OperationView


class OperationList(Answer):
    operations: list[OperationSummary]


class OperationsQuery(Query):
    kind: OperationKind | None = None


class OperationWait(Query):
    """Wait up to ``wait`` seconds for the operation's revision to pass ``after`` (its current
    one when not given)."""

    wait: float = Field(0, ge=0, le=60)
    after: int | None = None
