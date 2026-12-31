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

from collections.abc import Iterable
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ServedProvider:
    """A provider a provider backend serves (a task's ``provider``): how it is shown, the
    variable its key is read from unless ``api_key_env`` names another (None: it reads none),
    whether it works without one, the variable read where that one holds none (``fallback``),
    whether a server of one's own speaking its API (``base_url``) can stand in for it, the
    other names a task may give it, the models setup offers for it, for the kind of task the
    backend serves (any other may be typed), and the address its API is reached at where no
    server of one's own stands in (``address``; None: not declared)."""

    name: str
    title: str
    credential: str | None
    required: bool = True
    fallback: str | None = None
    server: bool = False
    aliases: tuple[str, ...] = ()
    models: tuple[str, ...] = ()
    address: str | None = None

    @staticmethod
    def find(providers: Iterable[ServedProvider], name: str) -> ServedProvider | None:
        """The provider a task names ``name``, by its name or another it is given, case aside."""
        name = name.strip().lower()
        return next((p for p in providers if name == p.name or name in p.aliases), None)
