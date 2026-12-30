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


class Cleanup(StrEnum):
    """How one thing a sign-in leaves behind ended: nothing to do (``not_needed``); done and
    confirmed (``confirmed``: the session signed out, a key deleted and no longer listed, the
    home removed); kept, as the credentials hold it (``kept``: the key written); kept signed in
    on purpose (``held``: the session, while its key is not known, as only it can look for and
    delete that key); not readable (``unreadable``: what would reach it is gone, or cannot be
    read or recognized); tried, its outcome not confirmed (``unknown``); or let go as the person
    asked, never confirmed (``forgotten``)."""

    NOT_NEEDED = "not_needed"
    CONFIRMED = "confirmed"
    KEPT = "kept"
    HELD = "held"
    UNREADABLE = "unreadable"
    UNKNOWN = "unknown"
    FORGOTTEN = "forgotten"

    @property
    def settled(self) -> bool:
        """Nothing left to do for it (or the person let it go)."""
        return self in (Cleanup.NOT_NEEDED, Cleanup.CONFIRMED, Cleanup.KEPT, Cleanup.FORGOTTEN)
