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
"""The application home's configuration and stored credentials as the management service
offers them: listed, read, written and checked, every file read or written off the event loop
(``files``); ``config check`` and Doctor as operations, each in a child process of its own
(``commands``). Each entry point checks its caller against the policy first.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import asdict
from functools import partial
from typing import TYPE_CHECKING, Any

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from . import commands, files

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from ...security.schemas import Principal
    from ..operations import Operations, Progress
    from ..operations.schemas import Operation, OperationRequest


class ConfigurationService:
    """The configuration and credentials of one application home, and its checks."""

    def __init__(
        self,
        paths: ApplicationPaths,
        operations: Operations,
        *,
        environ: Mapping[str, str],
        changes: Sequence[str],
    ) -> None:
        # The home, the operations checks run as, and the environment the Host began with (what
        # a child process starts from, and which credentials it already names).
        self._paths, self._operations = paths, operations
        self._environ = environ

        # The operation kinds that change the stored credentials, one at a time (its own write
        # among them).
        self._changes = tuple(changes)

    async def scrubber(self) -> Callable[[str], str]:
        """What masks the credentials this Host knows of now, read off the event loop."""
        return await asyncio.to_thread(partial(files.scrubber, self._paths, self._environ))

    """Checks"""

    async def _snapshotted(
        self, target: str | None, overrides: Sequence[str], run: Callable[[], Any]
    ) -> dict[str, Any]:
        """What ``run`` (a command that loads the configuration in a process of its own)
        returns, with the revision of each file it read: as they were before it ran, and
        after; unknown (``files`` null, ``files_changed``) when they changed meanwhile, as the
        command may have read either."""
        before = await asyncio.to_thread(files.snapshot, self._paths, target, overrides)

        async def read() -> dict[str, Any]:
            after = await asyncio.to_thread(files.snapshot, self._paths, target, overrides)
            return {"files": before if after == before else None, "files_changed": after != before}

        try:
            result = await run()
        except ManagementError as error:
            if isinstance(error.result, dict) and "report" in error.result:
                error.result = error.result | await read()  # A canceled Doctor's report
            raise
        return result | await read()

    def _kept(
        self, target: str | None, overrides: Sequence[str], keep: Mapping[str, Any] | None
    ) -> tuple[str | None, dict[str, str], list[str]]:
        """The environment installed now, the files read now, and the parts' checks of ``keep``
        still standing: each whose part reads the same files (the configuration's own, and its
        section's profile) over the same environment as when it passed; none where anything
        installed changed, or where nothing installed tells (a source checkout)."""
        from alphaavatar.host.tools.setup.environment import running_state

        state = running_state()
        environment = state["current"] if state is not None else None
        now, sections = files.sources(self._paths, target, overrides)
        if keep is None or environment is None or keep.get("environment") != environment:
            return environment, now, []
        own = next((name for name in now if not name.startswith("profiles/")), None)
        before = keep.get("files") or {}
        kept = []
        for check in keep.get("checks") or []:
            if not check.startswith("part:") or own is None:
                continue
            section = check.removeprefix("part:").split(".")[0]
            reads = {own, sections.get(section, own)}
            if all(name in now and before.get(name) == now[name] for name in reads):
                kept.append(check)
        return environment, now, kept

    async def _checked(
        self,
        target: str | None,
        overrides: Sequence[str],
        options: Mapping[str, Any],
        progress: Progress,
    ) -> dict[str, Any]:
        scrub = await self.scrubber()
        keep = options["keep"]
        environment, read, kept = await asyncio.to_thread(self._kept, target, overrides, keep)
        check = partial(
            commands.check_configuration,
            target,
            overrides,
            credentials=options["credentials"],
            reach=options["reach"],
            keep=kept,
            environ=self._environ,
            scrub=scrub,
            progress=progress,
        )
        checked = await self._snapshotted(target, overrides, check)
        if kept and checked.get("files") != read:
            # Saved between what kept them and the check: what passed is not known to be what
            # is saved, as for a file saved while the check read it.
            checked = checked | {"files": None, "files_changed": True}
        return checked | {"environment": environment}

    async def _diagnosed(
        self, target: str | None, overrides: Sequence[str], progress: Progress, **options: Any
    ) -> dict[str, Any]:
        scrub = await self.scrubber()
        diagnose = partial(
            commands.diagnose,
            target,
            overrides,
            environ=self._environ,
            scrub=scrub,
            progress=progress,
            **options,
        )
        return await self._snapshotted(target, overrides, diagnose)

    """Configurations"""

    async def listed(self, principal: Principal) -> dict[str, Any]:
        """The bundles and profiles of the home, and its default bundle."""
        permit(principal, Action.CONFIGS_READ)
        return await asyncio.to_thread(files.list_configs, self._paths)

    async def _hidden(self, kind: str, name: str, text: str) -> list[tuple[int, int]] | None:
        """Where in the file ``kind``/``name`` (as ``text``) a value is not shown, by line and
        column, as the modules installed declare it of each configuration reading it, read in a
        child process (``tools.setup.describe``); None where that cannot be told, the child's
        answer missing or failed included: then no text of it is shown."""
        request = {
            "home": str(self._paths.root),
            "read": {"kind": kind, "name": name, "text": text},
        }
        try:
            finished = await commands.run_command(
                commands.setup_command("describe"),
                environ=self._environ,
                scrub=await self.scrubber(),
                request=json.dumps(request).encode(),
            )
        except Exception:
            return None
        answer = finished.output
        found = answer.get("hidden") if isinstance(answer, dict) else None
        if finished.code != 0 or not isinstance(found, list):
            return None
        return [(int(line), int(column)) for line, column in found]

    async def read(self, principal: Principal, kind: str, name: str) -> dict[str, Any]:
        """A configuration file as it is written, the credentials it holds masked: where the
        modules installed declare one, or cannot say there is none (``_hidden``), as well as
        under a credential's key and where a value this Host knows of is written."""
        permit(principal, Action.CONFIGS_READ)
        known = await asyncio.to_thread(files.known_secrets, self._paths, self._environ)
        data, text = await asyncio.to_thread(files.config_text, self._paths, kind, name)
        hidden = await self._hidden(kind, name, text)
        return await asyncio.to_thread(files.read_config, kind, name, data, text, known, hidden)

    async def _wrote(
        self, kind: str, name: str, text: str, base: str | None, progress: Progress
    ) -> dict[str, Any]:
        """The write, run to its end once begun, whatever cancels it (``to_its_end``)."""
        from ..operations import to_its_end

        progress.phase("writing")
        return await to_its_end(files.write_config, self._paths, kind, name, text, base)

    async def write(
        self,
        principal: Principal,
        kind: str,
        name: str,
        text: str,
        base: str | None,
        *,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Save a configuration file over the revision ``base`` (None: a new file), as an
        operation (``config.write``): checked first, then recorded with the revision it is
        written over and the one it writes, before it writes; its result, the file saved. The
        same request again answers its operation, without checking anew what it changed."""
        permit(principal, Action.CONFIGS_WRITE)
        if (known := self._operations.repeated(request)) is not None:
            return known

        check = files.check_write
        target = await asyncio.to_thread(check, self._paths, kind, name, text, base)
        work = partial(self._wrote, kind, name, text, base)
        return await self._operations.start(
            "config.write", work, target=target, request=request, cancellable=False
        )

    async def create_bundle(
        self, principal: Principal, name: str, avatar_id: str, *, create_only: bool = False
    ) -> dict[str, Any]:
        """A new bundle and its profiles, as ``config init`` creates them (the default where none
        is set); ``create_only``, never the default: enabling it is asked apart."""
        permit(principal, Action.CONFIGS_WRITE)
        create = partial(files.create_bundle, create_only=create_only)
        return await asyncio.to_thread(create, self._paths, name, avatar_id)

    async def set_default(
        self, principal: Principal, name: str, reviewed: Mapping[str, str] | None = None
    ) -> dict[str, str]:
        """Make ``name`` the default; given ``reviewed``, only over the files as a check read
        them (``files.set_default``)."""
        permit(principal, Action.CONFIGS_WRITE)
        return await asyncio.to_thread(files.set_default, self._paths, name, reviewed)

    async def check(
        self,
        principal: Principal,
        target: str | None,
        overrides: Sequence[str],
        *,
        credentials: bool = False,
        reach: bool = False,
        keep: Mapping[str, Any] | None = None,
        request: OperationRequest | None = None,
    ) -> Operation:
        """``config check`` of a configuration, as an operation: its answer is the result, with
        the environment installed as it ran (``environment``); the credentials it needs checked
        too where asked (``credentials``), the services its parts reach too (``reach``), and
        the parts' checks an earlier check passed kept where what they read is unchanged since
        (``keep``: its files, environment and checks). The same request again answers its
        operation."""
        permit(principal, Action.CONFIGS_CHECK)
        options = {"credentials": credentials, "reach": reach, "keep": keep}
        work = partial(self._checked, target, list(overrides), options)
        asked = {
            "target": target,
            "override_keys": [o.partition("=")[0] for o in overrides],
            "credentials": credentials,
            "reach": reach,
        }
        return await self._operations.start("config.check", work, target=asked, request=request)

    """Credentials"""

    async def credentials(self, principal: Principal) -> dict[str, Any]:
        """The credentials the home knows of: names and where each comes from, no values."""
        permit(principal, Action.CREDENTIALS_READ)
        found = files.credentials
        return await asyncio.to_thread(found, self._paths, self._environ)

    async def _credentials_written(
        self, values: Mapping[str, str], remove: Sequence[str], progress: Progress
    ) -> dict[str, Any]:
        """The write, run to its end once begun (``to_its_end``); the credentials as they are
        then, names and sources alone."""
        from ..operations import to_its_end

        progress.phase("writing")
        await to_its_end(files.update_credentials, self._paths, values, remove)
        return await asyncio.to_thread(files.credentials, self._paths, self._environ)

    def _one_write(self) -> None:
        """Refuse a credentials write while another credential change runs (a write, a sign-in
        or its cleanup): each is made over the stored ones."""
        for kind in self._changes:
            if (running := self._operations.running(kind)) is not None:
                message = f"Credentials are being changed (operation {running.id})"
                raise ManagementError(
                    "operation_in_progress", message, result={"operation": running.id}
                )

    async def write_credentials(
        self,
        principal: Principal,
        values: Mapping[str, str],
        remove: Sequence[str],
        *,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Store ``values`` and remove ``remove`` in one commit, as an operation
        (``credentials.write``) recorded before anything is written: its target the names, its
        result the credentials as they are then, never a value. A value that cannot be stored
        is refused before (``invalid_credentials``). The same request again answers its
        operation, so a write whose answer was lost is read back, never written twice."""
        permit(principal, Action.CREDENTIALS_WRITE)
        if (known := self._operations.repeated(request)) is not None:
            return known
        files.check_credentials(values, remove)
        return await self._operations.start(
            "credentials.write",
            partial(self._credentials_written, dict(values), list(remove)),
            target={"set": sorted(values), "remove": sorted(remove)},
            request=request,
            cancellable=False,
            check=self._one_write,
        )

    """Doctor"""

    async def doctor_checks(self, principal: Principal) -> list[dict[str, Any]]:
        """The checks Doctor runs."""
        permit(principal, Action.DOCTOR_READ)

        def listed() -> list[dict[str, Any]]:
            from alphaavatar.host.tools.doctor import CHECKS

            return [asdict(spec) for spec in CHECKS]

        return await asyncio.to_thread(listed)

    async def diagnose(
        self,
        principal: Principal,
        target: str | None,
        overrides: Sequence[str],
        *,
        metrics: bool,
        rounds: int,
        authorize: bool,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Doctor on a configuration, as an operation whose result is its report; one at a
        time, as each starts a runtime of its own. The same request again answers its
        operation."""
        permit(principal, Action.DOCTOR_RUN)
        work = partial(
            self._diagnosed,
            target,
            list(overrides),
            metrics=metrics,
            rounds=rounds,
            authorize=authorize,
        )
        asked = {
            "target": target,
            "override_keys": [o.partition("=")[0] for o in overrides],
            "metrics": metrics,
            "rounds": rounds,
            "authorize": authorize,
        }

        def check() -> None:
            if (running := self._operations.running("doctor")) is not None:
                raise ManagementError(
                    "operation_in_progress", "Doctor is running", result={"operation": running.id}
                )

        return await self._operations.start(
            "doctor", work, target=asked, request=request, check=check
        )
