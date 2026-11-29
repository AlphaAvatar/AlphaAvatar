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

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.tools.setup.environment import Sources

if TYPE_CHECKING:
    from collections.abc import Mapping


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
    """What an upgrade left current running: the build before and after, and where it points."""

    previous: str  # The build current ran.
    current: str  # The build it runs now: the same if it was the target already.
    path: Path | None = None  # Where current points, if it switched.
    runners: int | None = None  # The inference runners the new environment plans.
    bundle: str | None = None  # The default bundle, read under the lock, when current is one's.
