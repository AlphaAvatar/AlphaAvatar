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
"""The devices a Host authorizes, and how a new one pairs.

Someone holding ``pair`` (the Host's own user at its local socket, first) creates a one-time
code. A device sends it with a key of its own making and asks for scopes; the request waits
until someone with ``pair`` approves or rejects it, comparing the fingerprint both sides show.
Approval creates the device and its token, which the device fetches once with its key; the
code is then consumed, and rejecting a request invalidates the code. A new code invalidates the
last and its undecided requests; a code tried wrongly too often is invalidated too. Codes and
requests live in memory, so a Host restart ends them; devices are kept in the settings
directory, each with its token's hash only, until revoked.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import secrets
import time
from typing import TYPE_CHECKING, Any

from .enums import PairingCodeState, PairingRequestState, Scope
from .operations import ManagementError
from .schemas import Device, PairingCode, PairingRequest

if TYPE_CHECKING:
    from collections.abc import Iterable

    from alphaavatar.host.workspace import ApplicationPaths

STORE = "management.json"
CODE_SECONDS = 600
REQUEST_SECONDS = 600
CODE_FAILURES = 10
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # No 0/O, 1/I/L: read aloud, typed by hand


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _normal(code: str) -> str:
    return "".join(character for character in code.upper() if character.isalnum())


def fingerprint(data: bytes | str) -> str:
    """Sixteen hex digits of a SHA-256, in groups of four, to compare by eye."""
    digest = hashlib.sha256(data if isinstance(data, bytes) else data.encode()).hexdigest()
    return "-".join(digest[i : i + 4] for i in range(0, 16, 4)).upper()


class Devices:
    """The devices this Host authorizes, kept in its settings, and the pairing of new ones."""

    def __init__(self, paths: ApplicationPaths, *, certificate: bytes | None = None) -> None:
        # Where devices are kept, and what the Host's fingerprint is made from once loaded.
        self._path = paths.settings_dir / STORE
        self._certificate = certificate

        # The Host's identity and its devices, by ID and by token hash.
        self._host_id = ""
        self._devices: dict[str, Device] = {}
        self._tokens: dict[str, str] = {}  # token hash -> device ID

        # Pairing: the current code's generation, every request made, and one decision at a time.
        self._code: PairingCode | None = None
        self._requests: dict[str, PairingRequest] = {}
        self._deciding = asyncio.Lock()

    @property
    def host_id(self) -> str:
        return self._host_id

    def use_certificate(self, certificate: bytes) -> None:
        """The certificate the listener serves, once made: the fingerprint's source."""
        self._certificate = certificate

    @property
    def host_fingerprint(self) -> str:
        """The TLS certificate's fingerprint when the Host serves TLS, else its identity's."""
        return fingerprint(self._certificate if self._certificate is not None else self._host_id)

    """Storage"""

    def _read(self) -> dict[str, Any]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as error:
            raise ManagementError(
                "unreadable", f"The Host's devices cannot be read: {self._path} ({error})"
            ) from None
        if not isinstance(data, dict):
            raise ManagementError(
                "unreadable", f"The Host's devices are not a mapping: {self._path}"
            )
        return data

    def _write(self, devices: Iterable[Device]) -> None:
        """Replace the kept devices, under the settings lock; the file is private (0600)."""
        from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

        stored = {"host_id": self._host_id, "devices": [device.stored() for device in devices]}
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with locked_directory(self._path.parent):
            write_text_atomic(self._path, json.dumps(stored, indent=2) + "\n")

    """Pairing"""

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

    async def new_code(self) -> tuple[str, PairingCode]:
        """A new one-time code, shown once as ``XXXX-XXXX``; the last is invalidated. A
        decision under way ends first: a new code and a decision never interleave."""
        async with self._deciding:
            if self._code is not None and self._code.state == PairingCodeState.ACTIVE:
                self._invalidate(self._code)
            code = "".join(secrets.choice(_ALPHABET) for _ in range(8))
            now = time.time()
            generated = PairingCode(secrets.token_hex(8), _hash(code), now, now + CODE_SECONDS)
            self._code = generated
            return f"{code[:4]}-{code[4:]}", generated

    def pairing(self) -> dict[str, Any]:
        """The current code's generation, if any, and the requests made with it."""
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
        if not hmac.compare_digest(_hash(_normal(code)), current.code_sha256):
            current.failures += 1
            if current.failures >= CODE_FAILURES:
                self._invalidate(current)
            raise ManagementError("pairing_refused", "That is not this Host's pairing code")

        now = time.time()
        request = PairingRequest(
            id=secrets.token_hex(8),
            generation=current.generation,
            device_name=device_name,
            device_key_sha256=_hash(device_key),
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
        if request is None or not hmac.compare_digest(_hash(device_key), request.device_key_sha256):
            raise ManagementError("not_found", "No such pairing request")

        view = {"id": request.id, "state": request.state.value, "device_id": request.device_id}
        if request.token is not None:
            view["token"], request.token = request.token, None
        return view

    async def approve(self, request_id: str) -> Device:
        """Authorize the request's device with the scopes it asked for; its code is consumed.
        A request its code lost meanwhile, as the device was being kept (wrong codes, expiry),
        is refused, and the device not kept."""
        async with self._deciding:
            request = self._pending(request_id)
            token = secrets.token_urlsafe(32)
            device = Device(
                id=secrets.token_hex(8),
                name=request.device_name,
                fingerprint=request.fingerprint,
                scopes=request.scopes,
                token_sha256=_hash(token),
                created_at=time.time(),
            )
            await asyncio.to_thread(self._write, [*self._devices.values(), device])
            try:
                self._pending(request_id)
            except ManagementError:
                await asyncio.to_thread(self._write, list(self._devices.values()))
                raise

            self._devices[device.id] = device
            self._tokens[device.token_sha256] = device.id
            request.state, request.decided_at = PairingRequestState.APPROVED, time.time()
            request.device_id, request.token = device.id, token
            assert self._code is not None
            self._code.state = PairingCodeState.CONSUMED
            for other in self._code.requests:
                if self._requests[other].state == PairingRequestState.PENDING:
                    self._requests[other].state = PairingRequestState.INVALIDATED
            return device

    async def reject(self, request_id: str) -> PairingRequest:
        """Refuse the request; its code is invalidated with every request made with it."""
        async with self._deciding:
            request = self._pending(request_id)
            request.state, request.decided_at = PairingRequestState.REJECTED, time.time()
            assert self._code is not None
            self._invalidate(self._code)
            return request

    """Devices"""

    def authorize(self, token: str) -> Device | None:
        """The device ``token`` belongs to, if this Host still authorizes it."""
        device_id = self._tokens.get(_hash(token))
        device = self._devices.get(device_id) if device_id is not None else None
        if device is not None:
            device.last_seen_at = time.time()
        return device

    def devices(self) -> list[Device]:
        return sorted(self._devices.values(), key=lambda device: device.created_at)

    async def revoke(self, device_id: str) -> Device:
        """Stop authorizing a device: its token is refused from now on."""
        async with self._deciding:
            device = self._devices.get(device_id)
            if device is None:
                raise ManagementError("not_found", "No such device")

            remaining = [kept for kept in self._devices.values() if kept.id != device_id]
            await asyncio.to_thread(self._write, remaining)
            del self._devices[device_id]
            self._tokens.pop(device.token_sha256, None)
            return device

    """Lifecycle"""

    def _load(self) -> None:
        data = self._read()
        devices = [Device.from_stored(item) for item in data.get("devices", [])]
        self._host_id = str(data.get("host_id") or secrets.token_hex(16))
        self._devices = {device.id: device for device in devices}
        self._tokens = {device.token_sha256: device.id for device in devices}
        if "host_id" not in data:
            self._write(devices)

    async def load(self) -> None:
        """Read the kept devices, giving the Host its identity on first use."""
        await asyncio.to_thread(self._load)
