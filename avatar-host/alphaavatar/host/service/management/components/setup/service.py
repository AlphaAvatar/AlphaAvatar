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

import asyncio
import dataclasses
import json
from functools import partial
from typing import TYPE_CHECKING, Any

from alphaavatar.host.tools.setup.enums import InstallStage, ProgressUnit

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from ..configuration import files
from ..configuration.commands import run_command
from . import saving

if TYPE_CHECKING:
    from collections.abc import Mapping

    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from ...security.schemas import Principal
    from ..configuration import ConfigurationService
    from ..operations import Operations, Progress
    from ..operations.schemas import Operation, OperationRequest
    from .schemas import FormSave, SavePlan

# How long an installation stopped has to undo what it made before it is killed.
INSTALL_GRACE = 120.0


def _setup(tool: str) -> tuple[str, ...]:
    """Setup's ``tools.setup.<tool>`` (``describe``, its reading of a bundle; ``additional``,
    what a bundle needs installed, installed), run by the Python the Host's children run with
    (``interpreter``): in an installation, the packages current holds, those installed since
    this Host began among them."""
    from alphaavatar.host.tools.setup.environment import interpreter

    return (interpreter(), "-m", f"alphaavatar.host.tools.setup.{tool}")


class SetupService:
    """Setup's reads of one application home, what each part can select and an existing bundle
    as a form shows it; the saving of a form, checked first, then written as an operation; and
    the installing of what a form's configuration needs, as an operation. Each checks its caller
    against the policy first."""

    def __init__(
        self,
        paths: ApplicationPaths,
        operations: Operations,
        configuration: ConfigurationService,
        *,
        environ: Mapping[str, str],
        artifacts: str | None = None,
    ) -> None:
        # The home, the operations a save and an installation run as, what masks the
        # credentials the home knows of, and the environment the Host began with, which a child
        # starts from.
        self._paths, self._operations = paths, operations
        self._configuration = configuration
        self._environ = environ

        # Where this build's own wheels are when it is no release (``host start --artifacts``).
        self._artifacts = artifacts

    async def _planned(self, name: str, given: FormSave, *, shown: bool = False) -> SavePlan:
        """A save of the bundle ``name``'s form, planned (``saving.plan_save``) and checked: the
        configuration loaded in a child process as a new start would load it, the files read as
        the save would write them (``tools.setup.describe``); one that does not load is refused
        (``config_refused``), its settings at fault located in those texts; a text written where
        the modules declare a credential, or cannot say, refused (``saving.check_declared``).
        ``shown``: each file's text, before and as written, is to be shown, so where the modules
        say a value is not shown is read there too (``hidden``, by line and column in each
        text), installed as they are there."""
        known = await asyncio.to_thread(files.known_secrets, self._paths, self._environ)
        plan = await asyncio.to_thread(
            saving.plan_save,
            self._paths,
            name,
            given.revisions,
            given.changes,
            given.profiles,
            known,
        )
        texts = {str(planned.path): planned.text for planned in plan.files}
        changed = [list(keys) for keys, _ in saving.changed_texts(given.changes)]
        request: dict[str, Any] = {
            "home": str(self._paths.root),
            "bundle": name,
            "save": texts,
            "paths": changed,
        }
        if shown:
            request["shown"] = {
                str(planned.path): {"section": planned.section, "base": planned.base_text}
                for planned in plan.files
            }
        finished = await run_command(
            _setup("describe"),
            environ=self._environ,
            scrub=await self._configuration.scrubber(),
            request=json.dumps(request).encode(),
        )
        answer = finished.output
        error = answer.get("error") if isinstance(answer, dict) else None
        if isinstance(error, dict) and error.get("configuration"):
            message = (
                f"Saved so, the bundle {name!r} would not load: its settings at fault are named"
            )
            raise ManagementError("config_refused", message, result=error)
        if finished.code != 0 or not isinstance(answer, dict) or error is not None:
            result = {"error": error, "log": list(finished.log)}
            raise ManagementError("internal", "Setup could not check the save", result=result)
        saving.check_declared(given.changes, answer["declared"])

        def places(found: Any) -> tuple[tuple[int, int], ...] | None:
            if not isinstance(found, list):
                return None  # Not read: no text of it is shown
            return tuple((int(line), int(column)) for line, column in found)

        hidden = answer.get("hidden", {})
        planned_files = tuple(
            dataclasses.replace(
                planned,
                hidden_base=places(hidden.get(str(planned.path), {}).get("base")),
                hidden_text=places(hidden.get(str(planned.path), {}).get("text")),
            )
            for planned in plan.files
        )
        return dataclasses.replace(
            plan,
            files=planned_files,
            unavailable=tuple(answer["unavailable"]),
            dependencies=tuple(answer["dependencies"]),
        )

    async def _written(self, plan: SavePlan, progress: Progress) -> dict[str, Any]:
        """The write, run to its end once begun, whatever cancels it (``to_its_end``)."""
        from ..operations import to_its_end

        progress.phase("writing")
        return await to_its_end(saving.write_save, self._paths, plan)

    async def _installed(
        self, name: str, plan: SavePlan, stage: InstallStage, progress: Progress
    ) -> dict[str, Any]:
        """What the configuration ``plan`` would save needs installed at ``stage``, installed in a
        child process (``tools.setup.additional``), its phases, the bytes it fetches and the
        packages it installs reported as they come. Canceled, the child is stopped, undoing what it made, unless current
        switched first: then its result stands, the cancellation too late."""

        def reported(line: dict[str, Any]) -> None:
            if isinstance(phase := line.get("phase"), str):
                progress.phase(phase)
            elif isinstance(count := line.get("count"), dict):
                unit = ProgressUnit(count.get("unit", ProgressUnit.BYTES))
                progress.count(count["completed"], count["total"], unit, count.get("item"))

        texts = {str(planned.path): planned.text for planned in plan.files}
        request = {"home": str(self._paths.root), "bundle": name, "save": texts, "stage": stage}
        finished = await run_command(
            _setup("additional"),
            environ=self._environ,
            scrub=await self._configuration.scrubber(),
            progress=progress,
            grace=INSTALL_GRACE,
            request=json.dumps(request | {"artifacts": self._artifacts}).encode(),
            reports=reported,
        )
        answer = finished.output if isinstance(finished.output, dict) else {}
        if isinstance(result := answer.get("result"), dict):
            return result
        error = answer.get("error") if isinstance(answer.get("error"), dict) else {}
        if finished.canceled or error.get("code") == "canceled":
            raise ManagementError("canceled", "The installation was stopped")
        message = error.get("message") or f"Setup ended with exit code {finished.code}"
        details = {"log": list(finished.log)}
        if error.get("configuration"):
            details["configuration"] = {
                k: v for k, v in error.items() if k not in ("code", "message")
            }
        raise ManagementError("install_failed", message, result=details)

    def _one_install(self) -> None:
        """Refuse an installation while another of this Host's runs: their plans would race."""
        if (running := self._operations.running("setup.install")) is not None:
            message = f"An installation is running (operation {running.id})"
            raise ManagementError(
                "operation_in_progress", message, result={"operation": running.id}
            )

    async def parts(self, principal: Principal) -> dict[str, Any]:
        """Each setting that selects an implementation, with what it can select here, read in a
        child process (``tools.setup.describe``): installed or not as current has it, an
        installation since this Host began included; and what this Host runs against current
        (``running_state``)."""
        from alphaavatar.host.tools.setup.environment import running_state

        permit(principal, Action.CONFIGS_READ)
        finished = await run_command(
            _setup("describe"),
            environ=self._environ,
            scrub=await self._configuration.scrubber(),
            request=json.dumps({"home": str(self._paths.root), "parts": True}).encode(),
        )
        answer = finished.output
        if finished.code != 0 or not isinstance(answer, dict) or "parts" not in answer:
            error = answer.get("error") if isinstance(answer, dict) else None
            result = {"error": error, "log": list(finished.log)}
            raise ManagementError("internal", "Setup could not read the parts", result=result)
        return {**answer, "environment": await asyncio.to_thread(running_state)}

    async def upgrade(self, principal: Principal) -> dict[str, Any]:
        """How the last upgrade of the installation this Host runs from ended, as its executor,
        installer or a recovery kept it (``tools.upgrade.handover``), its format aside: null
        where none is kept, or where this Host runs from no installed package; ``problem`` where
        what is kept is not an outcome."""
        permit(principal, Action.CONFIGS_READ)

        def read() -> dict[str, Any]:
            from alphaavatar.host.tools.setup.environment import Installation, SetupError
            from alphaavatar.host.tools.upgrade.handover import read_outcome

            try:
                prefix = Installation.running().prefix
            except SetupError:
                return {"upgrade": None, "problem": None}
            try:
                found = read_outcome(prefix)
            except SetupError as error:
                return {"upgrade": None, "problem": str(error)}
            if found is not None:
                found.pop("format")
            return {"upgrade": found, "problem": None}

        return await asyncio.to_thread(read)

    async def form(self, principal: Principal, name: str) -> dict[str, Any]:
        """The bundle ``name`` as a form shows it (``tools.setup.describe``), read in a child
        process as start reads it: in this home, after the .env file and the credentials stored
        there, the bundle selected as start selects it; with the revision of each file it read,
        and, as that read left them, where start reads each credential it needs from and whether
        that holds a value; and each profile of the home as a section's choice, at the revision
        read (null: one not readable). One that is not there, is not readable or is outside the
        home's bundles is refused as reading it is (``config_bytes``); its files or any profile
        of the home changing meanwhile refuse it, as either revision may have been read; so does
        a configuration that does not load, with its settings at fault located as ``config
        check`` locates them."""
        permit(principal, Action.CONFIGS_READ)
        # Refused as reading it is: no bundle by that name, its file outside the home's
        # bundles, not there, or not readable.
        await asyncio.to_thread(files.config_bytes, self._paths, "bundles", name)

        before = await asyncio.to_thread(files.snapshot, self._paths, name)
        if f"bundles/{name}" not in before:  # Gone, or no longer readable, since.
            message = f"The bundle {name!r} changed as it was read"
            raise ManagementError("config_changed", message, result=before)
        profiles = await asyncio.to_thread(files.profile_revisions, self._paths)
        request = {"home": str(self._paths.root), "bundle": name, "form": True}
        finished = await run_command(
            _setup("describe"),
            environ=self._environ,
            scrub=await self._configuration.scrubber(),
            request=json.dumps(request).encode(),
        )
        after = await asyncio.to_thread(files.snapshot, self._paths, name)
        if after != before:
            message = f"The bundle {name!r} or a profile it names changed as it was read"
            raise ManagementError("config_changed", message, result=after)
        if (now := await asyncio.to_thread(files.profile_revisions, self._paths)) != profiles:
            message = "A profile of this home changed as it was read as a choice"
            raise ManagementError("config_changed", message, result=after | now)

        answer = finished.output
        error = answer.get("error") if isinstance(answer, dict) else None
        if isinstance(error, dict) and error.get("configuration"):
            message = f"The bundle {name!r} does not load: its settings at fault are named"
            raise ManagementError("config_refused", message, result=error)
        if finished.code != 0 or not isinstance(answer, dict) or error is not None:
            result = {"error": error, "log": list(finished.log)}
            raise ManagementError("internal", "Setup could not read the bundle", result=result)

        for file in answer["files"]:
            file["revision"] = before[file["name"]]
        for profile in answer["profiles"]:
            profile["revision"] = profiles.get(profile["name"])
        return {"bundle": name, **answer}

    async def review(self, principal: Principal, name: str, given: FormSave) -> dict[str, Any]:
        """A save of the bundle ``name``'s form, checked as ``save`` checks it, and not made: what
        it would write, the lines it removes or replaces in each file as written (a section a
        profile replaces, its comments among them; each credential masked where the modules
        declare one, or cannot say there is none, and as the file's text is shown), whom it
        reaches, and what the configuration would then need."""
        permit(principal, Action.CONFIGS_WRITE)
        plan = await self._planned(name, given, shown=True)
        known = await asyncio.to_thread(files.known_secrets, self._paths, self._environ)
        shown = tuple(
            dataclasses.replace(planned, removed=saving.removed_lines(planned, known))
            for planned in plan.files
        )
        return dataclasses.replace(plan, files=shown).to_dict()

    async def plan(
        self,
        principal: Principal,
        name: str,
        given: FormSave,
        stage: InstallStage = InstallStage.WHOLE,
    ) -> dict[str, Any]:
        """What installing for the bundle ``name``'s form, saved, would do at ``stage`` (``parts``
        or ``whole``), before anything is: checked as ``review`` checks the save, then planned in
        a child process as ``install`` would plan it (``tools.setup.additional``'s plan),
        nothing installed. Refused where this Host's Setup installs nothing
        (``install_unavailable``), and where it cannot be planned (``install_unavailable``, why
        in its message)."""
        from alphaavatar.host.configs.diagnosis.capabilities import offered

        permit(principal, Action.SETUP_INSTALL)
        if await asyncio.to_thread(offered) is None:
            raise ManagementError(
                "install_unavailable",
                "This Host's Setup installs no packages: it runs from no installed package with "
                "its catalog",
            )

        plan = await self._planned(name, given)
        texts = {str(planned.path): planned.text for planned in plan.files}
        request = {"home": str(self._paths.root), "bundle": name, "save": texts, "plan": True}
        request["stage"] = stage
        finished = await run_command(
            _setup("additional"),
            environ=self._environ,
            scrub=await self._configuration.scrubber(),
            request=json.dumps(request | {"artifacts": self._artifacts}).encode(),
        )
        answer = finished.output if isinstance(finished.output, dict) else {}
        if isinstance(result := answer.get("result"), dict):
            return result
        error = answer.get("error") if isinstance(answer.get("error"), dict) else {}
        message = error.get("message") or f"Setup ended with exit code {finished.code}"
        raise ManagementError("install_unavailable", message, result={"log": list(finished.log)})

    async def install(
        self,
        principal: Principal,
        name: str,
        given: FormSave,
        stage: InstallStage = InstallStage.WHOLE,
        *,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Install what the bundle ``name``'s form, saved, would need at ``stage`` and this
        installation lacks (``parts``: its parts alone; ``whole``: with the packages for the
        local inference of the capabilities on): checked as ``review`` checks the save, nothing
        saved, then an operation (``setup.install``, its target the bundle and the stage) that
        installs it as setup installs a bundle and switches current to it, never writing the
        configuration. Refused where this Host's Setup installs nothing
        (``install_unavailable``: no installed package with its catalog), and while another
        installation of this Host's runs. The Host goes on running what it began with until it
        starts again (the result's ``restart_required``); cancelable until current switches."""
        from alphaavatar.host.configs.diagnosis.capabilities import offered

        permit(principal, Action.SETUP_INSTALL)
        if (known := self._operations.repeated(request)) is not None:
            return known
        if await asyncio.to_thread(offered) is None:
            raise ManagementError(
                "install_unavailable",
                "This Host's Setup installs no packages: it runs from no installed package with "
                "its catalog",
            )

        plan = await self._planned(name, given)
        work = partial(self._installed, name, plan, stage)
        return await self._operations.start(
            "setup.install",
            work,
            target={"bundle": name, "stage": stage},
            request=request,
            cancellable=True,
            check=self._one_install,
        )

    async def save(
        self,
        principal: Principal,
        name: str,
        given: FormSave,
        *,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Save the bundle ``name``'s form: checked as ``review`` checks it, refused where it
        reaches a bundle the caller did not show (``impact_changed``), then written as an
        operation (``setup.save``) that records, before it writes anything, each file with the
        revision it is written over and the one it writes; its result, the files written. The
        same request again answers its operation, without checking anew what it changed. Saving
        changes no running Avatar: its ``restart_required`` says what it reads has changed."""
        permit(principal, Action.CONFIGS_WRITE)
        if (known := self._operations.repeated(request)) is not None:
            return known

        plan = await self._planned(name, given)
        if unshown := sorted(set(plan.reaches) - set(given.reaches)):
            raise ManagementError(
                "impact_changed",
                f"The save also reaches {', '.join(unshown)}: review it again",
                result={"reaches": list(plan.reaches), "unread_bundles": list(plan.unread)},
            )
        work = partial(self._written, plan)
        return await self._operations.start(
            "setup.save", work, target=plan.target(), request=request, cancellable=False
        )
