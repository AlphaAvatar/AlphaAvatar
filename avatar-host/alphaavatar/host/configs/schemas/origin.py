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


@dataclass(frozen=True, slots=True)
class Origin:
    """Where a setting at fault was read, as loading read it: the file that holds it (the
    bundle, or the profile its ``profiles`` places under the section), the key leading to it
    there and its line, or the nearest key written when it is not (``written`` false); the
    section and the part's title as its schema gives it; for a profile, the reference placing
    it and every bundle that names it. No value is kept, only names, keys and lines.
    ``file`` is None where an override set it or nothing tells which file holds it."""

    location: str
    problem: str
    section: str | None = None
    part: str | None = None
    file: str | None = None
    key: str | None = None
    line: int | None = None
    written: bool = False
    reference: str | None = None
    bundles: tuple[str, ...] = ()
