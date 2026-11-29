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


@dataclass(frozen=True, slots=True)
class Credential:
    """A variable the chosen services read: what reads it, whether it is secret and needed."""

    name: str
    purpose: str
    secret: bool = True
    required: bool = True


@dataclass(frozen=True, slots=True)
class Part:
    """A part as setup shows it: who runs it (its provider, or for speech its
    implementation), its model and where a server of one's own is (``public_address``);
    whether it runs, and why its model is not told where its settings do not tell it."""

    provider: str | None
    model: str | None
    server: str | None = None
    on: bool | None = True  # None: whether it runs is not told either.
    unknown: str | None = None


@dataclass(frozen=True, slots=True)
class Shown:
    """What a bundle runs with, as shown before installing: a new bundle's selection, or an
    existing bundle's settings, in the same terms."""

    voice: bool
    vision: bool
    local_models: bool
    env_memory: bool | None  # None: not told, as its row in ``models`` says why.
    models: dict[str, Part]  # Each part with a model of its own, by its name in ``LABELS``.
    embeddings: tuple[tuple[Part, tuple[str, ...]], ...]  # Each embedding, and its stores.
    transcription: Part | None  # None: no speech in.
    synthesis: Part | None
    speaker: str | None  # The voice; None, the model's own.
    speed: float | None
    instructions: bool  # Whether the speech model reads instructions.
    # By store: its backend, and where it is (a directory, a server; None, the workspace's).
    vectors: dict[str, tuple[str, str | None]]
    tools: tuple[str, ...]  # Each tool on, described.
