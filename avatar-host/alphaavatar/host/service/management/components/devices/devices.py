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
"""The devices a Host authorizes, kept in its settings directory, each with its token's hash
only, until revoked; and the Host's ``host_id``, kept with them. A device is added by pairing
(``components/pairing``), which this keeps it for; authentication finds a token's device here.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
import time
from typing import TYPE_CHECKING, Any

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from .schemas import Device

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from alphaavatar.host.workspace import ApplicationPaths

    from ...security.enums import Scope
    from ...security.schemas import Principal

STORE = "management.json"


def digest(text: str) -> str:
    """The SHA-256 of a secret, in hex: what is kept of a token, a code or a device key."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def fingerprint(data: bytes | str) -> str:
    """Sixteen hex digits of a SHA-256, in groups of four, to compare by eye."""
    hashed = hashlib.sha256(data if isinstance(data, bytes) else data.encode()).hexdigest()
    return "-".join(hashed[i : i + 4] for i in range(0, 16, 4)).upper()


class Devices:
    """The devices this Host authorizes, and its ``host_id``: one store, written by one writer
    at a time."""

    def __init__(self, paths: ApplicationPaths) -> None:
        # Where they are kept.
        self._path = paths.settings_dir / STORE

        # The Host's identity and its devices, by ID and by token hash.
        self._host_id = ""
        self._devices: dict[str, Device] = {}
        self._tokens: dict[str, str] = {}  # token hash -> device ID

        # One write of the store at a time: an addition and a revocation never interleave.
        self._writing = asyncio.Lock()

    @property
    def host_id(self) -> str:
        return self._host_id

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

    """Devices"""

    def authorize(self, token: str) -> Device | None:
        """The device ``token`` belongs to, if this Host still authorizes it."""
        device_id = self._tokens.get(digest(token))
        device = self._devices.get(device_id) if device_id is not None else None
        if device is not None:
            device.last_seen_at = time.time()
        return device

    async def admit(
        self,
        *,
        name: str,
        fingerprint: str,
        scopes: tuple[Scope, ...],
        confirm: Callable[[], object],
    ) -> tuple[Device, str]:
        """Authorize a new device, and its token, for pairing: kept first, then ``confirm``
        (which raises when what it was approved for lapsed meanwhile, as the store was being
        written), and only then authorized. A device ``confirm`` refuses is not kept."""
        async with self._writing:
            token = secrets.token_urlsafe(32)
            device = Device(
                id=secrets.token_hex(8),
                name=name,
                fingerprint=fingerprint,
                scopes=scopes,
                token_sha256=digest(token),
                created_at=time.time(),
            )
            await asyncio.to_thread(self._write, [*self._devices.values(), device])
            try:
                confirm()
            except ManagementError:
                await asyncio.to_thread(self._write, list(self._devices.values()))
                raise

            self._devices[device.id] = device
            self._tokens[device.token_sha256] = device.id
            return device, token

    def listed(self, principal: Principal) -> list[Device]:
        """The devices this Host authorizes, the oldest first."""
        permit(principal, Action.DEVICES_READ)
        return sorted(self._devices.values(), key=lambda device: device.created_at)

    async def revoke(self, principal: Principal, device_id: str) -> Device:
        """Stop authorizing a device: its token is refused from now on."""
        permit(principal, Action.DEVICES_REVOKE)
        async with self._writing:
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
