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
from datetime import UTC, datetime
from typing import Any

from ..enums import OperationState


def stamp(at: float | None) -> str | None:
    """A wall time as the management API shows it: ISO 8601 in UTC, or None."""
    return None if at is None else datetime.fromtimestamp(at, UTC).isoformat()


@dataclass(slots=True)
class Operation:
    """One long operation's record, as the management API shows it."""

    # What runs, for whom to see.
    id: str
    kind: str
    target: dict[str, Any]
    cancellable: bool

    # Where it is, and how it ended.
    state: OperationState = OperationState.QUEUED
    phase: str = "queued"
    # Counted work: ``completed`` of ``total`` (None when unknown) in ``unit``; None when the
    # work cannot count at all, which is indeterminate progress, not none.
    progress: dict[str, Any] | None = None
    result: Any = None
    error: dict[str, str] | None = None

    # When, in wall time for display, and the count of changes ``wait`` follows.
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    ended_at: float | None = None
    revision: int = 0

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
            "cancellable": self.cancellable and not self.terminal,
            "result": self.result,
            "error": self.error,
            "created_at": stamp(self.created_at),
            "started_at": stamp(self.started_at),
            "ended_at": stamp(self.ended_at),
            "revision": self.revision,
        }
