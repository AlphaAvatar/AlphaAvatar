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
The request waits until someone with ``pair`` approves or rejects it, or its device withdraws
it, or it lapses: the first of these decides it, for good. Both sides show the request's
comparison code, which the Host chose; an approval names the request's code, credential hash
and scopes as the approver saw them, and is refused when any differs. Approval has the devices
(``components/devices``) authorize the device by that hash; no secret is ever handed to the
device, which polls (``poll``) and withdraws (``withdraw``) with its credential, then confirms
it holds it (``complete``). The code is consumed on approval; rejecting invalidates it with its
requests; a new code invalidates the last and its undecided requests; a code tried wrongly too
often is invalidated too.

A first device asks without a code, through this computer's local entry (``submit_local``),
while the first authorization is open: until a device is granted ``pair`` (stored with the
devices), one local request waiting at a time, decided by the Host's own user alone. Granting
``pair`` closes it in the same write as the device, and only then are the local requests still
waiting invalidated; revoking devices never opens it again. After it closed, the Host's own
user may reopen a window (``open_local``) for one request, for ``LOCAL_SECONDS``. A request
already made is still found, polled, withdrawn, repeated and confirmed when the window closed:
closing refuses only new requests.

Codes, windows and requests live in memory, so a Host restart ends them: a device approved
before it confirms with its credential alone. One decision is taken at a time (``_deciding``):
approvals, rejections, withdrawals, new codes and reopened windows; the devices' store is
written inside it (``Devices._writing``), never the other way around.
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
from ...security.enums import Action, PrincipalKind, Scope
from ..devices import digest, fingerprint
from .enums import PairingCodeState, PairingKind, PairingRequestState
from .schemas import LocalWindow, PairingCode, PairingOperation, PairingRequest, Replacing

if TYPE_CHECKING:
    from collections.abc import Iterable

    from ...security.schemas import Principal
    from ..devices import Devices
    from ..devices.schemas import Device

CODE_SECONDS = 600
REQUEST_SECONDS = 600
LOCAL_SECONDS = 600  # A window the Host's own user reopened
CODE_FAILURES = 10
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # No 0/O, 1/I/L: read aloud, typed by hand
REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{22}")  # 128 bits, base64url, the device's own
OPERATION_ID = REQUEST_ID  # A local window's open or close, or a new code, as its caller made it
OPERATIONS_KEPT = 64
CREDENTIAL_SHA256 = re.compile(r"[0-9a-f]{64}")
COMPARISON_CODE = re.compile(r"[0-9]{6}")
_DECIDED = (PairingRequestState.APPROVED, PairingRequestState.COMPLETED)
_LOCAL_SCOPES = frozenset({Scope.MANAGE, Scope.PAIR})
_NO_CODE = ""  # A local request's code hash: it was made with none


def _normal(code: str) -> str:
    return "".join(character for character in code.upper() if character.isalnum())


def _scopes(scopes: Iterable[str]) -> tuple[Scope, ...]:
    try:
        return tuple(sorted({Scope(scope) for scope in scopes} or {Scope.MANAGE}))
    except ValueError:
        raise ManagementError("invalid_request", "Unknown scope") from None


def _checked(request_id: str, device_name: str, credential_sha256: str) -> None:
    if not REQUEST_ID.fullmatch(request_id):
        raise ManagementError("invalid_request", "A request ID is 22 base64url characters")
    if not 1 <= len(device_name) <= 64 or not device_name.isprintable():
        raise ManagementError("invalid_request", "A device name is 1-64 printable characters")
    if not CREDENTIAL_SHA256.fullmatch(credential_sha256):
        raise ManagementError("invalid_request", "credential_sha256 is 64 lowercase hex digits")


class Pairing:
    """The pairing of new devices: the current code, the local window, the requests made with
    them, and their decisions, one at a time."""

    def __init__(self, devices: Devices) -> None:
        # The devices an approval authorizes, and that keep whether the first authorization is
        # open.
        self._devices = devices

        # The current code's generation, the local window, every request made, and one
        # decision at a time.
        self._code: PairingCode | None = None
        self._local: LocalWindow | None = None
        self._requests: dict[str, PairingRequest] = {}
        self._deciding = asyncio.Lock()
        # The request being approved: decided when its approval began, so it neither expires
        # nor is invalidated (by wrong codes) while its device is stored.
        self._approving: str | None = None

        # Whether the Host application's local window is shown, as that application says
        # (None: none has said, as with no application or after a restart).
        self._window_shown: bool | None = None

        # Each open or close of the local window, and each new code, by the ID its caller made,
        # the latest kept: what became of one whose answer was lost.
        self._operations: dict[str, PairingOperation] = {}

    @staticmethod
    def _matches(
        request: PairingRequest, comparison_code: str, credential_sha256: str, scopes: Iterable[str]
    ) -> None:
        """Refuse an approval that names another request than this one, as its approver saw
        it: its comparison code, its credential's hash and its scopes, all of them."""
        try:
            named = tuple(sorted({Scope(scope) for scope in scopes}))
        except ValueError:
            raise ManagementError("invalid_request", "Unknown scope") from None
        same = (
            hmac.compare_digest(request.comparison_code, comparison_code)
            and hmac.compare_digest(request.credential_sha256, credential_sha256)
            and request.scopes == named
        )
        if not same:
            raise ManagementError(
                "pairing_mismatch", "The request is not the one approved: show it again"
            )

    def _expire(self) -> None:
        now = time.time()
        code = self._code
        if code is not None and code.state == PairingCodeState.ACTIVE and now >= code.expires_at:
            code.state = PairingCodeState.EXPIRED
        for request in self._requests.values():
            lapsed = now >= request.expires_at and request.id != self._approving
            if request.state == PairingRequestState.PENDING and lapsed:
                request.state = PairingRequestState.EXPIRED
        window = self._local
        if window is not None and window.expires_at is not None and now >= window.expires_at:
            window.end("expired")
            self._local = None  # Its request lapsed with it, at the latest.

    def _invalidate(self, code: PairingCode) -> None:
        code.state = PairingCodeState.INVALIDATED
        for request_id in code.requests:
            request = self._requests[request_id]
            # One being approved was decided first: wrong codes since do not undo it.
            if request.state == PairingRequestState.PENDING and request_id != self._approving:
                request.state = PairingRequestState.INVALIDATED

    def _window(self) -> LocalWindow | None:
        """The local window now: the first authorization's while it is open, else one the
        Host's own user reopened, until it ends."""
        self._expire()
        if self._devices.first_open:
            if self._local is None or self._local.reopened:
                if self._local is not None:
                    self._local.end("closed")
                self._local = LocalWindow(secrets.token_hex(8), time.time(), None, reopened=False)
        elif self._local is not None and not self._local.reopened:
            self._local.end("closed")
            self._local = None  # Closed: its requests were invalidated as it closed.
        return self._local

    def _waiting(self, window: LocalWindow) -> PairingRequest | None:
        for request_id in window.requests:
            request = self._requests[request_id]
            if request.state == PairingRequestState.PENDING:
                return request
        return None

    def _closed(self) -> None:
        """The first authorization closed just now (a device granted ``pair`` was stored, the
        first while it was open): the local requests waiting are invalidated, and its window
        ends. Only then: a window the Host's own user reopens later is its own, ended only as
        it ends."""
        for request in self._requests.values():
            local = request.kind == PairingKind.LOCAL and request.id != self._approving
            if local and request.state == PairingRequestState.PENDING:
                request.state = PairingRequestState.INVALIDATED
        if self._local is not None and not self._local.reopened:
            self._local.end("closed")
            self._local = None

    def _comparison_code(self) -> str:
        """Six digits chosen at random, none another undecided request's."""
        taken = {
            request.comparison_code
            for request in self._requests.values()
            if request.state == PairingRequestState.PENDING
        }
        while True:
            chosen = f"{secrets.randbelow(1_000_000):06d}"
            if chosen not in taken:
                return chosen

    def _pending(self, request_id: str) -> PairingRequest:
        """A request still to decide: undecided, unexpired, and its code or window still the
        one it was made with, and still open."""
        self._expire()
        request = self._requests.get(request_id)
        if request is None:
            raise ManagementError("not_found", "No such pairing request")
        if request.state != PairingRequestState.PENDING:
            raise ManagementError("pairing_decided", f"The request is {request.state.value}")

        if request.kind == PairingKind.LOCAL:
            window = self._window()
            if window is None or window.generation != request.generation:
                raise ManagementError("pairing_decided", "The request's local window closed")
            return request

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

    def _decided_here(self, principal: Principal, request: PairingRequest) -> None:
        """A local request is decided by the Host's own user alone, on this computer."""
        if request.kind == PairingKind.LOCAL and principal.kind != PrincipalKind.OWNER:
            raise ManagementError(
                "forbidden", "A local request is decided by the Host's own user, on its computer"
            )

    def active(self) -> bool:
        """Whether a code is active now."""
        self._expire()
        return self._code is not None and self._code.state == PairingCodeState.ACTIVE

    """Codes and windows"""

    async def new_code(
        self,
        principal: Principal,
        *,
        operation: str | None = None,
        url: str | None = None,
        replacing: Replacing | None = None,
    ) -> tuple[str, PairingCode]:
        """A new one-time code, shown once as ``XXXX-XXXX``; the last is invalidated. A
        decision under way ends first: a new code and a decision never interleave. ``operation``
        names this code as its caller made it: the same creation sent again while this Host keeps
        it (a second click, the first still waiting for the decision lock) answers the code it
        made, never a second one. Recovering one whose answer was lost is ``code_operation``'s,
        which never makes a code. ``url``: the address its invitation names, kept with it.
        ``replacing``: the code it is to replace, as its caller saw it; made only while that is
        still this Host's current code, so that a creation arriving late (after another code was
        made since) never ends that one, nor its waiting requests (``pairing_code_changed``)."""
        permit(principal, Action.PAIRING_CODE)
        made = None if operation is None else self._operation(operation, "code")
        try:
            async with self._deciding:
                if made is not None and made.state == "done" and made.issued is not None:
                    self._expire()
                    return made.code or "", made.issued
                current = None if self._code is None else self._code.generation
                if replacing is not None and replacing.generation != current:
                    raise ManagementError(
                        "pairing_code_changed",
                        "Another code was made since this one was asked for: nothing was made",
                    )
                if self._code is not None and self._code.state == PairingCodeState.ACTIVE:
                    self._invalidate(self._code)
                code = "".join(secrets.choice(_ALPHABET) for _ in range(8))
                now = time.time()
                generated = PairingCode(secrets.token_hex(8), digest(code), now, now + CODE_SECONDS)
                self._code = generated
                shown = f"{code[:4]}-{code[4:]}"
                if made is not None:
                    made.code, made.issued, made.url, made.state = shown, generated, url, "done"
                return shown, generated
        finally:
            if made is not None and made.state == "pending":
                made.state = "failed"

    def _operation(self, operation: str, kind: str) -> PairingOperation:
        """The operation under ``operation``: the one kept, asked again; else a new one,
        ``pending`` from now. The same ID for another kind of operation is refused."""
        if not OPERATION_ID.fullmatch(operation):
            raise ManagementError("invalid_request", "An operation ID is 22 base64url characters")
        known = self._operations.get(operation)
        if known is not None:
            if known.kind != kind:
                raise ManagementError(
                    "request_conflict", "This operation ID is another operation's"
                )
            return known
        made = PairingOperation(operation, kind)
        self._operations[operation] = made
        while len(self._operations) > OPERATIONS_KEPT:
            del self._operations[next(iter(self._operations))]
        return made

    async def open_local(self, principal: Principal, *, operation: str) -> LocalWindow:
        """The Host's own user reopens a local window after the first authorization closed: for
        one request, for ``LOCAL_SECONDS``. Asked again while one is open (a second click, a retry
        after an answer lost, two at once), that window is answered as it is, its end unchanged:
        the first authorization's, or a reopened one still to take its request or whose request
        waits for a decision. Only once that request ended does a new window open; one never
        replaces a window whose request still waits. ``operation`` names this open, as its caller
        made it: ``pending`` while it waits for the decision lock, then what it did, which the
        same operation asked again answers (`local_operation`)."""
        permit(principal, Action.PAIRING_LOCAL_OPEN)
        made = self._operation(operation, "open")
        try:
            async with self._deciding:
                if made.state == "done" and made.window is not None:
                    return made.window
                window = self._window()
                in_use = window is not None and (
                    not window.requests or self._waiting(window) is not None
                )
                if window is None or (window.reopened and not in_use):
                    now = time.time()
                    window = LocalWindow(
                        secrets.token_hex(8), now, now + LOCAL_SECONDS, reopened=True
                    )
                    self._local = window
                made.window, made.state = window, "done"
                return window
        finally:
            if made.state == "pending":
                made.state = "failed"

    async def close_local(self, principal: Principal, *, operation: str) -> LocalWindow | None:
        """The Host's own user closes a window they reopened before its time: no request may
        come in it any more. One already received still waits for a decision, so a window whose
        request waits stays as it is; the first authorization's is not closed by anyone. Closing
        again, or with none open, answers the window as it is (none, mostly). ``operation`` names
        this close, as for an open."""
        permit(principal, Action.PAIRING_LOCAL_OPEN)
        made = self._operation(operation, "close")
        try:
            async with self._deciding:
                if made.state == "done":
                    return made.window
                window = self._window()
                if window is not None and window.reopened and self._waiting(window) is None:
                    window.end("closed")
                    self._local = None
                made.window, made.state = self._local, "done"
                return self._local
        finally:
            if made.state == "pending":
                made.state = "failed"

    def local_operation(self, principal: Principal, operation: str) -> dict[str, Any]:
        """What became of an open or a close of the local window, by its operation ID: whether
        it is still waiting (``pending``), done or failed; the window it opened or left, as it is
        now (``ended``: how it ended since, if it did); and the one request made in it, with its
        state. One reading of the window as it is now proves nothing of an operation whose answer
        was lost; this does. A Host restarted keeps none: ``not_found`` says it does not know
        the operation, never that it did nothing."""
        permit(principal, Action.PAIRING_LOCAL_OPEN)
        self._expire()
        self._window()
        made = self._operations.get(operation)
        if made is None or made.kind not in ("open", "close"):
            raise ManagementError(
                "not_found", "This Host keeps no such operation (it restarted since?)"
            )
        window = made.window
        request = None
        if window is not None and window.requests:
            request = self._requests[window.requests[-1]].to_dict()
        return {
            "operation": made.operation,
            "kind": made.kind,
            "state": made.state,
            "window": None if window is None else window.to_dict(),
            "request": request,
        }

    def code_operation(self, principal: Principal, operation: str) -> PairingOperation:
        """What became of a new code asked for as ``operation``: ``pending`` while it waits for
        the decision lock, ``done`` with the code it made (as it is now: expired, replaced or used
        since), or ``failed`` (ended without being made, as when another code was made first).
        Asking never makes a code. ``not_found`` says only that this Host has no record of it now:
        the creation may not have arrived yet, or the Host restarted or no longer keeps it; never
        that it ended or was never made. The current code is left as it is."""
        permit(principal, Action.PAIRING_CODE)
        self._expire()
        made = self._operations.get(operation)
        if made is None or made.kind != "code":
            raise ManagementError("not_found", "This Host has no record of this invitation now")
        return made

    def _local_state(self) -> dict[str, Any]:
        window = self._window()
        waiting = window is not None and self._waiting(window) is not None
        spent = window is not None and window.reopened and bool(window.requests)
        shown = self._window_shown
        return {
            "open": window is not None and not waiting and not spent,
            "waiting": waiting,
            "expires_at": None if window is None else window.to_dict()["expires_at"],
            "host_window": None if shown is None else ("shown" if shown else "closed"),
        }

    def window_shown(self, principal: Principal, shown: bool) -> dict[str, Any]:
        """The Host application says whether its local window is shown: what a first device
        waiting on this computer is told (it cannot see that window). Answers the local state
        as that device reads it."""
        permit(principal, Action.PAIRING_LOCAL_OPEN)
        self._window_shown = shown
        return self._local_state()

    def local_state(self, principal: Principal) -> dict[str, Any]:
        """What a visitor of the local entry may know: whether a first device may ask now,
        whether one request waits already, and whether the Host application's window is shown
        (null: no application said so since the Host started)."""
        permit(principal, Action.PAIRING_LOCAL_STATE)
        return self._local_state()

    def view(self, principal: Principal) -> dict[str, Any]:
        """The current code's generation, if any, and the requests made with it; the first
        authorization's state and the local window, with its requests."""
        permit(principal, Action.PAIRING_READ)
        window = self._window()
        code = self._code
        made = list(code.requests) if code is not None else []
        if window is not None:
            made += window.requests
        return {
            "code": code.to_dict() if code is not None else None,
            "requests": [self._requests[i].to_dict() for i in made],
            "first_authorization": "open" if self._devices.first_open else "closed",
            "local_window": window.to_dict() if window is not None else None,
        }

    def decision(
        self, principal: Principal, request_id: str, credential_sha256: str
    ) -> dict[str, Any]:
        """What became of a request, for whoever decides requests (the Host's own user, a device
        holding ``pair``) after an answer was lost: two separate facts. The request, while this
        Host still keeps its record under that ID and that credential's hash: its state is the
        decision's history (approved or completed: it was approved, whatever came after). The
        device holding that credential now, if any: its current access, gone once revoked (by
        itself, or by another device). Records live as long as the Host runs: after a restart the
        device alone says an approval stands, and neither says nothing of what came before. Never
        the request's own credential: its hash, which those deciding were shown."""
        permit(principal, Action.PAIRING_READ)
        self._expire()
        if not CREDENTIAL_SHA256.fullmatch(credential_sha256):
            raise ManagementError("invalid_request", "credential_sha256 is 64 lowercase hex digits")
        request = self._requests.get(request_id)
        if request is not None and not hmac.compare_digest(
            request.credential_sha256, credential_sha256
        ):
            request = None
        device = self._devices.holding(credential_sha256)
        return {
            "request": request.to_dict() if request is not None else None,
            "device": device.to_dict() if device is not None else None,
        }

    """Requests"""

    def _not_paired(self, credential_sha256: str) -> None:
        """A credential a device holds already asks for nothing more: it confirms instead (its
        request approved before an answer was lost, the Host since restarted)."""
        if self._devices.holds(credential_sha256):
            raise ManagementError(
                "already_paired", "That credential is a paired device's: confirm it instead"
            )

    def submit(
        self,
        request_id: str,
        *,
        code: str,
        device_name: str,
        scopes: Iterable[str],
        credential_sha256: str,
        generation: str | None = None,
    ) -> PairingRequest:
        """A device's request under its own ID, pending a decision. The same request again
        (a retry) finds it as it is now, its code no longer checked; one under that ID with
        anything else is refused. A credential a device holds already is refused
        (``already_paired``). Given the generation of the code it was made with (an
        invitation's), a request for a code that ended is told so and never counted as a wrong
        code; otherwise a wrong code counts against the current one, which too many
        invalidate."""
        self._expire()
        _checked(request_id, device_name, credential_sha256)
        wanted = _scopes(scopes)
        code_sha256 = digest(_normal(code))
        known = self._requests.get(request_id)
        if known is not None:
            same = (PairingKind.INVITATION, code_sha256, device_name, wanted, credential_sha256)
            if not known.same(*same):
                raise ManagementError("request_conflict", "Another request was made under that ID")
            return known

        self._not_paired(credential_sha256)
        current = self._code
        if current is None or current.state != PairingCodeState.ACTIVE:
            raise ManagementError("pairing_unavailable", "No pairing code is active on this Host")
        if generation is not None and generation != current.generation:
            raise ManagementError("pairing_unavailable", "That invitation's code has ended")
        if not hmac.compare_digest(code_sha256, current.code_sha256):
            current.failures += 1
            if current.failures >= CODE_FAILURES:
                self._invalidate(current)
            raise ManagementError("pairing_refused", "That is not this Host's pairing code")

        now = time.time()
        request = PairingRequest(
            id=request_id,
            kind=PairingKind.INVITATION,
            generation=current.generation,
            code_sha256=code_sha256,
            device_name=device_name,
            credential_sha256=credential_sha256,
            fingerprint=fingerprint(credential_sha256),
            comparison_code=self._comparison_code(),
            scopes=wanted,
            created_at=now,
            expires_at=min(current.expires_at, now + REQUEST_SECONDS),
        )
        self._requests[request.id] = request
        current.requests.append(request.id)
        return request

    def submit_local(
        self,
        principal: Principal,
        request_id: str,
        *,
        device_name: str,
        scopes: Iterable[str],
        credential_sha256: str,
    ) -> PairingRequest:
        """A first device's request without a code, through this computer's local entry: in
        the local window, one waiting at a time, asking ``manage`` and ``pair`` at most. The
        same request again finds it as it is now, the window closed or not (closing refuses new
        requests only); one under that ID with anything else is refused."""
        permit(principal, Action.PAIRING_LOCAL_SUBMIT)
        self._expire()
        _checked(request_id, device_name, credential_sha256)
        wanted = _scopes(scopes)
        if not set(wanted) <= _LOCAL_SCOPES:
            raise ManagementError("invalid_request", "A local request asks manage and pair at most")
        known = self._requests.get(request_id)
        if known is not None:
            same = (PairingKind.LOCAL, _NO_CODE, device_name, wanted, credential_sha256)
            if not known.same(*same):
                raise ManagementError("request_conflict", "Another request was made under that ID")
            return known

        self._not_paired(credential_sha256)
        window = self._window()
        if window is None or (window.reopened and window.requests):
            raise ManagementError(
                "bootstrap_closed",
                "This Host takes no first device's request now: ask an authorized device for an "
                "invitation, or reopen local authorization on this computer",
            )
        if self._waiting(window) is not None:
            raise ManagementError(
                "local_request_pending", "Another local request waits for a decision"
            )

        now = time.time()
        ends = now + REQUEST_SECONDS
        request = PairingRequest(
            id=request_id,
            kind=PairingKind.LOCAL,
            generation=window.generation,
            code_sha256=_NO_CODE,
            device_name=device_name,
            credential_sha256=credential_sha256,
            fingerprint=fingerprint(credential_sha256),
            comparison_code=self._comparison_code(),
            scopes=wanted,
            created_at=now,
            expires_at=ends if window.expires_at is None else min(window.expires_at, ends),
        )
        self._requests[request.id] = request
        window.requests.append(request.id)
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

    """Decisions"""

    def _held_off(self, request: PairingRequest) -> None:
        """What was held off ``request`` while its approval was stored, applied once it is no
        longer being approved, if it was not approved after all (its store failed): its time
        up, it expired, however its code or window ended meanwhile (and whether or not anything
        asked in between, which expires a code, not the request being approved); else, its code
        or window lost meanwhile, it is invalidated."""
        if request.state != PairingRequestState.PENDING:
            return
        self._expire()
        if request.kind == PairingKind.LOCAL:
            window = self._window()
            lost = window is None or window.generation != request.generation
        else:
            code = self._code
            lost = (
                code is None
                or code.generation != request.generation
                or code.state != PairingCodeState.ACTIVE
            )
        if request.state == PairingRequestState.PENDING and lost:
            request.state = PairingRequestState.INVALIDATED

    async def _approved(self, request: PairingRequest) -> Device:
        """The approval of ``request``, decided: its device stored (closing the first
        authorization in the same write when it is granted ``pair``), then the request approved
        and its code or window consumed. Storing is the commit: what fails before it changes
        nothing, and nothing else is invalidated until it succeeded."""
        first_open = self._devices.first_open
        device = await self._devices.admit(
            name=request.device_name,
            fingerprint=request.fingerprint,
            scopes=request.scopes,
            credential_sha256=request.credential_sha256,
        )
        request.state, request.decided_at = PairingRequestState.APPROVED, time.time()
        request.device_id = device.id
        if request.kind == PairingKind.INVITATION:
            assert self._code is not None
            self._code.state = PairingCodeState.CONSUMED
            for other in self._code.requests:
                if self._requests[other].state == PairingRequestState.PENDING:
                    self._requests[other].state = PairingRequestState.INVALIDATED
        elif self._local is not None and self._local.reopened:
            self._local.end("taken")
            self._local = None  # Its one request taken.
        if first_open and not self._devices.first_open:
            self._closed()  # This approval closed it; never again for later ones
        return device

    async def approve(
        self,
        principal: Principal,
        request_id: str,
        *,
        comparison_code: str,
        credential_sha256: str,
        scopes: Iterable[str],
    ) -> Device:
        """Authorize the request's device, by its credential's hash, with the scopes it asked
        for, when the request is the one named (its comparison code, credential hash and
        scopes); its code or window is consumed. Decided once the request is found pending, its
        code or window current and open and not expired, under the decision lock: nothing else
        decides it meanwhile (a withdrawal waits), it does not expire as its device is stored,
        and a caller cancelled meanwhile leaves it finished, approved and stored alike, never
        one without the other."""
        permit(principal, Action.PAIRING_DECIDE)
        async with self._deciding:
            request = self._pending(request_id)
            self._decided_here(principal, request)
            self._matches(request, comparison_code, credential_sha256, scopes)
            self._approving = request.id
            try:
                approving = asyncio.create_task(self._approved(request), name="pairing_approve")
                device: Device = await wait_for_cleanup(approving)
                return device
            finally:
                self._approving = None
                self._held_off(request)

    async def reject(self, principal: Principal, request_id: str) -> PairingRequest:
        """Refuse the request. An invitation's code is invalidated with every request made
        with it; a local window the Host's own user reopened has taken its one request, while
        the first authorization stays open for another."""
        permit(principal, Action.PAIRING_DECIDE)
        async with self._deciding:
            request = self._pending(request_id)
            self._decided_here(principal, request)
            request.state, request.decided_at = PairingRequestState.REJECTED, time.time()
            if request.kind == PairingKind.INVITATION:
                assert self._code is not None
                self._invalidate(self._code)
            return request
