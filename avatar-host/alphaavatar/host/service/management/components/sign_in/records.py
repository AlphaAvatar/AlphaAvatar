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
from __future__ import annotations

import contextlib
import dataclasses
import json
import os
import re
import shutil
import tempfile
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from .enums import Cleanup

if TYPE_CHECKING:
    from pathlib import Path

OPERATION = re.compile(r"[0-9a-f]{16}")  # An operation's ID: what names its record and its home


class RecordError(Exception):
    """A sign-in's record that is there but cannot be read or understood: never taken for
    none, so what it locates is never taken for cleaned up."""


@dataclass(frozen=True, slots=True)
class SignInRecord:
    """What a sign-in keeps on the Host for its recovery, written before each step that reaches
    the service: its operation and method, the variables it fills (by role), then the project it
    makes a key in with the mark that key is described by, the key's ID once known, and what is
    done (the key written to the credentials, deleted, the session signed out). No secret: the
    session lives in its home alone, and a key's secret only in memory until written."""

    operation: str
    method: str
    fills: dict[str, str]
    project: dict[str, str] | None = None
    mark: str | None = None
    key: str | None = None
    committed: bool = False
    key_gone: bool = False
    signed_out: bool = False
    # How its cleanup ended last, item by item, where one ran and left something.
    cleanup: dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"version": 1, **dataclasses.asdict(self)}

    @classmethod
    def from_dict(cls, data: Any) -> SignInRecord:
        if not isinstance(data, dict) or data.get("version") != 1:
            raise RecordError("not a sign-in record this Host reads")
        known = {item.name for item in dataclasses.fields(cls)}
        try:
            record = cls(**{name: value for name, value in data.items() if name in known})
        except TypeError as error:
            raise RecordError(f"a sign-in record missing what it must hold: {error}") from None
        if not OPERATION.fullmatch(record.operation) or not isinstance(record.fills, dict):
            raise RecordError("a sign-in record that names no operation")
        states = record.cleanup.values() if isinstance(record.cleanup, dict) else (None,)
        if not all(state in {item.value for item in Cleanup} for state in states):
            raise RecordError("a sign-in record whose cleanup this Host does not read")
        return record


class SignInRecords:
    """The sign-ins the Host keeps for their recovery (``settings/host/sign-in``, this user's
    alone): ``<operation>.json``, each replaced whole (written aside, synced, renamed, the
    directory synced), and ``<operation>/``, its temporary home. A record that cannot be read is
    said so (``RecordError``), never taken for none."""

    def __init__(self, directory: Path) -> None:
        self._directory = directory

    def _path(self, operation: str) -> Path:
        if not OPERATION.fullmatch(operation):
            raise ValueError("not an operation's ID")
        return self._directory / f"{operation}.json"

    def _ready(self) -> None:
        self._directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(self._directory, 0o700)

    def home(self, operation: str) -> Path:
        """The temporary home of ``operation``'s sign-in (not made here)."""
        return self._path(operation).with_suffix("")

    def make_home(self, operation: str) -> Path:
        """``operation``'s temporary home, made empty and this user's alone (mode 700)."""
        self._ready()
        home = self.home(operation)
        home.mkdir(mode=0o700)
        os.chmod(home, 0o700)
        return home

    def write(self, record: SignInRecord) -> None:
        """``record`` in place of the one before, whole or not at all."""
        self._ready()
        path = self._path(record.operation)
        descriptor, aside = tempfile.mkstemp(dir=self._directory, prefix=".", suffix=".json")
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                json.dump(record.to_dict(), stream, sort_keys=True)
                stream.flush()
                os.fsync(stream.fileno())
            os.chmod(aside, 0o600)
            os.replace(aside, path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(aside)
            raise
        directory = os.open(self._directory, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)

    def read(self, operation: str) -> SignInRecord | None:
        """``operation``'s record; None where there is none. One there that cannot be read raises
        ``RecordError``."""
        path = self._path(operation)
        try:
            text = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except OSError as error:
            raise RecordError(f"cannot read it: {error.strerror or error}") from None
        try:
            return SignInRecord.from_dict(json.loads(text))
        except ValueError:
            raise RecordError("not readable as a record") from None

    def listed(self) -> list[str]:
        """The operations a record or a home is kept for, oldest name first."""
        try:
            names = os.listdir(self._directory)
        except FileNotFoundError:
            return []
        found = {name.removesuffix(".json") for name in names}
        return sorted(name for name in found if OPERATION.fullmatch(name))

    def remove(self, operation: str) -> None:
        """``operation``'s home, then its record: what is left after it was cleaned up."""
        shutil.rmtree(self.home(operation), ignore_errors=True)
        with contextlib.suppress(FileNotFoundError):
            self._path(operation).unlink()
