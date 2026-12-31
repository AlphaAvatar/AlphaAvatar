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

import json
import os
import signal
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .enums import InstallStage, ProgressUnit

if TYPE_CHECKING:
    from collections.abc import Callable

    from .environment import Installation
    from .schemas import Artifact, Plan

type Report = Callable[[dict[str, Any]], None]


def _installed(environment: Path | None) -> set[str]:
    """The distributions ``environment``'s plan installed beyond its base, by name: none for a
    base, or for no environment."""
    from .environment import PLAN_FILE

    if environment is None or environment.parent.name != "envs":
        return set()
    try:
        document = json.loads((environment / PLAN_FILE).read_text("utf-8"))
        return {artifact["name"] for artifact in document["artifacts"]}
    except (OSError, ValueError, KeyError, TypeError):
        return set()


def _stage(request: dict[str, Any]) -> InstallStage:
    """The stage ``request`` asks installed, the whole where it names none."""
    return InstallStage(request.get("stage", InstallStage.WHOLE))


def _unpublished(build: str) -> str:
    return (
        f"AlphaAvatar {build} is not a release, so its own wheels are published nowhere: start "
        "the Host with `alphaavatar host start --artifacts DIR` naming where they are"
    )


def _planned(request: dict[str, Any]) -> tuple[Any, ...]:
    """What the bundle ``request`` names needs, its files read as a save would write them
    (``save``, by file), planned as setup plans a bundle: the installation, its sources, the
    requirements the parts need, the first plan (with what the current environment holds) and
    the most its capabilities' local inference may add (``plan_upper``)."""
    from alphaavatar.host.configs import load_selections, select_bundle
    from alphaavatar.host.configs.credentials.sources import load_environment
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from . import choices
    from .environment import Installation, Sources
    from .plan import plan_install, plan_upper

    installation = Installation.running()
    manifest, catalog = installation.manifest, installation.catalog
    paths = ApplicationPaths.from_root(Path(request["home"]))
    settings = load_environment(paths=paths)
    source = select_bundle(paths, request["bundle"], settings)
    texts = {Path(file): text.encode("utf-8") for file, text in request["save"].items()}
    host, avatar = load_selections(source, (), settings, texts=texts)
    found, unserved = choices.bundle_requirements(host, avatar, catalog.get("plugins", {}))
    if unserved:
        raise choices.Unserved(unserved)

    # As setup's: what the current environment holds stays planned, so this takes from no other
    # bundle; the same plan reuses it.
    needed = tuple(sorted(found))
    plan = plan_install(
        catalog, {*needed, *installation.installed_requirements()}, base=manifest["id"]
    )
    sources = Sources(request.get("artifacts"), manifest.get("release"))
    return paths, installation, sources, needed, plan, plan_upper(catalog, plan)


def _whole(installation: Installation, request: dict[str, Any], plan: Plan) -> Plan:
    """The whole plan of the bundle ``request`` names, its parts' ``plan`` as the current
    environment holds them: what the runners of the capabilities on there require added, as
    the parts installed read the configuration."""
    from .environment import SetupError, describe_bundle, plan_whole

    asked = {"home": request["home"], "bundle": request["bundle"], "save": request["save"]}
    answer = describe_bundle(installation.current(), asked | {"requires": True}, os.environ)
    if "requires" not in answer:  # A selection the parts installed do not serve.
        lacking = ", ".join(part["location"] for part in answer["unavailable"])
        raise SetupError(f"The packages installed do not serve {lacking}")
    return plan_whole(installation.catalog, plan, answer["requires"])


def _counted(
    installation: Installation, request: dict[str, Any], plan: Plan, upper: Plan
) -> tuple[Plan, bool]:
    """The whole as a stage counts it, the room it needs among it: exactly the capabilities
    chosen where the whole is asked and the current environment holds the parts' ``plan``,
    else the most they may add (``upper``); and whether it is exact."""
    from .environment import holds

    if _stage(request) is InstallStage.WHOLE and holds(installation, plan):
        return _whole(installation, request, plan), True
    return upper, False


def plan_additional(request: dict[str, Any]) -> dict[str, Any]:
    """What installing for the bundle ``request`` names would do, before anything is, at its
    stage (``stage``: ``parts``, its parts alone; ``whole``, with the packages for the local
    inference of the capabilities on): whether the current environment holds what the stage
    installs already (``holds``); the parts' packages and download, then what the local
    inference adds, exactly where the current environment holds the parts (``whole``: the
    capabilities as chosen, ``local_inference_exact``), else the most it may add; the room the
    installation needs and the room its prefix has (none needed where its environment is
    there); and what would refuse it: what this machine lacks, or a build whose own packages
    are published nowhere (``unpublished``)."""
    from .environment import holds, machine_problems

    _, installation, sources, _, plan, most = _planned(request)
    upper, exact = _counted(installation, request, plan, most)
    staged = plan if _stage(request) is InstallStage.PARTS else upper
    free = os.statvfs(installation.prefix)
    held = holds(installation, staged) if exact or staged is plan else False
    return {
        "holds": held,
        "packages": len(plan.artifacts),
        "download_bytes": plan.download_bytes,
        "local_inference_packages": len(upper.artifacts) - len(plan.artifacts),
        "local_inference_up_to_bytes": upper.download_bytes - plan.download_bytes,
        "local_inference_exact": exact,
        "room_bytes": free.f_bavail * free.f_frsize,
        "needs_bytes": 0 if installation.reusable(staged) else 4 * staged.download_bytes,
        "machine": machine_problems(staged.glibc, staged.cpu),
        "unpublished": not sources.own and not held,
    }


def install_additional(request: dict[str, Any], report: Report) -> dict[str, Any]:
    """What the bundle ``request`` names needs installed and this installation lacks, its files
    read as a save would write them (``save``, by file): planned and installed as setup installs
    a bundle, the parts first, then, unless only they are asked (``stage``: ``parts``), what the
    runners of the capabilities on require for local inference; checked in the new environment
    as the save would load the bundle (the parts alone: each selection served, what the
    capabilities need for local inference left to the next stage); then current switched to
    it. Nothing is enabled, stored or written in the configuration; model weights are no
    package, fetched by each runner as it starts. The Host keeps running what it began with
    (``Installation.runs``) until it starts again: ``restart_required``. ``report`` hears the
    phase and the bytes of each plan fetched."""
    from .environment import (
        SetupError,
        check_machine,
        check_native,
        check_room,
        describe_bundle,
        holds,
        install,
        plan_whole,
    )
    from .plan import plan_install

    report({"phase": "planning"})
    paths, installation, sources, needed, plan, upper = _planned(request)
    manifest = installation.manifest
    catalog = installation.catalog
    parts = _stage(request) is InstallStage.PARTS
    check_machine(plan)
    check_room(installation, plan if parts else _counted(installation, request, plan, upper)[0])
    if not sources.own and not holds(installation, plan):
        raise SetupError(_unpublished(manifest["id"]))

    env = dict(os.environ)
    asked = {"home": str(paths.root), "bundle": request["bundle"], "save": request["save"]}
    planned: list[Plan] = [plan]

    def capabilities(parts: Path, installed: Plan) -> Plan:
        """The whole plan, as the parts installed read the configuration: theirs and what the
        runners of the capabilities on require."""
        report({"phase": "planning"})
        answer = describe_bundle(parts, asked | {"requires": True}, env)
        if "requires" not in answer:  # A selection the parts installed do not serve.
            lacking = ", ".join(part["location"] for part in answer["unavailable"])
            raise SetupError(f"The packages installed do not serve {lacking}")
        whole = plan_whole(catalog, installed, answer["requires"])
        if not sources.own and not installation.reusable(whole):
            raise SetupError(_unpublished(manifest["id"]))
        planned.append(whole)
        return whole

    def check(environment: Path) -> None:
        report({"phase": "checking"})
        check_native(environment, env)
        answer = describe_bundle(environment, asked, env)
        lacking = [part["location"] for part in answer["unavailable"]] + [
            f"{need['location']} ({', '.join(need['missing'])})"
            for need in ([] if parts else answer["dependencies"])
            if need["missing"]
        ]
        if lacking:
            raise SetupError(
                f"The new environment still lacks what is needed: {'; '.join(lacking)}"
            )

    def fetching(artifact: Artifact | None, done: int, total: int) -> None:
        if artifact is not None and done == 0:
            report({"phase": "downloading"})
        item = artifact.file if artifact is not None else None
        report(
            {"count": {"completed": done, "total": total, "item": item, "unit": ProgressUnit.BYTES}}
        )
        if artifact is None:
            report({"phase": "installing"})

    def installing(done: int, total: int, item: str | None) -> None:
        report(
            {
                "count": {
                    "completed": done,
                    "total": total,
                    "item": item,
                    "unit": ProgressUnit.PACKAGES,
                }
            }
        )

    def replan(installed: tuple[str, ...]) -> Plan:
        return plan_install(catalog, {*needed, *installed}, base=manifest["id"])

    previous = installation.current()
    try:
        environment = install(
            installation,
            plan,
            sources,
            check=check,
            enable=lambda: None,
            describe=None if parts else capabilities,
            replan=replan,
            fetching=fetching,
            installing=installing,
        )
    except KeyboardInterrupt:
        # A stop that came as current switched acts once it has: what it switched to stays.
        environment = installation.environment(planned[-1])
        if installation.current() != environment or environment == previous:
            raise

    added = _installed(environment) - _installed(previous)
    artifacts = [artifact for artifact in planned[-1].artifacts if artifact.name in added]
    return {
        "environment": str(environment.relative_to(installation.prefix)),
        "packages": sorted(artifact.name for artifact in artifacts),
        "download_bytes": sum(artifact.size for artifact in artifacts),
        "restart_required": environment.resolve() != installation.runs(),
    }


def _interrupt(signum: int, frame: Any) -> None:
    raise KeyboardInterrupt


def main() -> int:
    """A request on stdin (``install_additional``'s, and where this build's own wheels are,
    ``artifacts``; with ``plan``, ``plan_additional``'s, nothing installed); one JSON line on
    stdout for each report, then the answer: ``result``, or ``error`` with its code. SIGINT, SIGTERM and SIGHUP stop it as Ctrl+C stops setup: whatever
    it made goes, current as it was, unless it had switched."""
    from alphaavatar.host.configs import format_failure

    from .environment import ConfigurationRefused, SetupError
    from .plan import PlanError

    for signum in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, _interrupt)
    # The answers alone on stdout: whatever a command this runs prints goes to stderr.
    answers = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

    def report(line: dict[str, Any]) -> None:
        answers.write(json.dumps(line) + "\n")
        answers.flush()

    try:
        request = json.load(sys.stdin)
        result = (
            plan_additional(request) if request.get("plan") else install_additional(request, report)
        )
    except KeyboardInterrupt:
        message = "The installation was stopped: current is as it was"
        report({"error": {"code": "canceled", "message": message}})
        return 130
    except ConfigurationRefused as error:
        configuration = error.described
        report({"error": {"code": "config_refused", "message": str(error), **configuration}})
        return 1
    except (SetupError, PlanError) as error:
        report({"error": {"code": "install_failed", "message": str(error)}})
        return 1
    except Exception as error:
        report({"error": {"code": "install_failed", "message": format_failure(error)}})
        return 2
    report({"result": result})
    return 0


if __name__ == "__main__":
    sys.exit(main())
