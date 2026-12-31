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
"""Configuration files: bundles and profiles, read and saved by revision."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, field_validator

from .avatar import Configuration
from .base import Answer, Body

ConfigKind = Literal["bundles", "profiles"]


class ConfigFile(Answer):
    name: str
    revision: str


class ConfigList(Answer):
    """The bundles and profiles by revision, the default bundle if one is set, and why the
    settings could not be read when they cannot."""

    default_bundle: str | None
    settings_problem: str | None
    bundles: list[ConfigFile]
    profiles: list[ConfigFile]


class ConfigText(Answer):
    """A file as written, its revision that of its bytes. A credential's value it holds is
    masked, and ``editable`` false: saving the masked text would replace that value."""

    kind: ConfigKind
    name: str
    revision: str
    text: str
    editable: bool
    problem: str | None


class SaveConfig(Body):
    """Save over ``base_revision``; null creates the file."""

    text: str
    base_revision: str | None = None


class CreateBundle(Body):
    """A new bundle, as ``config init`` makes it: the default where none is set, unless
    ``create_only`` (never the default: enabling it is asked apart, once it is checked)."""

    name: str = Field(min_length=1)
    avatar_id: str = Field(min_length=1)
    create_only: bool = False


class CreatedBundle(Answer):
    """The bundle and its profiles, and the default bundle after: this one, the one kept, or
    none (created only, where none was set)."""

    bundle: str
    profiles: list[str]
    default_bundle: str | None


class ChooseDefault(Body):
    """The default bundle chosen. ``reviewed``: each file's revision as a check read it (its
    result's ``files``), so the bundle is made the default only while they are unchanged; none,
    chosen as ``config`` chooses one."""

    bundle: str = Field(min_length=1)
    reviewed: dict[str, str] | None = None

    @field_validator("reviewed")
    @classmethod
    def _named(cls, reviewed: dict[str, str] | None) -> dict[str, str] | None:
        if reviewed is not None and (
            not reviewed or not all(name and given for name, given in reviewed.items())
        ):
            raise ValueError("reviewed names each file a check read with its revision")
        return reviewed


class KeptChecks(Body):
    """The parts' checks that passed in an earlier check, over the files it read (each revision,
    as its result's ``files``) and the environment installed then (its result's
    ``environment``): each kept where the files it reads and what is installed are unchanged."""

    files: dict[str, str]
    environment: str | None
    checks: list[str]


class CheckConfiguration(Configuration):
    """A configuration checked as `config check` checks it, item by item; ``credentials``: that
    each credential it needs holds a value checked too, as start reads them; ``reach``: each
    service its parts reach as they run reached too, nothing asked of it; ``keep``, the parts'
    checks an earlier check passed, not run again over what is unchanged since."""

    credentials: bool = False
    reach: bool = False
    keep: KeptChecks | None = None


class DefaultBundle(Answer):
    default_bundle: str
