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

from typing import TYPE_CHECKING, Any

from ..enums import CheckReason, CheckRemedy, CheckScope, CheckState
from ..schemas import CheckItem, Need, Problem
from .capabilities import MissingCapabilities, missing_for, with_extra
from .problems import ConfigProblems, MissingCredentials, MissingVariables, configuration_at_fault

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from ..application_config import ApplicationConfig
    from ..schemas import ConfigSource

type Report = Callable[[dict[str, Any]], None]

# The checks every configuration has, by their IDs; a part's is ``part:<location>``.
CONFIGURATION = "configuration"
STORAGE = "storage"
MODELS = "models"
CREDENTIALS = "credentials"


def _remedy(error: BaseException) -> tuple[CheckRemedy | None, CheckReason]:
    """What repairs a check that failed with ``error``, and why it failed: a credential with no
    value, a package missing, a setting refused, or another failure."""
    from alphaavatar.agents.runtime.plugin import PluginError

    if isinstance(error, MissingCredentials | MissingVariables):
        return CheckRemedy.CREDENTIALS, CheckReason.MISSING_CREDENTIALS
    if isinstance(error, MissingCapabilities | PluginError):
        return CheckRemedy.INSTALL, CheckReason.NOT_INSTALLED
    if configuration_at_fault(error):
        return CheckRemedy.SETTINGS, CheckReason.REFUSED
    return None, CheckReason.FAILED


def _shown(location: str) -> dict[str, dict[str, str]] | None:
    """How the part a setting selects is named to a person, as its section's field gives it."""
    from alphaavatar.agents.configs.setup_marks import shown_of

    from ..application_config import selection_fields

    _, holder = selection_fields(location)
    return shown_of(holder) if holder is not None else None


def _parts(config: ApplicationConfig) -> list[str]:
    """The settings selecting the configuration's parts, each part checked on its own: the
    Host's session backend, then each implementation the Avatar selects, an idle one too, as
    loading resolves it."""
    from ..host_config import HostConfig

    return [*HostConfig.selections(), *config.avatar.implementations()]


def _part(config: ApplicationConfig, location: str) -> None:
    """Check the part ``location`` selects on its own: its implementation installed and
    loading, its own settings as it reads them, and the packages it and the inference runners
    it plans need; the first failure raised as loading and `config check` raise it."""
    from importlib import metadata

    from pydantic import ValidationError

    from alphaavatar.agents.runtime.plugin import PluginError, resolve_plugin

    from ..host_config import HostConfig
    from .problems import refused_failures

    keys = location.split(".")
    if (kind := HostConfig.selections().get(location)) is not None:
        # A Host part: its capability type's entry points, as the Host resolves them.
        section: Any = config.host
        for key in keys[1:-1]:
            section = getattr(section, key)
        name = getattr(section, keys[-1])
        declared = metadata.entry_points(group=f"alphaavatar.{kind}", name=name)
        if not declared:
            raise PluginError(f"no installed package provides {kind} {name!r}", missing=True)
        needs = [Need(location, with_extra(entry.dist.name, name)) for entry in declared]
    else:
        module, name = config.avatar.implementations()[location]
        plugin = resolve_plugin(module, name)
        section = config.avatar.section(location)
        for key in plugin.factory.settings():
            try:
                plugin.factory.read(key, getattr(section, key))
            except ValidationError as error:
                at = ".".join((*keys[:-1], key))
                refused = refused_failures(error.errors(include_url=False))
                problems = tuple(
                    Problem(f"{at}.{field}: {wrong}", f"{at}.{field}", wrong)
                    for field, wrong in refused
                )
                raise ConfigProblems(f"Settings of {location} refused", problems) from None
        needs = []
        if plugin.distribution is not None:
            needs.append(Need(location, with_extra(plugin.distribution, plugin.name)))
        for runner in plugin.factory.inference_runners(config.avatar):
            method = f"{location} (runner {runner.INFERENCE_METHOD})"
            needs += [Need(method, needed) for needed in runner.REQUIRES]

    if missing := missing_for(needs):
        problems = tuple(
            Problem(f"{need.location}: {need.requirement}: {problem}", location, problem)
            for need, found in missing.items()
            for problem in found
        )
        raise MissingCapabilities(f"{location} misses packages", problems)


class ConfigCheck:
    """A configuration checked item by item, as `config check` checks it: the configuration
    its files compose, then the places it keeps its data, each part on its own, the models and
    packages the parts use together, and, where asked (``credentials``), that each credential
    it needs holds a value, as start reads them. Which parts there are is known once the
    configuration loads: only then is the total reported. Each check is reported as it changes
    (``report``: ``{"check": item}``, and ``{"checks": {"total": n}}``), in order, each
    change numbered; one whose dependency failed is not run (``skipped``).

    The answer's error is the first failure among the checks `config check` makes as a whole
    (the configuration, its storage, its models and packages, its credentials where asked), as
    it would say it; a part's check adds where a failure is, its own the answer's only where no
    check made as a whole failed: an answer is never valid with a check failed or not run."""

    def __init__(
        self,
        target: str | None,
        overrides: Sequence[str],
        *,
        report: Report | None = None,
        credentials: bool = False,
    ) -> None:
        # What is checked, who hears each change, and whether credentials are checked too.
        self._target = target
        self._overrides = list(overrides)
        self._report = report
        self._credentials = credentials

        # The checks by ID in order, the count of their changes, the configuration's source
        # once selected, the first failure of a check made as a whole, and of a part's.
        self._items: dict[str, CheckItem] = {}
        self._sequence = 0
        self._source: ConfigSource | None = None
        self._error: BaseException | None = None
        self._part_error: BaseException | None = None

    @property
    def source(self) -> ConfigSource | None:
        return self._source

    @property
    def error(self) -> BaseException | None:
        return self._error or self._part_error

    @property
    def items(self) -> list[CheckItem]:
        return list(self._items.values())

    def _changed(self, item: CheckItem, **change: Any) -> None:
        for name, value in change.items():
            setattr(item, name, value)
        self._sequence += 1
        item.sequence = self._sequence
        if self._report is not None:
            self._report({"check": item.to_dict()})

    def _add(self, item: CheckItem) -> None:
        self._items[item.id] = item
        self._changed(item)

    def _run(self, item: CheckItem, work: Callable[[], Any], *, whole: bool = True) -> bool:
        """Run ``work`` as ``item``: passed, or failed with where and why; not run where a
        check it depends on did not pass. ``whole``: one `config check` makes as a whole,
        whose failure is the answer's, the first one's."""
        from alphaavatar.core.log.records import Redactor

        from .problems import describe_error, format_failure

        if any(self._items[found].state != CheckState.PASSED for found in item.depends):
            self._changed(item, state=CheckState.SKIPPED, reason=CheckReason.BLOCKED)
            return False
        self._changed(item, state=CheckState.RUNNING)
        try:
            work()
        except Exception as error:
            remedy, reason = _remedy(error)
            if whole:
                fields = describe_error(error, self._source, self._overrides)["fields"]
                self._error = self._error or error
            elif isinstance(error, ConfigProblems):
                fields = [found.location for found in error.items]
            else:
                fields = [item.part] if item.part is not None else []
            if not whole:
                self._part_error = self._part_error or error
            detail = Redactor()(format_failure(error), limit=None)
            locations = tuple(dict.fromkeys(fields))
            self._changed(
                item,
                state=CheckState.FAILED,
                reason=reason,
                remedy=remedy,
                locations=locations,
                detail=detail,
            )
            return False
        self._changed(item, state=CheckState.PASSED)
        return True

    def run(self) -> dict[str, Any]:
        """Run every check, in order: the answer, as `config check --json` gives it, valid or
        with its error, and each check as it ended (``checks``)."""
        from ..credentials.needs import check_credentials
        from ..credentials.sources import load_environment
        from ..loading.loader import (
            check_application_paths,
            load_application,
            validate_plugin_settings,
        )
        from ..loading.selection import select_configuration
        from ..view import describe_summary
        from .capabilities import check_capabilities
        from .problems import describe_error

        loaded: list[ApplicationConfig] = []

        def configuration() -> None:
            # The same .env and stored credentials start reads, for interpolated values, and
            # the default bundle from the same read of the settings.
            settings = load_environment(self._overrides)
            self._source = select_configuration(self._target, self._overrides, settings)
            loaded.append(load_application(self._source, self._overrides, settings))

        self._add(CheckItem(CONFIGURATION, CheckScope.CONFIGURATION))
        if self._run(self._items[CONFIGURATION], configuration):
            config = loaded[0]
            parts = _parts(config)
            first = (CONFIGURATION,)
            self._items[STORAGE] = CheckItem(STORAGE, CheckScope.STORAGE, first)
            for location in parts:
                found = CheckItem(f"part:{location}", CheckScope.PART, first, location)
                found.shown = _shown(location)
                self._items[found.id] = found
            self._items[MODELS] = CheckItem(MODELS, CheckScope.MODELS, first)
            if self._credentials:
                every = (*first, *(f"part:{location}" for location in parts))
                self._items[CREDENTIALS] = CheckItem(CREDENTIALS, CheckScope.CREDENTIALS, every)
            if self._report is not None:
                self._report({"checks": {"total": len(self._items)}})
            for item in list(self._items.values())[1:]:
                self._changed(item)

            self._run(self._items[STORAGE], lambda: check_application_paths(config))
            for location in parts:
                check = self._items[f"part:{location}"]
                self._run(check, lambda at=location: _part(config, at), whole=False)

            def models() -> None:
                validate_plugin_settings(config)
                check_capabilities(config)

            self._run(self._items[MODELS], models)
            if self._credentials:
                self._run(self._items[CREDENTIALS], lambda: check_credentials(config))

        # Its summary as `config check` gives it; failing, the answer's error as any other.
        summary: dict[str, Any] = {}
        if self.error is None:
            try:
                summary = describe_summary(loaded[0], self._source)
            except Exception as error:
                self._error = error
        checks = [item.to_dict() for item in self._items.values()]
        if (error := self.error) is not None:
            described = describe_error(error, self._source, self._overrides)
            return {"valid": False, "error": described, "checks": checks}
        return {"valid": True, **summary, "checks": checks}
