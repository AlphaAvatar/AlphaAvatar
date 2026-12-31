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

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path

    from alphaavatar.host.configs.files.editing import Change


@dataclass(frozen=True, slots=True)
class FormSave:
    """What a save of a bundle's form asks: the revision of each file as the form read it, and of
    each profile it chooses as the form offered it, by the form's names; its changes by their
    paths in the configuration; each section's profile chosen (None: none); and the bundles its
    caller showed as reached."""

    revisions: Mapping[str, str]
    changes: tuple[Change, ...]
    profiles: Mapping[str, str | None]
    reaches: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class RemovedLine:
    """A line of a file as written that a save removes or replaces: its number there and its
    text, each credential in it masked as a file's text is shown."""

    line: int
    text: str

    def to_dict(self) -> dict[str, Any]:
        return {"line": self.line, "text": self.text}


@dataclass(frozen=True, slots=True)
class PlannedFile:
    """A file a save writes: as the form names it (``name``), the file written, by its name in
    the home (``file``: a link's target), its path as named and its real path, the revision the
    save is made over and the one it writes, its text, the bundles reading the file, whom the
    save reaches; its text as written before (``base_text``); the section it holds (``section``:
    None for the bundle, whose keys are the configuration's); and, once a review read them, where
    a value is not shown in its text before and in the one written (``hidden_base``,
    ``hidden_text``: each by its line and column; None, not read, so no text is shown) and the
    lines the save removes or replaces there, masked (``removed``)."""

    name: str
    file: str
    named: Path
    path: Path
    base_revision: str
    revision: str
    text: str = field(repr=False)  # May hold what the form does not show: never logged
    bundles: tuple[str, ...]
    base_text: str = field(default="", repr=False)  # As text: never logged
    section: str | None = None
    hidden_base: tuple[tuple[int, int], ...] | None = None
    hidden_text: tuple[tuple[int, int], ...] | None = None
    removed: tuple[RemovedLine, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "file": self.file,
            "base_revision": self.base_revision,
            "revision": self.revision,
            "bundles": list(self.bundles),
            "removed": [line.to_dict() for line in self.removed],
        }


@dataclass(frozen=True, slots=True)
class SavePlan:
    """What a save of a bundle's form writes, and what that reaches: the files, every bundle
    reading one (``reaches``), the bundles whose files cannot be read, so whether it reaches
    them is not known (``unread``); as the configuration would then load, each selection no
    installed package serves and what the selections need installed (``unavailable``,
    ``dependencies``); and what decided it (``watched``)."""

    bundle: str
    files: tuple[PlannedFile, ...]
    reaches: tuple[str, ...]
    unread: tuple[str, ...]
    unavailable: tuple[dict[str, Any], ...] = ()
    dependencies: tuple[dict[str, Any], ...] = ()
    # What decided it, checked again before anything is written: each file it read for that (the
    # bundle, each it writes, each profile it chooses), by its name, its path as named, where
    # that led and its revision then.
    watched: tuple[tuple[str, Path, Path, str], ...] = ()

    def target(self) -> dict[str, Any]:
        """What a save's operation records before it writes anything: the bundle, and each file
        with the revision it is written over and the one it writes, by which a save the Host
        stopped under tells file by file whether it was written. Never a text."""
        files = [
            {"file": f.file, "base_revision": f.base_revision, "revision": f.revision}
            for f in self.files
        ]
        return {"bundle": self.bundle, "files": files}

    def to_dict(self) -> dict[str, Any]:
        return {
            "bundle": self.bundle,
            "files": [planned.to_dict() for planned in self.files],
            "reaches": list(self.reaches),
            "unread_bundles": list(self.unread),
            "unavailable": list(self.unavailable),
            "dependencies": list(self.dependencies),
        }
