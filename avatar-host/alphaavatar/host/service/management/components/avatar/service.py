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
"""The Avatar a Host runs: at most one at a time, started and stopped on request, in the Host's
own process and event loop as ``alphaavatar start`` has always run it.

A start loads the configuration as start does, off the event loop, into the environment the
Host began with (so credentials stored since are read, and none an earlier run filled stays),
then runs an ``AvatarHost``, which keeps owning sessions, executions and shared inference. A
run that fails, at loading or later, ends with its stage and reason and leaves the Host and its
management service as they were; stopping a run releases what that run owns, nothing else.
"""

from __future__ import annotations

import asyncio
import contextlib
import secrets
import time
from functools import partial
from typing import TYPE_CHECKING, Any, Protocol

from alphaavatar.core.cleanup import wait_for_cleanup

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from ..configuration.files import ENVIRONMENT, current_files
from .enums import AvatarState
from .loading import AvatarLoadError, load_avatar
from .schemas import AvatarRun

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from alphaavatar.host.configs import ApplicationConfig
    from alphaavatar.host.configs.schemas import ConfigSource
    from alphaavatar.host.log.log_config import LogConfig
    from alphaavatar.host.log.runtime import HostLog
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from ...security.schemas import Principal
    from ..operations import Operations, Progress
    from ..operations.schemas import Operation, OperationRequest
    from .schemas import LoadedAvatar


class Runtime(Protocol):
    """What a run drives: ``AvatarHost``, or a test's stand-in."""

    @property
    def ready(self) -> bool: ...

    @property
    def stop_event(self) -> asyncio.Event: ...

    def status(self) -> dict[str, Any]: ...

    async def run(self) -> None: ...


def _failure(
    stage: str, error: BaseException, source: ConfigSource | None, *, loading: bool, details: bool
) -> dict[str, Any]:
    """A failed run's reason as the API shows it: its stage, the diagnostic start prints, and
    for a configuration that did not load, the settings at fault and the next step."""
    from alphaavatar.core.log.diagnostics import format_error

    try:
        from alphaavatar.host.configs import describe_error, format_failure
    except Exception:  # The loader itself did not import: its plain diagnostic.
        return {"stage": stage, "code": "configuration", "message": format_error(error)}

    failure = {
        "stage": stage,
        "code": "configuration" if loading else "runtime",
        "message": format_failure(error, details=details).strip(),
    }
    if loading:
        failure["problems"] = describe_error(error, source)
    return failure


class AvatarService:
    """The Avatar this Host runs, one run at a time; a run's failure ends the run, never the
    Host."""

    def __init__(
        self,
        paths: ApplicationPaths,
        operations: Operations,
        *,
        environ: Mapping[str, str],
        logs: HostLog | None = None,
        idle_log: LogConfig | None = None,
        devmode: bool = False,
        load: Callable[[str | None, Sequence[str]], LoadedAvatar] | None = None,
        launch: Callable[[ApplicationConfig], Runtime] | None = None,
    ) -> None:
        # The home it serves, the operations it runs as, and its logging between runs.
        self._paths, self._operations = paths, operations
        self._logs, self._idle_log, self._devmode = logs, idle_log, devmode

        # How a start loads its configuration and builds its runtime: start's own, or a test's.
        self._load = load or partial(load_avatar, logs=logs, environ=dict(environ))
        self._launch = launch or self._avatar_host

        # The current or last run, its runtime and task while it runs, and its start or stop.
        self._run: AvatarRun | None = None
        self._runtime: Runtime | None = None
        self._task: asyncio.Task[None] | None = None
        self._lifecycle: Operation | None = None

        # Set whenever a run ends.
        self._ended = asyncio.Event()

    @property
    def run(self) -> AvatarRun | None:
        """The current run, or the last one."""
        return self._run

    @property
    def ended(self) -> asyncio.Event:
        return self._ended

    @staticmethod
    def _observe(task: asyncio.Future[Any]) -> None:
        if not task.cancelled():
            task.exception()

    def _avatar_host(self, config: ApplicationConfig) -> Runtime:
        """Start's runtime, once the credentials its parts read hold values, in the environment
        loading filled (``MissingCredentials`` names each that does not)."""
        from alphaavatar.host.configs.credentials.needs import check_credentials
        from alphaavatar.host.service.application.application import AvatarHost

        with ENVIRONMENT:
            check_credentials(config)
        return AvatarHost(config, devmode=self._devmode)

    def _end(
        self, run: AvatarRun, state: AvatarState, failure: dict[str, Any] | None = None
    ) -> None:
        run.state, run.phase, run.failure, run.ended_at = state, state.value, failure, time.time()
        self._ended.set()

    def _phase(self, run: AvatarRun, progress: Progress, name: str) -> None:
        if run.phase != name:
            run.phase = name
            progress.phase(name)

    async def _serve(self, run: AvatarRun, runtime: Runtime) -> None:
        """Run the runtime to its end, and record how it ended; it raises nothing."""
        try:
            await runtime.run()
        except Exception as error:
            failure = _failure("run Host", error, None, loading=False, details=self._devmode)
            self._end(run, AvatarState.FAILED, failure)
        else:
            if run.stop_requested:
                self._end(run, AvatarState.STOPPED)
            else:
                message = "The Avatar stopped although no stop was asked for"
                failure = {"stage": "run Host", "code": "runtime", "message": message}
                self._end(run, AvatarState.FAILED, failure)
        finally:
            self._runtime = None
            if self._logs is not None:
                with contextlib.suppress(Exception):  # Logging stays as it was, not the Host.
                    self._logs.activate(self._idle_log)

    async def _starting(self, run: AvatarRun, progress: Progress) -> dict[str, Any]:
        # The configuration, off the loop; once begun, loading finishes even if canceled, as it
        # changes the process environment.
        self._phase(run, progress, "loading")
        loading = asyncio.ensure_future(asyncio.to_thread(self._load, run.target, run.overrides))
        try:
            loaded = await asyncio.shield(loading)
        except asyncio.CancelledError:
            with contextlib.suppress(BaseException):
                await loading
            raise
        except AvatarLoadError as error:
            failure = _failure(
                error.stage, error.error, error.source, loading=True, details=self._devmode
            )
            self._end(run, AvatarState.FAILED, failure)
            raise ManagementError("avatar_configuration", f"Cannot {error.stage}") from None

        # What it loaded, as it read it; a configuration of another home is not this Host's.
        config, source = loaded.config, loaded.source
        run.avatar_id, run.files = config.avatar.avatar.id, loaded.files
        run.source = {
            "bundle": source.bundle,
            "file": None if source.bundle else str(source.path),
            "default": source.default,
        }

        # What its caller reviewed, checked against the files as loaded (their bytes, read once):
        # one saved since, even after the start was accepted, is not what was reviewed.
        changed = sorted(
            name for name, given in run.reviewed.items() if run.files.get(name) != given
        )
        if changed:
            message = "Changed since it was reviewed: " + ", ".join(changed)
            stage = "check the reviewed configuration"
            failure = {"stage": stage, "code": "configuration_changed", "message": message}
            self._end(run, AvatarState.FAILED, failure)
            raise ManagementError("configuration_changed", message, result={"files": changed})
        if config.paths.root != self._paths.root:
            message = f"Its application home is {config.paths.root}, not this Host's"
            failure = {"stage": "select application configuration", "code": "configuration"}
            self._end(run, AvatarState.FAILED, failure | {"message": message})
            raise ManagementError("avatar_configuration", message)

        # Its runtime: built, then run until ready or ended. Building it checks the credentials
        # its parts read first, after what was reviewed: a missing one is the configuration's.
        from alphaavatar.host.configs.diagnosis.problems import MissingCredentials

        self._phase(run, progress, "starting")
        try:
            if self._logs is not None:
                self._logs.activate(config.host.log, workspace=str(config.workspace.root))
            runtime = self._launch(config)
        except MissingCredentials as error:
            stage = "check the credentials"
            failure = _failure(stage, error, source, loading=True, details=self._devmode)
            self._end(run, AvatarState.FAILED, failure)
            raise ManagementError("avatar_configuration", f"Cannot {stage}") from None
        except Exception as error:
            failure = _failure("construct Host", error, None, loading=False, details=self._devmode)
            self._end(run, AvatarState.FAILED, failure)
            raise ManagementError("avatar_failed", "Cannot construct Host") from None
        self._runtime = runtime
        self._task = task = asyncio.create_task(self._serve(run, runtime), name="avatar_run")
        task.add_done_callback(self._observe)

        try:
            while not runtime.ready and not task.done():
                status = runtime.status()
                ready = status.get("inference_ready", True)
                self._phase(run, progress, "starting session" if ready else "starting inference")
                await asyncio.wait((task,), timeout=0.2)
        except asyncio.CancelledError:
            run.stop_requested = True
            runtime.stop_event.set()
            await wait_for_cleanup(task)
            raise
        if task.done():
            if run.failure is None:  # Stopped before it was ready: the Host is closing.
                raise ManagementError("canceled", "Stopped before it was ready")
            raise ManagementError("avatar_failed", run.failure["message"])

        run.state, run.phase, run.ready_at = AvatarState.RUNNING, "running", time.time()
        return run.to_dict()

    async def _start(self, run: AvatarRun, progress: Progress) -> dict[str, Any]:
        try:
            return await self._starting(run, progress)
        except BaseException as error:
            # However the start ended before a runtime ran, the run ends with it: a retry is
            # never refused as if it still ran. A runtime that ran ends the run itself.
            if run.state == AvatarState.STARTING and self._runtime is None:
                if isinstance(error, asyncio.CancelledError | ManagementError):
                    self._end(run, AvatarState.STOPPED)
                else:
                    message = f"{type(error).__name__} while {run.phase}"
                    failure = {"stage": run.phase, "code": "runtime", "message": message}
                    self._end(run, AvatarState.FAILED, failure)
            raise

    async def _stop(self, run: AvatarRun, progress: Progress) -> dict[str, Any]:
        run.stop_requested, run.state = True, AvatarState.STOPPING
        self._phase(run, progress, "stopping")
        assert self._runtime is not None and self._task is not None
        self._runtime.stop_event.set()
        await wait_for_cleanup(self._task)
        return run.to_dict()

    def _check_idle(self) -> None:
        if self._lifecycle is not None and not self._lifecycle.terminal:
            message = f"An Avatar {self._lifecycle.kind.removeprefix('avatar.')} is under way"
            raise ManagementError(
                "operation_in_progress", message, result={"operation": self._lifecycle.id}
            )

    async def view(self) -> dict[str, Any]:
        """The Avatar as the API shows it: its state, its run, its runtime's status while it
        runs, and whether a configuration file it read has changed since (``restart_required``:
        saved is not running). For the Host's own views; callers ask ``describe``."""
        run = self._run
        view: dict[str, Any] = {
            "state": run.state.value if run is not None else AvatarState.STOPPED.value,
            "run": run.to_dict() if run is not None else None,
            "operation": self._lifecycle.id
            if self._lifecycle is not None and not self._lifecycle.terminal
            else None,
            "status": None,
            "restart_required": False,
            "changed_files": [],
        }
        if run is not None and run.state == AvatarState.RUNNING and self._runtime is not None:
            view["status"] = self._runtime.status()
        if run is not None and run.state.active and run.files:
            now = await asyncio.to_thread(current_files, self._paths, run.files)
            changed = sorted(name for name, value in now.items() if value != run.files[name])
            view["restart_required"], view["changed_files"] = bool(changed), changed
        return view

    async def describe(self, principal: Principal) -> dict[str, Any]:
        """The Avatar, as ``view`` shows it."""
        permit(principal, Action.AVATAR_READ)
        return await self.view()

    async def start(
        self,
        principal: Principal,
        target: str | None,
        overrides: Sequence[str],
        *,
        reviewed: Mapping[str, str] | None = None,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Start an Avatar, as an operation that succeeds once it is ready; refused while one
        runs or a start or stop is under way, and while the Host must restart to run what an
        installation switched current to (``restart_required``). Given ``reviewed`` (each file's revision as its
        caller reviewed it), a file loaded at another revision fails it before anything runs.
        The same request again answers its operation."""
        permit(principal, Action.AVATAR_START)
        run = AvatarRun(secrets.token_hex(8), target, tuple(overrides), dict(reviewed or {}))

        def check() -> None:
            from alphaavatar.host.tools.setup.environment import running_state

            self._check_idle()
            if self._run is not None and self._run.state.active:
                raise ManagementError(
                    "avatar_running", f"An Avatar is {self._run.state.value}: stop it first"
                )
            # An installation switched what current holds since this Host began: its Avatar would
            # run what it began with. Outside an installed package there is nothing to switch.
            if (environment := running_state()) is not None and environment["restart_required"]:
                raise ManagementError(
                    "restart_required",
                    "The Host must restart to use what was installed before an Avatar starts",
                    result=environment,
                )

        def started(operation: Operation) -> None:
            # Before its work's first step: the run is this one from its start.
            self._run, self._lifecycle = run, operation
            self._ended.clear()

        return await self._operations.start(
            "avatar.start",
            partial(self._start, run),
            target=run.request(),
            request=request,
            check=check,
            started=started,
        )

    async def stop(
        self,
        principal: Principal,
        *,
        run_id: str | None = None,
        request: OperationRequest | None = None,
    ) -> Operation:
        """Stop the running Avatar, as an operation that ends once its run has released what
        it owns; refused when none runs, or, given ``run_id``, when the run is another: whoever
        follows one run never stops the next. A start under way is canceled instead. The same
        request again answers its operation."""
        permit(principal, Action.AVATAR_STOP)
        run = self._run

        def check() -> None:
            self._check_idle()
            if run is None or run is not self._run or run.state != AvatarState.RUNNING:
                current = self._run.state.value if self._run else AvatarState.STOPPED.value
                raise ManagementError("avatar_not_running", f"No Avatar runs: it is {current}")
            if run_id is not None and run.id != run_id:
                raise ManagementError(
                    "avatar_changed", "Another run is the Avatar now", result={"run": run.id}
                )

        def started(operation: Operation) -> None:
            self._lifecycle = operation

        return await self._operations.start(
            "avatar.stop",
            partial(self._stop, run),
            target={"run": run.id} if run is not None else {},
            request=request,
            cancellable=False,
            check=check,
            started=started,
        )

    async def aclose(self) -> None:
        """Stop a run under way and wait for it to release what it owns."""
        if self._runtime is not None and self._run is not None:
            self._run.stop_requested = True
            self._runtime.stop_event.set()
        if self._task is not None:
            await wait_for_cleanup(self._task)
