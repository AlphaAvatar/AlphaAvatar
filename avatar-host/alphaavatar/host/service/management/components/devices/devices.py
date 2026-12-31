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

The store is ``settings/host/management.json``, ``{"version": 3, "first_authorization": "open"
| "closed", "devices": [...]}``: the devices and whether a first device may still ask without a
code (``enums.FirstAuthorization``), one unit written whole, so that no approval, confirmation or
revocation ever loses either. Version 2 (the same devices, without the state) is read with its
devices kept, the state found once from them (closed when one holds ``pair``) and written. One
from an earlier development build (devices with tokens the Host gave, no version or 1) has its
devices dropped, as revoked. A store that cannot be read, or of a version this Host does not
know, is refused: never taken for one with no devices, which would open the first authorization.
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
from ...security.enums import Action, Scope
from .enums import FirstAuthorization
from .schemas import Device

if TYPE_CHECKING:
    from collections.abc import Iterable

    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from ...security.schemas import Principal

logger = logging.getLogger(__name__)

STORE = "management.json"
FORMAT = 3
EARLIER = (None, 1)  # Development builds' devices, with tokens the Host gave: never kept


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

        # The devices, by ID and by credential hash, and whether a first device may still ask
        # without a code: as stored, updated only once a write of them succeeded.
        self._devices: dict[str, Device] = {}
        self._credentials: dict[str, str] = {}  # credential hash -> device ID
        self._first = FirstAuthorization.OPEN

        # One write of the store at a time: an addition, a confirmation and a revocation never
        # interleave.
        self._writing = asyncio.Lock()

    @property
    def first_open(self) -> bool:
        """Whether a first device may still ask without a code (``FirstAuthorization``)."""
        return self._first == FirstAuthorization.OPEN

    """Storage"""

    def _unreadable(self, why: str) -> ManagementError:
        return ManagementError(
            "unreadable", f"The Host's devices cannot be read: {self._path} ({why})"
        )

    def _read(self) -> dict[str, Any]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"version": FORMAT, "first_authorization": "open", "devices": []}
        except (OSError, ValueError) as error:
            raise ManagementError(
                "unreadable", f"The Host's devices cannot be read: {self._path} ({error})"
            ) from None
        if not isinstance(data, dict):
            raise ManagementError(
                "unreadable", f"The Host's devices are not a mapping: {self._path}"
            )
        return data

    def _write(self, devices: Iterable[Device], first: FirstAuthorization) -> None:
        """Replace the kept devices and the first authorization's state, under the settings
        lock; the file is private (0600)."""
        from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

        stored = {
            "version": FORMAT,
            "first_authorization": first.value,
            "devices": [device.stored() for device in devices],
        }
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with locked_directory(self._path.parent):
            write_text_atomic(self._path, json.dumps(stored, indent=2) + "\n")

    def _keep(self, devices: list[Device], first: FirstAuthorization) -> None:
        self._devices = {device.id: device for device in devices}
        self._credentials = {device.credential_sha256: device.id for device in devices}
        self._first = first

    async def _written(self, devices: list[Device], first: FirstAuthorization) -> None:
        await asyncio.to_thread(self._write, devices, first)
        self._keep(devices, first)

    async def _replace(
        self, devices: list[Device], first: FirstAuthorization | None = None
    ) -> None:
        """Store ``devices`` and authorize them, with the first authorization's state (``first``,
        or as it is), as one commit: the file is replaced whole or not at all, and once its
        write begins it is finished, and what is authorized updated to it, whatever happens to
        the caller (whose cancellation then propagates). So what this Host authorizes is what
        it stores, in this process and after it restarts; a write that fails changes nothing."""
        state = self._first if first is None else first
        write = self._written(devices, state)
        await wait_for_cleanup(asyncio.create_task(write, name="devices_write"))

    """Devices"""

    def holds(self, credential_sha256: str) -> bool:
        """Whether a device this Host authorizes holds the credential of this hash."""
        return credential_sha256 in self._credentials

    def holding(self, credential_sha256: str) -> Device | None:
        """The device this Host authorizes that holds the credential of this hash, if any."""
        device_id = self._credentials.get(credential_sha256)
        return self._devices.get(device_id) if device_id is not None else None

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
        changed. A device granted ``pair`` closes the first authorization in the same write.
        Whether it may be admitted is the caller's to settle before, as nothing here undoes it."""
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
            first = FirstAuthorization.CLOSED if Scope.PAIR in scopes else None
            await self._replace([*self._devices.values(), device], first)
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

    def _stored(self, data: dict[str, Any]) -> list[Device]:
        found = data.get("devices")
        if not isinstance(found, list):
            raise self._unreadable("no list of devices")
        try:
            return [Device.from_stored(item) for item in found]
        except (KeyError, TypeError, ValueError) as error:
            raise self._unreadable(f"a device is not one: {type(error).__name__}") from None

    def _load(self) -> None:
        data = self._read()
        version = data.get("version")
        if version in EARLIER:
            # An earlier development build's devices, with tokens the Host gave: not kept.
            logger.warning("Devices of an earlier build dropped; pair them again: %s", self._path)
            self._write([], FirstAuthorization.OPEN)
            self._keep([], FirstAuthorization.OPEN)
            return

        if version == 2:
            # The same devices, kept; the first authorization found once from them, and stored.
            devices = self._stored(data)
            held = any(Scope.PAIR in device.scopes for device in devices)
            first = FirstAuthorization.CLOSED if held else FirstAuthorization.OPEN
            self._write(devices, first)
            self._keep(devices, first)
            return

        if version != FORMAT:
            raise self._unreadable(f"version {version!r}, not one this Host reads")
        try:
            first = FirstAuthorization(data.get("first_authorization"))
        except ValueError:
            raise self._unreadable("no first authorization state") from None
        self._keep(self._stored(data), first)

    async def load(self) -> None:
        """Read the kept devices."""
        await asyncio.to_thread(self._load)
