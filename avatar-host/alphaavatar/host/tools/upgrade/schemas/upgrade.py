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

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.tools.setup.environment import SetupError, Sources

if TYPE_CHECKING:
    from collections.abc import Mapping


def _fields(document: Any, kinds: Mapping[str, tuple[type, ...]], what: str) -> dict[str, Any]:
    """The fields of a handover's JSON document, each of its kind; anything else is refused."""
    if not isinstance(document, dict) or set(document) != set(kinds):
        raise SetupError(f"Not {what}: its fields are not the contract's")

    for key, kinds_of in kinds.items():
        value = document[key]
        if not isinstance(value, kinds_of) or (isinstance(value, bool) and bool not in kinds_of):
            raise SetupError(f"Not {what}: {key} is not what the contract holds")
    return document


@dataclass(frozen=True, slots=True)
class Source:
    """Where the target's package is: a release's URL, with the manifest published beside it,
    or a file, such as a CI build's, whose manifest is inside."""

    package: str | Path
    sha256: str | None = None  # Given; otherwise the .sha256 beside the package.
    manifest: dict[str, Any] | None = None  # A release's, read before its package is.
    artifacts: str | None = None  # Where the target's own wheels are, if not the default.

    def sources(self, manifest: Mapping[str, Any]) -> Sources:
        """The target's artifacts: where given; a build's own beside its file, unless it is a
        release's; otherwise its release's."""
        if self.artifacts is None and isinstance(self.package, Path) and not manifest["release"]:
            return Sources(str(self.package.parent))
        return Sources(self.artifacts, manifest["release"])


@dataclass(frozen=True, slots=True)
class Upgraded:
    """What an upgrade left current running: the build before and after, and where it points;
    the bundles whose configuration the new build refuses, theirs to repair before they run,
    and those whose check did not tell, to check again."""

    previous: str  # The build current ran.
    current: str  # The build it runs now: the same if it was the target already.
    path: Path | None = None  # Where current points, if it switched.
    runners: int | None = None  # The inference runners the new environment plans.
    bundle: str | None = None  # The default bundle, read under the lock, when current is one's.
    repair: tuple[str, ...] = ()  # The bundles whose configuration it refuses.
    unchecked: tuple[str, ...] = ()  # The bundles whose check did not tell.

    def document(self) -> dict[str, Any]:
        """As the executor writes it, its result, for the installer that handed it over."""
        found = asdict(self)
        return found | {
            "path": None if self.path is None else str(self.path),
            "repair": list(self.repair),
            "unchecked": list(self.unchecked),
        }

    @classmethod
    def read(cls, document: Any) -> Upgraded:
        kinds = {
            "previous": (str,),
            "current": (str,),
            "path": (str, type(None)),
            "runners": (int, type(None)),
            "bundle": (str, type(None)),
            "repair": (list,),
            "unchecked": (list,),
        }
        found = _fields(document, kinds, "an upgrade's result")
        for key in ("repair", "unchecked"):
            if not all(isinstance(name, str) for name in found[key]):
                raise SetupError(f"Not an upgrade's result: {key} is not what the contract holds")
        path = None if found["path"] is None else Path(found["path"])
        names = {key: tuple(found[key]) for key in ("repair", "unchecked")}
        return cls(**(found | {"path": path} | names))


@dataclass(frozen=True, slots=True)
class Handover:
    """What a running installation hands the target build's executor (``upgrade --continue``):
    the contract both read, sent as JSON on a pipe, never in argv; no credential is in it."""

    revision: int  # The handover contract's, as the target's manifest declares it.
    transaction: str  # This upgrade's ID: its record is <prefix>/.upgrades/<transaction>.json.
    prefix: Path  # The installation.
    lock: int  # The descriptor of <prefix>/.install.lock, held by the caller and inherited.
    source: str  # The build current runs: its base, or the base of its environment.
    target: str  # The build whose executor this is: <prefix>/versions/<target>.
    unpacked: bool  # The caller unpacked the target's base for this upgrade: it goes if it fails.
    home: Path  # The application home, whose settings and credentials the executor reads.
    current: str | None  # current's link as it was handed over: versions/... or envs/....
    artifacts: str | None  # Where the target's own wheels are: a URL, or a directory from /.
    release: str | None  # The target's release, whose assets hold them otherwise.
    step: int  # The number the executor's first step is shown with.
    result: Path  # Where the executor writes what current runs once it has switched.

    def document(self) -> dict[str, Any]:
        paths = {key: str(getattr(self, key)) for key in ("prefix", "home", "result")}
        return asdict(self) | paths

    @classmethod
    def read(cls, document: Any) -> Handover:
        found = _fields(
            document,
            {
                "revision": (int,),
                "transaction": (str,),
                "prefix": (str,),
                "lock": (int,),
                "source": (str,),
                "target": (str,),
                "unpacked": (bool,),
                "home": (str,),
                "current": (str, type(None)),
                "artifacts": (str, type(None)),
                "release": (str, type(None)),
                "step": (int,),
                "result": (str,),
            },
            "an upgrade handed over",
        )
        if (artifacts := found["artifacts"]) is not None and not (
            Sources(artifacts).remote or Path(artifacts).is_absolute()
        ):
            # The executor runs from /: a directory named from elsewhere is not the one meant.
            raise SetupError(f"Not an upgrade handed over: artifacts {artifacts} is not absolute")
        paths = {key: Path(found[key]) for key in ("prefix", "home", "result")}
        return cls(**(found | paths))


@dataclass(frozen=True, slots=True)
class Recovery:
    """What an installer hands a target build's executor to recover a transaction it left
    unfinished (``upgrade --recover``): the lock it holds and the transaction's ID."""

    revision: int
    transaction: str
    prefix: Path
    lock: int

    def document(self) -> dict[str, Any]:
        return asdict(self) | {"prefix": str(self.prefix)}

    @classmethod
    def read(cls, document: Any) -> Recovery:
        kinds = {"revision": (int,), "transaction": (str,), "prefix": (str,), "lock": (int,)}
        found = _fields(document, kinds, "a recovery handed over")
        return cls(**(found | {"prefix": Path(found["prefix"])}))


@dataclass(frozen=True, slots=True)
class Transaction:
    """An upgrade's record, which its executor writes before it changes anything and removes
    last: no credential is in it. Paths are relative to the prefix, as current's link is."""

    revision: int  # The handover contract the executor that wrote it speaks.
    id: str
    source: str  # The build it replaces.
    target: str  # The build whose executor wrote it, and whose code recovers it.
    original: str | None  # current's link as the transaction began.
    made: list[str] = field(default_factory=list)  # What it made, recorded before it appears.
    result: str | None = None  # Where current is to point, once that is known.

    def document(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def read(cls, document: Any) -> Transaction:
        kinds = {
            "revision": (int,),
            "id": (str,),
            "source": (str,),
            "target": (str,),
            "original": (str, type(None)),
            "made": (list,),
            "result": (str, type(None)),
        }
        found = _fields(document, kinds, "an upgrade's record")
        if not all(isinstance(item, str) for item in found["made"]):
            raise SetupError("Not an upgrade's record: made is not a list of paths")
        return cls(**found)
