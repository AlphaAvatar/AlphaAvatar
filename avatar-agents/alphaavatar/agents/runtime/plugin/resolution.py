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

from collections.abc import Iterable, Iterator
from importlib.metadata import entry_points
from typing import TYPE_CHECKING, Any

from .module import AvatarModule, AvatarModulePlugin
from .schemas import CredentialNeed, PluginSelection, ResolvedPlugin

if TYPE_CHECKING:
    from alphaavatar.agents.configs.avatar_config import AvatarConfig
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.agents.runtime.inference import InferenceRunner


class PluginError(LookupError):
    """A selection no single installed implementation serves; the message is safe to show."""

    def __init__(
        self, message: str, distribution: str | None = None, *, missing: bool = False
    ) -> None:
        super().__init__(message)
        self.distribution = distribution  # The package declaring it, when one does.
        self.missing = missing  # No installed package declares it.


class UnavailablePlugins(PluginError):
    """Every selection not served, by the setting that makes it."""

    def __init__(self, selection: PluginSelection) -> None:
        self.selection, self.problems = selection, selection.problems
        lines = "".join(f"\n      {location}: {error}" for location, error in self.problems.items())
        super().__init__(f"Selected plugins are not available:{lines}")


_resolved: dict[tuple[AvatarModule, str], ResolvedPlugin] = {}


def resolve_plugin(module: AvatarModule, name: str) -> ResolvedPlugin:
    """The one installed implementation of ``module`` named ``name``, loaded once a process."""
    key = (AvatarModule(module), name)
    if key in _resolved:
        return _resolved[key]

    module = key[0]
    found = tuple(entry_points(group=module.group, name=name))
    if not found:
        raise PluginError(f"no installed package provides {module.value} {name!r}", missing=True)

    if len(found) > 1:
        packages = sorted(entry.dist.name if entry.dist else entry.value for entry in found)
        raise PluginError(
            f"{len(found)} installed packages provide {module.value} {name!r}: "
            + ", ".join(packages)
        )

    (entry,) = found
    distribution = entry.dist.name if entry.dist else None
    try:
        factory = entry.load()
        if not isinstance(factory, type) or not issubclass(factory, AvatarModulePlugin):
            raise TypeError(f"{entry.value} is not an AvatarModulePlugin class")
        _resolved[key] = ResolvedPlugin(module, name, factory(), distribution)
    except Exception as error:
        raise PluginError(
            f"{module.value} {name!r} from {distribution} does not load: "
            f"{type(error).__name__}: {error}",
            distribution,
        ) from error

    return _resolved[key]


def _backend(task: ProviderTaskConfig) -> AvatarModule:
    """The kind of provider backend serving ``task``."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind

    return (
        AvatarModule.PROVIDER_LLM
        if task.kind == ProviderKind.LLM
        else AvatarModule.PROVIDER_EMBEDDING
    )


def settings_tasks(
    selection: PluginSelection,
) -> Iterator[tuple[tuple[str, ...], ProviderTaskConfig]]:
    """Each provider task in the resolved plugins' settings, by the keys leading to it (a
    task's name may hold dots); a part switched off has none, as nothing creates them."""
    from pydantic import BaseModel

    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig

    def walk(
        value: Any, path: tuple[str, ...]
    ) -> Iterator[tuple[tuple[str, ...], ProviderTaskConfig]]:
        if isinstance(value, ProviderTaskConfig):
            yield path, value
        elif isinstance(value, BaseModel):
            if getattr(value, "enabled", True) is False:
                return
            for name in type(value).model_fields:
                yield from walk(getattr(value, name), (*path, name))
        elif isinstance(value, dict):
            for key, item in value.items():
                yield from walk(item, (*path, str(key)))
        elif isinstance(value, list | tuple):
            for index, item in enumerate(value):
                yield from walk(item, (*path, str(index)))

    for section, settings in selection.settings.items():
        yield from walk(settings, (*section.split("."), "init_config"))


def _provider_tasks(
    config: AvatarConfig, selection: PluginSelection
) -> dict[tuple[AvatarModule, str], str]:
    """The provider backends the resolved plugins' settings select, each by its first setting."""
    from pydantic import ValidationError
    from pydantic_core import PydanticCustomError

    errors: list[Any] = []
    for location, plugin in selection.plugins.items():
        section = location.rpartition(".")[0]
        # Settings of the section that implementations of its kind may or may not take.
        if (unsupported := getattr(config.section(location), "unsupported", None)) is not None:
            errors += [
                {
                    "type": PydanticCustomError(
                        "unsupported_setting", "{message}", {"message": why}
                    ),
                    "loc": (*section.split("."), name),
                    "input": getattr(config.section(location), name),
                }
                for name, why in unsupported(plugin.factory)
            ]
        if (init_config := getattr(config.section(location), "init_config", None)) is None:
            continue
        try:
            settings = plugin.factory.settings(init_config)
        except ValidationError as error:
            errors += [
                {
                    # The rendered message as context: braces in it are not a template.
                    "type": PydanticCustomError(
                        item["type"], "{message}", {"message": item["msg"]}
                    ),
                    "loc": (*section.split("."), "init_config", *item["loc"]),
                    "input": item["input"],
                }
                for item in error.errors(include_url=False)
            ]
            continue
        if settings is not None:
            selection.settings[section] = settings
    if errors:
        raise ValidationError.from_exception_data("PluginSettings", errors)

    tasks: dict[tuple[AvatarModule, str], str] = {}
    for path, task in settings_tasks(selection):
        tasks.setdefault((_backend(task), task.backend), ".".join((*path, "backend")))
    return tasks


def resolve_plugins(config: AvatarConfig) -> PluginSelection:
    """Resolve each selected plugin, then the inference runners those plugins use: the one
    resolution loading, config check, Doctor and start all plan with.

    Each resolved plugin's settings are validated with its own schema, failing located under
    its section (``loop.init_config.model``), and the provider implementations resolve too:
    each ProviderTaskConfig in the settings outside a part switched off, and each a planned
    runner names (``InferenceRunner.PROVIDERS``), those of their own runners in turn; their
    runners are planned with the rest.
    Unserved selections are problems by location; runners that cannot be planned fail at once.
    """
    from alphaavatar.agents.runtime.inference.bootstrap import _add_runner

    selection = PluginSelection(config.plugin_factories())
    runners: dict[str, type[InferenceRunner]] = {}

    def resolve(location: str, module: AvatarModule, name: str) -> None:
        selection.selected[location] = (module, name)
        try:
            selection.plugins[location] = resolve_plugin(module, name)
        except PluginError as error:
            selection.problems[location] = error

    def plan(plugins: dict[str, ResolvedPlugin]) -> None:
        for location, plugin in plugins.items():
            try:
                for runner in plugin.factory.inference_runners(config):
                    _add_runner(runners, runner)
                    selection.runners.setdefault(runner.INFERENCE_METHOD, (location, runner))
            except Exception as exc:
                raise RuntimeError(
                    f"Failed to prepare the inference runners of {location} "
                    f"({plugin.module.value} {plugin.name!r})"
                ) from exc

    for location, (module, name) in list(selection.selected.items()):
        resolve(location, module, name)

    plan(dict(selection.plugins))
    tasks = _provider_tasks(config, selection)
    named: set[str] = set()
    while True:
        # The providers each planned runner names, each at a setting of its own; and theirs in
        # turn, until a round finds none new.
        for method, (location, runner) in list(selection.runners.items()):
            if method not in named:
                named.add(method)
                for module, name in runner.PROVIDERS:
                    module = AvatarModule(module)
                    needs = f"{location} (runner {method} needs {module.value} {name!r})"
                    tasks.setdefault((module, name), needs)
        new = [(key, at) for key, at in tasks.items() if at not in selection.selected]
        if not new:
            return selection
        for (module, name), location in new:
            resolve(location, module, name)
        plan({at: selection.plugins[at] for _, at in new if at in selection.plugins})


def merged_needs(needs: Iterable[CredentialNeed]) -> tuple[CredentialNeed, ...]:
    """Each variable once, in the order first needed: every purpose that reads it, those for
    one service together (``memory, persona, from OpenAI``), secret and required where any
    need says so."""
    found: dict[str, CredentialNeed] = {}
    purposes: dict[str, dict[str | None, list[str]]] = {}
    for need in needs:
        uses = purposes.setdefault(need.name, {}).setdefault(need.source, [])
        if need.purpose not in uses:
            uses.append(need.purpose)

        known = found.get(need.name)
        secret = need.secret or (known is not None and known.secret)
        required = need.required or (known is not None and known.required)
        found[need.name] = CredentialNeed(need.name, "", secret, required)

    def purpose(by_source: dict[str | None, list[str]]) -> str:
        said = [
            ", ".join(uses) + (f", from {source}" if source else "")
            for source, uses in by_source.items()
        ]
        return "; ".join(said)

    return tuple(
        CredentialNeed(name, purpose(purposes[name]), need.secret, need.required)
        for name, need in found.items()
    )


def credential_needs(config: AvatarConfig) -> tuple[CredentialNeed, ...]:
    """The credentials the parts ``config`` selects read, as each installed implementation
    says (``credentials``, and each provider backend of the tasks in their settings,
    ``task_credentials``), with each vector store's: each variable once (``merged_needs``).
    A selection not installed reads nothing known."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.agents.utils.vdb.backend import QDRANT_API_KEY, vdb_backend, vdb_embeddings

    selection = resolve_plugins(config)
    selected = config.plugin_factories()  # The parts; their tasks' backends are apart.
    needs: list[CredentialNeed] = []
    for location in (found for found in selected if found in selection.plugins):
        needs += selection.plugins[location].factory.credentials(config.section(location))

    def task(found: ProviderTaskConfig, part: str) -> None:
        try:
            backend = resolve_plugin(_backend(found), found.backend).factory
        except PluginError:
            return  # Not installed: what it reads is not known.
        needs.extend(backend.task_credentials(found, part))

    for path, found in settings_tasks(selection):
        # For the part it serves: its gateway task's name where it has one, else its section.
        task(found, path[path.index("tasks") + 1] if "tasks" in path else path[0])

    # Each vector store a selected part keeps: its embeddings, and a Qdrant server's key.
    for location in selected:
        vdb = getattr(config.section(location), "vdb_config", None)
        if not isinstance(vdb, dict):
            continue
        section = location.rsplit(".", 1)[0]
        if isinstance(embedding := vdb.get("embedding"), dict):
            (_, backend), *_ = vdb_embeddings()
            made = {"backend": backend, **embedding, "kind": ProviderKind.EMBEDDING}
            task(ProviderTaskConfig.model_validate(made), f"{section} embeddings")
        if vdb_backend(vdb) == "qdrant":
            needs.append(CredentialNeed(QDRANT_API_KEY, f"{section} vectors", required=False))
    return merged_needs(needs)
