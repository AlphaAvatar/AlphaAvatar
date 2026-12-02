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
code. A device makes a request ID and a credential of its own, keeps them, and submits the
code with the credential's hash (``submit``): the same request again, as a retry after an
answer lost, finds the same request, while one under that ID with anything else is refused.
The request waits until someone with ``pair`` approves or rejects it, comparing the fingerprint
both sides show, or its device withdraws it, or it lapses: the first of these decides it, for
good. Approval has the devices (``components/devices``) authorize the device by that hash; no
secret is ever handed to the device, which polls (``poll``) and withdraws (``withdraw``) with
its credential, then confirms it holds it (``complete``). The code is consumed on approval;
rejecting invalidates it with its requests; a new code invalidates the last and its undecided
requests; a code tried wrongly too often is invalidated too. Codes and requests live in memory,
so a Host restart ends them: a device approved before it confirms with its credential alone.
"""

from __future__ import annotations

import asyncio
import hmac
import re
import secrets
import time
from typing import TYPE_CHECKING, Any

from alphaavatar.core.cleanup import wait_for_cleanup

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
REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{22}")  # 128 bits, base64url, the device's own
CREDENTIAL_SHA256 = re.compile(r"[0-9a-f]{64}")
_DECIDED = (PairingRequestState.APPROVED, PairingRequestState.COMPLETED)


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
        # The request being approved: decided when its approval began, so it neither expires
        # nor is invalidated (by wrong codes) while its device is stored.
        self._approving: str | None = None

    def _expire(self) -> None:
        now = time.time()
        code = self._code
        if code is not None and code.state == PairingCodeState.ACTIVE and now >= code.expires_at:
            code.state = PairingCodeState.EXPIRED
        for request in self._requests.values():
            lapsed = now >= request.expires_at and request.id != self._approving
            if request.state == PairingRequestState.PENDING and lapsed:
                request.state = PairingRequestState.EXPIRED

    def _invalidate(self, code: PairingCode) -> None:
        code.state = PairingCodeState.INVALIDATED
        for request_id in code.requests:
            request = self._requests[request_id]
            # One being approved was decided first: wrong codes since do not undo it.
            if request.state == PairingRequestState.PENDING and request_id != self._approving:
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
        if code.state != PairingCodeState.ACTIVE:
            raise ManagementError("pairing_decided", f"The request's code is {code.state.value}")
        return request

    def _owned(self, request_id: str, credential: str) -> PairingRequest:
        """The request its device asks after, proving it holds the credential the request was
        made with; any other is none, as an unknown one is."""
        self._expire()
        request = self._requests.get(request_id)
        if request is None or not hmac.compare_digest(
            digest(credential), request.credential_sha256
        ):
            raise ManagementError("not_found", "No such pairing request")
        return request

    def active(self) -> bool:
        """Whether a code is active now."""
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

    def submit(
        self,
        request_id: str,
        *,
        code: str,
        device_name: str,
        scopes: Iterable[str],
        credential_sha256: str,
    ) -> PairingRequest:
        """A device's request under its own ID, pending a decision. The same request again
        (a retry) finds it as it is now, its code no longer checked; one under that ID with
        anything else is refused. A wrong code counts against the current one, which too many
        invalidate."""
        self._expire()
        if not REQUEST_ID.fullmatch(request_id):
            raise ManagementError("invalid_request", "A request ID is 22 base64url characters")
        if not 1 <= len(device_name) <= 64 or not device_name.isprintable():
            raise ManagementError("invalid_request", "A device name is 1-64 printable characters")
        if not CREDENTIAL_SHA256.fullmatch(credential_sha256):
            raise ManagementError("invalid_request", "credential_sha256 is 64 lowercase hex digits")
        try:
            wanted = tuple(sorted({Scope(scope) for scope in scopes} or {Scope.MANAGE}))
        except ValueError:
            raise ManagementError("invalid_request", "Unknown scope") from None

        code_sha256 = digest(_normal(code))
        known = self._requests.get(request_id)
        if known is not None:
            if not known.same(code_sha256, device_name, wanted, credential_sha256):
                raise ManagementError("request_conflict", "Another request was made under that ID")
            return known

        current = self._code
        if current is None or current.state != PairingCodeState.ACTIVE:
            raise ManagementError("pairing_unavailable", "No pairing code is active on this Host")
        if not hmac.compare_digest(code_sha256, current.code_sha256):
            current.failures += 1
            if current.failures >= CODE_FAILURES:
                self._invalidate(current)
            raise ManagementError("pairing_refused", "That is not this Host's pairing code")

        now = time.time()
        request = PairingRequest(
            id=request_id,
            generation=current.generation,
            code_sha256=code_sha256,
            device_name=device_name,
            credential_sha256=credential_sha256,
            fingerprint=fingerprint(credential_sha256),
            scopes=wanted,
            created_at=now,
            expires_at=min(current.expires_at, now + REQUEST_SECONDS),
        )
        self._requests[request.id] = request
        current.requests.append(request.id)
        return request

    def poll(self, request_id: str, credential: str) -> PairingRequest:
        """A request as its device sees it: its state and, approved, its device's ID; never a
        secret, so an answer lost is only asked again."""
        return self._owned(request_id, credential)

    async def withdraw(self, request_id: str, credential: str) -> PairingRequest:
        """Its device withdraws a pending request; one already decided stays as it is,
        refused if it was approved: that device then revokes itself."""
        async with self._deciding:
            request = self._owned(request_id, credential)
            if request.state in _DECIDED:
                raise ManagementError(
                    "already_approved",
                    "The request was approved: revoke the device instead",
                    result={"device_id": request.device_id},
                )
            if request.state == PairingRequestState.PENDING:
                request.state, request.decided_at = PairingRequestState.WITHDRAWN, time.time()
            return request

    def complete(self, device_id: str) -> None:
        """The device an approved request authorized confirms it holds its credential."""
        for request in self._requests.values():
            if request.device_id == device_id and request.state == PairingRequestState.APPROVED:
                request.state = PairingRequestState.COMPLETED

    def _held_off(self, request: PairingRequest) -> None:
        """What was held off ``request`` while its approval was stored, applied once it is no
        longer being approved, if it was not approved after all (its store failed): its time
        up, it expired, however its code ended meanwhile (and whether or not anything asked in
        between, which expires a code, not the request being approved); else, its code lost
        meanwhile (wrong codes), it is invalidated."""
        if request.state != PairingRequestState.PENDING:
            return
        self._expire()
        code = self._code
        lost = (
            code is None
            or code.generation != request.generation
            or code.state != PairingCodeState.ACTIVE
        )
        if request.state == PairingRequestState.PENDING and lost:
            request.state = PairingRequestState.INVALIDATED

    async def _approved(self, request: PairingRequest) -> Device:
        """The approval of ``request``, decided: its device stored, then the request approved
        and its code consumed. Storing is the commit: what fails before it changes nothing."""
        device = await self._devices.admit(
            name=request.device_name,
            fingerprint=request.fingerprint,
            scopes=request.scopes,
            credential_sha256=request.credential_sha256,
        )
        request.state, request.decided_at = PairingRequestState.APPROVED, time.time()
        request.device_id = device.id
        assert self._code is not None
        self._code.state = PairingCodeState.CONSUMED
        for other in self._code.requests:
            if self._requests[other].state == PairingRequestState.PENDING:
                self._requests[other].state = PairingRequestState.INVALIDATED
        return device

    async def approve(self, principal: Principal, request_id: str) -> Device:
        """Authorize the request's device, by its credential's hash, with the scopes it asked
        for; its code is consumed. Decided once the request is found pending, its code current
        and not expired, under the decision lock: nothing else decides it meanwhile (a
        withdrawal waits), it does not expire as its device is stored, and a caller cancelled
        meanwhile leaves it finished, approved and stored alike, never one without the other."""
        permit(principal, Action.PAIRING_DECIDE)
        async with self._deciding:
            request = self._pending(request_id)
            self._approving = request.id
            try:
                approving = asyncio.create_task(self._approved(request), name="pairing_approve")
                device: Device = await wait_for_cleanup(approving)
                return device
            finally:
                self._approving = None
                self._held_off(request)

    async def reject(self, principal: Principal, request_id: str) -> PairingRequest:
        """Refuse the request; its code is invalidated with every request made with it."""
        permit(principal, Action.PAIRING_DECIDE)
        async with self._deciding:
            request = self._pending(request_id)
            request.state, request.decided_at = PairingRequestState.REJECTED, time.time()
            assert self._code is not None
            self._invalidate(self._code)
            return request
