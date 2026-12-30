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
class CredentialNeed:
    """A variable a configured part reads a credential from, as its settings name it (their own
    ``api_key_env``, else its default): what reads it, the service it is for where one is
    (``source``, such as OpenAI), whether its value is secret, and whether the part works
    without it. Merged (``merged_needs``), the purposes say their services, and ``service`` is
    the one service every need naming one names, as people know it; ``readers``, the parts
    reading it, each by the setting selecting it (``loop.plugin``). Needing it is not holding a
    valid one."""

    name: str
    purpose: str
    secret: bool = True
    required: bool = True
    source: str | None = None
    service: str | None = None
    readers: tuple[str, ...] = ()
