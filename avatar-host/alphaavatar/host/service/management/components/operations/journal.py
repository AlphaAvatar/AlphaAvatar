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
"""The Host's record of its long operations, kept across its restarts (``settings/host/
operations``): what lets a caller whose answer was lost read back what became of its request.

- ``<id>.json``: an operation kept whole, its result included, as last written: when it was
  accepted (before its work begins), when a cancel was asked, and when it ended. Its phase,
  progress and running state are live only.
- ``ended.json``: the ended operations whose full record is no longer kept, how each ended and
  the request that started it.
- ``journal.json``: the record's ``epoch`` and ``forgotten_through``, the newest sequence no
  longer kept in any form.

Every file is replaced whole and private (0600), in a private directory. Only the Host that holds
the home's lock writes here, so nothing else serializes the writes. Every method blocks: call it
off the event loop.

A record that cannot be read is set aside (``<name>.unreadable``) and the record begins a new
epoch: what it held cannot be told, so no reading taken before says an operation was never
accepted.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
from typing import TYPE_CHECKING, Any

from .schemas import EndedOperation, JournalContents, Operation

if TYPE_CHECKING:
    from pathlib import Path

logger = logging.getLogger(__name__)

FORMAT = 1
_STATE, _ENDED = "journal.json", "ended.json"


class Journal:
    """The files of one Host's record of operations."""

    def __init__(self, directory: Path) -> None:
        self._directory = directory

    def _write(self, name: str, value: dict[str, Any]) -> None:
        from alphaavatar.agents.utils.files.atomic import write_text_atomic

        text = json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n"
        write_text_atomic(self._directory / name, text, durable=True)

    def _set_aside(self, path: Path, why: str) -> None:
        logger.error("Operation record set aside path=%s reason=%s", path, why)
        try:
            path.replace(path.with_name(path.name + ".unreadable"))
        except OSError as error:
            logger.error("Cannot set aside path=%s error=%s", path, error)

    def _read(self, path: Path) -> dict[str, Any] | None:
        """The file's mapping of this format, or None once it is set aside."""
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            self._set_aside(path, f"{type(error).__name__}: {error}")
            return None
        if not isinstance(data, dict) or data.get("format") != FORMAT:
            self._set_aside(path, "not a record of this format")
            return None
        return data

    def load(self) -> JournalContents:
        """Everything kept, the directory made private first. An operation that had not ended
        is returned as it was last written: its ending is the caller's to decide."""
        self._directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(self._directory, 0o700)
        state_path, ended_path = self._directory / _STATE, self._directory / _ENDED
        damaged = False

        operations: list[Operation] = []
        for path in sorted(self._directory.glob("*.json")):
            if path.name in (_STATE, _ENDED):
                continue
            data = self._read(path)
            try:
                operations.append(Operation.from_stored(data["operation"]))
            except (TypeError, KeyError, ValueError) as error:
                if data is not None:
                    self._set_aside(path, f"{type(error).__name__}: {error}")
                damaged = True

        ended: list[EndedOperation] = []
        if ended_path.exists():
            data = self._read(ended_path)
            try:
                ended = [EndedOperation.from_stored(item) for item in data["ended"]]
            except (TypeError, KeyError, ValueError) as error:
                if data is not None:
                    self._set_aside(ended_path, f"{type(error).__name__}: {error}")
                damaged = True

        # Its state: read as written; unreadable, or missing beside records, is damage.
        state = self._read(state_path) if state_path.exists() else None
        try:
            epoch, forgotten = str(state["epoch"]), int(state["forgotten_through"])
        except (TypeError, KeyError, ValueError):
            epoch, forgotten = "", 0
            damaged = damaged or state is not None or bool(operations or ended)
        if not epoch or damaged:
            # A new record, or what was lost cannot be told: a reading taken before proves
            # nothing now, and every sequence it may have held counts as forgotten.
            epoch = secrets.token_hex(8)
            if damaged:
                sequences = [o.sequence for o in operations] + [e.sequence for e in ended]
                forgotten = max([forgotten, *sequences])
            self.save_state(epoch, forgotten)
        return JournalContents(epoch, forgotten, operations, ended, damaged)

    def save(self, operation_id: str, stored: dict[str, Any]) -> None:
        """Write an operation as ``Operation.stored`` gave it, taken where it changes."""
        self._write(f"{operation_id}.json", {"format": FORMAT, "operation": stored})

    def remove(self, operation_id: str) -> None:
        (self._directory / f"{operation_id}.json").unlink(missing_ok=True)

    def save_ended(self, ended: list[EndedOperation]) -> None:
        self._write(_ENDED, {"format": FORMAT, "ended": [item.stored() for item in ended]})

    def save_state(self, epoch: str, forgotten_through: int) -> None:
        state = {"format": FORMAT, "epoch": epoch, "forgotten_through": forgotten_through}
        self._write(_STATE, state)
