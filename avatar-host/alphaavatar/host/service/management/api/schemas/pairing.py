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
"""Pairing: one-time codes and the local window, the requests devices make with them, and
their decisions."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from ...components.devices.enums import FirstAuthorization
from ...components.pairing.enums import PairingCodeState, PairingKind, PairingRequestState
from ...components.remote.enums import RouteSource
from ...security.enums import Scope
from .base import Answer, Body, Query
from .devices import DeviceView


class NewCode(Body):
    """The address the invitation names, when not the Host's own (a remote HTTPS entry); the
    operation ID its caller made (22 base64url characters): sent again with it while the Host keeps
    it, the code it made then, never a second one; and the code it replaces (``replaces``: its
    generation as the caller last saw it, null for none): given, the code is made only while that
    is still the current one (else ``pairing_code_changed``, nothing made)."""

    url: str | None = Field(None, min_length=1)
    operation: str | None = None
    replaces: str | None = None


class PairingCode(Answer):
    """One generation of a pairing code, never the code itself."""

    generation: str
    state: PairingCodeState
    created_at: str
    expires_at: str


class InvitationRoute(Answer):
    """An address an invitation names, and where it comes from: ``asked`` by whoever made the
    invitation, ``configured`` by the Host's settings, or ``automatic`` (remote access). A
    candidate: never one a device is known to reach."""

    address: str
    source: RouteSource


class IssuedCode(PairingCode):
    """A new code, shown once, with who the Host is and the invitation that carries it, and the
    addresses it names (``routes``, in its order); null and ``invitation_problem`` when no
    address a device reaches is known."""

    code: str
    url: str | None
    host_id: str
    host_fingerprint: str
    tls_spki: str | None
    invitation: str | None
    invitation_url: str | None
    invitation_problem: str | None
    routes: list[InvitationRoute]


class CodeOperation(Answer):
    """What became of a new code asked for by its operation ID: still waiting for the decision
    lock (``pending``), ``done`` with the code it made, as it is now (``issued``: expired, replaced
    or used since), or ``failed`` (it ended without being made, as when another code was made
    first). Asking never makes a code. ``not_found`` says only that the Host has no record of it
    now: it may not have arrived yet, or the Host restarted or no longer keeps it; never that it
    ended or was never made. ``host_id``: the Host that answered."""

    host_id: str
    operation: str
    state: Literal["pending", "done", "failed"]
    issued: IssuedCode | None


class LocalWindow(Answer):
    """When a first device may ask without a code: the first authorization's (no end of its
    own) or one the Host's own user reopened, for one request."""

    generation: str
    reopened: bool
    opened_at: str
    expires_at: str | None
    #: How it ended, once it did: its time up, closed (by its owner, or the first authorization
    #: closing), or its one request approved (``taken``); null while it is the current one.
    ended: Literal["expired", "closed", "taken"] | None


class PairingRequest(Answer):
    """A request as those deciding it see it: the comparison code both sides show, and the
    hash of the credential its device holds (``credential_sha256``), which an approval names
    with its scopes; ``fingerprint`` is that credential's, as the device shows it."""

    id: str
    kind: PairingKind
    generation: str
    device_name: str
    fingerprint: str
    comparison_code: str
    credential_sha256: str
    scopes: list[Scope]
    state: PairingRequestState
    created_at: str
    expires_at: str
    decided_at: str | None
    device_id: str | None


class SubmitPairing(Body):
    """Ask to pair with the current code (spaces and case do not matter), under the request ID
    this device made, with the SHA-256 (hex) of the credential it made and keeps; no scopes
    asks for ``manage``. The same again finds the same request. ``generation``, the
    invitation's: a request for a code that ended is told so, never counted as a wrong code."""

    code: str = Field(min_length=1)
    generation: str | None = Field(None, pattern=r"^[0-9a-f]{16}$")
    device_name: str = Field(min_length=1)
    scopes: list[Scope] = []
    credential_sha256: str = Field(min_length=64, max_length=64)


class SubmitLocal(Body):
    """A first device's request without a code, through this computer's local entry, under the
    request ID it made, with the SHA-256 (hex) of the credential it made and keeps; ``manage``
    and ``pair`` at most (none asks for ``manage``). The same again finds the same request."""

    device_name: str = Field(min_length=1)
    scopes: list[Scope] = []
    credential_sha256: str = Field(min_length=64, max_length=64)


class LocalState(Answer):
    """Whether a first device may ask now through this computer's local entry, whether one
    request waits already, when the window ends (null: the first authorization's), and whether
    the Host application's window is shown (null: no application said so since the Host
    started)."""

    open: bool
    waiting: bool
    expires_at: str | None
    host_window: Literal["shown", "closed"] | None


class LocalOperationBody(Body):
    """An open or a close of the local window, under an ID its caller made (22 base64url
    characters): what became of it is read by that ID (``pairing.local_operation``)."""

    operation: str = Field(pattern=r"^[A-Za-z0-9_-]{22}$")


class LocalOperation(Answer):
    """What became of an open or a close of the local window, by its operation ID: still waiting
    for the decision lock (``pending``), ``done``, or ``failed`` (it ended without being done);
    the window it opened or left, as it is now (``window.ended``: how it ended since); and the
    one request made in that window, with its state. A Host restarted knows no operation:
    ``not_found`` says that, never that nothing was done. ``host_id``: the Host that answered,
    so that answers about one operation are never combined across Hosts (another Host now
    answering the same socket)."""

    host_id: str
    operation: str
    kind: Literal["open", "close"]
    state: Literal["pending", "done", "failed"]
    window: LocalWindow | None
    request: PairingRequest | None


class OpenedLocal(Answer):
    window: LocalWindow


class ClosedLocal(Answer):
    """The local window once closed: none, or the one a request still waits in (or the first
    authorization's), which closing leaves."""

    window: LocalWindow | None


class WindowShown(Body):
    """Whether the Host application's local window is shown now."""

    shown: bool


class PairingPoll(Answer):
    """A request as its device sees it: its state, the comparison code both sides show and,
    approved, its device's ID; no secret."""

    id: str
    state: PairingRequestState
    comparison_code: str
    device_id: str | None


class PairingView(Answer):
    """The current code's generation, if any, the first authorization's state, the local
    window, and the requests made with either. ``host_id``: the Host that answered, in the same
    answer as its requests, so that a request is always decided on the Host it was read from."""

    host_id: str
    code: PairingCode | None
    requests: list[PairingRequest]
    first_authorization: FirstAuthorization
    local_window: LocalWindow | None


class DecisionQuery(Query):
    """The request's credential hash, as those deciding it were shown it."""

    credential_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class PairingDecision(Answer):
    """What became of a request, as two facts: itself while the Host keeps its record (under its
    ID and that credential's hash; its state is the decision's history), and the device holding
    that credential now (its current access, gone once revoked). After a Host restart only the
    device is known: neither then says nothing of whether it was approved before. ``host_id``:
    the Host that answered: another Host's answer says nothing of this Host's devices."""

    host_id: str
    request: PairingRequest | None
    device: DeviceView | None


class ApprovePairing(Body):
    """The request approved, as its approver saw it: its comparison code, its credential's
    hash and its scopes, each compared with the request; any other is refused."""

    comparison_code: str = Field(pattern=r"^[0-9]{6}$")
    credential_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    scopes: list[Scope]


class Approved(Answer):
    device: DeviceView


class Rejected(Answer):
    request: PairingRequest
