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

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pathlib import Path


@dataclass(frozen=True, slots=True)
class Entry:
    """A directory of envs/ or versions/, what it is, and why it stays if it does."""

    path: Path
    what: str = ""  # Such as "AlphaAvatar 0.6.9-…" or "environment over AlphaAvatar …".
    size: int = 0  # The bytes it takes on disk, counted for what is removed.
    kept: str | None = None  # Why it stays; None: it is removed.


@dataclass(frozen=True, slots=True)
class Survey:
    """What envs/ and versions/ hold, as cleanup found them: what goes, and what stays."""

    current: Path  # Where current points.
    removable: tuple[Entry, ...]  # Environments and their stages first, then the bases.
    kept: tuple[Entry, ...]

    @property
    def size(self) -> int:
        return sum(entry.size for entry in self.removable)
