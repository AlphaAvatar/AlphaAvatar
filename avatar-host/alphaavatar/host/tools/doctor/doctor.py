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
"""Doctor's checks and their order: static checks here, the diagnostic session in ``session``.

Selection, loading and the output boundary are the public services `config check`, `start`
and `dev` use. The static checks create, download, load, start and contact nothing. The
diagnostic session then runs the configured chain on fixed samples in a process of its own
(``process``), reaching external services only when ``host.doctor.external_services`` allows
it; a plugin Doctor does not ship counts as one, since what it reaches is unknown. What it
cannot run is reported as not verified, never as passing. The report is plain data for the
CLI, an App or a TUI.
"""

from __future__ import annotations

import asyncio
import os
import platform
import shutil
import socket
import stat
import sys
from dataclasses import dataclass, replace
from importlib import metadata
from typing import TYPE_CHECKING

from alphaavatar.host.version import DISTRIBUTION as HOST

from .enums import CheckReach, CheckStatus, ServiceKind
from .schemas import Check, CheckSpec, Evidence, Report

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence
    from pathlib import Path

    from alphaavatar.host.configs import ApplicationConfig
    from alphaavatar.host.configs.schemas import ConfigSource, Settings
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from .schemas import Plan

MIN_FREE_BYTES = 1 << 30  # Less leaves little room for models, caches and Avatar data.
# This release's distributions share the Host's prefix: their plugins' reach Doctor knows.
_SHIPPED = HOST.rpartition("-")[0] + "-"


ROUNDS = 5  # Each scenario's runs by default, each in a session of its own
MAX_ROUNDS = 50
# Stable identifiers, in report order.
CHECKS = (
    CheckSpec("system.platform", "Operating system and the POSIX local socket API"),
    CheckSpec("python.version", "Python interpreter against the versions AlphaAvatar supports"),
    CheckSpec("packages.alphaavatar", "AlphaAvatar packages: one release, Host requirements"),
    CheckSpec("config.load", "Selection, profiles, overrides and validation, as config check"),
    CheckSpec("config.runners", "Inference runners and workers the configuration selects", True),
    CheckSpec("packages.capabilities", "Packages the enabled capabilities need", True),
    CheckSpec("paths.home", "Application home and settings: state, permissions, free space"),
    CheckSpec("paths.cache", "Cache root: state, permissions, free space"),
    CheckSpec("paths.workspace", "Avatar workspace: state, permissions, free space", True),
    CheckSpec(
        "session.start",
        "A temporary session of the configuration: start, ready",
        True,
        True,
        (CheckReach.SERVICES,),
    ),
    CheckSpec(
        "models.runners",
        "Planned runners started as start starts them, missing model files downloaded",
        True,
        True,
        # A vector store's runner embeds a probe text as it starts.
        (CheckReach.DOWNLOADS, CheckReach.SERVICES),
    ),
    CheckSpec(
        "services.external",
        "Model, speech, vector store and tool services",
        True,
        reaches=(CheckReach.SERVICES,),
    ),
    CheckSpec(
        "session.scenarios",
        "Fixed samples through each enabled modality chain",
        True,
        True,
        (CheckReach.SERVICES,),
    ),
    CheckSpec("session.cleanup", "Session, runners, sockets and files reclaimed", True, True),
    CheckSpec("devices.media", "Microphones, cameras and players: client devices, not opened"),
)
_UNREADABLE_ENV = "The environment file could not be read"


def _incomplete(check_id: str, error: Exception) -> Check:
    from alphaavatar.host.configs import format_failure

    return Check(
        check_id,
        CheckStatus.FAIL,
        "The check could not complete",
        tuple(line.strip() for line in format_failure(error).splitlines() if line.strip()),
        "Report this with the output of `alphaavatar doctor --json`",
    )


def _safely(check_id: str, run: Callable[[], Check]) -> Check:
    try:
        return run()
    except Exception as error:
        return _incomplete(check_id, error)


def _safely_listed(list_them: Callable[[], list[str]]) -> list[str]:
    """What a listing finds, or nothing when it cannot plan; the report names why."""
    try:
        return list_them()
    except Exception:
        return []


def _safe_starts(decide: Callable[[], bool]) -> bool:
    try:
        return decide()
    except Exception:
        return False  # report() then names the failure through the session's own checks.


def _origin(source: ConfigSource) -> str:
    if source.bundle is None:
        return f"file {source.path}"
    return f"bundle {source.bundle}" + (" (default)" if source.default else "")


def _configuration(
    target: str | None, overrides: Sequence[str], read_env: Callable[[], Settings | None] | None
) -> tuple[tuple[ApplicationConfig, ConfigSource] | None, Check]:
    from alphaavatar.host.configs import (
        application_paths,
        check_application_paths,
        format_failure,
        load_application,
        next_step,
        read_settings,
        select_configuration,
        validate_plugin_settings,
    )

    def failure(summary: str, error: Exception, action: str) -> Check:
        lines = (line.strip() for line in format_failure(error).splitlines())
        return Check(
            "config.load", CheckStatus.FAIL, summary, tuple(line for line in lines if line), action
        )

    settings = None
    if read_env is not None:
        try:
            settings = read_env()  # The settings read the stored credentials came from.
        except Exception as error:
            return None, failure(
                _UNREADABLE_ENV,
                error,
                "Fix the file ENV_FILE names (default .env): UTF-8 text of KEY=VALUE lines",
            )

    source = None  # What a failure's next step names, once selected.
    try:
        if target is None:
            paths = application_paths(overrides)
            values = read_settings(paths) if settings is None else settings.checked()
            if values.get("default_bundle") is None:
                return None, Check(
                    "config.load",
                    CheckStatus.WARN,
                    f"No configuration given and no default bundle in {paths.settings_file}",
                    action="Create one with `alphaavatar config init <name> --avatar-id <id>`, "
                    "or pass a bundle name or a configuration file",
                )
        source = select_configuration(target, overrides, settings)
        config = load_application(source, overrides, settings)
        check_application_paths(config)
        validate_plugin_settings(config)  # The steps config check and start take, in order.
    except Exception as error:
        # As config check says it: the settings at fault, then what fixes them.
        return None, failure("The configuration did not load", error, next_step(error, source))

    return (config, source), Check(
        "config.load",
        CheckStatus.PASS,
        f"{_origin(source)} loaded and validated",
        (f"avatar {config.avatar.avatar.id}",),
    )


def _platform() -> Check:
    system = " ".join(filter(None, (platform.system(), platform.release(), platform.machine())))
    if os.name != "posix" or not hasattr(socket, "AF_UNIX"):
        return Check(
            "system.platform",
            CheckStatus.FAIL,
            f"{system or sys.platform}: the Host needs the POSIX local socket API (AF_UNIX)",
            action="Run AlphaAvatar on Linux or macOS",
        )

    # Only the API is checked: opening a socket is left to start, as sandboxes may refuse it.
    return Check(
        "system.platform", CheckStatus.PASS, f"{system}; AF_UNIX socket API present, not opened"
    )


def _python() -> Check:
    from packaging.specifiers import SpecifierSet

    version, supported = platform.python_version(), metadata.metadata(HOST)["Requires-Python"]
    found = f"Python {version} ({platform.python_implementation()}) at {sys.executable}"
    if supported and not SpecifierSet(supported).contains(version, prereleases=True):
        return Check(
            "python.version",
            CheckStatus.FAIL,
            f"{found}; AlphaAvatar supports {supported}",
            action=f"Install AlphaAvatar into a Python {supported} environment",
        )
    return Check("python.version", CheckStatus.PASS, f"{found}; supported ({supported or 'any'})")


def _build() -> str:
    """The package build this Host runs from, as its manifest names it; '' outside one (a
    checkout, or packages installed otherwise)."""
    from alphaavatar.host.tools.setup.environment import Installation, SetupError

    try:
        manifest = Installation.running().manifest
    except (SetupError, OSError, ValueError, KeyError):
        return ""
    release = f" ({manifest['release']})" if manifest.get("release") else ""
    return f"; build {manifest['id']}{release}"


def _install(requirements: str, source: ConfigSource | None, *, needs_bundle: bool = True) -> str:
    """How to install what is missing: into this Python, or with setup in an installed package,
    for the bundle checked. What only setup for a bundle installs, a file cannot be given."""
    from alphaavatar.host.tools.setup.environment import Installation, SetupError

    try:
        Installation.running()
    except SetupError:
        return f"Install into this Python environment: {requirements}"
    if source is not None and source.bundle is not None:
        return f"Run `alphaavatar setup {source.bundle}`; it installs {requirements}"
    if needs_bundle:
        return f"Setup installs {requirements} for a bundle, not a file: use a bundle"
    return f"Run `alphaavatar setup`; it installs {requirements}"


def _packages(source: ConfigSource | None) -> Check:
    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name

    from alphaavatar.host.configs.diagnosis.capabilities import unmet

    releases: dict[str, list[str]] = {}
    for distribution in metadata.distributions():
        name = canonicalize_name(distribution.metadata["Name"] or "")
        if name.startswith("alpha-avatar-"):
            releases.setdefault(distribution.version, []).append(name)

    count = sum(map(len, releases.values()))
    build = _build()
    problems = unmet(Requirement(HOST), set())
    if problems:
        return Check(
            "packages.alphaavatar",
            CheckStatus.FAIL,
            f"The Host's requirements are not all installed{build}",
            tuple(problems),
            _install(f"'{HOST}'", source, needs_bundle=False),
        )

    if len(releases) > 1:
        return Check(
            "packages.alphaavatar",
            CheckStatus.WARN,
            f"{count} AlphaAvatar packages from {len(releases)} releases{build}",
            tuple(f"{version}: {', '.join(sorted(names))}" for version, names in releases.items()),
            "Install every AlphaAvatar package from the same release",
        )

    (release,) = releases
    return Check(
        "packages.alphaavatar",
        CheckStatus.PASS,
        f"{count} AlphaAvatar packages, release {release}{build}; Host requirements installed",
    )


def _capabilities(config: ApplicationConfig) -> Check:
    from alphaavatar.host.configs.diagnosis.capabilities import (
        missing_requirements,
        resolve_capabilities,
    )

    capabilities = resolve_capabilities(config)
    missing = missing_requirements(capabilities)
    problems = list(capabilities.problems)
    for need, found in missing.items():
        problems += [f"{need.location}: {problem}" for problem in found]
    problems = list(dict.fromkeys(problems))  # One package can reach a selection twice.
    count = f"{len(capabilities.needs)} selections"
    if problems:
        return Check(
            "packages.capabilities",
            CheckStatus.FAIL,
            "Enabled capabilities miss packages",
            tuple(problems),
            _install(
                " ".join(f"'{need.requirement}'" for need in missing) or "the named plugins",
                config.source,
            ),
        )
    return Check("packages.capabilities", CheckStatus.PASS, f"Requirements installed for {count}")


def _runners(config: ApplicationConfig) -> Check:
    from alphaavatar.agents.runtime.inference import plan_inference_runners

    runners = plan_inference_runners(config.avatar)
    inference = config.avatar.runtime.inference
    # As config check summarizes them: only the methods with several workers are named.
    parallel = [
        f"{method} x{count}" for method in runners if (count := inference.workers(method)) > 1
    ]
    workers = f"workers: {', '.join(parallel)}" if parallel else "1 worker each"
    return Check(
        "config.runners", CheckStatus.PASS, f"{len(runners)} runners ({workers}); plan is valid"
    )


def _directory(check_id: str, path: Path, notes: Sequence[str] = ()) -> Check:
    lines = list(notes)

    # The nearest existing ancestor; a link without a target stops creation, as a file does.
    nearest = path
    while not nearest.exists():
        if nearest.is_symlink():
            return Check(
                check_id,
                CheckStatus.FAIL,
                f"{nearest} is a symbolic link that does not resolve",
                ("; ".join(lines),) if lines else (),
                "Remove the link or create its target, or choose another location",
            )
        if nearest.parent == nearest:
            break

        nearest = nearest.parent

    if not nearest.is_dir():
        blocked = "" if nearest == path else f", so {path} cannot be created"
        return Check(
            check_id,
            CheckStatus.FAIL,
            f"{nearest} is not a directory{blocked}",
            ("; ".join(lines),) if lines else (),
            "Move it away or choose another location",
        )

    if nearest == path:
        info = path.stat()
        mine = info.st_uid == getattr(os, "geteuid", lambda: -1)()
        owner = "this user" if mine else "another user"
        state = f"{path}  ({stat.filemode(info.st_mode)}, owned by {owner})"
        usable = os.access(path, os.R_OK | os.W_OK | os.X_OK)
    else:
        state = f"{path}  (not created yet; created when first needed)"
        usable = os.access(nearest, os.W_OK | os.X_OK)
    free = shutil.disk_usage(nearest).free
    lines.append(f"{free / (1 << 30):.1f} GiB free")
    details = ("; ".join(lines),)

    if not usable:
        return Check(
            check_id,
            CheckStatus.FAIL,
            f"{state}: this user cannot write there",
            details,
            f"Give this user write access to {nearest}, or choose another location",
        )
    if free < MIN_FREE_BYTES:
        return Check(
            check_id,
            CheckStatus.WARN,
            f"{state}: less than 1 GiB free",
            details,
            "Free disk space, or choose a location on a larger disk",
        )
    return Check(check_id, CheckStatus.PASS, state, details)


def _home(paths: ApplicationPaths, overrides: Sequence[str]) -> Check:
    from alphaavatar.host.configs import application_paths, format_failure, read_settings

    if paths.root != application_paths(overrides).root:
        chosen = "the configuration file"
    elif any(item.partition("=")[0].strip() == "application.home" for item in overrides):
        chosen = "the application.home override"
    elif os.environ.get("ALPHAAVATAR_HOME"):
        chosen = "ALPHAAVATAR_HOME"
    else:
        chosen = "the platform default"

    unreadable = None
    try:
        default = read_settings(paths).get("default_bundle")
        settings = f"default bundle {default}" if default is not None else "no default bundle"
    except Exception as error:
        settings, unreadable = "unreadable", error

    bundles = paths.configs.bundles_dir
    count = len(list(bundles.glob("*.yaml"))) if bundles.is_dir() else 0
    notes = (f"chosen by {chosen}", f"settings: {settings}", f"{count} bundle{'s' * (count != 1)}")
    check = _directory("paths.home", paths.root, notes)
    if unreadable is None or check.status == CheckStatus.FAIL:
        return check

    # Named bundles and files still load; the default bundle and config init need settings.
    action = f"Fix or remove {paths.settings_file}; config init and runs without a bundle read it"
    return Check(
        "paths.home",
        CheckStatus.WARN,
        f"{check.summary}: settings unreadable",
        (*check.details, *(line.strip() for line in format_failure(unreadable).splitlines())),
        f"{action}; {check.action}" if check.action else action,
    )


def _cache(paths: ApplicationPaths) -> Check:
    models = paths.cache.models_dir
    state = "present" if models.is_dir() and any(models.iterdir()) else "none yet"
    return _directory("paths.cache", paths.cache.root, (f"downloaded models: {state}",))


def _static(
    target: str | None, overrides: Sequence[str], read_env: Callable[[], Settings | None] | None
) -> tuple[dict[str, Check], tuple[ApplicationConfig, ConfigSource] | None]:
    from alphaavatar.host.configs import application_paths

    loaded, load = _configuration(target, overrides, read_env)
    config = loaded[0] if loaded is not None else None
    checks = {
        "system.platform": _safely("system.platform", _platform),
        "python.version": _safely("python.version", _python),
        "packages.alphaavatar": _safely(
            "packages.alphaavatar", lambda: _packages(loaded[1] if loaded is not None else None)
        ),
        "config.load": load,
        "devices.media": Check(
            "devices.media",
            CheckStatus.SKIP,
            "Not verified: the diagnostic session uses its own samples and opens no microphone, "
            "camera or player",
            (
                # Every figure ends at the Host's output: what comes after it is not measured.
                "LiveKit transport: not measured; the samples end at the Host's output",
                "client playback: not measured; no client takes part",
                "physical devices: not opened; the samples stand in for them",
                # The picture is a shared screen: what reads camera frames never runs on it.
                "camera input: not sent; the picture is a shared screen, so what reads a "
                "camera, such as face recognition, is not covered",
            ),
            action="Join a dev session from a client to try its devices",
        ),
    }

    paths = None
    if load.summary != _UNREADABLE_ENV:  # Otherwise the home may be set in the unread file.
        try:
            paths = config.paths if config is not None else application_paths(overrides)
        except Exception:
            pass  # Loading resolves the home the same way: config.load reports why.
    if paths is not None:
        checks["paths.home"] = _safely("paths.home", lambda: _home(paths, overrides))
        checks["paths.cache"] = _safely("paths.cache", lambda: _cache(paths))
    if loaded is not None:
        config, source = loaded
        checks |= {
            "config.runners": _safely("config.runners", lambda: _runners(config)),
            "packages.capabilities": _safely(
                "packages.capabilities", lambda: _capabilities(config)
            ),
            "paths.workspace": _safely(
                "paths.workspace", lambda: _directory("paths.workspace", config.workspace.root)
            ),
        }
    return checks, loaded


def _report(
    checks: dict[str, Check], loaded: tuple[ApplicationConfig, ConfigSource] | None
) -> Report:
    """The checks present, in ``CHECKS`` order, through the configuration output boundary."""
    from alphaavatar.host.configs import describe_summary, output_scrubber

    scrub = output_scrubber(loaded[0] if loaded is not None else None)
    try:  # What config check summarizes, through the same boundary; none if its plan fails.
        configuration = describe_summary(*loaded) if loaded is not None else None
    except Exception:
        configuration = None

    def safe(text: str | None) -> str | None:
        return scrub(text) if text is not None else None

    def evidence(item: Evidence) -> Evidence:
        detail = {k: scrub(v) if isinstance(v, str) else v for k, v in item.detail.items()}
        return replace(item, detail=detail)

    return Report(
        tuple(
            replace(
                check,
                summary=scrub(check.summary),
                details=tuple(map(scrub, check.details)),
                action=safe(check.action),
                runners=tuple(
                    replace(
                        runner,
                        summary=scrub(runner.summary),
                        details=tuple(map(scrub, runner.details)),
                    )
                    for runner in check.runners
                ),
                scenarios=tuple(
                    replace(
                        result,
                        summary=scrub(result.summary),
                        details=tuple(map(scrub, result.details)),
                        blocked_stage=safe(result.blocked_stage),
                        cause=safe(result.cause),
                        transcript=safe(result.transcript),
                        answer=safe(result.answer),
                        evidence=tuple(map(evidence, result.evidence)),
                    )
                    for result in check.scenarios
                ),
                services=tuple(
                    replace(service, name=scrub(service.name), note=safe(service.note))
                    for service in check.services
                ),
            )
            for check in (checks[spec.id] for spec in CHECKS if spec.id in checks)
        ),
        configuration,
    )


def _command(name: str, source: ConfigSource) -> str:
    if source.default:
        return f"alphaavatar {name}"
    return f"alphaavatar {name} {source.bundle if source.bundle is not None else source.path}"


def _dev(source: ConfigSource) -> str:
    return _command("dev", source)


def _service(location: str) -> str:
    """A part as the list of services names it, in running text: its title, the first letter
    lowered unless the title capitalizes more than that (RAG, MCP, DeepResearch)."""
    from alphaavatar.host.tools.setup.choices import title

    found = title(location)
    return found[:1].lower() + found[1:] if found[1:] == found[1:].lower() else found


def _external(config: ApplicationConfig) -> list[tuple[str, ServiceKind]]:
    """The external services the configured session reaches, by kind; the RTC server is apart.

    Kinds tell the diagnostic session which stage shows a service answered: model, stt, tts,
    vector_server, tools, mcp, or custom for a plugin whose reach is unknown.
    """
    from packaging.utils import canonicalize_name

    from alphaavatar.agents.configs.vdb_config import VectorStoreConfig
    from alphaavatar.agents.runtime.plugin import AvatarModule, resolve_plugins
    from alphaavatar.agents.utils.vdb.backend import SERVER_BACKEND
    from alphaavatar.host.configs.diagnosis.capabilities import offered

    avatar = config.avatar
    services = []
    providers = (AvatarModule.PROVIDER_LLM, AvatarModule.PROVIDER_EMBEDDING)
    selection = resolve_plugins(avatar)
    plugins = selection.plugins.values()
    backends = sorted({plugin.name for plugin in plugins if plugin.module in providers})
    if backends:
        services.append((f"model providers ({', '.join(backends)})", ServiceKind.MODEL))

    # Each selected part of a capability type reaching a service of its own, by the kind whose
    # stage shows it answered; a part idle, as MCP with no server, reaches none.
    reaches = {
        AvatarModule.VOICE_STT: ServiceKind.STT,
        AvatarModule.VOICE_TTS: ServiceKind.TTS,
        AvatarModule.DEEPRESEARCH: ServiceKind.TOOLS,
        AvatarModule.RAG: ServiceKind.TOOLS,
        AvatarModule.MCP: ServiceKind.MCP,
    }
    remote = []
    for location, (module, name) in avatar.plugin_factories().items():
        if (kind := reaches.get(module)) is not None:
            services.append((f"{_service(location)} ({name})", kind))
        section = avatar.section(location)
        values = (getattr(section, field) for field in type(section).model_fields)
        if any(isinstance(v, VectorStoreConfig) and v.backend == SERVER_BACKEND for v in values):
            remote.append(_service(location))
    if remote:
        services.append((f"vector store server ({', '.join(remote)})", ServiceKind.VECTOR_SERVER))

    # A plugin or provider backend this release does not ship, by the package declaring it
    # (one not installed, by its catalog offering it): what it reaches is unknown. A part
    # idle reaches nothing: start creates it once it is not.
    catalog = offered() or {}
    idle = set(avatar.implementations()) - set(avatar.plugin_factories())
    for location, (module, name) in selection.selected.items():
        if location in idle:
            continue
        found = selection.plugins.get(location) or selection.problems.get(location)
        distribution = getattr(found, "distribution", None)
        if distribution is None and name in catalog.get(module.value, {}):
            continue
        if distribution is None or not canonicalize_name(distribution).startswith(_SHIPPED):
            part = "provider backend" if module in providers else module.value
            services.append((f"custom {part} {name!r}", ServiceKind.CUSTOM))
    return services


def _scenario_plan(loaded: tuple[ApplicationConfig, ConfigSource] | None) -> Plan | None:
    """The one plan the question, the budget and the run read; none when nothing loaded."""
    from .session import plan

    return plan(loaded[0]) if loaded is not None else None


@dataclass(frozen=True, slots=True)
class Diagnosis:
    """The static checks, then the diagnostic session if it has anything to start."""

    checks: dict[str, Check]
    loaded: tuple[ApplicationConfig, ConfigSource] | None
    overrides: tuple[str, ...]
    rounds: int = ROUNDS  # How many times the scenario runs, each time in a session of its own
    plan: Plan | None = None

    @property
    def _planned(self) -> bool:
        return self.loaded is not None and self.checks["config.runners"].status == CheckStatus.PASS

    @property
    def starts(self) -> bool:
        """Whether ``run`` starts the runtime; ``report`` suffices otherwise."""
        from .session import starts

        return self._planned and _safe_starts(
            lambda: starts(self.loaded[0], [name for name, _ in _external(self.loaded[0])])
        )

    @property
    def asks(self) -> bool:
        """Whether the diagnosis waits for a person's consent: it could run, and the
        configuration does not authorize it already."""
        from .session import unisolated

        if not self._planned or self.plan.task is None:
            return False

        config = self.loaded[0]
        return not config.host.doctor.external_services and not unisolated(config)

    @property
    def services(self) -> tuple[str, ...]:
        """What the diagnosis calls: the services the configuration names, and what its
        runners call as they start."""
        from .session import start_services

        config = self.loaded[0]
        found = [name for name, _ in _external(config)]
        return tuple(dict.fromkeys([*found, *_safely_listed(lambda: start_services(config))]))

    @property
    def scenarios(self) -> tuple[tuple[str, str], ...]:
        """The scenarios it runs, each ``rounds`` times: names, and what each shows."""
        return tuple((task.name, task.covers) for task in self.plan.tasks)

    def _unstarted(self) -> dict[str, Check]:
        from .session import unstarted

        config, source = self.loaded
        return unstarted(config, source, _external(config))

    def _finish(self, checks: dict[str, Check]) -> Report:
        if self._planned and "services.external" not in checks:
            checks["services.external"] = _safely(
                "services.external", lambda: self._unstarted()["services.external"]
            )
        if self.loaded is None:
            reason, see = "Configuration not loaded", "config.load"
            if checks["config.load"].status == CheckStatus.WARN:
                reason = "No configuration selected"
        else:
            reason, see = "Runner plan not valid", "config.runners"
        for spec in CHECKS:
            checks.setdefault(spec.id, Check(spec.id, CheckStatus.SKIP, f"{reason}; see {see}"))
        return _report(checks, self.loaded)

    def authorized(self) -> Diagnosis:
        """The same configuration snapshot, its external services authorized: what a person
        agreed to is what starts."""
        from .session import derive

        config, source = self.loaded
        changes = {"host.doctor.external_services": True}
        return replace(self, loaded=(derive(config, changes), source))

    def report(self, skipped: str | None = None) -> Report:
        """The report without running anything: the session's checks say why not, or
        ``skipped`` does, as a person decided."""
        checks = dict(self.checks)
        if self._planned:
            try:
                checks |= self._unstarted()
            except Exception as error:
                for check_id in (spec.id for spec in CHECKS if spec.in_session):
                    checks[check_id] = _incomplete(check_id, error)
            if skipped is not None:
                for check_id in ("session.start", "models.runners", "session.scenarios"):
                    checks[check_id] = Check(check_id, CheckStatus.SKIP, f"Not run: {skipped}")
                checks["session.cleanup"] = Check(
                    "session.cleanup", CheckStatus.SKIP, "Nothing started, so nothing to reclaim"
                )
        return self._finish(checks)

    async def run(self, *, stop: asyncio.Event | None = None) -> Report:
        """The static checks with the diagnosis's, from one configuration snapshot: what was
        authorized is what the diagnostic process starts, as start would start it."""
        from . import process

        config, source = self.loaded
        checks = dict(self.checks)
        try:
            checks |= await process.diagnose(
                config,
                source,
                _external(config),
                stop=stop or asyncio.Event(),
                rounds=self.rounds,
                planned=self.plan,
            )
        except Exception as error:
            # Whatever ran is closed already; the report still names what could not complete.
            for check_id in (spec.id for spec in CHECKS if spec.in_session):
                checks[check_id] = _incomplete(check_id, error)
        return self._finish(checks)


def prepare(
    target: str | None = None,
    overrides: Sequence[str] = (),
    *,
    read_env: Callable[[], Settings | None] | None = None,
    rounds: int = ROUNDS,
) -> Diagnosis:
    """The static checks, without an event loop: opening nothing, not even a local socket."""
    if not 1 <= rounds <= MAX_ROUNDS:
        raise ValueError(f"rounds must be between 1 and {MAX_ROUNDS}")

    checks, loaded = _static(target, overrides, read_env)
    return Diagnosis(checks, loaded, tuple(overrides), rounds, _scenario_plan(loaded))


async def diagnose(
    target: str | None = None,
    overrides: Sequence[str] = (),
    *,
    read_env: Callable[[], Settings | None] | None = None,
    stop: asyncio.Event | None = None,
    rounds: int = ROUNDS,
) -> Report:
    """Every check in ``CHECKS`` order; one that cannot complete is reported as FAIL.

    ``target`` and ``overrides`` mean what they mean for ``config check``. ``read_env``, if
    given, loads the environment file first, as ``start`` does; its failure is reported.
    Each scenario runs ``rounds`` times. Setting ``stop`` interrupts the diagnosis: what runs
    is closed and reported, and the rest is reported as not run. Cancelling this call also
    closes what runs first.
    """
    diagnosis = await asyncio.to_thread(
        prepare, target, overrides, read_env=read_env, rounds=rounds
    )
    return await diagnosis.run(stop=stop) if diagnosis.starts else diagnosis.report()
