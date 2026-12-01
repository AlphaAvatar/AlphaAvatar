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
"""One call of an endpoint, as its route reads it before its handler runs."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Mapping

    from ...security.enums import Channel
    from ...security.schemas import Principal


@dataclass(frozen=True, slots=True)
class Call:
    """Who calls and on which channel, the path's parameters, and the body, query and headers
    as the endpoint describes them (validated; None where it reads none)."""

    principal: Principal
    channel: Channel
    params: Mapping[str, str]
    body: Any
    query: Any
    headers: Mapping[str, str | None]
