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
are written there, the capabilities it can switch, the models its settings choose with the
providers each can take, and the credentials its parts read; given an existing bundle
(``bundle``), its switches, models and credentials. Nothing starts, connects or downloads. A
failure answers ``{"error": {"diagnostic": ...}}``, exit 1.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.agents.configs.setup_marks import ASKED, SERVER, SWITCH

if TYPE_CHECKING:
    from pydantic import BaseModel

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.host.configs.application_config import ApplicationConfig


def _task(path: tuple[str, ...], task: ProviderTaskConfig) -> dict[str, Any]:
    """A provider task as setup asks it, with the providers its backend serves."""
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
        "providers": [{"name": p.name, "title": p.title, "server": p.server} for p in served],
    }


def _optional(section: BaseModel, name: str) -> bool:
    """Whether a section's schema takes it without the setting ``name``."""
    try:
        type(section).model_validate(section.model_dump() | {name: None})
    except ValueError:
        return False
    return True


def models(config: AvatarConfig) -> list[dict[str, Any]]:
    """Each model a person chooses, by the keys leading to it: each provider task in the
    selected parts' settings, each vector store's embeddings, and each setting a part's schema
    marks for setup to ask (``ASKED``), or to offer a server of one's own for in place of its
    provider's (``SERVER``), with the implementation whose API it serves. An
    asked setting's default is its default implementation's, offered for that one alone; it is
    optional where its schema takes the section without it."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.agents.runtime.plugin import resolve_plugins, settings_tasks
    from alphaavatar.agents.utils.vdb.backend import vdb_embeddings

    found = [_task(path, task) for path, task in settings_tasks(resolve_plugins(config))]
    for location in config.plugin_factories():
        section, where = config.section(location), location.split(".")[:-1]
        vdb = getattr(section, "vdb_config", None)
        if isinstance(vdb, dict) and isinstance(embedding := vdb.get("embedding"), dict):
            (_, backend), *_ = vdb_embeddings()
            made = {"backend": backend, **embedding, "kind": ProviderKind.EMBEDDING}
            task = ProviderTaskConfig.model_validate(made)
            found.append(_task((*where, "vdb_config", "embedding"), task))

        for name, field in type(section).model_fields.items():
            extra = field.json_schema_extra
            if extra == ASKED:
                default = type(section).model_fields["plugin"].default
                value = getattr(section, name) if section.plugin == default else None
                optional = _optional(section, name)
                found.append(
                    {
                        "path": [*where, name],
                        "kind": "setting",
                        "value": value,
                        "optional": optional,
                    }
                )
            elif extra == SERVER:
                value, implementation = getattr(section, name), section.plugin
                found.append(
                    {"path": [*where, name], "kind": "server", "value": value, "of": implementation}
                )
    return found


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
    Avatar's sections, or the selected parts' installed implementations, mark ``SWITCH``, as
    the settings have it, with what its schema says of it and what it uses while on (``_uses``).
    A switch under one that is off is not asked: nothing creates it."""
    from pydantic import BaseModel

    from alphaavatar.agents.runtime.plugin import resolve_plugins

    found: list[dict[str, Any]] = []

    def walk(model: BaseModel, path: tuple[str, ...]) -> None:
        for name, field in type(model).model_fields.items():
            if field.json_schema_extra == SWITCH:
                at = (*path, name)
                value = getattr(model, name)
                info = {"path": list(at), "value": value, "description": field.description}
                found.append(info | _uses(config, at, model))
        if getattr(model, "enabled", True) is False:
            return
        for name in type(model).model_fields:
            if isinstance(value := getattr(model, name), BaseModel):
                walk(value, (*path, name))

    selected = config.plugin_factories()
    for name in type(config).model_fields:
        section = getattr(config, name)
        if isinstance(section, BaseModel) and not hasattr(section, "plugin"):
            walk(section, (name,))  # An Avatar section no setting selects, such as vision.
    for location, plugin in resolve_plugins(config).plugins.items():
        if location not in selected:
            continue
        settings = plugin.factory.settings(getattr(config.section(location), "init_config", {}))
        if settings is not None:
            walk(settings, (*location.split(".")[:-1], "init_config"))
    return found


def needs(config: ApplicationConfig) -> list[dict[str, Any]]:
    from alphaavatar.host.configs.credentials import configuration_needs

    return [
        {"name": n.name, "purpose": n.purpose, "secret": n.secret, "required": n.required}
        for n in configuration_needs(config)
    ]


def describe(request: dict[str, Any]) -> dict[str, Any]:
    from alphaavatar.host.configs import ConfigSource, load_application
    from alphaavatar.host.configs.bundles import bundle_path
    from alphaavatar.host.configs.loader import validate_application
    from alphaavatar.host.configs.template import bundle_settings, render_bundle
    from alphaavatar.host.workspace import ApplicationPaths

    home = Path(request["home"])
    if "bundle" in request:
        path = bundle_path(ApplicationPaths.from_root(home), request["bundle"])
        config = load_application(ConfigSource(path, request["bundle"], home=home))
        avatar = config.avatar
        return {"switches": switches(avatar), "models": models(avatar), "needs": needs(config)}

    name, avatar_id, given = request["name"], request["avatar_id"], request.get("given") or {}
    texts = render_bundle(name, avatar_id, given)
    settings = {section: found[0] for section, found in bundle_settings(avatar_id, given).items()}
    config = validate_application({"application": {"home": str(home)}, **settings})
    avatar = config.avatar
    return {
        "texts": texts,
        "switches": switches(avatar),
        "models": models(avatar),
        "needs": needs(config),
    }


def main() -> int:
    from alphaavatar.host.configs import format_failure

    try:
        print(json.dumps(describe(json.load(sys.stdin))))
    except Exception as error:
        print(json.dumps({"error": {"diagnostic": format_failure(error)}}))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
