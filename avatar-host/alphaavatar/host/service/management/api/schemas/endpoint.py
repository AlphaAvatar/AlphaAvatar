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
"""One endpoint of the management API, as the contract describes it and the routes serve it."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from pydantic import BaseModel

    from ...security.enums import Action


@dataclass(frozen=True, slots=True)
class Header:
    """A request header an endpoint reads, beyond the version headers and ``Authorization``."""

    name: str
    required: bool


@dataclass(frozen=True, slots=True)
class Endpoint:
    """An endpoint: its method and path (an aiohttp route: ``{name:.+}`` spans slashes), the
    action the security policy checks, what it reads and answers, the refusals of its own, and
    for one that starts an operation, its idempotency and cancellation. Every endpoint under
    ``/api/`` is ``versioned``: it answers only a request carrying this Host's release version
    and protocol revision."""

    # What it is, and who may call it.
    id: str
    method: str
    path: str
    action: Action

    # What it reads and answers.
    answer: type[BaseModel]
    status: int = 200
    body: type[BaseModel] | None = None
    query: type[BaseModel] | None = None
    headers: tuple[Header, ...] = ()

    # Its own refusals, and for an operation, how repeating and canceling it behave.
    errors: tuple[str, ...] = ()
    idempotency: dict[str, Any] | None = field(default=None, hash=False)
    cancellation: dict[str, Any] | None = field(default=None, hash=False)
    versioned: bool = True
