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


class PairingKind(StrEnum):
    """How a request was made: with an invitation's code, or as a first device's, without one,
    through this computer's local entry."""

    INVITATION = "invitation"
    LOCAL = "local"


class PairingCodeState(StrEnum):
    """A pairing code's generation. A new one invalidates the last, and its requests with it."""

    ACTIVE = "active"
    CONSUMED = "consumed"  # A request with it was approved.
    INVALIDATED = "invalidated"  # Rejected, replaced, or tried wrongly too often.
    EXPIRED = "expired"


class PairingRequestState(StrEnum):
    """A device's request to pair. From ``pending``, the first of approval, rejection, its
    device's withdrawal or its lapse decides it, for good; an approved request is
    ``completed`` once its device confirms it holds its credential."""

    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    WITHDRAWN = "withdrawn"
    EXPIRED = "expired"
    INVALIDATED = "invalidated"
    COMPLETED = "completed"
