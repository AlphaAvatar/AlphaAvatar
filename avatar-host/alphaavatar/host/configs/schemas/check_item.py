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

from dataclasses import dataclass, field
from typing import Any

from ..enums import CheckKind, CheckReason, CheckRemedy, CheckScope, CheckState


@dataclass(slots=True)
class CheckItem:
    """One check of a configuration, as it stands: its stable ID (``configuration``,
    ``part:<the setting selecting it>``, ``models``, ``credentials``, ``storage``), what
    it covers (the part, by the setting selecting it, with how its module names it), the checks
    it waits for, what its passing shows; then how it stands, why it failed or was not run
    (``reason``), what repairs it and the settings at fault, a safe detail, and the count of the
    check's changes at its last one (``sequence``)."""

    # What it is.
    id: str
    scope: CheckScope
    depends: tuple[str, ...] = ()
    part: str | None = None
    shown: dict[str, dict[str, str]] | None = None
    kind: CheckKind = CheckKind.VALIDATION

    # How it stands.
    state: CheckState = CheckState.WAITING
    reason: CheckReason | None = None
    remedy: CheckRemedy | None = None
    locations: tuple[str, ...] = field(default=())
    detail: str | None = None
    sequence: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "scope": self.scope.value,
            "depends": list(self.depends),
            "part": self.part,
            "shown": self.shown,
            "kind": self.kind.value,
            "state": self.state.value,
            "reason": self.reason.value if self.reason is not None else None,
            "remedy": self.remedy.value if self.remedy is not None else None,
            "locations": list(self.locations),
            "detail": self.detail,
            "sequence": self.sequence,
        }
