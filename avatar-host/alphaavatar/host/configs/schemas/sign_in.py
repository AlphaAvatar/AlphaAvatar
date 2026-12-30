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
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping


@dataclass(frozen=True, slots=True)
class SignInProject:
    """A project the signed-in account can use: its ID, its name, and its server's URL."""

    id: str
    name: str
    url: str

    def to_dict(self) -> dict[str, str]:
        return {"id": self.id, "name": self.name, "url": self.url}


@dataclass(frozen=True, slots=True)
class SignInAccount:
    """Who signed in, as the service names them; shown to the person who signed in alone, and
    never written."""

    name: str | None
    email: str | None

    def to_dict(self) -> dict[str, str | None]:
        return {"name": self.name, "email": self.email}


@dataclass(frozen=True, slots=True)
class SignInMade:
    """A key made for a project: its ID (``key``, not secret: a project lists it), and the
    values it gives by role, its secret among them, held in memory only until written."""

    key: str
    values: Mapping[str, str] = field(repr=False)
