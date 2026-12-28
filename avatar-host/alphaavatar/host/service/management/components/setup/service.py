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
import sys
from functools import partial
from typing import TYPE_CHECKING, Any

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from ..configuration import files
from ..configuration.commands import run_command
from . import saving

if TYPE_CHECKING:
    from collections.abc import Mapping

    from alphaavatar.host.workspace import ApplicationPaths

    from ...security.schemas import Principal
    from ..configuration import ConfigurationService
    from ..operations import Operations, Progress
    from ..operations.schemas import Operation, OperationRequest
    from .schemas import FormSave, SavePlan

# Setup's own reading of a bundle, run by this interpreter: the packages this Host runs.
DESCRIBE = (sys.executable, "-m", "alphaavatar.host.tools.setup.describe")


class SetupService:
    """Setup's reads of one application home, what each part can select and an existing bundle
    as a form shows it; and the saving of a form, checked first, then written as an operation.
    Each checks its caller against the policy first."""

    def __init__(
        self,
        paths: ApplicationPaths,
        operations: Operations,
        configuration: ConfigurationService,
        *,
        environ: Mapping[str, str],
    ) -> None:
        # The home, the operations a save runs as, what masks the credentials the home knows of,
        # and the environment the Host began with, which a child starts from.
        self._paths, self._operations = paths, operations
        self._configuration = configuration
        self._environ = environ

    async def _planned(self, name: str, given: FormSave) -> SavePlan:
        """A save of the bundle ``name``'s form, planned (``saving.plan_save``) and checked: the
        configuration loaded in a child process as a new start would load it, the files read as
        the save would write them (``tools.setup.describe``); one that does not load is refused
        (``config_refused``), its settings at fault located in those texts; a text written where
        the modules declare a credential, or cannot say, refused (``saving.check_declared``)."""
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
        request = {"home": str(self._paths.root), "bundle": name, "save": texts, "paths": changed}
        finished = await run_command(
            DESCRIBE,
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
        return dataclasses.replace(
            plan,
            unavailable=tuple(answer["unavailable"]),
            dependencies=tuple(answer["dependencies"]),
        )

    async def _written(self, plan: SavePlan, progress: Progress) -> dict[str, Any]:
        """The write, run to its end once begun, whatever cancels it (``to_its_end``)."""
        from ..operations import to_its_end

        progress.phase("writing")
        return await to_its_end(saving.write_save, self._paths, plan)

    async def parts(self, principal: Principal) -> dict[str, Any]:
        """Each setting that selects an implementation, with what it can select here."""
        permit(principal, Action.CONFIGS_READ)

        def offered() -> dict[str, Any]:
            from alphaavatar.host.configs.diagnosis.capabilities import offered
            from alphaavatar.host.tools.setup.choices import parts

            catalog = offered()
            return {"installs": catalog is not None, "parts": parts(catalog)}

        return await asyncio.to_thread(offered)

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
            DESCRIBE,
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
        it would write, whom it reaches, and what the configuration would then need."""
        permit(principal, Action.CONFIGS_WRITE)
        return (await self._planned(name, given)).to_dict()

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
