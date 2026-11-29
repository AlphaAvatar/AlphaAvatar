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

import hashlib
import json
from dataclasses import asdict, dataclass
from typing import Any

FORMAT = 1  # Of a plan's document and the catalog it is made from.


@dataclass(frozen=True, slots=True)
class Artifact:
    """A distribution's file as the catalog has it: its SHA-256, size and where it is."""

    name: str
    version: str
    file: str
    sha256: str
    size: int
    url: str | None  # None: published beside the base package, by its release.
    glibc: str | None = None  # The oldest glibc its native code runs on; None: pure Python.
    cpu: tuple[str, ...] = ()  # CPU flags its native code needs.


@dataclass(frozen=True, slots=True)
class Plan:
    """What some requirements need beyond a base on one platform; ``id`` names its environment."""

    version: str
    platform: str
    base: str  # The base package's identifier, which the artifacts complete.
    requirements: tuple[str, ...]
    artifacts: tuple[Artifact, ...]

    @property
    def id(self) -> str:
        text = json.dumps(self.document(), sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(text.encode()).hexdigest()

    @property
    def download_bytes(self) -> int:
        return sum(artifact.size for artifact in self.artifacts)

    @property
    def glibc(self) -> str | None:
        floors = [a.glibc for a in self.artifacts if a.glibc is not None]
        return max(floors, key=lambda floor: tuple(map(int, floor.split(".")))) if floors else None

    @property
    def cpu(self) -> tuple[str, ...]:
        return tuple(sorted({flag for artifact in self.artifacts for flag in artifact.cpu}))

    def document(self) -> dict[str, Any]:
        return {
            "format": FORMAT,
            "version": self.version,
            "platform": self.platform,
            "base": self.base,
            "requirements": list(self.requirements),
            "artifacts": [
                asdict(artifact) | {"cpu": list(artifact.cpu)} for artifact in self.artifacts
            ],
        }
