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
"""What `alphaavatar setup` offers, independent of how a platform delivers it.

Each setting that selects an implementation (``AvatarConfig.selections``) is offered the
implementations this release's catalog installs, else those installed, its schema's default
first: a part's settings, models and credentials come from its own package once installed
(``describe``). What a bundle needs installed is planned from its settings and the catalog
alone (``bundle_requirements``), as a bare base plans before any plugin is installed.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, get_args
from urllib.parse import urlsplit

from alphaavatar.agents.runtime.plugin import plugin_requirement
from alphaavatar.agents.utils.vdb.backend import vdb_requirement

from .schemas import Choice

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import AvatarModule
    from alphaavatar.host.service.application.host_config import HostConfig

LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def server_problem(url: str, *, speech: bool) -> str | None:
    """Why the backends a server's URL is for would refuse it, or None.

    The OpenAI clients take an http(s) API root without credentials, query or fragment, on a
    valid port; speech synthesis sends its key over HTTPS unless the server is on this machine.
    """
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return "an http:// or https:// API root, such as https://gpu-host:8000/v1"
    if parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        return "an API root without credentials, query or fragment"

    try:
        port = parts.port
    except ValueError:
        port = 0
    if port == 0:
        return "a port from 1 to 65535, or none"
    if speech and parts.scheme == "http" and parts.hostname not in LOCAL_HOSTS:
        return "an https:// URL for a speech server on another machine; http:// only on this one"
    return None


def title(location: str) -> str:
    """The name of the part a setting selects an implementation for, as the field holding it
    in the Avatar configuration's schemas gives it; else the setting's own location."""
    from alphaavatar.agents.configs import AvatarConfig

    model: Any = AvatarConfig
    field = None
    for key in location.split(".")[:-1]:
        field = model.model_fields[key]
        model = field.annotation
    return field.title if field is not None and field.title else location


def _offered(module: AvatarModule, plugins: Mapping[str, Mapping[str, str]] | None) -> list[str]:
    """The implementations of ``module`` the catalog installs, else those installed."""
    if plugins is not None:
        return sorted(plugins.get(module.value, {}))

    from importlib.metadata import entry_points

    return sorted({entry.name for entry in entry_points(group=module.group)})


def choices(plugins: Mapping[str, Mapping[str, str]] | None = None) -> tuple[Choice, ...]:
    """Each setting that selects an implementation, as setup asks it: what the catalog installs
    (``plugins``, by capability type and name; None: the installed packages), its schema's
    default first, and whether it can be off. A default not offered leaves it off where it
    can be."""
    from alphaavatar.agents.configs import AvatarConfig

    defaults: Any = AvatarConfig.model_validate({"avatar": {"id": "defaults"}})
    found = []
    for location, module in AvatarConfig.selections().items():
        section = defaults.section(location)
        optional = type(None) in get_args(type(section).model_fields["plugin"].annotation)
        offered = _offered(module, plugins)
        default = section.plugin if section.plugin in offered else None
        if default is None and not optional and offered:
            default = offered[0]
        found.append(
            Choice(location, title(location), module.value, tuple(offered), default, optional)
        )
    return tuple(found)


def given(
    chosen: Mapping[str, str | None], answered: Mapping[tuple[str, ...], Any] | None = None
) -> dict[str, dict[str, Any]]:
    """The settings, by section, written in place of their defaults: each implementation
    ``chosen`` (by the setting selecting it; None: off) and each value ``answered`` (by the keys
    leading to it); speech out's settings its implementation and model do not take, at what
    they take."""
    from alphaavatar.agents.configs.plugins.foundation.voice_config import TTSConfig

    found: dict[str, Any] = {}

    def put(path: tuple[str, ...], value: Any) -> None:
        node = found
        for key in path[:-1]:
            node = node.setdefault(key, {})
        node[path[-1]] = value

    for location, name in chosen.items():
        put(tuple(location.split(".")), name)
    for path, value in (answered or {}).items():
        put(path, value)

    if tts := chosen.get("voice.tts.plugin"):
        node = found.setdefault("voice", {}).setdefault("tts", {})
        model = node.get("model", TTSConfig.model_fields["model"].default)
        if not TTSConfig.takes_speed(tts):
            node["speed"] = 1.0
        if not TTSConfig.takes_instructions(tts, model):
            node["instructions"] = None
    return found


def _on(settings: Any, *path: str) -> bool:
    for key in path:
        settings = settings.get(key, {}) if isinstance(settings, dict) else {}
    return not isinstance(settings, dict) or settings.get("enabled", True) is not False


def _tasks(value: Any, location: str) -> Iterator[tuple[str, str, str]]:
    """Each provider task in a plugin's settings, as start finds them: its kind, its backend
    and where it is; a part switched off has none.

    A task is a mapping with a model name, as ``ProviderTaskConfig`` requires it; what it
    leaves out, its kind and backend, takes that schema's defaults. Other settings name a
    model by ``name``, never by a string ``model``.
    """
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig

    if isinstance(value, dict):
        if value.get("enabled") is False:
            return
        if isinstance(value.get("model"), str):
            fields = ProviderTaskConfig.model_fields
            kind = value.get("kind", fields["kind"].default)
            yield (
                str(getattr(kind, "value", kind)),
                str(value.get("backend", fields["backend"].default)),
                location,
            )
            return

        for key, item in value.items():
            yield from _tasks(item, f"{location}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _tasks(item, f"{location}.{index}")


def bundle_requirements(
    host: HostConfig, avatar: AvatarConfig, plugins: Mapping[str, Mapping[str, str]]
) -> tuple[dict[str, str], tuple[str, ...]]:
    """What a bundle's settings need, each with the first setting that needs it; and the
    selections nothing here installs.

    Each selected implementation needs what ``plugins`` (the catalog's, by capability type and
    name) says installs it; so do the provider backends its tasks name and its vector stores'
    embeddings. Its vector stores need their backends, and the built-in router and persona
    their runners' extras, by the switches that start those runners; a switch the settings
    leave out counts as on, at worst one package more. Nothing is imported from the plugins:
    a bare base plans with this before any of them is installed.
    """
    from alphaavatar.agents.runtime.plugin import AvatarModule
    from alphaavatar.agents.utils.vdb.backend import vdb_backend, vdb_embeddings
    from alphaavatar.host.configs.capabilities import with_extra
    from alphaavatar.host.version import DISTRIBUTION

    needs: dict[str, str] = {}
    unserved: list[str] = []

    def install(location: str, module: AvatarModule, name: str) -> None:
        if (found := plugins.get(module.value, {}).get(name)) is None:
            unserved.append(f"{location}: {module.value} {name!r}")
        else:
            needs.setdefault(found, location)

    needs[with_extra(DISTRIBUTION, host.rtc.backend)] = "host.rtc.backend"
    # Every provider backend offered: the tasks a plugin's own schema gives cannot be read
    # before it is installed, and one install serves each provider a task may name.
    for module in (AvatarModule.PROVIDER_LLM, AvatarModule.PROVIDER_EMBEDDING):
        for backend in plugins.get(module.value, {}):
            install(f"{module.value} {backend!r}", module, backend)
    selected = avatar.plugin_factories()
    for location, (module, name) in selected.items():
        install(location, module, name)
        settings = getattr(avatar.section(location), "init_config", None)
        for kind, backend, at in _tasks(settings, f"{location.rpartition('.')[0]}.init_config"):
            llm = kind == "llm"
            install(
                at, AvatarModule.PROVIDER_LLM if llm else AvatarModule.PROVIDER_EMBEDDING, backend
            )

    stores = {
        "memory.plugin": avatar.memory.vdb_config,
        "persona.plugin": avatar.persona.vdb_config,
    }
    for location, vdb in (*stores.items(), ("tools.mcp.plugin", None)):
        if selected.get(location, (None, None))[1] != "default":
            continue

        # The MCP catalog's runner keeps its own LanceDB; the others use what they configure.
        needs.setdefault(
            vdb_requirement(vdb_backend(vdb) if vdb is not None else "lancedb"), location
        )
        for module, backend in vdb_embeddings():
            install(f"{location} (embeddings)", AvatarModule(module), backend)

    if selected.get("router.plugin", (None, None))[1] == "default":
        router = avatar.router.init_config
        if _on(router, "addressing", "semantic") and avatar.voice.stt.plugin is not None:
            needs.setdefault(
                plugin_requirement("router", "semantic"), "router.init_config.addressing.semantic"
            )
        if _on(router, "turn_taking"):
            needs.setdefault(
                plugin_requirement("router", "turn-taking"), "router.init_config.turn_taking"
            )

    if selected.get("persona.plugin", (None, None))[1] == "default":
        persona = avatar.persona.init_config
        for part in ("speaker", "face"):
            if _on(persona, part):
                needs.setdefault(plugin_requirement("persona", part), f"persona.init_config.{part}")

    return needs, tuple(unserved)
