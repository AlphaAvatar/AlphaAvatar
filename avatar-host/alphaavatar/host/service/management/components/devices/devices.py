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
"""The devices a Host authorizes, kept in its settings directory, each with the hash of the
credential it made and holds, never the credential, until revoked. A device is added by
pairing (``components/pairing``), confirms it holds its credential, and can revoke itself;
authentication finds a credential's device here.

The store is ``settings/host/management.json``, ``{"version": 2, "devices": [...]}``. One from an
earlier development build (devices with tokens the Host gave) is not this format: its devices
are dropped, as revoked, and the file written again, so no earlier hash stays behind.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
import time
from dataclasses import replace
from typing import TYPE_CHECKING, Any

from alphaavatar.core.cleanup import wait_for_cleanup

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from .schemas import Device

if TYPE_CHECKING:
    from collections.abc import Iterable

    from alphaavatar.host.workspace import ApplicationPaths

    from ...security.enums import Scope
    from ...security.schemas import Principal

logger = logging.getLogger(__name__)

STORE = "management.json"
FORMAT = 2


def digest(text: str) -> str:
    """The SHA-256 of a secret, in hex: what is kept of a credential or a code."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def fingerprint(data: bytes | str) -> str:
    """Sixteen hex digits of a SHA-256, in groups of four, to compare by eye."""
    hashed = hashlib.sha256(data if isinstance(data, bytes) else data.encode()).hexdigest()
    return "-".join(hashed[i : i + 4] for i in range(0, 16, 4)).upper()


class Devices:
    """The devices this Host authorizes: one store, written by one writer at a time."""

    def __init__(self, paths: ApplicationPaths) -> None:
        # Where they are kept.
        self._path = paths.host.settings_dir / STORE

        # The devices, by ID and by credential hash.
        self._devices: dict[str, Device] = {}
        self._credentials: dict[str, str] = {}  # credential hash -> device ID

        # One write of the store at a time: an addition, a confirmation and a revocation never
        # interleave.
        self._writing = asyncio.Lock()

    """Storage"""

    def _read(self) -> dict[str, Any]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"version": FORMAT, "devices": []}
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

        stored = {"version": FORMAT, "devices": [device.stored() for device in devices]}
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with locked_directory(self._path.parent):
            write_text_atomic(self._path, json.dumps(stored, indent=2) + "\n")

    async def _written(self, devices: list[Device]) -> None:
        await asyncio.to_thread(self._write, devices)
        self._devices = {device.id: device for device in devices}
        self._credentials = {device.credential_sha256: device.id for device in devices}

    async def _replace(self, devices: list[Device]) -> None:
        """Store ``devices`` and authorize them, as one commit: the file is replaced whole or
        not at all, and once its write begins it is finished, and what is authorized updated to
        it, whatever happens to the caller (whose cancellation then propagates). So what this
        Host authorizes is what it stores, in this process and after it restarts."""
        await wait_for_cleanup(asyncio.create_task(self._written(devices), name="devices_write"))

    """Devices"""

    def authorize(self, credential: str) -> Device | None:
        """The device ``credential`` belongs to, if this Host still authorizes it."""
        device_id = self._credentials.get(digest(credential))
        device = self._devices.get(device_id) if device_id is not None else None
        if device is not None:
            device.last_seen_at = time.time()
        return device

    async def admit(
        self, *, name: str, fingerprint: str, scopes: tuple[Scope, ...], credential_sha256: str
    ) -> Device:
        """Authorize a new device by the hash of the credential it holds, for pairing. Storing
        it is the decision: stored, it is authorized (see ``_replace``); not stored, nothing
        changed. Whether it may be admitted is the caller's to settle before, as nothing here
        undoes it."""
        async with self._writing:
            if credential_sha256 in self._credentials:
                raise ManagementError("pairing_decided", "That credential is another device's")
            device = Device(
                id=secrets.token_hex(8),
                name=name,
                fingerprint=fingerprint,
                scopes=scopes,
                credential_sha256=credential_sha256,
                created_at=time.time(),
            )
            await self._replace([*self._devices.values(), device])
            return device

    def listed(self, principal: Principal) -> list[Device]:
        """The devices this Host authorizes, the oldest first."""
        permit(principal, Action.DEVICES_READ)
        return sorted(self._devices.values(), key=lambda device: device.created_at)

    async def _remove(self, device_id: str) -> Device:
        async with self._writing:
            device = self._devices.get(device_id)
            if device is None:
                raise ManagementError("not_found", "No such device")
            await self._replace([kept for kept in self._devices.values() if kept.id != device_id])
            return device

    async def revoke(self, principal: Principal, device_id: str) -> Device:
        """Stop authorizing a device: its credential is refused from now on."""
        permit(principal, Action.DEVICES_REVOKE)
        return await self._remove(device_id)

    async def confirm_self(self, principal: Principal) -> Device:
        """The calling device confirms it holds its credential; again, it changes nothing."""
        permit(principal, Action.DEVICES_SELF)
        async with self._writing:
            device = self._devices.get(principal.device_id or "")
            if device is None:
                raise ManagementError("not_found", "No such device")
            if device.confirmed_at is None:
                confirmed = replace(device, confirmed_at=time.time())
                others = [kept for kept in self._devices.values() if kept.id != device.id]
                await self._replace([*others, confirmed])
                device = confirmed
            return device

    async def revoke_self(self, principal: Principal) -> Device:
        """The calling device stops being authorized, as it leaves."""
        permit(principal, Action.DEVICES_SELF)
        return await self._remove(principal.device_id or "")

    """Lifecycle"""

    def _load(self) -> None:
        data = self._read()
        if data.get("version") != FORMAT:
            # An earlier development build's devices, with tokens the Host gave: not kept.
            logger.warning("Devices of an earlier build dropped; pair them again: %s", self._path)
            self._devices, self._credentials = {}, {}
            self._write([])
            return

        devices = [Device.from_stored(item) for item in data.get("devices", [])]
        self._devices = {device.id: device for device in devices}
        self._credentials = {device.credential_sha256: device.id for device in devices}

    async def load(self) -> None:
        """Read the kept devices."""
        await asyncio.to_thread(self._load)
