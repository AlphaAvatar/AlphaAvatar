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
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from pathlib import Path


@dataclass(frozen=True, slots=True)
class Change:
    """A setting a choice changes in a default profile, where it is; one the profile lacks is
    added under its parent, after the sibling ``after`` names. ``note`` replaces its comment."""

    path: tuple[str, ...]
    value: Any
    note: str | None = None
    after: str | None = None


@dataclass(frozen=True, slots=True)
class CreatedBundle:
    name: str
    bundle: Path
    profiles: tuple[Path, ...]
    default_bundle: str  # The default after creation: this bundle, or the one kept.
