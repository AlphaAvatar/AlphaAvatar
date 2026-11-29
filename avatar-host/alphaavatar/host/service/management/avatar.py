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
import os
import secrets
import time
from functools import partial
from typing import TYPE_CHECKING, Any, Protocol

from alphaavatar.core.cleanup import wait_for_cleanup

from .enums import AvatarState
from .home import ENVIRONMENT, current_files, files_read
from .operations import ManagementError, Operations, Progress
from .schemas import AvatarRun, LoadedAvatar, Operation

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from alphaavatar.host.configs import ApplicationConfig, ConfigSource
    from alphaavatar.host.log.log_config import LogConfig
    from alphaavatar.host.log.runtime import HostLog
    from alphaavatar.host.workspace import ApplicationPaths


class Runtime(Protocol):
    """What a run drives: ``AvatarHost``, or a test's stand-in."""

    @property
    def ready(self) -> bool: ...

    @property
    def stop_event(self) -> asyncio.Event: ...

    def status(self) -> dict[str, Any]: ...

    async def run(self) -> None: ...


class AvatarLoadError(Exception):
    """Why an Avatar did not start before its runtime ran: the stage, the error and the
    configuration chosen by then, if any."""

    def __init__(self, stage: str, error: BaseException, source: ConfigSource | None) -> None:
        super().__init__(f"Cannot {stage}")
        self.stage, self.error, self.source = stage, error, source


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


def _load(
    target: str | None,
    overrides: Sequence[str],
    logs: HostLog | None,
    environ: Mapping[str, str] | None,
) -> LoadedAvatar:
    stage, source, files = "load environment", None, {}
    try:
        if environ is not None:
            os.environ.clear()
            os.environ.update(environ)
        from alphaavatar.agents.workspace import prepare_workspace
        from alphaavatar.host.configs import (
            check_application_paths,
            check_capabilities,
            load_application,
            select_configuration,
            validate_plugin_settings,
        )
        from alphaavatar.host.configs.credentials import load_environment
        from alphaavatar.host.workspace import prepare_application

        # The .env file, then the credentials setup stored, from one read of the settings.
        settings = load_environment(overrides)
        if logs is not None:
            logs.refresh_secrets()

        stage = "select application configuration"
        source = select_configuration(target, overrides, settings)  # The same read's default.
        stage = "load application configuration"
        # And the credentials it names; each file it reads, as it reads it.
        config = load_application(source, overrides, settings, files=files)
        if logs is not None:
            logs.refresh_secrets()
        stage = "validate plugin settings"
        validate_plugin_settings(config)
        stage = "check the installed capabilities"
        check_capabilities(config)  # Before anything starts: downloads belong to setup.

        stage = "prepare application paths"
        check_application_paths(config)
        prepare_application(config.paths)
        prepare_workspace(config.workspace)
    except Exception as error:
        raise AvatarLoadError(stage, error, source) from error
    return LoadedAvatar(config, source, files_read(config.paths, files))


def load_avatar(
    target: str | None,
    overrides: Sequence[str],
    *,
    logs: HostLog | None = None,
    environ: Mapping[str, str] | None = None,
) -> LoadedAvatar:
    """Load an Avatar's configuration as start does, and prepare its paths; ``environ`` first
    replaces the process environment, as the Host began with it, under ``ENVIRONMENT``. Each
    stage that fails says so (``AvatarLoadError``). Blocking: run it off the event loop."""
    with ENVIRONMENT if environ is not None else contextlib.nullcontext():
        return _load(target, overrides, logs, environ)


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
        from alphaavatar.host.service.application.application import AvatarHost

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
        if config.paths.root != self._paths.root:
            message = f"Its application home is {config.paths.root}, not this Host's"
            failure = {"stage": "select application configuration", "code": "configuration"}
            self._end(run, AvatarState.FAILED, failure | {"message": message})
            raise ManagementError("avatar_configuration", message)

        # Its runtime: built, then run until ready or ended.
        self._phase(run, progress, "starting")
        try:
            if self._logs is not None:
                self._logs.activate(config.host.log, workspace=str(config.workspace.root))
            runtime = self._launch(config)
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

    async def describe(self) -> dict[str, Any]:
        """The Avatar as the API shows it: its state, its run, its runtime's status while it
        runs, and whether a configuration file it read has changed since (``restart_required``:
        saved is not running)."""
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

    def start(
        self, target: str | None, overrides: Sequence[str], *, key: str | None = None
    ) -> Operation:
        """Start an Avatar, as an operation that succeeds once it is ready; refused while one
        runs or a start or stop is under way."""
        if key is not None and (known := self._operations.keyed("avatar.start", key)):
            return known

        self._check_idle()
        if self._run is not None and self._run.state.active:
            raise ManagementError(
                "avatar_running", f"An Avatar is {self._run.state.value}: stop it first"
            )

        run = AvatarRun(secrets.token_hex(8), target, tuple(overrides))
        self._run = run
        self._ended.clear()
        self._lifecycle = self._operations.start(
            "avatar.start", partial(self._start, run), target=run.request(), key=key
        )
        return self._lifecycle

    def stop(self, *, run_id: str | None = None, key: str | None = None) -> Operation:
        """Stop the running Avatar, as an operation that ends once its run has released what
        it owns; refused when none runs, or, given ``run_id``, when the run is another: whoever
        follows one run never stops the next. A start under way is canceled instead."""
        if key is not None and (known := self._operations.keyed("avatar.stop", key)):
            return known

        self._check_idle()
        run = self._run
        if run is None or run.state != AvatarState.RUNNING:
            state = run.state.value if run is not None else AvatarState.STOPPED.value
            raise ManagementError("avatar_not_running", f"No Avatar runs: it is {state}")
        if run_id is not None and run.id != run_id:
            raise ManagementError(
                "avatar_changed", "Another run is the Avatar now", result={"run": run.id}
            )

        self._lifecycle = self._operations.start(
            "avatar.stop",
            partial(self._stop, run),
            target={"run": run.id},
            key=key,
            cancellable=False,
        )
        return self._lifecycle

    async def aclose(self) -> None:
        """Stop a run under way and wait for it to release what it owns."""
        if self._runtime is not None and self._run is not None:
            self._run.stop_requested = True
            self._runtime.stop_event.set()
        if self._task is not None:
            await wait_for_cleanup(self._task)
