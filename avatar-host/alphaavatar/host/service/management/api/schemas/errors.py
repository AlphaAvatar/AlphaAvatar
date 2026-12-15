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
"""Refusals: ``{"error": {"code", "message", "details"}}`` with the status its code maps to."""

from __future__ import annotations

from typing import Any

from .base import Answer


class Refusal(Answer):
    """``details`` is the code's own: null, a revision, an operation, the request's problems."""

    code: str
    message: str
    details: Any


class ErrorEnvelope(Answer):
    error: Refusal


class Versions(Answer):
    version: str
    protocol: str


class VersionMismatch(Answer):
    """A ``version_mismatch``'s details: the Host's release version and protocol revision, and
    those the request carried."""

    host: Versions
    client: Versions


class RateLimited(Answer):
    """A ``rate_limited``'s details: in how many seconds to ask again (``Retry-After`` too)."""

    retry_after: int
