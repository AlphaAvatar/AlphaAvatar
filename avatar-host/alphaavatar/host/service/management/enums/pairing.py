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


class Scope(StrEnum):
    """What a caller may do through the management API. The Host's own user, through its local
    socket, holds every scope; a paired device holds those approved for it."""

    MANAGE = "manage"  # Configuration, credentials, Doctor, the Avatar and operations
    PAIR = "pair"  # Pairing codes, pairing decisions and the authorized devices


class PairingCodeState(StrEnum):
    """A pairing code's generation. A new one invalidates the last, and its requests with it."""

    ACTIVE = "active"
    CONSUMED = "consumed"  # A request with it was approved.
    INVALIDATED = "invalidated"  # Rejected, replaced, or tried wrongly too often.
    EXPIRED = "expired"


class PairingRequestState(StrEnum):
    """A device's request to pair, until someone with ``pair`` decides it or it lapses."""

    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXPIRED = "expired"
    INVALIDATED = "invalidated"
