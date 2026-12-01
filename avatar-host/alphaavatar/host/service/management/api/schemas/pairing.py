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
"""Pairing: one-time codes, the requests devices make with them, and their decisions."""

from __future__ import annotations

from typing import Any

from pydantic import Field, model_validator

from ...components.pairing.enums import PairingCodeState, PairingRequestState
from ...security.enums import Scope
from .base import Answer, Body
from .devices import DeviceView


class NewCode(Body):
    """The address the invitation names, when not the Host's own (a remote HTTPS entry)."""

    url: str | None = Field(None, min_length=1)


class PairingCode(Answer):
    """One generation of a pairing code, never the code itself."""

    generation: str
    state: PairingCodeState
    created_at: str
    expires_at: str


class IssuedCode(PairingCode):
    """A new code, shown once, with what a device compares and the invitation that carries
    it; null and ``invitation_problem`` when no address a device reaches is known."""

    code: str
    url: str | None
    host_fingerprint: str
    tls_spki: str | None
    invitation: str | None
    invitation_url: str | None
    invitation_problem: str | None

    @model_validator(mode="before")
    @classmethod
    def _invitation_url(cls, data: Any) -> Any:
        return {"invitation_url": None, **data} if isinstance(data, dict) else data


class PairingRequest(Answer):
    id: str
    generation: str
    device_name: str
    fingerprint: str
    scopes: list[Scope]
    state: PairingRequestState
    created_at: str
    expires_at: str
    decided_at: str | None
    device_id: str | None


class MadeRequest(PairingRequest):
    """The request a device made, with the Host's fingerprint to compare beside it."""

    host_fingerprint: str


class RequestPairing(Body):
    """Ask to pair with the current code (spaces and case do not matter); no scopes asks for
    ``manage``."""

    code: str = Field(min_length=1)
    device_name: str = Field(min_length=1)
    device_key: str = Field(min_length=1)
    scopes: list[Scope] = []


class PairingPoll(Answer):
    """A request as its device sees it: the token once, on the first poll after approval,
    null before and after."""

    id: str
    state: PairingRequestState
    device_id: str | None
    token: str | None

    @model_validator(mode="before")
    @classmethod
    def _token(cls, data: Any) -> Any:
        return {"token": None, **data} if isinstance(data, dict) else data


class PairingView(Answer):
    """The current code's generation, if any, and the requests made with it."""

    code: PairingCode | None
    requests: list[PairingRequest]


class Approved(Answer):
    device: DeviceView


class Rejected(Answer):
    request: PairingRequest
