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

from alphaavatar.host.tools.setup.enums import InstallStage

from .base import Answer, Body

"""Parts"""


class Shown(Answer):
    """How an interface names what it shows to a person, as its module gives it, each by
    language (``en``, ``zh``): its title, a short purpose, and, for a part, a short name for
    what it does; each empty where the module gives none, and an interface then names it by
    its schema's title or by what it is."""

    title: dict[str, str]
    purpose: dict[str, str]
    use: dict[str, str]


class Implementation(Answer):
    """One a part can select: whether it is installed here, and what installs it (the catalog's
    requirement; null where the catalog offers none, or the Host installs nothing)."""

    name: str
    installed: bool
    package: str | None


class SetupPart(Answer):
    """A setting that selects an implementation, as its schema declares it: its part's title
    and how its module names it, the capability type, the one its schema gives (null: off) and
    whether it can be off."""

    location: str
    title: str
    shown: Shown
    module: str
    default: str | None
    optional: bool
    offered: list[Implementation]


class RunningEnvironment(Answer):
    """In an installed package, what the Host runs and what current points to now, each a
    version or an environment of its prefix (``versions/<id>``, ``envs/<id>``; current null:
    none): ``restart_required`` when an installation switched current since the Host started,
    what it installed used once the Host starts again."""

    runs: str
    current: str | None
    restart_required: bool


class SetupParts(Answer):
    """What each part can select; ``installs``: whether this Host's Setup installs packages
    (an installed package with its catalog), else it offers what is installed only; and the
    environment it runs (null outside an installed package)."""

    installs: bool
    parts: list[SetupPart]
    environment: RunningEnvironment | None


"""The last upgrade"""


class UpgradeProblem(Answer):
    """A setting at fault as the target build located it: where it is in the configuration, what
    is wrong, its section and part, and the file and line holding it (null: not known); never
    its value."""

    location: str
    problem: str
    section: str | None
    part: str | None
    file: str | None
    line: int | None


class UpgradeBundle(Answer):
    """A bundle an upgrade names: to repair, its settings at fault (``problems``) and the check's
    diagnostic; or not checked, why its check did not tell (``detail``)."""

    bundle: str
    problems: list[UpgradeProblem]
    detail: str | None


class LastUpgrade(Answer):
    """How the last upgrade of this installation ended: ``upgraded``, current switched to the
    target, its bundles checked unless a recovery finished it (``checked`` false), each to
    repair before it starts, or not checked; ``pending``, nothing changed, the target ready but
    unable to tell what to install from the configuration named to repair, until the same
    command runs again; ``failed`` or ``stopped``, current as it was (``failure``). The builds
    current ran before (``previous``) and runs as it ended (``current``), and the target (null:
    not known), when (``at``)."""

    state: Literal["upgraded", "pending", "failed", "stopped"]
    at: str
    previous: str | None
    target: str | None
    current: str | None
    checked: bool
    repair: list[UpgradeBundle]
    unchecked: list[UpgradeBundle]
    failure: str | None


class UpgradeAnswer(Answer):
    """The last upgrade, as the installation keeps it (null: none kept, or no installed package
    runs this Host); ``problem``, where what is kept is not one."""

    upgrade: LastUpgrade | None
    problem: str | None


"""A bundle's form"""


class FormSection(Answer):
    """Where a section is written: the bundle, or the profile its ``profiles`` places there, by
    its name in the home (``bundles/<name>``, ``profiles/<name>``); its title, how its module
    names it and the layer its profile is written in, as its schema declares them."""

    section: str
    title: str | None
    shown: Shown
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
    """A capability switched on or off, as its module names it, with what it uses while on: the
    models of its tasks, the credentials they read and the local inference runners its being
    off leaves out."""

    path: list[str]
    value: bool
    description: str | None
    shown: Shown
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
    (null: the provider's), where that server and the variable of its key are written, as the
    task's module declares them (``server_path``, ``key_path``), and the providers its backend
    serves with the models each offers; named as the nearest setting holding it names itself
    (``shown``), its ``kind`` its role where none does."""

    path: list[str]
    kind: Literal["llm", "embedding"]
    shown: Shown
    provider: str
    model: str
    server: str | None
    server_path: list[str]
    key_path: list[str]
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
    shown: Shown


class ServerSetting(Answer):
    """A server of one's own in place of the provider's (null), for the implementation ``of``,
    the variable of its key written at ``key_path``, as its mark declares it; ``remote_https``:
    one on another machine is reached over HTTPS only."""

    path: list[str]
    kind: Literal["server"]
    value: str | None
    key_path: list[str]
    of: str | None
    remote_https: bool
    shown: Shown


class SignInRole(Answer):
    """How a credential can be filled by signing in (``credentials.sign_in``), as an installed
    sign-in says what it fills: its method, the role this variable takes in what it gives, and
    the service's name as shown."""

    method: str
    role: str
    name: str


class NeededCredential(Answer):
    """A credential the selected parts read, or a setting names (``purpose`` then its location,
    such as an MCP server's header): what for, whether it is a secret and required; never its
    value. As start reads it, by the rule it is read by (a credential's empty or blank value
    gives way to the next source; an ordinary variable's, such as one a header other than
    ``Authorization`` interpolates, is read as it is): ``source``, where the value read comes
    from (null where none is read, or where none of the sources holds the value read);
    ``state``, whether that holds a value (``blank``: empty or only whitespace); ``stored``,
    whether it is stored; ``sign_in``, how signing in can fill it (null: typed only). A variable
    is listed once for each source and state its reads find, ``purpose`` naming those reads:
    twice where an ordinary interpolation reads it empty and a placeholder, filled, the .env
    file's value. ``service``: the one service its parts read it for, as people know it (null:
    none, or more than one); ``readers``: those parts, each by the setting selecting it, which
    the form's ``parts`` name."""

    name: str
    purpose: str
    service: str | None
    readers: list[str]
    secret: bool
    required: bool
    source: Literal["environment", "env_file", "stored"] | None
    state: Literal["set", "blank", "unset"]
    stored: bool
    sign_in: SignInRole | None = None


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
    """The section whose directory holds a profile, refusing it: the settings at fault."""

    section: str
    problems: list[LocatedProblem]


class ProfileProblem(Answer):
    """Why a profile is no section's choice: ``outside``, it leads outside the home's profiles;
    ``unreadable``, it is not read as a profile (``detail``, at ``line`` where known);
    ``undetermined``, no section's directory holds it (``<group>/<layer>/<section>/<name>``), so
    it is not checked."""

    kind: Literal["outside", "unreadable", "undetermined"]
    detail: str | None
    line: int | None


class ProfileChoice(Answer):
    """A profile of the home as the choice of the section whose directory holds it
    (``<group>/<layer>/<section>/<name>``, the layer the section's schema declares), and of no
    other, by its name in the home (``profiles/<name>``), at the revision read (null: not
    readable), with who shares it, as a ``FormFile``: ``fits``, that section, where it loads
    there or is not known not to; else ``refused``, the section refusing it. Where no section's
    directory holds it or it is not read as one, why (``problem``). A bundle's current profile
    is listed as any other, ``sections`` saying which it is."""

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
    # Each setting written that this version refuses, left out, its default in ``values``
    refused: list[LocatedProblem]
    switches: list[SetupSwitch]
    models: list[TaskModel | AskedSetting | ServerSetting]
    needs: list[NeededCredential]
    dependencies: list[Dependency]
    profiles: list[ProfileChoice]


"""Saving a bundle's form"""


class FormChange(Body):
    """A setting set to ``value``, or removed (``remove``), by the keys leading to it in the
    configuration, as the form's ``written`` and ``values`` name them: the section first."""

    path: list[str] = Field(min_length=1)
    value: Any = None
    remove: bool = False


class SaveForm(Body):
    """What a bundle's form changes, over the revision of each file as the form read it
    (``revisions``, by the form's ``files`` names; the bundle's always, and each file the save
    writes): settings by their paths (``changes``), and a section's profile chosen
    (``profiles``: by its name in the home, as the form's ``profiles`` offer it for that
    section; null for none). For a save, ``reaches``: the bundles the caller showed as reached,
    as the review answered them; a save reaching another is refused."""

    revisions: dict[str, str]
    changes: list[FormChange] = []
    profiles: dict[str, str | None] = {}
    reaches: list[str] = []


class InstallForm(SaveForm):
    """What installing for a bundle's form asks: the form as a save would write it, and the stage
    installed: its parts alone (``parts``), or with the packages for the local inference of the
    capabilities on (``whole``), as setup installs a bundle."""

    stage: InstallStage = InstallStage.WHOLE


class RemovedLine(Answer):
    """A line of a file as written that a save removes or replaces, by its number there, its
    credentials masked as a file's text is shown."""

    line: int
    text: str


class PlannedFile(Answer):
    """A file a save writes: as the form names it, the file written by its name in the home (a
    link's target: what shares it goes on sharing it), the revision it is written over and the
    one written, every bundle reading it, whom the save reaches, and the lines it removes or
    replaces there (``removed``: a section a profile replaces, comments among them; empty in a
    save's own answer)."""

    name: str
    file: str
    base_revision: str
    revision: str
    bundles: list[str]
    removed: list[RemovedLine]


class InstallPlan(Answer):
    """What installing for a bundle's form, saved, would do at its stage, before anything is:
    whether the current environment holds what the stage installs already (``holds``); the
    parts' packages and download, then what the local inference of its capabilities adds,
    exactly where the current environment holds the parts and the whole is asked
    (``local_inference_exact``: the capabilities as chosen), else the most it may add; the room
    the installation needs (0: its environment is there) and the room the installation has;
    what this machine lacks for it; and whether this build's own packages are published
    nowhere, so it cannot install (``unpublished``)."""

    holds: bool
    packages: int
    download_bytes: int
    local_inference_packages: int
    local_inference_up_to_bytes: int
    local_inference_exact: bool
    room_bytes: int
    needs_bytes: int
    machine: list[str]
    unpublished: bool


class SaveReview(Answer):
    """A save checked and not made: the files it writes (none where every change is already
    written), the bundles it reaches, those whose files cannot be read, so whether it reaches
    them is not known; and, as the configuration would then load, each selection no installed
    package serves and what the selections need installed, with what this environment misses
    of it."""

    bundle: str
    files: list[PlannedFile]
    reaches: list[str]
    unread_bundles: list[str]
    unavailable: list[UnservedPart]
    dependencies: list[Dependency]
