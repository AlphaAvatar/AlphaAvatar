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
"""Remote access's setting: whether paired devices may reach the Host directly from outside its
network. How it stands is apart (``access.remote``): this is what was asked for.

The setting is declarative and versioned (``settings/host/remote.json``): a client writes
whether it is enabled, naming the revision it read and a request ID of its own, and the Host
writes it once, its revision one higher. A request whose answer was lost is read back by its ID
(``request``), never sent again, once a change being written has been: written (at which
revision), not written, or, older than the changes kept, unknown. Not written is final: the
request is sealed before it is said, and refused should it still arrive (a late answer's
request on a connection the client gave up). The same request sent again writes nothing.

Each change written is applied after it (``apply``, given by the Host), in the order written,
whatever happens to the caller once its write began. A setting that cannot be read is unknown,
never off, and never written over: a store of another version, or whose fields are not of
their own types, is not taken for any setting.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from typing import TYPE_CHECKING, Any

from alphaavatar.core.cleanup import wait_for_cleanup

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from .enums import RequestState
from .schemas import Change, Request, Setting, request_id_of

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable
    from pathlib import Path

    from ...security.schemas import Principal

    Apply = Callable[[bool | None, int], Awaitable[None]]

logger = logging.getLogger(__name__)

STORE = "remote.json"
FORMAT = 2
KEPT = 16  # The changes kept, for requests read back
SEALED = 64  # The requests read back as not applied, kept refused


class RemoteAccess:
    """Remote access's setting: written by revision, read back by request, applied in order."""

    def __init__(self, settings_dir: Path, apply: Apply) -> None:
        # Where it is kept, and what keeps remote access as it says (enabled, or None: unknown).
        self._path = settings_dir / STORE
        self._apply = apply

        # The changes written, the last one the setting; the requests read back as not
        # applied, never applied after; or why they could not be read (then never written
        # over). One write, or reading back, at a time.
        self._changes: tuple[Change, ...] = ()
        self._sealed: tuple[str, ...] = ()
        self._unread: ManagementError | None = None
        self._writing = asyncio.Lock()

        # Lifecycle: the change being applied (each after the one before it).
        self._applying: asyncio.Task[None] | None = None

    @property
    def _setting(self) -> Setting:
        return Setting.of(self._changes[-1] if self._changes else None)

    """Storage"""

    def _unreadable(self, why: str) -> ManagementError:
        return ManagementError(
            "unreadable", f"The remote access setting cannot be read: {self._path} ({why})"
        )

    @staticmethod
    def _parsed(data: Any) -> tuple[tuple[Change, ...], tuple[str, ...]]:
        """The changes and sealed requests a store holds, exactly as this version writes them
        (``ValueError`` otherwise): its version, each field of its own type, the revisions one
        after another, each request ID once."""
        if not isinstance(data, dict) or set(data) != {"version", "changes", "sealed"}:
            raise ValueError("not a remote access setting")
        if type(data["version"]) is not int or data["version"] != FORMAT:
            raise ValueError(f"of another version: {data['version']!r}")
        if not isinstance(data["changes"], list) or not isinstance(data["sealed"], list):
            raise ValueError("its changes or sealed requests are not lists")

        changes = tuple(Change.from_stored(item) for item in data["changes"])
        sealed = tuple(request_id_of(item) for item in data["sealed"])
        revisions = [change.revision for change in changes]
        if revisions and revisions != list(range(revisions[0], revisions[0] + len(revisions))):
            raise ValueError("its revisions are not one after another")
        ids = [change.request_id for change in changes] + list(sealed)
        if len(set(ids)) != len(ids) or len(changes) > KEPT or len(sealed) > SEALED:
            raise ValueError("a request ID twice, or more than are kept")
        return changes, sealed

    def _read(self) -> tuple[tuple[Change, ...], tuple[str, ...]]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return (), ()
        except (OSError, ValueError) as error:
            raise self._unreadable(str(error)) from None

        try:
            return self._parsed(data)
        except ValueError as error:
            raise self._unreadable(str(error)) from None

    def _write(self, changes: tuple[Change, ...], sealed: tuple[str, ...]) -> None:
        """Replace the kept changes and sealed requests, under the settings lock; the file is
        private (0600)."""
        from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

        stored = {
            "version": FORMAT,
            "changes": [change.to_stored() for change in changes],
            "sealed": list(sealed),
        }
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with locked_directory(self._path.parent):
            write_text_atomic(self._path, json.dumps(stored, indent=2) + "\n")

    def _readable(self) -> None:
        """Refuse what needs the setting when it could not be read: it is unknown, never off."""
        if self._unread is not None:
            raise self._unread

    def _made(self, request_id: str) -> Change | None:
        """The kept change ``request_id`` made, if any."""
        return next((change for change in self._changes if change.request_id == request_id), None)

    """Applying"""

    def _applying_done(self, task: asyncio.Task[None]) -> None:
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.error("Remote access could not apply its setting: %s", error, exc_info=error)

    async def _applied(
        self, enabled: bool | None, revision: int, after: asyncio.Task[None] | None
    ) -> None:
        if after is not None:
            with contextlib.suppress(Exception):
                await after
        await self._apply(enabled, revision)

    def _follow(self, enabled: bool | None, revision: int) -> None:
        """Apply the setting at ``revision`` after the change before it was applied."""
        self._applying = asyncio.create_task(
            self._applied(enabled, revision, self._applying), name="remote_apply"
        )
        self._applying.add_done_callback(self._applying_done)

    async def _commit(self, changes: tuple[Change, ...]) -> None:
        """Write ``changes`` and apply the last, as one commit: once its write begins it is
        finished, whatever happens to the caller; a write that fails changes nothing."""
        await asyncio.to_thread(self._write, changes, self._sealed)
        self._changes = changes
        self._follow(self._setting.enabled, self._setting.revision)

    """Setting"""

    def setting(self, principal: Principal) -> Setting:
        """The setting as last written."""
        permit(principal, Action.REMOTE_READ)
        self._readable()
        return self._setting

    async def _seal(self, request_id: str) -> None:
        """Keep ``request_id`` refused from now on (the oldest let go past ``SEALED``), written
        before it is said not applied: once its write begins it is finished."""
        sealed = (*self._sealed, request_id)[-SEALED:]

        async def write() -> None:
            await asyncio.to_thread(self._write, self._changes, sealed)
            self._sealed = sealed

        await wait_for_cleanup(asyncio.create_task(write(), name="remote_seal"))

    async def request(self, principal: Principal, request_id: str, base_revision: int) -> Request:
        """What became of the change ``request_id`` made on ``base_revision``, read back
        without sending it again, once a change being written has been. Not applied is final:
        the request is sealed first, so that, arriving late, it is refused, never applied."""
        permit(principal, Action.REMOTE_READ)
        self._readable()
        async with self._writing:
            if (found := self._made(request_id)) is not None:
                return Request(request_id, RequestState.APPLIED, found.revision, found.enabled)
            if request_id in self._sealed:
                return Request(request_id, RequestState.NOT_APPLIED)

            # Not among those kept: not written, when every change after its base is kept.
            oldest = self._changes[0].revision if self._changes else 1
            if oldest > base_revision + 1:
                return Request(request_id, RequestState.UNKNOWN)

            await self._seal(request_id)
            return Request(request_id, RequestState.NOT_APPLIED)

    async def change(
        self, principal: Principal, *, enabled: bool, base_revision: int, request_id: str
    ) -> Setting:
        """Write the setting once, and answer it as it is then: ``revision_conflict`` when it is
        no longer at the revision read. The same request again writes nothing (another change
        under its ID: ``request_conflict``)."""
        permit(principal, Action.REMOTE_WRITE)
        self._readable()
        async with self._writing:
            if (same := self._made(request_id)) is not None:
                if (same.enabled, same.revision) != (enabled, base_revision + 1):
                    raise ManagementError("request_conflict", "This request ID made another change")
                return self._setting
            if request_id in self._sealed:
                raise ManagementError(
                    "request_conflict", "This request was read back as not applied: make a new one"
                )

            held = self._setting
            if held.revision != base_revision:
                raise ManagementError(
                    "revision_conflict",
                    f"Remote access was changed since revision {base_revision}: "
                    f"it is at {held.revision}",
                )

            change = Change(request_id, held.revision + 1, enabled, time.time())
            changes = (*self._changes, change)[-KEPT:]
            await wait_for_cleanup(asyncio.create_task(self._commit(changes), name="remote_write"))
            return self._setting

    """Lifecycle"""

    async def load(self) -> None:
        """Read the setting kept and apply it: once the Host listens. One that cannot be read is
        applied as unknown (the Host still starts)."""
        try:
            self._changes, self._sealed = await asyncio.to_thread(self._read)
        except ManagementError as error:
            logger.error("%s", error.message)
            self._unread = error
            self._follow(None, 0)
            return
        self._follow(self._setting.enabled, self._setting.revision)

    async def aclose(self) -> None:
        """Let the change being applied finish: the setting stays as written."""
        applying, self._applying = self._applying, None
        if applying is not None:
            with contextlib.suppress(Exception):
                await wait_for_cleanup(applying)
