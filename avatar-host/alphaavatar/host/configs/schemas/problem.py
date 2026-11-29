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
class Problem:
    """One setting at fault: its path, what is wrong, the package that would serve it or the
    variable it reads, and what fixes it, where known. ``line`` is all of it on one line; a
    narrow terminal shows the parts apart."""

    line: str
    location: str
    problem: str
    package: str | None = None
    action: str | None = None
    variable: str | None = None
