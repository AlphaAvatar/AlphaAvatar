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
"""What a bundle's installed packages say of it, for setup, in the environment that holds them.

    <environment>/bin/python -I -m alphaavatar.host.tools.setup.describe

The request is JSON on stdin; the answer is JSON on stdout. Given a new bundle (``name``,
``avatar_id`` and ``given``, the settings chosen by section), it answers its profiles as they
are written there, the capabilities it can switch, what the runners its settings start
require, the models its settings choose with the providers each can take, and the credentials
its parts read; given an existing bundle (``bundle``), the same but its texts. Nothing starts,
connects or downloads. With ``left_out``, an existing bundle is read as an upgrade plans it:
each setting this version does not have left out, and named (``left_out`` in the answer);
with ``installed`` too, everything its settings select must be installed, and the answer
counts the inference runners they plan (``runners``), as config check does. With ``form``, an
existing bundle is read as start reads it, in the request's home: the .env file and the
credentials stored there first, the bundle selected as start selects it, then loaded strictly;
and answered as a form shows it (``form``): the management service's Setup answers it. With
``parts``, what each setting that selects an implementation can select here, installed in this
environment or not (``choices.parts``), and whether this installation installs any. A
failure answers ``{"error": ...}`` as ``describe_error`` describes it, for an existing bundle
with where its settings at fault are written; exit 1.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Iterator, Mapping, Sequence

    from pydantic import BaseModel
    from pydantic_core import ErrorDetails

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.agents.configs.schemas import CredentialNeed
    from alphaavatar.host.configs.application_config import ApplicationConfig
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.configs.schemas import ConfigSource, Settings, Unserved
    from alphaavatar.host.workspace.schemas import ApplicationPaths


def _shown_at(root: Any, keys: Sequence[str]) -> dict[str, dict[str, str]]:
    """How the nearest setting holding ``keys`` under ``root`` names itself: the last field along
    them that gives a title, with its purpose; each empty where none does."""
    from pydantic import BaseModel

    from alphaavatar.agents.configs.setup_marks import shown_of

    found = {"title": {}, "purpose": {}, "use": {}}
    node = root
    for key in keys:
        if isinstance(node, BaseModel) and key in type(node).model_fields:
            if (named := shown_of(type(node).model_fields[key]))["title"]:
                found = named
            node = getattr(node, key)
        elif isinstance(node, dict):
            node = node.get(key)
        else:
            break
    return found


def _task(
    path: tuple[str, ...], task: ProviderTaskConfig, shown: dict[str, dict[str, str]]
) -> dict[str, Any]:
    """A provider task as setup asks it, with the providers its backend serves and the models
    each offers for it; ``shown``, how the setting holding it names itself."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind
    from alphaavatar.agents.runtime.plugin import AvatarModule, PluginError, resolve_plugin

    llm = task.kind == ProviderKind.LLM
    module = AvatarModule.PROVIDER_LLM if llm else AvatarModule.PROVIDER_EMBEDDING
    try:
        served = resolve_plugin(module, task.backend).factory.providers(task)
    except PluginError:
        served = ()
    return {
        "path": list(path),
        "kind": task.kind.value,
        "shown": shown,
        "provider": task.provider,
        "model": task.model,
        "server": task.extra.base_url,
        "server_path": [*path, *task.SERVER],
        "key_path": [*path, *task.SERVER_KEY],
        "providers": [
            {"name": p.name, "title": p.title, "server": p.server, "models": list(p.models)}
            for p in served
        ],
    }


def _tasks_in(value: Any, path: tuple[str, ...]) -> list[tuple[tuple[str, ...], Any]]:
    """Each provider task under ``value``, by the keys leading to it."""
    from pydantic import BaseModel

    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig

    if isinstance(value, ProviderTaskConfig):
        return [(path, value)]
    if isinstance(value, BaseModel):
        items = ((name, getattr(value, name)) for name in type(value).model_fields)
    elif isinstance(value, dict):
        items = value.items()
    else:
        return []
    return [found for key, item in items for found in _tasks_in(item, (*path, str(key)))]


def _own(config: AvatarConfig) -> list[tuple[str, tuple[str, ...], Any, str, Any]]:
    """Each setting a selected part's installed implementation reads itself (``settings``), as
    it reads it: the setting selecting the part, the keys leading to it, its value as validated,
    the implementation and the type it is read as. A part whose implementation reads none, or
    is not installed, has none here; one idle has them, as its settings make it not idle."""
    from alphaavatar.agents.runtime.plugin import resolve_plugins

    selection = resolve_plugins(config)
    selected = config.implementations()
    found = []
    for location, plugin in selection.plugins.items():
        if location not in selected:
            continue  # A provider backend a task names, not a part.
        where = tuple(location.split(".")[:-1])
        for key, kind in plugin.factory.settings().items():
            keys = (*where, key)
            found.append((location, keys, selection.settings[keys], plugin.name, kind))
    return found


def _section(config: ApplicationConfig, location: str) -> BaseModel | None:
    """The section a part's selecting setting is in, the Host's or the Avatar's; None for a
    setting that selects no part, such as a provider backend a task names."""
    from alphaavatar.host.configs.host_config import HostConfig

    if location in HostConfig.selections():
        section: Any = config.host
        for key in location.split(".")[1:-1]:
            section = getattr(section, key)
        return section
    avatar = config.avatar
    return avatar.section(location) if location in avatar.implementations() else None


def _hosted(
    config: HostConfig, unserved: Collection[str] = ()
) -> list[tuple[str, tuple[str, ...], Any, str, Any]]:
    """The Host's selected parts' own settings, as ``_own`` has the Avatar's: each section
    selecting a session backend, its settings as that backend's installed package reads them
    (``session_settings``), by the keys of its ``init_config`` in a bundle; none of one no
    installed package serves (``unserved``, by the setting selecting it)."""
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.service.sessions.factory import session_settings
    from alphaavatar.host.service.sessions.session_config import SessionConfig

    found = []
    for location in HostConfig.selections():
        *keys, _ = location.split(".")
        section: Any = config
        for key in keys[1:]:
            section = getattr(section, key)
        if isinstance(section, SessionConfig) and location not in unserved:
            kind = session_settings(section.backend)
            settings = kind.model_validate(section.init_config)
            found.append((location, (*keys, "init_config"), settings, section.backend, kind))
    return found


def _marked(config: AvatarConfig) -> Iterator[tuple[tuple[str, ...], BaseModel, dict, str | None]]:
    """Each field a setup mark is on, as the settings have it, by the keys leading to it: its
    owner, its mark and the implementation its section selects. Read in each Avatar section and
    each selected part's installed implementation's settings, every one of whose marks is
    checked first: one its field cannot answer refuses the bundle, by its keys. Nothing is read
    of a part that is off, nor under a switch that is."""
    from pydantic import BaseModel

    from alphaavatar.agents.configs.setup_marks import check_marks, mark

    roots: list[tuple[tuple[str, ...], BaseModel, str | None]] = []
    for name in type(config).model_fields:
        if isinstance(section := getattr(config, name), BaseModel):
            roots.append(((name,), section, None))
    roots += [
        (keys, settings, implementation)
        for _, keys, settings, implementation, _ in _own(config)
        if isinstance(settings, BaseModel)
    ]

    if problems := [p for at, root, _ in roots for p in check_marks(type(root), ".".join(at))]:
        raise ValueError("Setup marks their fields cannot answer: " + "; ".join(problems))

    def walk(model: BaseModel, path: tuple[str, ...], implementation: str | None) -> Iterator:
        if "plugin" in type(model).model_fields:
            if (implementation := model.plugin) is None:
                return  # Off: nothing of it is asked.
        for name, field in type(model).model_fields.items():
            if (found := mark(field)) is not None:
                yield (*path, name), model, found, implementation
        if getattr(model, "enabled", True) is False:
            return  # Switched off: what it holds is not asked.
        for name in type(model).model_fields:
            if isinstance(value := getattr(model, name), BaseModel):
                yield from walk(value, (*path, name), implementation)

    for path, root, implementation in roots:
        yield from walk(root, path, implementation)


def _optional(owner: BaseModel, name: str) -> bool:
    """Whether a setting's owner takes it as null, as its schema's own rules say."""
    try:
        type(owner).model_validate(owner.model_dump() | {name: None})
    except ValueError:
        return False
    return True


def models(config: AvatarConfig) -> list[dict[str, Any]]:
    """Each model a person chooses, by the keys leading to it: each provider task in the
    selected parts' settings and in their sections, such as a vector store's embeddings; and
    each setting a schema marks for setup to ask (``asked``), with its options, its value
    offered where it is one of them, or to offer a server of one's own for in place of its
    provider's (``server``), with the implementation whose API it serves."""
    from alphaavatar.agents.configs.enums import SetupMark
    from alphaavatar.agents.configs.setup_marks import shown_of
    from alphaavatar.agents.runtime.plugin import resolve_plugins, settings_tasks

    selection = resolve_plugins(config)

    def owned(path: tuple[str, ...]) -> dict[str, dict[str, str]]:
        # Named under the settings a plugin reads itself, by the keys holding them.
        keys = max((keys for keys in selection.settings if path[: len(keys)] == keys), key=len)
        return _shown_at(selection.settings[keys], path[len(keys) :])

    found = [_task(path, task, owned(path)) for path, task in settings_tasks(selection)]
    for location in config.plugin_factories():
        where = tuple(location.split(".")[:-1])
        section = config.section(location)
        found += [
            _task(path, task, _shown_at(section, path[len(where) :]))
            for path, task in _tasks_in(section, where)
        ]

    # Each part's own, what is asked of it before the server it may have.
    first: dict[int, int] = {}
    marked = sorted(
        _marked(config),
        key=lambda found: (
            first.setdefault(id(found[1]), len(first)),
            found[2]["setup"] != SetupMark.ASKED,
        ),
    )
    for path, owner, mark, implementation in marked:
        value = getattr(owner, path[-1])
        if mark["setup"] == SetupMark.ASKED:
            options = list(mark["options"])
            found.append(
                {
                    "path": list(path),
                    "kind": "setting",
                    "value": value,
                    "default": value if value in options else None,
                    "options": options,
                    "custom": mark["custom"],
                    "optional": _optional(owner, path[-1]),
                    "description": type(owner).model_fields[path[-1]].description,
                    "shown": shown_of(type(owner).model_fields[path[-1]]),
                }
            )
        elif mark["setup"] == SetupMark.SERVER:
            found.append(
                {
                    "path": list(path),
                    "kind": "server",
                    "value": value,
                    "key_path": [*path[:-1], mark["key"]],
                    "of": implementation,
                    "remote_https": mark["remote_https"],
                    "shown": shown_of(type(owner).model_fields[path[-1]]),
                }
            )
    return found


def _uses(config: AvatarConfig, path: tuple[str, ...], owner: BaseModel) -> dict[str, Any]:
    """What a capability uses while on, as the installed packages say: the models of the
    provider tasks under it, with the credentials their providers read, and the inference
    runners on this machine that its being off leaves out of the plan."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import (
        AvatarModule,
        PluginError,
        resolve_plugin,
        resolve_plugins,
    )

    models, credentials = [], {}
    for key, task in _tasks_in(owner, path[:-1]):
        models.append({"task": key[-1], "provider": task.provider, "model": task.model})
        llm = task.kind == ProviderKind.LLM
        module = AvatarModule.PROVIDER_LLM if llm else AvatarModule.PROVIDER_EMBEDDING
        try:
            factory = resolve_plugin(module, task.backend).factory
        except PluginError:
            continue
        for need in factory.task_credentials(task, key[-1]):
            credentials[need.name] = credentials.get(need.name, False) or need.required

    document = config.model_dump()
    node = document
    for key in path[:-1]:
        node = node.setdefault(key, {})  # An implementation's settings may be left out.
    node[path[-1]] = False
    off = AvatarConfig.model_validate(document)
    local = sorted(set(resolve_plugins(config).runners) - set(resolve_plugins(off).runners))
    return {
        "models": models,
        "credentials": [{"name": n, "required": r} for n, r in credentials.items()],
        "local": local,
    }


def switches(config: AvatarConfig) -> list[dict[str, Any]]:
    """Each capability a person switches on or off, by the keys leading to it: each field the
    Avatar's sections, or the selected parts' installed implementations, mark a switch, as the
    settings have it, with what its schema says of it and what it uses while on (``_uses``).
    A switch under one that is off is not asked: nothing creates it."""
    from alphaavatar.agents.configs.enums import SetupMark
    from alphaavatar.agents.configs.setup_marks import shown_of

    return [
        {
            "path": list(path),
            "value": getattr(owner, path[-1]),
            "description": type(owner).model_fields[path[-1]].description,
            "shown": shown_of(type(owner).model_fields[path[-1]]),
        }
        | _uses(config, path, owner)
        for path, owner, mark, _ in _marked(config)
        if mark["setup"] == SetupMark.SWITCH
    ]


def requires(config: AvatarConfig) -> list[dict[str, str]]:
    """What the inference runners the settings start require, each with the part using it:
    the packages for the local inference of the capabilities switched on, as start plans them
    (``REQUIRES``); never model weights, which each runner fetches."""
    from alphaavatar.agents.runtime.plugin import resolve_plugins

    return [
        {"requirement": requirement, "location": location, "method": method}
        for method, (location, runner) in resolve_plugins(config).runners.items()
        for requirement in runner.REQUIRES
    ]


def needs(config: ApplicationConfig) -> list[dict[str, Any]]:
    """The credentials the parts read (``configuration_needs``): each variable once."""
    from alphaavatar.host.configs.credentials.needs import configuration_needs

    return [
        {"name": n.name, "purpose": n.purpose, "secret": n.secret, "required": n.required}
        for n in configuration_needs(config)
    ]


def _at(view: dict[str, Any], location: str) -> Any:
    """The value at a setting's dotted location in a configuration's view; None if absent."""
    node: Any = view
    for key in location.split("."):
        node = node.get(key) if isinstance(node, dict) else None
    return node


def _file(paths: ApplicationPaths, name: str) -> Path:
    """The file a configuration's name in its home (``bundles/<name>``, ``profiles/<name>``)
    names, as named: links on the way kept."""
    from alphaavatar.host.configs.files.names import bundle_path, profile_path

    kind, _, rest = name.partition("/")
    return bundle_path(paths, rest) if kind == "bundles" else profile_path(paths, rest)


def _selected(section: str, body: Mapping[str, Any]) -> dict[str, str | None]:
    """Each implementation a profile's ``body`` writes as ``section``, by the setting selecting
    it (``voice.stt.plugin``; null: Off)."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.configs.host_config import HostConfig

    found: dict[str, str | None] = {}
    for location in (*HostConfig.selections(), *AvatarConfig.selections()):
        head, *keys = location.split(".")
        node: Any = body
        for key in keys:
            node = node[key] if isinstance(node, dict) and key in node else ...  # Not written.
        if head == section and (node is None or isinstance(node, str)):
            found[location] = node
    return found


def _checked(
    source: ConfigSource,
    reading: tuple[Settings, Mapping[str, str]],
    name: str,
    section: str,
    body: Mapping[str, Any],
) -> dict[str, Any]:
    """``section`` filled by the profile ``name`` (``body`` as read), as a new start would load
    the bundle with it there in place of what the bundle writes (``placed``): with the settings
    ``load_environment`` read and the environment as that read left the one the process began
    with, before any bundle loaded (``reading``), as start has them then, so that nothing the
    bundle's own load or another profile's filled is there; the environment put back as it was
    after, whatever the check did. ``loads``;
    ``not_installed``, loading only by keeping a selection of it no installed package serves
    (``unavailable``), its own settings unread; ``refused``, by the configuration (``error``,
    for ``_refusal`` to locate); or ``unchecked``, loading failing otherwise (``detail``, the
    failure's type). What it selects (``_selected``), and what its selections need installed,
    with what this environment misses of it (``dependencies``)."""
    from dataclasses import replace

    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.diagnosis.capabilities import (
        missing_requirements,
        resolve_capabilities,
        unserved_parts,
    )
    from alphaavatar.host.configs.diagnosis.problems import configuration_at_fault

    def under(location: str) -> bool:
        return location == section or location.startswith(f"{section}.")

    checked: dict[str, Any] = {"section": section, "selects": _selected(section, body)}
    checked |= {"unavailable": [], "dependencies": [], "detail": None}
    unserved: list[Unserved] = []
    settings, prepared = reading
    saved = dict(os.environ)
    try:
        os.environ.clear()
        os.environ.update(prepared)
        loaded = load_application(source, (), settings, unserved=unserved, placed={section: name})
        capabilities = resolve_capabilities(loaded)
    except Exception as error:  # Its own: the other profiles are read all the same.
        if configuration_at_fault(error):
            return checked | {"state": "refused", "error": error}
        return checked | {"state": "unchecked", "detail": type(error).__name__}
    finally:
        os.environ.clear()
        os.environ.update(saved)

    own = [part for part in unserved if under(part.location)]
    needs = tuple(need for need in capabilities.needs if under(need.location))
    missing = missing_requirements(replace(capabilities, needs=needs))
    return checked | {
        "state": "not_installed" if own else "loads",
        "unavailable": unserved_parts(own),
        "dependencies": [
            {
                "location": need.location,
                "requirement": need.requirement,
                "missing": missing.get(need, []),
            }
            for need in needs
        ],
    }


def _refusal(source: ConfigSource, name: str, checked: dict[str, Any]) -> dict[str, Any]:
    """A section refusing the profile ``name``, with the settings at fault located as config
    check locates them (``describe_error``), the profile read in its place: never a value."""
    from alphaavatar.host.configs.diagnosis.problems import describe_error

    section = checked["section"]
    described = describe_error(checked["error"], source, (f"profiles.{section}={name}",))
    return {
        "section": section,
        "problems": [
            {key: found.get(key) for key in ("location", "problem", "file", "line")}
            for found in described["origins"] or described["problems"]
        ],
    }


def _profiles(
    config: ApplicationConfig,
    source: ConfigSource,
    reading: tuple[Settings, Mapping[str, str]],
    read: Sequence[tuple[str, Path]],
) -> list[dict[str, Any]]:
    """Each profile of the home (``profile_files``), by its name in it (``profiles/<name>``), as
    the choice of the section whose directory holds it (``profile_section``): who shares it, as
    ``files`` says (``sharing``, from the files the bundles ``read``); and, checked as a new
    start would load this bundle with it in that section, from what start reads before any
    bundle (``reading``; ``_checked``), whether it loads there, loads but for a selection no
    installed package serves, or could not be checked (``fits``), or the section refuses it
    (``refused``, ``_refusal``). One no section's directory holds is no section's choice, never
    checked (``problem``: ``undetermined``); one not read as a profile says why: it leads out of
    its own directory by a link (``outside``: into another section's or group's, or out of the
    home), refused before anything reads it, as loading refuses it, or it is not one
    (``unreadable``: a file loading cannot read, not a mapping, or naming profiles itself).
    Each is only read, never changed; a bundle's current one as any other, ``sections`` saying
    where it is."""
    from alphaavatar.host.configs.files.names import check_profile_place, profile_files
    from alphaavatar.host.configs.files.reading import (
        ConfigFileError,
        ConfigReferenceError,
        read_config,
    )
    from alphaavatar.host.configs.loading.composing import profile_section
    from alphaavatar.host.configs.loading.origins import sharing

    paths = config.paths
    found = []
    for name, path in profile_files(paths):
        choice = {"name": f"profiles/{name}", **sharing(paths, path, read)}
        choice |= {"fits": [], "refused": [], "problem": None}
        found.append(choice)
        if (section := profile_section(name)) is None:
            choice["problem"] = {"kind": "undetermined", "detail": None, "line": None}
            continue
        try:
            check_profile_place(paths, name, name)
            _, body = read_config(path)
        except ConfigFileError as error:
            choice["problem"] = {"kind": "unreadable", "detail": error.problem, "line": error.line}
            continue
        except ConfigReferenceError:  # Its text names where it leads: not answered.
            choice["problem"] = {"kind": "outside", "detail": None, "line": None}
            continue
        body = {} if body is None else body
        if not isinstance(body, dict) or "profiles" in body:  # As loading refuses each.
            detail = (
                "names profiles; only bundles do" if isinstance(body, dict) else "must be a mapping"
            )
            choice["problem"] = {"kind": "unreadable", "detail": detail, "line": None}
            continue

        checked = _checked(source, reading, name, section, body)
        if checked["state"] == "refused":
            choice["refused"] = [_refusal(source, name, checked)]
        else:
            choice["fits"] = [checked]
    return found


def form(
    config: ApplicationConfig,
    source: ConfigSource,
    files: dict[Path, bytes],
    unserved: Sequence[Unserved] = (),
    named: Sequence[tuple[CredentialNeed, str | None]] = (),
    *,
    reading: tuple[Mapping[str, str], Settings, Mapping[str, str]],
    refused: Sequence[Mapping[str, Any]] = (),
) -> dict:
    """An existing bundle as a form shows it, loaded from ``source`` (its load read ``files``):
    where each section is written, and who shares each file (``sharing``), besides the bundles
    whose references cannot be read; what each part selects, offered or not, among what this
    Host offers, and each selection no installed package serves (``unserved``, as loading kept
    them: ``unserved_parts``), its settings' schema unavailable; the configuration as loaded,
    credentials masked, and each setting a selected part's implementation reads itself, by the
    type it reads it as (``settings``: its ``init_config``, a mapping of entries such as MCP's
    servers), the Host's session backend's among them, with its schema; each key written, with
    its line; the capabilities, models and servers as setup asks
    them, each value as written, one outside the options offered included; the credentials the
    parts read and the settings name (``named``, each read with the value it read), each with
    where start reads its value from and whether that holds one, as the load ``reading`` says
    (the environment the process began with, and the settings ``load_environment`` read:
    ``credential_source``), and whether it is stored: a variable once for each source and state
    its reads found, with the purposes of those reads; what the selections need installed,
    with what this environment misses of it; and each profile of the home as a section's
    choice, for this bundle, each checked from the environment as that read left it, before
    any bundle loaded (``reading``'s last; ``profiles``: ``_profiles``); and each setting
    written that this version refuses, left out of the load, its section's default in its place
    (``refused``: located as config check locates it, never its value)."""
    from pydantic import TypeAdapter
    from pydantic.fields import FieldInfo

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.setup_marks import merged_needs, shown_of
    from alphaavatar.host.configs import describe_application, layers, resolve_capabilities
    from alphaavatar.host.configs.credentials.needs import configuration_needs
    from alphaavatar.host.configs.credentials.sign_in import sign_in_roles
    from alphaavatar.host.configs.credentials.sources import credential_source
    from alphaavatar.host.configs.diagnosis.capabilities import (
        missing_requirements,
        offered,
        unserved_parts,
    )
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.configs.loading.origins import references, sharing, written

    from .choices import parts

    avatar = config.avatar
    own = [*_hosted(config.host, {part.location for part in unserved}), *_own(avatar)]
    view = describe_application(config, {keys: settings for _, keys, settings, _, _ in own})
    unavailable = unserved_parts(unserved)
    sections, found = written(source, files)
    unread: list[str] = []
    read = references(config.paths, unread)
    catalog = offered()  # None outside an installed package: nothing to install from.
    selectable = parts(catalog)
    capabilities = resolve_capabilities(config)
    missing = missing_requirements(capabilities)
    started, settings, prepared = reading
    # A part reads its credentials once the configuration is loaded, as the environment then is.
    loaded = [(need, os.environ.get(need.name)) for need in configuration_needs(config)]
    readings: dict[tuple[str, str | None, str], list[CredentialNeed]] = {}
    for need, value in [*loaded, *named]:
        said = credential_source(need.name, value, started, settings)
        readings.setdefault((need.name, *said), []).append(need)
    # How signing in can fill each, as the installed sign-ins say what they fill.
    signs_in = sign_in_roles()
    listed = [
        {"name": n.name, "purpose": n.purpose, "service": n.service, "readers": list(n.readers)}
        | {"secret": n.secret, "required": n.required}
        | {"source": source, "state": state, "stored": n.name in settings.credentials}
        | {"sign_in": signs_in.get(n.name)}
        for (_, source, state), found in readings.items()
        for n in merged_needs(found)
    ]
    profiles = _profiles(config, source, (settings, prepared), read)

    layer = layers()
    fields = AvatarConfig.model_fields
    return {
        "installs": catalog is not None,
        "sections": [
            {
                "section": section,
                "title": fields[section].title if section in fields else None,
                "shown": shown_of(fields[section] if section in fields else FieldInfo()),
                "layer": layer.get(section),
                "file": file,
            }
            for section, file in sections.items()
        ],
        "files": [
            {"name": file} | sharing(config.paths, _file(config.paths, file), read)
            for file in dict.fromkeys(sections.values())
        ],
        "unread_bundles": unread,
        "parts": [part | {"value": _at(view, part["location"])} for part in selectable],
        "values": view,
        "schemas": {
            "host": HostConfig.model_json_schema(),
            "avatar": AvatarConfig.model_json_schema(),
        },
        "unavailable": unavailable,
        "settings": [
            {
                "path": list(keys),
                "location": location,
                "implementation": implementation,
                "available": True,
                "schema": TypeAdapter(kind).json_schema(),
            }
            for location, keys, _, implementation, kind in own
        ]
        + [
            {
                "path": [*part["location"].split(".")[:-1], "init_config"],
                "location": part["location"],
                "implementation": part["implementation"],
                "available": False,
                "schema": None,
            }
            for part in unavailable
            if hasattr(_section(config, part["location"]), "init_config")
        ],
        "written": found,
        "refused": list(refused),
        "switches": switches(avatar),
        "models": models(avatar),
        "needs": listed,
        "profiles": profiles,
        "dependencies": [
            {
                "location": need.location,
                "requirement": need.requirement,
                "missing": missing.get(need, []),
            }
            for need in capabilities.needs
        ],
    }


def _form(request: dict[str, Any]) -> dict[str, Any]:
    """A form request's answer: the .env file, then the credentials stored for the request's
    home, read as start reads them; the bundle selected in that home as start selects it; then
    loaded strictly, the credentials it names filled, every file it reads kept, as start loads
    it but for a selection no installed package serves, kept rather than refused, and a setting
    written that this version refuses, left out and named where it is written; with the
    credentials its settings name; each credential's source as that read left it."""
    from alphaavatar.host.configs import load_application, select_bundle
    from alphaavatar.host.configs.credentials.sources import load_environment
    from alphaavatar.host.configs.diagnosis.problems import refused_failures
    from alphaavatar.host.configs.loading.origins import locate
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    paths = ApplicationPaths.from_root(Path(request["home"]))
    started = dict(os.environ)  # The Host's, as it began: what start's read starts from.
    settings = load_environment(paths=paths)
    prepared = dict(os.environ)  # As start has it before it loads a bundle.
    source = select_bundle(paths, request["bundle"], settings)
    files: dict[Path, bytes] = {}
    unserved: list[Unserved] = []
    named: list[tuple[CredentialNeed, str | None]] = []
    rows: list[ErrorDetails] = []
    config = load_application(
        source, (), settings, files=files, unserved=unserved, credentials=named, refused=rows
    )
    refused = [
        {"location": at.location, "problem": at.problem, "file": at.file, "line": at.line}
        for at in locate(source, refused_failures(rows))
    ]
    reading = (started, settings, prepared)
    return form(config, source, files, unserved, named, reading=reading, refused=refused)


def _declarer(
    config: ApplicationConfig, unserved: Sequence[Unserved]
) -> Callable[[Sequence[str]], str]:
    """What the modules declare a setting at a path to be (``view.declared``), as the form
    shows it, the parts' own settings read once: in a selected part's own settings, by the type
    its implementation reads them as (``_own``, ``_hosted``); else by the Host's or the Avatar's
    schema; ``unknown`` in the settings of a part no installed package serves, which declare
    nothing here."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.configs.view import declared

    off = {part.location for part in unserved}
    own = [*_hosted(config.host, off), *_own(config.avatar)]

    def of(path: Sequence[str]) -> str:
        path = tuple(path)
        for part in unserved:
            *where, selector = part.location.split(".")
            at = path[len(where) : len(where) + 1]
            if path[: len(where)] == tuple(where) and at != (selector,):
                return "unknown"
        found = max(
            (item for item in own if path[: len(item[1])] == item[1]),
            key=lambda item: len(item[1]),
            default=None,
        )
        if found is not None:
            return declared(found[4], path[len(found[1]) :])
        if path[:1] == ("host",):
            return declared(HostConfig, path[1:])
        return declared(AvatarConfig, path)

    return of


def _texts_at(node: Any, keys: tuple[str, ...] = ()) -> Iterator[tuple[tuple[str, ...], Any]]:
    """Each text ``node``, a composed YAML node, holds, by the keys leading to it as written (a
    sequence's items by their index), with its node: a value's, never a key's."""
    import yaml

    if isinstance(node, yaml.MappingNode):
        for name, item in node.value:
            yield from _texts_at(item, (*keys, str(getattr(name, "value", ""))))
    elif isinstance(node, yaml.SequenceNode):
        for index, item in enumerate(node.value):
            yield from _texts_at(item, (*keys, str(index)))
    elif isinstance(node, yaml.ScalarNode) and node.tag == "tag:yaml.org,2002:str":
        yield keys, node


def _hidden(
    of: Callable[[Sequence[str]], str] | None, section: str | None, text: str
) -> list[list[int]]:
    """Where in a file's ``text`` a value is not shown, by the line and column it is written at:
    each text the modules declare a credential's, or cannot say is not one (``of``: what they
    declare, by the setting's place in the configuration, the file's section its first key; a
    bundle's own the configuration's); every text where that cannot be read (``of`` None). A
    bundle's profiles name files, never a credential, and a credential's name alone
    (``names_only``) is none. A text that is not YAML has none to show."""
    import yaml

    from alphaavatar.host.configs.view import names_only

    try:
        root = yaml.compose(text, Loader=yaml.SafeLoader)
    except yaml.YAMLError:
        return []
    prefix = () if section is None else (section,)
    hidden = []
    for keys, node in _texts_at(root):
        if (section is None and keys[:1] == ("profiles",)) or names_only(str(node.value)):
            continue
        if of is None or of((*prefix, *keys)) != "plain":
            hidden.append([node.start_mark.line, node.start_mark.column])
    return hidden


def _hidden_shown(
    request: dict[str, Any],
    source: ConfigSource,
    settings: Any,
    after: Callable[[Sequence[str]], str],
) -> dict[str, dict[str, list[list[int]]]]:
    """Where each file a save writes hides a value, as it was (``base``) and as the save writes
    it (``text``), each by the line and column it is written at (``shown``: each file by the file
    it is, with its section and its text before): each text read by the configuration it is in,
    before as the files are now (every value hidden where that does not load), and as saved
    (``after``)."""
    from alphaavatar.host.configs import load_application

    unserved: list[Unserved] = []
    try:
        before = _declarer(load_application(source, (), settings, unserved=unserved), unserved)
    except Exception:
        before = None
    return {
        file: {
            "base": _hidden(before, shown["section"], shown["base"]),
            "text": _hidden(after, shown["section"], request["save"][file]),
        }
        for file, shown in request["shown"].items()
    }


def _read(request: dict[str, Any]) -> dict[str, Any]:
    """Where a file the Host shows as text hides a value (``read``: its kind, ``bundles`` or
    ``profiles``, its name and its text, as shown), by line and column: as each configuration
    reading it declares (``_hidden``), a bundle by its own, a profile by every bundle reading it,
    under the section its name places it at, each value hidden where any of them would. None
    where that cannot be told: no bundle reads it, one of the home's bundles cannot be read (it
    might), or one reading it does not load; the Host then shows none of its texts."""
    from alphaavatar.host.configs import load_application, select_bundle
    from alphaavatar.host.configs.credentials.sources import load_environment
    from alphaavatar.host.configs.loading.composing import profile_section
    from alphaavatar.host.configs.loading.origins import profile_file, referencing
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    paths = ApplicationPaths.from_root(Path(request["home"]))
    read = request["read"]
    if read["kind"] == "bundles":
        readers: list[tuple[str, str | None]] = [(read["name"], None)]
    else:
        unread: list[str] = []
        bundles = referencing(paths, unread).get(profile_file(paths, read["name"]), ())
        section = profile_section(read["name"])
        if unread or not bundles or section is None:
            return {"hidden": None}
        readers = [(bundle, section) for bundle in bundles]
    settings = load_environment(paths=paths)
    hidden: set[tuple[int, int]] = set()
    for bundle, section in readers:
        unserved: list[Unserved] = []
        try:
            source = select_bundle(paths, bundle, settings)
            config = load_application(source, (), settings, unserved=unserved)
        except Exception:
            return {"hidden": None}
        of = _declarer(config, unserved)
        hidden |= {(line, column) for line, column in _hidden(of, section, read["text"])}
    return {"hidden": [list(at) for at in sorted(hidden)]}


def _save(request: dict[str, Any]) -> dict[str, Any]:
    """A save's check: the bundle in the request's home loaded as a new start would load it,
    after the .env file and the stored credentials, each file the save writes read as the text
    it writes there (``save``, by the file each is wherever links lead), a selection no
    installed package serves kept rather than refused, as the form reads it; with each such
    selection, and what the selections need installed with what this environment misses of
    it; and what the modules declare each setting the save changes to be (``paths``, each text
    it writes by the keys leading to it: ``_declared``). With ``requires``, what the runners of
    the capabilities on require for their local inference, as setup plans the rest of an
    installation (``requires``): asked where every selection is served. A configuration refused
    is answered as the error, its settings at fault located in the texts the save writes."""
    from alphaavatar.host.configs import (
        describe_error,
        load_application,
        resolve_capabilities,
        select_bundle,
    )
    from alphaavatar.host.configs.credentials.sources import load_environment
    from alphaavatar.host.configs.diagnosis.capabilities import missing_requirements, unserved_parts
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    paths = ApplicationPaths.from_root(Path(request["home"]))
    settings = load_environment(paths=paths)
    source = select_bundle(paths, request["bundle"], settings)
    texts = {Path(file): text.encode("utf-8") for file, text in request["save"].items()}
    unserved: list[Unserved] = []
    try:
        config = load_application(source, (), settings, unserved=unserved, texts=texts)
        capabilities = resolve_capabilities(config)
    except Exception as error:
        return {"error": describe_error(error, source, texts=texts)}

    missing = missing_requirements(capabilities)
    of = _declarer(config, unserved)
    answer = {
        "declared": [of(path) for path in request.get("paths", [])],
        "unavailable": unserved_parts(unserved),
        "dependencies": [
            {
                "location": need.location,
                "requirement": need.requirement,
                "missing": missing.get(need, []),
            }
            for need in capabilities.needs
        ],
    }
    if request.get("requires") and not unserved:
        answer["requires"] = requires(config.avatar)
    if "shown" in request:
        answer["hidden"] = _hidden_shown(request, source, settings, of)
    return answer


def _source(request: dict[str, Any]) -> ConfigSource | None:
    """The existing bundle a request names, in its home; None for a new one."""
    from alphaavatar.host.configs.files.names import bundle_path
    from alphaavatar.host.configs.schemas import ConfigSource
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    if "bundle" not in request:
        return None
    home = Path(request["home"])
    path = bundle_path(ApplicationPaths.from_root(home), request["bundle"])
    return ConfigSource(path, request["bundle"], home=home)


def describe(request: dict[str, Any], source: ConfigSource | None = None) -> dict[str, Any]:
    """The answer to ``request``; an existing bundle's from ``source``, its file in its home."""
    from alphaavatar.host.configs import (
        check_application_paths,
        check_capabilities,
        describe_summary,
        load_application,
    )
    from alphaavatar.host.configs.diagnosis.problems import path
    from alphaavatar.host.configs.loading.loader import validate_application
    from alphaavatar.host.configs.template import bundle_settings, render_bundle

    home = Path(request["home"])
    if request.get("parts"):
        from alphaavatar.host.configs.diagnosis.capabilities import offered
        from alphaavatar.host.tools.setup.choices import parts

        catalog = offered()
        return {"installs": catalog is not None, "parts": parts(catalog)}
    if request.get("form"):
        return _form(request)
    if "save" in request:
        return _save(request)
    if "read" in request:
        return _read(request)
    if source is not None or (source := _source(request)) is not None:
        unknown: list | None = [] if request.get("left_out") else None
        config = load_application(source, unknown=unknown)
        avatar = config.avatar
        answer: dict[str, Any] = {
            "switches": switches(avatar),
            "requires": requires(avatar),
            "models": models(avatar),
            "needs": needs(config),
        }
        if unknown is not None:
            answer["left_out"] = [path(*item["loc"]) for item in unknown]
            if request.get("installed"):
                check_application_paths(config)
                check_capabilities(config)
                answer["runners"] = len(describe_summary(config, source)["inference"])
        return answer

    name, avatar_id, given = request["name"], request["avatar_id"], request.get("given") or {}
    texts = render_bundle(name, avatar_id, given)
    settings = {section: found[0] for section, found in bundle_settings(avatar_id, given).items()}
    config = validate_application({"application": {"home": str(home)}, **settings})
    avatar = config.avatar
    return {
        "texts": texts,
        "switches": switches(avatar),
        "requires": requires(avatar),
        "models": models(avatar),
        "needs": needs(config),
    }


def main() -> int:
    from alphaavatar.host.configs import describe_error

    source = None
    try:
        request = json.load(sys.stdin)
        source = _source(request)
        print(json.dumps(describe(request, source)))
    except Exception as error:
        print(json.dumps({"error": describe_error(error, source)}))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
