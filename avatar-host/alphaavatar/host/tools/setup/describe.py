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
and answered as a form shows it (``form``): the management service's Setup answers it. A
failure answers ``{"error": ...}`` as ``describe_error`` describes it, for an existing bundle
with where its settings at fault are written; exit 1.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pydantic import BaseModel

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.host.configs import ConfigSource
    from alphaavatar.host.configs.application_config import ApplicationConfig
    from alphaavatar.host.configs.host_config import HostConfig


def _task(path: tuple[str, ...], task: ProviderTaskConfig) -> dict[str, Any]:
    """A provider task as setup asks it, with the providers its backend serves and the models
    each offers for it."""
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
        "provider": task.provider,
        "model": task.model,
        "server": task.extra.get("base_url"),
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


def _own(config: AvatarConfig) -> list[tuple[str, tuple[str, ...], BaseModel, str]]:
    """Each selected part's own settings, as its installed implementation reads them: the
    setting selecting it, the keys of its ``init_config``, the settings and the implementation.
    A part whose implementation has none, or is not installed, has none here."""
    from alphaavatar.agents.runtime.plugin import resolve_plugins

    found = []
    selected = config.plugin_factories()
    for location, plugin in resolve_plugins(config).plugins.items():
        if location not in selected:
            continue  # A provider backend a task names, not a part.
        section = config.section(location)
        if (settings := plugin.factory.settings(getattr(section, "init_config", {}))) is not None:
            keys = (*location.split(".")[:-1], "init_config")
            found.append((location, keys, settings, section.plugin))
    return found


def _hosted(config: HostConfig) -> list[tuple[str, tuple[str, ...], BaseModel, str]]:
    """The Host's selected parts' own settings, as ``_own`` has the Avatar's: each section
    selecting a session backend, its settings as that backend's installed package reads them
    (``session_settings``), by the keys of its ``init_config`` in a bundle."""
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.service.sessions.factory import session_settings
    from alphaavatar.host.service.sessions.session_config import SessionConfig

    found = []
    for location in HostConfig.selections():
        *keys, _ = location.split(".")
        section: Any = config
        for key in keys[1:]:
            section = getattr(section, key)
        if isinstance(section, SessionConfig):
            settings = session_settings(section.backend).model_validate(section.init_config)
            found.append((location, (*keys, "init_config"), settings, section.backend))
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
        (keys, settings, implementation) for _, keys, settings, implementation in _own(config)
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
    from alphaavatar.agents.runtime.plugin import resolve_plugins, settings_tasks

    found = [_task(path, task) for path, task in settings_tasks(resolve_plugins(config))]
    for location in config.plugin_factories():
        where = tuple(location.split(".")[:-1])
        found += [_task(path, task) for path, task in _tasks_in(config.section(location), where)]

    # Each part's own, what is asked of it before the server it may have.
    first: dict[int, int] = {}
    marked = sorted(
        _marked(config),
        key=lambda found: (
            first.setdefault(id(found[1]), len(first)),
            found[2]["setup"] != "asked",
        ),
    )
    for path, owner, mark, implementation in marked:
        value = getattr(owner, path[-1])
        if mark["setup"] == "asked":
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
                }
            )
        elif mark["setup"] == "server":
            found.append(
                {
                    "path": list(path),
                    "kind": "server",
                    "value": value,
                    "of": implementation,
                    "remote_https": mark["remote_https"],
                }
            )
    return found


def _uses(config: AvatarConfig, path: tuple[str, ...], owner: BaseModel) -> dict[str, Any]:
    """What a capability uses while on, as the installed packages say: the models of the
    provider tasks under it, with the credentials their providers read, and the inference
    runners on this machine that its being off leaves out of the plan."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.inference import plan_inference_runners
    from alphaavatar.agents.runtime.plugin import AvatarModule, PluginError, resolve_plugin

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
    local = sorted(set(plan_inference_runners(config)) - set(plan_inference_runners(off)))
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
    return [
        {
            "path": list(path),
            "value": getattr(owner, path[-1]),
            "description": type(owner).model_fields[path[-1]].description,
        }
        | _uses(config, path, owner)
        for path, owner, mark, _ in _marked(config)
        if mark["setup"] == "switch"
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


def form(config: ApplicationConfig, source: ConfigSource, files: dict[Path, bytes]) -> dict:
    """An existing bundle as a form shows it, loaded from ``source`` (its load read ``files``):
    where each section is written, and the bundles reading each file, whatever name each gives
    a profile they share, besides those whose references cannot be read; what each part
    selects, offered or not, among what this Host offers; the configuration as loaded,
    credentials masked, each selected part's own settings as its implementation reads them, the
    Host's session backend's among them, with their schemas; each key written, with its line;
    the capabilities, models and servers as setup asks them, each value as written, one outside
    the options offered included; the credentials the parts read; and what the selections need
    installed, with what this environment misses of it."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.configs import describe_application, layers, resolve_capabilities
    from alphaavatar.host.configs.diagnosis.capabilities import missing_requirements, offered
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.configs.loading.origins import profile_file, referencing, written

    from .choices import parts

    avatar = config.avatar
    own = [*_hosted(config.host), *_own(avatar)]
    view = describe_application(config, {keys: settings for _, keys, settings, _ in own})
    sections, found = written(source, files)
    unread: list[str] = []
    naming = referencing(config.paths, unread)
    catalog = offered()  # None outside an installed package: nothing to install from.
    capabilities = resolve_capabilities(config)
    missing = missing_requirements(capabilities)

    layer = layers()
    fields = AvatarConfig.model_fields
    return {
        "installs": catalog is not None,
        "sections": [
            {
                "section": section,
                "title": fields[section].title if section in fields else None,
                "layer": layer.get(section),
                "file": file,
            }
            for section, file in sections.items()
        ],
        "files": [
            {
                "name": file,
                "bundles": list(
                    naming.get(profile_file(config.paths, file.removeprefix("profiles/")), ())
                )
                if file.startswith("profiles/")
                else [source.bundle],
            }
            for file in dict.fromkeys(sections.values())
        ],
        "unread_bundles": unread,
        "parts": [part | {"value": _at(view, part["location"])} for part in parts(catalog)],
        "values": view,
        "schemas": {
            "host": HostConfig.model_json_schema(),
            "avatar": AvatarConfig.model_json_schema(),
        },
        "settings": [
            {
                "path": list(keys),
                "location": location,
                "implementation": implementation,
                "schema": type(settings).model_json_schema(),
            }
            for location, keys, settings, implementation in own
        ],
        "written": found,
        "switches": switches(avatar),
        "models": models(avatar),
        "needs": needs(config),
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
    loaded strictly, the credentials it names filled, every file it reads kept."""
    from alphaavatar.host.configs import load_application, select_bundle
    from alphaavatar.host.configs.credentials.sources import load_environment
    from alphaavatar.host.workspace import ApplicationPaths

    paths = ApplicationPaths.from_root(Path(request["home"]))
    settings = load_environment(paths=paths)
    source = select_bundle(paths, request["bundle"], settings)
    files: dict[Path, bytes] = {}
    return form(load_application(source, (), settings, files=files), source, files)


def _source(request: dict[str, Any]) -> ConfigSource | None:
    """The existing bundle a request names, in its home; None for a new one."""
    from alphaavatar.host.configs import ConfigSource
    from alphaavatar.host.configs.files.names import bundle_path
    from alphaavatar.host.workspace import ApplicationPaths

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
    if request.get("form"):
        return _form(request)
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
