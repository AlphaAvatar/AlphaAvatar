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

from enum import StrEnum


class SessionState(StrEnum):
    """What a sign-in's temporary home holds: a session to sign out (``present``), none
    (``absent``: nothing there, or what is there names none), or what cannot be read or
    understood (``unreadable``): never taken for none, so a session it may hold is never left
    behind unsaid, nor the home that holds it removed."""

    PRESENT = "present"
    ABSENT = "absent"
    UNREADABLE = "unreadable"


class KeyKind(StrEnum):
    """The kind of key a sign-in makes: one owned by the account that signs in (``personal``:
    it can do in the project what any of the project's keys can, and ends when that account
    leaves the project), or one no person owns (``service``)."""

    PERSONAL = "personal"
    SERVICE = "service"
