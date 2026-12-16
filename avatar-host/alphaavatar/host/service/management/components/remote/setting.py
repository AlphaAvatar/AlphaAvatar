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
"""Remote access's setting: how paired devices may reach the Host from elsewhere (``Access``: on
its network, from outside it, by a relay). How it stands is apart (``routes``): this is
what was asked for.

The setting is declarative and versioned (``settings/host/remote.json``): a client writes the
whole access it allows, naming the revision it read and a request ID of its own, and the Host
writes it once, its revision one higher. A request whose answer was lost is read back by its ID
(``request``), never sent again, once a change being written has been: written (at which
revision), not written, or, older than the changes kept, unknown; the setting answered with it
is the one after that answer. Not written is final: when the request could still be written
(its base revision is the setting's), the Host first writes a change of no effect over it (a
sealing change, the setting as it was at the next revision), so that its base is gone for good
and, arriving late, it meets ``revision_conflict`` whatever else is read back or how often the
Host restarts. The same request sent again writes nothing.

Each change written is applied after it (``apply``, given by the Host), in the order written,
whatever happens to the caller once its write began. A setting that cannot be read is unknown,
never off, and never written over: a store of another version, or whose fields are not of
their own types, is not taken for any setting. One exception: a store of the version before
(``UPGRADED``, one switch, ``enabled``: from outside) is read as that access alone, its request
IDs and revisions as they were, and written in this version with the next change.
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
from .schemas import Access, Change, Request, Setting

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable
    from pathlib import Path

    from ...security.schemas import Principal

    Apply = Callable[[Access | None, int], Awaitable[None]]

logger = logging.getLogger(__name__)

STORE = "remote.json"
FORMAT = 4
UPGRADED = 3  # Before devices on the network and the relay (KD-63): its switch is from outside
KEPT = 16  # The changes kept, for requests read back


class RemoteAccess:
    """Remote access's setting: written by revision, read back by request, applied in order."""

    def __init__(self, settings_dir: Path, apply: Apply) -> None:
        # Where it is kept, and what keeps remote access as it says (the access, or None:
        # unknown).
        self._path = settings_dir / STORE
        self._apply = apply

        # The changes written, the last one the setting, or why they could not be read (then
        # never written over). One write, or reading back, at a time.
        self._changes: tuple[Change, ...] = ()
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
    def _upgraded(item: Any) -> Any:
        """A change as version ``UPGRADED`` wrote it, as this version writes it: its one switch
        (``enabled``) is from outside; nothing else allowed. Its types are checked as any."""
        if not isinstance(item, dict) or "enabled" not in item:
            raise ValueError("not a change")
        kept = {key: value for key, value in item.items() if key != "enabled"}
        return {**kept, "nearby": False, "outside": item["enabled"], "relay": False}

    @staticmethod
    def _parsed(data: Any) -> tuple[Change, ...]:
        """The changes a store holds, exactly as this version writes them, or as the version
        before did (``ValueError`` otherwise): its version, each field of its own type and
        range, the revisions rising, each request ID once."""
        if not isinstance(data, dict) or set(data) != {"version", "changes"}:
            raise ValueError("not a remote access setting")
        version = data["version"]
        if type(version) is not int or version not in (FORMAT, UPGRADED):
            raise ValueError(f"of another version: {version!r}")
        if not isinstance(data["changes"], list) or len(data["changes"]) > KEPT:
            raise ValueError("its changes are not a list of those kept")

        items = data["changes"]
        if version == UPGRADED:
            items = [RemoteAccess._upgraded(item) for item in items]
        changes = tuple(Change.from_stored(item) for item in items)
        revisions = [change.revision for change in changes]
        if any(later <= earlier for earlier, later in zip(revisions, revisions[1:], strict=False)):
            raise ValueError("its revisions do not rise")
        ids = [change.request_id for change in changes]
        if len(set(ids)) != len(ids):
            raise ValueError("a request ID twice")
        return changes

    def _read(self) -> tuple[Change, ...]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return ()
        except (OSError, ValueError) as error:
            raise self._unreadable(str(error)) from None

        try:
            return self._parsed(data)
        except (ValueError, TypeError, OverflowError) as error:
            raise self._unreadable(str(error)) from None

    def _write(self, changes: tuple[Change, ...]) -> None:
        """Replace the kept changes, under the settings lock; the file is private (0600)."""
        from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

        stored = {"version": FORMAT, "changes": [change.to_stored() for change in changes]}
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
        self, access: Access | None, revision: int, after: asyncio.Task[None] | None
    ) -> None:
        if after is not None:
            with contextlib.suppress(Exception):
                await after
        await self._apply(access, revision)

    def _follow(self, access: Access | None, revision: int) -> None:
        """Apply the setting at ``revision`` after the change before it was applied."""
        self._applying = asyncio.create_task(
            self._applied(access, revision, self._applying), name="remote_apply"
        )
        self._applying.add_done_callback(self._applying_done)

    async def _commit(self, changes: tuple[Change, ...]) -> None:
        """Write ``changes`` and apply the last, as one commit: once its write begins it is
        finished, whatever happens to the caller; a write that fails changes nothing."""
        await asyncio.to_thread(self._write, changes)
        self._changes = changes
        self._follow(self._setting.access, self._setting.revision)

    """Setting"""

    def setting(self, principal: Principal) -> Setting:
        """The setting as last written."""
        permit(principal, Action.REMOTE_READ)
        self._readable()
        return self._setting

    async def request(
        self, principal: Principal, request_id: str, base_revision: int
    ) -> tuple[Setting, Request]:
        """What became of the change ``request_id`` made on ``base_revision``, read back
        without sending it again, once a change being written has been; with the setting as it
        is then, never one from before that answer. Reading back may write (a sealing change),
        so it is for those who may change the setting. Not applied is final: a request whose
        base is still the setting's is sealed first, by a change of no effect at the next
        revision, so that arriving late it meets ``revision_conflict``."""
        permit(principal, Action.REMOTE_WRITE)
        self._readable()
        async with self._writing:
            if (found := self._made(request_id)) is not None:
                if found.sealed:
                    return self._setting, Request(request_id, RequestState.NOT_APPLIED)
                applied = Request(request_id, RequestState.APPLIED, found.revision, found.access)
                return self._setting, applied

            # Not among those kept: unknown when changes after its base were let go.
            held = self._setting
            oldest = self._changes[0].revision if self._changes else 1
            if oldest > base_revision + 1:
                return held, Request(request_id, RequestState.UNKNOWN)
            if base_revision < held.revision:  # Its base is gone already: never written now
                return held, Request(request_id, RequestState.NOT_APPLIED)

            seal = Change(request_id, base_revision + 1, held.access, time.time(), sealed=True)
            changes = (*self._changes, seal)[-KEPT:]
            await wait_for_cleanup(asyncio.create_task(self._commit(changes), name="remote_seal"))
            return self._setting, Request(request_id, RequestState.NOT_APPLIED)

    async def change(
        self, principal: Principal, *, access: Access, base_revision: int, request_id: str
    ) -> Setting:
        """Write the setting once, and answer it as it is then: ``revision_conflict`` when it is
        no longer at the revision read. The same request again writes nothing (another change
        under its ID: ``request_conflict``)."""
        permit(principal, Action.REMOTE_WRITE)
        self._readable()
        async with self._writing:
            if (same := self._made(request_id)) is not None:
                if same.sealed:
                    raise ManagementError(
                        "request_conflict",
                        "This request was read back as not applied: make a new one",
                    )
                if (same.access, same.revision) != (access, base_revision + 1):
                    raise ManagementError("request_conflict", "This request ID made another change")
                return self._setting

            held = self._setting
            if held.revision != base_revision:
                raise ManagementError(
                    "revision_conflict",
                    f"Remote access was changed since revision {base_revision}: "
                    f"it is at {held.revision}",
                )

            change = Change(request_id, held.revision + 1, access, time.time())
            changes = (*self._changes, change)[-KEPT:]
            await wait_for_cleanup(asyncio.create_task(self._commit(changes), name="remote_write"))
            return self._setting

    """Lifecycle"""

    async def load(self) -> None:
        """Read the setting kept and apply it: once the Host listens. One that cannot be read is
        applied as unknown (the Host still starts)."""
        try:
            self._changes = await asyncio.to_thread(self._read)
        except ManagementError as error:
            logger.error("%s", error.message)
            self._unread = error
            self._follow(None, 0)
            return
        self._follow(self._setting.access, self._setting.revision)

    async def aclose(self) -> None:
        """Let the change being applied finish: the setting stays as written."""
        applying, self._applying = self._applying, None
        if applying is not None:
            with contextlib.suppress(Exception):
                await wait_for_cleanup(applying)
