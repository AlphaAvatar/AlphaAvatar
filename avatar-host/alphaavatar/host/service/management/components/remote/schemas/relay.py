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
"""The relay's data: a request or response head as read, and a Host's document as the relay
keeps it."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Head:
    """An HTTP/1.1 head as read: its first line's three parts (a request's method, target and
    version; a response's version, status and reason) and its headers, by lowercase name (the
    last of a name repeated)."""

    first: tuple[str, str, str]
    headers: dict[str, str]

    def header(self, name: str) -> str:
        return self.headers.get(name.lower(), "")


@dataclass(frozen=True, slots=True)
class StoredDocument:
    """A Host's signed document as the relay keeps it: its text and signature as the Host
    published them, its sequence, and when the relay took it (the Host's link last ended,
    for how long it is kept after)."""

    text: str
    signature: str
    sequence: int
    at: float
