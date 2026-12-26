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

from typing import Any, Literal

from pydantic import Field

from .base import Answer

"""Parts"""


class Implementation(Answer):
    """One a part can select: whether it is installed here, and what installs it (the catalog's
    requirement; null where the catalog offers none, or the Host installs nothing)."""

    name: str
    installed: bool
    package: str | None


class SetupPart(Answer):
    """A setting that selects an implementation, as its schema declares it: its part's title,
    the capability type, the one its schema gives (null: off) and whether it can be off."""

    location: str
    title: str
    module: str
    default: str | None
    optional: bool
    offered: list[Implementation]


class SetupParts(Answer):
    """What each part can select; ``installs``: whether this Host's Setup installs packages
    (an installed package with its catalog), else it offers what is installed only."""

    installs: bool
    parts: list[SetupPart]


"""A bundle's form"""


class FormSection(Answer):
    """Where a section is written: the bundle, or the profile its ``profiles`` places there, by
    its name in the home (``bundles/<name>``, ``profiles/<name>``); its title and the layer its
    profile is written in, as its schema declares them."""

    section: str
    title: str | None
    layer: str | None
    file: str


class FileLink(Answer):
    """A file name that is itself a link: the file it leads to, by its name in the home (null:
    outside its kind's directory), and the bundles reading through the link, whom alone a save
    by this name reaches, as a save replaces the link, not what it leads to."""

    target: str | None
    bundles: list[str]


class FormFile(Answer):
    """A file the form was read from, as the bundle names it, at the revision read, with every
    bundle reading the file it leads to, whatever name each gives it: a change of that file
    reaches them all; ``link``: where the name is itself a link (null: it is not)."""

    name: str
    revision: str
    bundles: list[str]
    link: FileLink | None


class FormPart(SetupPart):
    """A part as the bundle selects it: ``value`` as written, offered or not."""

    value: str | None


class PartSettings(Answer):
    """A setting a selected part's implementation reads itself, as it declares it: where it is
    (its ``init_config``; a mapping whose entries it reads, such as MCP's servers), the
    implementation, and its JSON Schema, by which ``values`` shows it; ``available`` false
    (``schema`` null) where no installed package serves the part, so what it reads is not
    known here (``unavailable``)."""

    path: list[str]
    location: str
    implementation: str
    available: bool
    json_schema: dict[str, Any] | None = Field(alias="schema")


class UnservedPart(Answer):
    """A selection no installed package serves, which a start refuses: the setting selecting
    it, its capability type and implementation, what is wrong, whether no installed package
    declares it (``missing``; else the one declaring it does not load), the package that would
    serve it (null: none known here), and whether this Host's Setup installs that package
    (``installs``)."""

    location: str
    module: str
    implementation: str
    problem: str
    missing: bool
    package: str | None
    installs: bool


class WrittenKey(Answer):
    """A key written in the files, by the keys leading to it in the configuration, with its
    line in its section's file; ``expression``: its value is an interpolation, which loading
    resolves rather than takes as written."""

    path: list[str]
    line: int
    expression: bool


class SwitchModel(Answer):
    task: str
    provider: str
    model: str


class SwitchCredential(Answer):
    name: str
    required: bool


class SetupSwitch(Answer):
    """A capability switched on or off, with what it uses while on: the models of its tasks,
    the credentials they read and the local inference runners its being off leaves out."""

    path: list[str]
    value: bool
    description: str | None
    models: list[SwitchModel]
    credentials: list[SwitchCredential]
    local: list[str]


class TaskProvider(Answer):
    name: str
    title: str
    server: bool
    models: list[str]


class TaskModel(Answer):
    """A provider task's model: its provider and model as written, its server of one's own
    (null: the provider's), and the providers its backend serves with the models each offers."""

    path: list[str]
    kind: Literal["llm", "embedding"]
    provider: str
    model: str
    server: str | None
    providers: list[TaskProvider]


class AskedSetting(Answer):
    """A value a schema marks for setup to ask: ``value`` as written, its options, ``default``
    the value where it is one of them, whether any other may be typed and whether it can be
    null."""

    path: list[str]
    kind: Literal["setting"]
    value: str | None
    default: str | None
    options: list[str]
    custom: bool
    optional: bool
    description: str | None


class ServerSetting(Answer):
    """A server of one's own in place of the provider's (null), for the implementation ``of``;
    ``remote_https``: one on another machine is reached over HTTPS only."""

    path: list[str]
    kind: Literal["server"]
    value: str | None
    of: str | None
    remote_https: bool


class NeededCredential(Answer):
    """A credential the selected parts read, or a setting names (``purpose`` then its location,
    such as an MCP server's header): what for, whether it is a secret and required; never its
    value. As start reads it, by the rule it is read by (a credential's empty or blank value
    gives way to the next source; an ordinary variable's, such as one a header other than
    ``Authorization`` interpolates, is read as it is): ``source``, where the value read comes
    from (null where none is read, or where none of the sources holds the value read);
    ``state``, whether that holds a value (``blank``: empty or only whitespace); ``stored``,
    whether it is stored. A variable is listed once for each source and state its reads find,
    ``purpose`` naming those reads: twice where an ordinary interpolation reads it empty and a
    placeholder, filled, the .env file's value."""

    name: str
    purpose: str
    secret: bool
    required: bool
    source: Literal["environment", "env_file", "stored"] | None
    state: Literal["set", "blank", "unset"]
    stored: bool


class Dependency(Answer):
    """A package a selection needs, by the setting needing it, and what of it this Host's
    environment misses (empty: none)."""

    location: str
    requirement: str
    missing: list[str]


class LocatedProblem(Answer):
    """A setting at fault, as config check locates it: where it is in the configuration, what is
    wrong, and the file and line holding it (null: not known); never its value."""

    location: str
    problem: str
    file: str | None
    line: int | None


class ProfileFit(Answer):
    """A section a profile fills, checked as start would load this bundle with it there in place
    of what the bundle writes: ``loads``; ``not_installed``, loading only by keeping a selection
    no installed package serves (``unavailable``), its own settings not checked; ``unchecked``,
    the check failing otherwise (``detail``: the failure's type), so whether it loads is not
    known. What it selects there, by the setting selecting it (null: Off), and what those
    selections need installed, with what this environment misses of it (``dependencies``)."""

    section: str
    state: Literal["loads", "not_installed", "unchecked"]
    selects: dict[str, str | None]
    unavailable: list[UnservedPart]
    dependencies: list[Dependency]
    detail: str | None


class ProfileRefusal(Answer):
    """A section a profile says it fills, refusing it: the settings at fault."""

    section: str
    problems: list[LocatedProblem]


class ProfileProblem(Answer):
    """Why a profile is no section's choice: ``outside``, it leads outside the home's profiles;
    ``unreadable``, it is not read as a profile (``detail``, at ``line`` where known);
    ``undetermined``, it writes nothing that says which section it fills."""

    kind: Literal["outside", "unreadable", "undetermined"]
    detail: str | None
    line: int | None


class ProfileChoice(Answer):
    """A profile of the home as a choice for this bundle's sections, by its name in the home
    (``profiles/<name>``), at the revision read (null: not readable), with who shares it, as a
    ``FormFile``. The sections it says it fills by what it writes there, as their schemas
    declare them (a setting only that section has, or the setting selecting its
    implementation naming one of that type, installed or offered, or Off where it may be off;
    that it validates says nothing, an empty profile validating as every section): ``fits``,
    those it loads in, or is not known not to; where it fits none, each refusing it
    (``refused``). Where it says none or is not read as one, why (``problem``). A bundle's
    current profile is listed as any other, ``sections`` saying which it is."""

    name: str
    revision: str | None
    bundles: list[str]
    link: FileLink | None
    fits: list[ProfileFit]
    refused: list[ProfileRefusal]
    problem: ProfileProblem | None


class SetupForm(Answer):
    """A bundle as a form shows and edits it, read as start reads it."""

    bundle: str
    installs: bool
    sections: list[FormSection]
    files: list[FormFile]
    unread_bundles: list[str]  # Whether these name a profile is not known
    parts: list[FormPart]
    unavailable: list[UnservedPart]
    values: dict[str, Any]  # The configuration as loaded, credentials masked
    schemas: dict[str, Any]  # The JSON Schema of the Host's and the Avatar's sections
    settings: list[PartSettings]
    written: list[WrittenKey]
    switches: list[SetupSwitch]
    models: list[TaskModel | AskedSetting | ServerSetting]
    needs: list[NeededCredential]
    dependencies: list[Dependency]
    profiles: list[ProfileChoice]
