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

from alphaavatar.agents.utils.vdb.backend import vdb_requirement

from .environment import SetupError
from .schemas import Choice

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

    from pydantic.fields import FieldInfo

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.configs.host_config import HostConfig

LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def server_problem(url: str, *, remote_https: bool) -> str | None:
    """Why the backends a server's URL is for would refuse it, or None.

    The OpenAI clients take an http(s) API root without credentials, query or fragment, on a
    valid port; ``remote_https``, as a setting's mark says: over HTTPS unless the server is on
    this machine.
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
    if remote_https and parts.scheme == "http" and parts.hostname not in LOCAL_HOSTS:
        return "an https:// URL for a server on another machine; http:// only on this one"
    return None


def selections() -> dict[str, str]:
    """Each setting a bundle's schemas mark as selecting an implementation (``SELECTS``), by its
    path in the bundle, with its capability type: the Host's, then the Avatar's."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.configs.host_config import HostConfig

    avatar = {location: kind.value for location, kind in AvatarConfig.selections().items()}
    return HostConfig.selections() | avatar


def _field(location: str) -> tuple[FieldInfo, FieldInfo | None]:
    """The field a setting is in a bundle's schemas, and the field holding its section."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.configs.host_config import HostConfig

    keys = location.split(".")
    model, keys = (HostConfig, keys[1:]) if keys[0] == "host" else (AvatarConfig, keys)
    holder = None
    for key in keys[:-1]:
        holder = model.model_fields[key]
        model = holder.annotation
    return model.model_fields[keys[-1]], holder


def title(location: str) -> str:
    """The name of the part a setting selects an implementation for, as the field holding it
    in the bundle's schemas gives it; else the setting's own location."""
    _, holder = _field(location)
    return holder.title if holder is not None and holder.title else location


def _offered(kind: str, plugins: Mapping[str, Mapping[str, str]] | None) -> list[str]:
    """The implementations of capability type ``kind`` the catalog installs, else those
    installed (entry points ``alphaavatar.<kind>``)."""
    if plugins is not None:
        return sorted(plugins.get(kind, {}))

    from importlib.metadata import entry_points

    return sorted({entry.name for entry in entry_points(group=f"alphaavatar.{kind}")})


def choices(plugins: Mapping[str, Mapping[str, str]] | None = None) -> tuple[Choice, ...]:
    """Each setting that selects an implementation, as setup asks it: what the catalog installs
    (``plugins``, by capability type and name; None: the installed packages), its schema's
    default first, and whether it can be off. A default not offered leaves it off where it
    can be."""
    found = []
    for location, kind in selections().items():
        field, _ = _field(location)
        optional = type(None) in get_args(field.annotation)
        offered = _offered(kind, plugins)
        default = field.default if field.default in offered else None
        if default is None and not optional and offered:
            default = offered[0]
        found.append(Choice(location, title(location), kind, tuple(offered), default, optional))
    return tuple(found)


def parts(plugins: Mapping[str, Mapping[str, str]] | None = None) -> list[dict[str, Any]]:
    """Each setting that selects an implementation, as an interface offers it (``choices``):
    those the catalog installs (``plugins``; None outside an installed package) and those
    installed here, each with whether it is installed (its entry point ``alphaavatar.<type>``)
    and what installs it, the catalog's requirement, or None where it offers none."""
    from importlib.metadata import entry_points

    found = []
    for choice in choices(plugins):
        installed = {entry.name for entry in entry_points(group=f"alphaavatar.{choice.module}")}
        catalog = (plugins or {}).get(choice.module, {})
        offered = [
            {"name": name, "installed": name in installed, "package": catalog.get(name)}
            for name in sorted({*choice.offered, *installed})
        ]
        found.append(
            {
                "location": choice.location,
                "title": choice.title,
                "module": choice.module,
                "default": choice.default,
                "optional": choice.optional,
                "offered": offered,
            }
        )
    return found


def given(
    chosen: Mapping[str, str | None], answered: Mapping[tuple[str, ...], Any] | None = None
) -> dict[str, dict[str, Any]]:
    """The settings, by section, written in place of their defaults: each implementation
    ``chosen`` (by the setting selecting it; None: off) and each value ``answered`` (by the keys
    leading to it)."""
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

    return found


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


class Unserved(SetupError):
    """Selections this release's setup installs nothing for, each by where it is chosen (a
    setting, or what reads one) and what it chooses."""

    def __init__(self, unserved: Mapping[str, str]) -> None:
        said = "; ".join(f"{location}: {chosen}" for location, chosen in unserved.items())
        super().__init__(f"This release's setup installs nothing for: {said}")
        self.unserved = dict(unserved)


def bundle_requirements(
    host: HostConfig, avatar: AvatarConfig, plugins: Mapping[str, Mapping[str, str]]
) -> tuple[dict[str, str], dict[str, str]]:
    """What a bundle's parts need, each with the first setting that needs it; and the
    selections nothing here installs, each by where it is chosen: the first stage of its
    installation.

    Each selected implementation needs what ``plugins`` (the catalog's, by capability type and
    name) says installs it; so do the provider backends its tasks name and its vector stores'
    embeddings. Its vector stores, found by their type, need their backends. Nothing is
    imported from the plugins: a bare base plans with this before any of them is installed.
    The packages for the local inference its capabilities run are the second stage: their
    runners say what they require once the parts are installed and the capabilities chosen
    (``describe``).
    """
    from alphaavatar.agents.configs.vdb_config import VectorStoreConfig
    from alphaavatar.agents.runtime.plugin import AvatarModule
    from alphaavatar.agents.utils.vdb.backend import vdb_embeddings
    from alphaavatar.host.configs.host_config import HostConfig

    needs: dict[str, str] = {}
    unserved: dict[str, str] = {}

    def install(location: str, kind: str, name: str) -> None:
        if (found := plugins.get(kind, {}).get(name)) is None:
            unserved.setdefault(location, f"{kind} {name!r}")
        else:
            needs.setdefault(found, location)

    for location, kind in HostConfig.selections().items():
        section: Any = host
        for key in location.split(".")[1:-1]:
            section = getattr(section, key)
        if (name := getattr(section, location.rpartition(".")[2])) is not None:
            install(location, kind, name)
    # Every provider backend offered: the tasks a plugin's own schema gives cannot be read
    # before it is installed, and one install serves each provider a task may name.
    for module in (AvatarModule.PROVIDER_LLM, AvatarModule.PROVIDER_EMBEDDING):
        for backend in plugins.get(module.value, {}):
            install(f"{module.value} {backend!r}", module.value, backend)
    selected = avatar.implementations()  # An idle one too: it is created once it is not.
    for location, (module, name) in selected.items():
        install(location, module.value, name)
        settings = getattr(avatar.section(location), "init_config", None)
        for kind, backend, at in _tasks(settings, f"{location.rpartition('.')[0]}.init_config"):
            llm = kind == "llm"
            module = AvatarModule.PROVIDER_LLM if llm else AvatarModule.PROVIDER_EMBEDDING
            install(at, module.value, backend)

    # Each selected part's vector stores, found by their type: their backend's library and the
    # embeddings their runners load.
    for location in selected:
        section = avatar.section(location)
        for name in type(section).model_fields:
            if isinstance(store := getattr(section, name), VectorStoreConfig):
                needs.setdefault(vdb_requirement(store.backend), location)
                for module, backend in vdb_embeddings():
                    install(f"{location} (embeddings)", module.value, backend)

    return needs, unserved
