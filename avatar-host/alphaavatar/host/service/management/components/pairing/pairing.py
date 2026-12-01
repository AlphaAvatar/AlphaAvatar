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
"""How a new device pairs with the Host.

Someone holding ``pair`` (the Host's own user at its local socket, first) creates a one-time
code. A device sends it with a key of its own making and asks for scopes; the request waits
until someone with ``pair`` approves or rejects it, comparing the fingerprint both sides show.
Approval has the devices (``components/devices``) authorize the device and give it a token,
which the device fetches once with its key; the code is then consumed, and rejecting a request
invalidates the code. A new code invalidates the last and its undecided requests; a code tried
wrongly too often is invalidated too. Codes and requests live in memory, so a Host restart ends
them.
"""

from __future__ import annotations

import asyncio
import hmac
import secrets
import time
from typing import TYPE_CHECKING, Any

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action, Scope
from ..devices import digest, fingerprint
from .enums import PairingCodeState, PairingRequestState
from .schemas import PairingCode, PairingRequest

if TYPE_CHECKING:
    from collections.abc import Iterable

    from ...security.schemas import Principal
    from ..devices import Devices
    from ..devices.schemas import Device

CODE_SECONDS = 600
REQUEST_SECONDS = 600
CODE_FAILURES = 10
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # No 0/O, 1/I/L: read aloud, typed by hand


def _normal(code: str) -> str:
    return "".join(character for character in code.upper() if character.isalnum())


class Pairing:
    """The pairing of new devices: the current code, the requests made with it, and their
    decisions, one at a time."""

    def __init__(self, devices: Devices) -> None:
        # The devices an approval authorizes.
        self._devices = devices

        # The current code's generation, every request made, and one decision at a time.
        self._code: PairingCode | None = None
        self._requests: dict[str, PairingRequest] = {}
        self._deciding = asyncio.Lock()

    def _expire(self) -> None:
        now = time.time()
        code = self._code
        if code is not None and code.state == PairingCodeState.ACTIVE and now >= code.expires_at:
            code.state = PairingCodeState.EXPIRED
        for request in self._requests.values():
            if now < request.expires_at:
                continue

            if request.state == PairingRequestState.PENDING:
                request.state = PairingRequestState.EXPIRED
            request.token = None  # Not fetched in time: that device can only be revoked.

    def _invalidate(self, code: PairingCode) -> None:
        code.state = PairingCodeState.INVALIDATED
        for request_id in code.requests:
            request = self._requests[request_id]
            if request.state == PairingRequestState.PENDING:
                request.state = PairingRequestState.INVALIDATED

    def _pending(self, request_id: str) -> PairingRequest:
        self._expire()
        request = self._requests.get(request_id)
        if request is None:
            raise ManagementError("not_found", "No such pairing request")
        if request.state != PairingRequestState.PENDING:
            raise ManagementError("pairing_decided", f"The request is {request.state.value}")

        code = self._code
        if code is None or code.generation != request.generation:
            raise ManagementError("pairing_decided", "The request's code was replaced")
        return request

    def active(self) -> bool:
        """Whether a code is active now, as the Host's identity tells anyone."""
        self._expire()
        return self._code is not None and self._code.state == PairingCodeState.ACTIVE

    async def new_code(self, principal: Principal) -> tuple[str, PairingCode]:
        """A new one-time code, shown once as ``XXXX-XXXX``; the last is invalidated. A
        decision under way ends first: a new code and a decision never interleave."""
        permit(principal, Action.PAIRING_CODE)
        async with self._deciding:
            if self._code is not None and self._code.state == PairingCodeState.ACTIVE:
                self._invalidate(self._code)
            code = "".join(secrets.choice(_ALPHABET) for _ in range(8))
            now = time.time()
            generated = PairingCode(secrets.token_hex(8), digest(code), now, now + CODE_SECONDS)
            self._code = generated
            return f"{code[:4]}-{code[4:]}", generated

    def view(self, principal: Principal) -> dict[str, Any]:
        """The current code's generation, if any, and the requests made with it."""
        permit(principal, Action.PAIRING_READ)
        self._expire()
        code = self._code
        requests = [self._requests[i].to_dict() for i in code.requests] if code is not None else []
        return {"code": code.to_dict() if code is not None else None, "requests": requests}

    def request(
        self, code: str, *, device_name: str, device_key: str, scopes: Iterable[str]
    ) -> PairingRequest:
        """A device's request with ``code``, pending a decision; a wrong code counts against
        the current one, which too many invalidate."""
        self._expire()
        if not 1 <= len(device_name) <= 64 or not device_name.isprintable():
            raise ManagementError("invalid_request", "A device name is 1-64 printable characters")
        if not 16 <= len(device_key) <= 256:
            raise ManagementError("invalid_request", "A device key is 16-256 characters")

        try:
            wanted = tuple(sorted({Scope(scope) for scope in scopes} or {Scope.MANAGE}))
        except ValueError:
            raise ManagementError("invalid_request", "Unknown scope") from None

        current = self._code
        if current is None or current.state != PairingCodeState.ACTIVE:
            raise ManagementError("pairing_unavailable", "No pairing code is active on this Host")
        if not hmac.compare_digest(digest(_normal(code)), current.code_sha256):
            current.failures += 1
            if current.failures >= CODE_FAILURES:
                self._invalidate(current)
            raise ManagementError("pairing_refused", "That is not this Host's pairing code")

        now = time.time()
        request = PairingRequest(
            id=secrets.token_hex(8),
            generation=current.generation,
            device_name=device_name,
            device_key_sha256=digest(device_key),
            fingerprint=fingerprint(device_key),
            scopes=wanted,
            created_at=now,
            expires_at=min(current.expires_at, now + REQUEST_SECONDS),
        )
        self._requests[request.id] = request
        current.requests.append(request.id)
        return request

    def poll(self, request_id: str, device_key: str) -> dict[str, Any]:
        """A request as its device sees it, with the device key it was made with: the token
        once, when approved."""
        self._expire()
        request = self._requests.get(request_id)
        if request is None or not hmac.compare_digest(
            digest(device_key), request.device_key_sha256
        ):
            raise ManagementError("not_found", "No such pairing request")

        view = {"id": request.id, "state": request.state.value, "device_id": request.device_id}
        if request.token is not None:
            view["token"], request.token = request.token, None
        return view

    async def approve(self, principal: Principal, request_id: str) -> Device:
        """Authorize the request's device with the scopes it asked for; its code is consumed.
        A request its code lost meanwhile, as the device was being kept (wrong codes, expiry),
        is refused, and the device not kept."""
        permit(principal, Action.PAIRING_DECIDE)
        async with self._deciding:
            request = self._pending(request_id)
            device, token = await self._devices.admit(
                name=request.device_name,
                fingerprint=request.fingerprint,
                scopes=request.scopes,
                confirm=lambda: self._pending(request_id),
            )

            request.state, request.decided_at = PairingRequestState.APPROVED, time.time()
            request.device_id, request.token = device.id, token
            assert self._code is not None
            self._code.state = PairingCodeState.CONSUMED
            for other in self._code.requests:
                if self._requests[other].state == PairingRequestState.PENDING:
                    self._requests[other].state = PairingRequestState.INVALIDATED
            return device

    async def reject(self, principal: Principal, request_id: str) -> PairingRequest:
        """Refuse the request; its code is invalidated with every request made with it."""
        permit(principal, Action.PAIRING_DECIDE)
        async with self._deciding:
            request = self._pending(request_id)
            request.state, request.decided_at = PairingRequestState.REJECTED, time.time()
            assert self._code is not None
            self._invalidate(self._code)
            return request
