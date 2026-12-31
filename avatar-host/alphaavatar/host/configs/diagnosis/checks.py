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

from ..enums import CheckKind, CheckReason, CheckRemedy, CheckScope, CheckState
from ..schemas import CheckItem, Need, Problem
from .capabilities import MissingCapabilities, missing_for, with_extra
from .problems import ConfigProblems, MissingCredentials, MissingVariables, configuration_at_fault

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from ..application_config import ApplicationConfig
    from ..schemas import ConfigSource, Reached

type Report = Callable[[dict[str, Any]], None]

# The checks every configuration has, by their IDs; a part's is ``part:<location>``, a service's
# ``service:<the first setting reading it>``.
CONFIGURATION = "configuration"
STORAGE = "storage"
MODELS = "models"
CREDENTIALS = "credentials"
SERVICES = "services"  # What the parts reach, where it cannot be read


def _shown_service(service: Reached) -> dict[str, dict[str, str]]:
    """How a service is named to a person: as its part names it, a server of one's own by its
    host alone (never its path, query or credentials), after the name its part gives it where
    that is not its address (an MCP server's, by its name)."""
    from urllib.parse import urlsplit

    title = service.address.title
    if service.address.server:
        parts = urlsplit(service.address.url)
        host = f"{parts.scheme}://{parts.hostname}" if parts.hostname else ""
        named = title != service.address.url and title != ""
        title = f"{title} · {host}" if named and host else host
    return {"title": {"en": title, "zh": title}, "purpose": {}, "use": {}}


def _service_remedy(service: Reached) -> CheckRemedy | None:
    """What repairs a service not reached: its address a credential, the credentials; a server
    of one's own, its settings; a provider's own, nothing here (the network)."""
    if service.address.secret:
        return CheckRemedy.CREDENTIALS
    return CheckRemedy.SETTINGS if service.address.server else None


def _remedy(error: BaseException) -> tuple[CheckRemedy | None, CheckReason]:
    """What repairs a check that failed with ``error``, and why it failed: a credential with no
    value, a package missing, a setting refused, a service not reached or whose reaching cannot
    be told here, or another failure."""
    from alphaavatar.agents.runtime.plugin import PluginError

    from .reach import Unreachable, Unverifiable

    if isinstance(error, Unreachable):
        return None, CheckReason.UNREACHABLE
    if isinstance(error, Unverifiable):
        return None, CheckReason.UNVERIFIABLE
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


def _stands(item: CheckItem) -> bool:
    """Whether ``item`` passed: now, or kept from an earlier check over what is unchanged."""
    kept = item.state == CheckState.SKIPPED and item.reason == CheckReason.UNCHANGED
    return item.state == CheckState.PASSED or kept


class ConfigCheck:
    """A configuration checked item by item, as `config check` checks it: the configuration
    its files compose, then the places it keeps its data, each part on its own, the models and
    packages the parts use together, and, where asked (``credentials``), that each credential
    it needs holds a value, as start reads them. Which parts there are is known once the
    configuration loads: only then is the total reported. Each check is reported as it changes
    (``report``: ``{"check": item}``, and ``{"checks": {"total": n}}``), in order, each
    change numbered; one whose dependency failed is not run (``skipped``). Where asked
    (``reach``), each service the parts reach as they run is reached (``reach.reach``), nothing
    asked of it; a part's check its caller kept from an earlier check (``keep``: the files it
    reads and what is installed unchanged since) is not run again (``unchanged``), standing as
    passed. A service not reached, whose reaching cannot be told here (``unverifiable``), or
    whose parts' declarations cannot be read fails as a part's check does: one not checked is
    never taken for one reached. Reached says only that its server answers as a client reaches
    it, never that a key, a model or a call works.

    The answer's error is the first failure among the checks `config check` makes as a whole
    (the configuration, its storage, its models and packages, its credentials where asked), as
    it would say it; a part's or a service's check adds where a failure is, its own the answer's
    only where no check made as a whole failed: an answer is never valid with a check failed or
    not run."""

    def __init__(
        self,
        target: str | None,
        overrides: Sequence[str],
        *,
        report: Report | None = None,
        credentials: bool = False,
        reach: bool = False,
        keep: Sequence[str] = (),
    ) -> None:
        # What is checked, who hears each change, whether credentials and services are checked
        # too, and the parts' checks kept from an earlier one.
        self._target = target
        self._overrides = list(overrides)
        self._report = report
        self._credentials = credentials
        self._reach = reach
        self._keep = frozenset(keep)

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

    def _services(self, config: ApplicationConfig) -> tuple[list[Reached], bool]:
        """The services to reach, where asked, and whether what the parts declare could not be
        read (then none is known, which is said, never taken for none declared)."""
        from .reach import services

        if not self._reach:
            return [], False
        try:
            return services(config), False
        except Exception:
            return [], True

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

    def _run(
        self,
        item: CheckItem,
        work: Callable[[], Any],
        *,
        whole: bool = True,
        remedy: CheckRemedy | None = None,
    ) -> bool:
        """Run ``work`` as ``item``: passed, or failed with where and why; not run where a
        check it depends on did not pass. ``whole``: one `config check` makes as a whole,
        whose failure is the answer's, the first one's; any other's failure is the answer's
        too, after them. ``remedy``, what repairs it where its failure does not say; none where
        it could not be told (``unverifiable``: nothing in the configuration repairs that)."""
        from alphaavatar.core.log.records import Redactor

        from .problems import describe_error, format_failure

        if not all(_stands(self._items[found]) for found in item.depends):
            self._changed(item, state=CheckState.SKIPPED, reason=CheckReason.BLOCKED)
            return False
        self._changed(item, state=CheckState.RUNNING)
        try:
            work()
        except Exception as error:
            said, reason = _remedy(error)
            remedy = said or (None if reason == CheckReason.UNVERIFIABLE else remedy)
            if whole:
                fields = describe_error(error, self._source, self._overrides)["fields"]
                self._error = self._error or error
            elif isinstance(error, ConfigProblems):
                fields = [found.location for found in error.items]
            else:
                fields = [item.part] if item.part is not None else list(item.locations)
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
        from .reach import Unreachable, Unverifiable, reach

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
            reached, unread = self._services(config)
            if unread:
                found = CheckItem(SERVICES, CheckScope.SERVICE, first)
                found.kind = CheckKind.REACHABILITY
                self._items[found.id] = found
            ids = []
            for service in reached:
                # One per address, by the first setting reading it; a reader of two, numbered.
                name = f"service:{service.readers[0]}"
                ids.append(name if name not in self._items else f"{name}#{len(ids) + 1}")
                found = CheckItem(ids[-1], CheckScope.SERVICE, first)
                found.kind = CheckKind.REACHABILITY
                found.shown = _shown_service(service)
                found.locations = service.readers
                self._items[found.id] = found
            if self._report is not None:
                self._report({"checks": {"total": len(self._items)}})
            for item in list(self._items.values())[1:]:
                self._changed(item)

            self._run(self._items[STORAGE], lambda: check_application_paths(config))
            for location in parts:
                check = self._items[f"part:{location}"]
                if check.id in self._keep:
                    self._changed(check, state=CheckState.SKIPPED, reason=CheckReason.UNCHANGED)
                    continue
                self._run(check, lambda at=location: _part(config, at), whole=False)

            def models() -> None:
                validate_plugin_settings(config)
                check_capabilities(config)

            self._run(self._items[MODELS], models)
            if self._credentials:
                self._run(self._items[CREDENTIALS], lambda: check_credentials(config))
            if unread:
                # Not known, never taken for none to reach: the answer's failure too.
                said = "what the parts reach could not be read"
                self._part_error = self._part_error or RuntimeError(said)
                self._changed(
                    self._items[SERVICES],
                    state=CheckState.FAILED,
                    reason=CheckReason.FAILED,
                    detail=said,
                )
            for service, name in zip(reached, ids, strict=True):
                check = self._items[name]
                url = service.address.url
                remedy = _service_remedy(service)
                before = self._part_error
                failed = not self._run(check, lambda at=url: reach(at), whole=False, remedy=remedy)
                # The answer's error where this check's is the first: said with the service's name.
                error = self._part_error
                if failed and before is None and isinstance(error, Unreachable | Unverifiable):
                    title = check.shown["title"]["en"] if check.shown else check.id
                    self._part_error = type(error)(f"{title}: {error}")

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
