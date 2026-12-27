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
"""The Avatar: its view, its runs, and the requests that start and stop it."""

from __future__ import annotations

import os
import re
from typing import Any

from pydantic import Field, field_validator, model_validator

from ...components.avatar.enums import AvatarState
from .base import Answer, Body

_REVISION = re.compile(r"sha256:[0-9a-f]{64}")


class ConfigSource(Answer):
    """The configuration a run loaded: a bundle (``file`` null) or a file (``bundle`` null)."""

    bundle: str | None
    file: str | None
    default: bool


class AvatarFailure(Answer):
    """Why a run failed: its stage, its diagnostic and, for a configuration that did not load,
    the settings at fault (``problems``, as ``config check --json`` says them)."""

    stage: str
    code: str
    message: str
    problems: dict[str, Any] | None

    @model_validator(mode="before")
    @classmethod
    def _problems(cls, data: Any) -> Any:
        # A failure that is no configuration's names no problems: null, never absent.
        return {"problems": None, **data} if isinstance(data, dict) else data


class AvatarRun(Answer):
    """One start of the Avatar. Overrides are listed by key alone: a value may be secret."""

    run: str
    id: str
    target: str | None
    override_keys: list[str]
    source: ConfigSource | None
    avatar_id: str | None
    files: dict[str, str]
    state: AvatarState
    phase: str
    stop_requested: bool
    failure: AvatarFailure | None
    requested_at: str
    ready_at: str | None
    ended_at: str | None


class AvatarView(Answer):
    """The Avatar: its state, its run, the start or stop under way, its runtime's own status
    while it runs, and whether a file it read changed since (saved is not running)."""

    state: AvatarState
    run: AvatarRun | None
    operation: str | None
    status: dict[str, Any] | None
    restart_required: bool
    changed_files: list[str]


class Configuration(Body):
    """A configuration as the CLI takes one: a bundle by name or a file by its absolute path
    (null: the default bundle), and KEY=VALUE overrides."""

    target: str | None = Field(None, min_length=1)
    overrides: list[str] = []

    @field_validator("target")
    @classmethod
    def _absolute(cls, target: str | None) -> str | None:
        # A relative file would be read from the Host's working directory, not the caller's.
        from alphaavatar.host.configs.loading.selection import is_file_argument

        if target is not None and is_file_argument(target) and not os.path.isabs(target):
            raise ValueError("A configuration file is named by its absolute path")
        return target

    @field_validator("overrides")
    @classmethod
    def _assignments(cls, overrides: list[str]) -> list[str]:
        if not all("=" in item and item.partition("=")[0] for item in overrides):
            raise ValueError("overrides is a list of KEY=VALUE strings")
        return overrides


class StartAvatar(Configuration):
    """Start an Avatar from a configuration, bound to what its caller reviewed: ``reviewed``
    names files as the configuration chose them, a bundle by its name (``bundles/<name>``) and
    a file by its path wherever it is, its profiles by name (``profiles/<name>``), as a check's
    ``files`` names them, each with the revision it was reviewed at. Each must be read at that
    revision when the start loads it, else the start fails (``configuration_changed``) and
    nothing runs."""

    reviewed: dict[str, str] = Field(default_factory=dict)

    @field_validator("reviewed")
    @classmethod
    def _revisions(cls, reviewed: dict[str, str]) -> dict[str, str]:
        if not all(name and _REVISION.fullmatch(given) for name, given in reviewed.items()):
            raise ValueError("reviewed maps each file's name to its sha256:<hex> revision")
        return reviewed


class StopAvatar(Body):
    """Stop the Avatar, or, given ``run``, only that run: whoever follows one run never stops
    the next."""

    run: str | None = Field(None, min_length=1)
