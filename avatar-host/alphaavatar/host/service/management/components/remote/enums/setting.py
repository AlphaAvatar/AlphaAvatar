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
"""Remote access's setting, as the Host keeps it."""

from __future__ import annotations

from enum import StrEnum


class RequestState(StrEnum):
    """What became of a change to the setting, read back by its request ID."""

    APPLIED = "applied"  # Written at its revision (the setting may have changed since)
    NOT_APPLIED = "not_applied"  # Every change after its base revision is known; it is none
    UNKNOWN = "unknown"  # Older than the changes kept: whether it was written cannot be told
