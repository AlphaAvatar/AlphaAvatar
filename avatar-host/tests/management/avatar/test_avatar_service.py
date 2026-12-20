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
"""The Avatar a Host runs: started, stopped and failing, while the Host stays."""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path

import pytest
from management_doubles import StandIn, configured

from alphaavatar.host.configs.bundles import ConfigReferenceError
from alphaavatar.host.service.management.components.avatar import AvatarLoadError, AvatarService
from alphaavatar.host.service.management.components.avatar.enums import AvatarState
from alphaavatar.host.service.management.components.operations import Operations
from alphaavatar.host.service.management.components.operations.enums import OperationState
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.workspace import ApplicationPaths


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def service(paths, *, load=None, runtimes=None) -> tuple[AvatarService, Operations, list]:
    operations, built = Operations(), []

    def launch(config):
        runtime = (runtimes or [StandIn()]).pop(0) if runtimes is not None else StandIn()
        built.append(runtime)
        return runtime

    avatar = AvatarService(
        paths,
        operations,
        environ={},
        load=load or (lambda target, overrides: configured(paths, target or "demo")),
        launch=launch,
    )
    return avatar, operations, built


async def test_a_started_avatar_runs_until_stopped_and_conflicts_say_so(paths):
    avatar, operations, built = service(paths)
    started = await operations.settled(await avatar.start(OWNER, "demo", ["host.log.file=false"]))
    assert started.state == OperationState.SUCCEEDED
    assert started.result["state"] == "running"
    run_id = started.result["id"]
    assert started.target == {"run": run_id, "target": "demo", "override_keys": ["host.log.file"]}

    view = await avatar.describe(OWNER)
    assert view["state"] == "running" and view["status"]["active_executions"] == 0
    assert view["run"]["files"] == {"bundles/demo": view["run"]["files"]["bundles/demo"]}
    with pytest.raises(ManagementError) as refused:
        await avatar.start(OWNER, "demo", [])
    assert refused.value.code == "avatar_running"

    stopped = await operations.settled(await avatar.stop(OWNER))
    assert stopped.state == OperationState.SUCCEEDED
    assert avatar.run.state == AvatarState.STOPPED and built[0].closed
    with pytest.raises(ManagementError) as refused:
        await avatar.stop(OWNER)
    assert refused.value.code == "avatar_not_running"


async def test_a_configuration_that_does_not_load_fails_the_run_and_a_retry_starts(paths):
    calls = []

    def load(target, overrides):
        calls.append(target)
        if target == "broken":
            error = ConfigReferenceError("Bundle 'broken' does not exist")
            raise AvatarLoadError("select application configuration", error, None)
        return configured(paths, target)

    avatar, operations, _ = service(paths, load=load)
    failed = await operations.settled(await avatar.start(OWNER, "broken", []))
    assert failed.state == OperationState.FAILED
    assert failed.error["code"] == "avatar_configuration"
    view = await avatar.describe(OWNER)
    failure = view["run"]["failure"]
    assert view["state"] == "failed" and failure["stage"] == "select application configuration"
    assert failure["code"] == "configuration" and "does not exist" in failure["message"]
    assert failure["problems"]["type"] == "ConfigReferenceError"  # As config check says it

    retried = await operations.settled(
        await avatar.start(OWNER, "demo", [])
    )  # The cause fixed: a retry.
    assert retried.state == OperationState.SUCCEEDED and calls == ["broken", "demo"]
    await operations.settled(await avatar.stop(OWNER))


async def test_a_start_bound_to_what_was_reviewed_runs_nothing_when_its_file_loads_otherwise(paths):
    """Review of 5cdf947, item 1: a bundle saved between the review and its loading, even once the
    start was accepted, is not what was reviewed: the run fails before anything is built."""
    from alphaavatar.host.service.management.components.configuration.files import revision

    bundle = paths.configs.bundles_dir / "demo.yaml"
    bundle.parent.mkdir(parents=True, exist_ok=True)
    bundle.write_text("avatar:\n  id: demo\n")
    reviewed = {"bundles/demo": revision(bundle.read_bytes())}

    def load(target, overrides):
        bundle.write_text("avatar:\n  id: demo\n# saved after the start was accepted\n")
        return configured(paths, target)

    avatar, operations, built = service(paths, load=load)
    failed = await operations.settled(await avatar.start(OWNER, "demo", [], reviewed=reviewed))
    assert failed.state == OperationState.FAILED and built == []
    assert failed.error == {
        "code": "configuration_changed",
        "message": "Changed since it was reviewed: bundles/demo",
    }
    view = await avatar.describe(OWNER)
    assert view["state"] == "failed"
    assert view["run"]["failure"]["stage"] == "check the reviewed configuration"
    assert view["run"]["failure"]["code"] == "configuration_changed"

    # Reviewed as it is read: it starts; and so does a start bound to nothing.
    current = {"bundles/demo": revision(bundle.read_bytes())}
    avatar, operations, built = service(paths)
    started = await operations.settled(await avatar.start(OWNER, "demo", [], reviewed=current))
    assert started.state == OperationState.SUCCEEDED and len(built) == 1
    await operations.settled(await avatar.stop(OWNER))


async def test_a_run_that_fails_while_running_keeps_its_reason_and_starts_again(paths):
    avatar, operations, built = service(paths, runtimes=[StandIn(fail_after=0.1), StandIn()])
    await operations.settled(await avatar.start(OWNER, "demo", []))
    await asyncio.wait_for(avatar.ended.wait(), 5)
    view = await avatar.describe(OWNER)
    assert view["state"] == "failed"
    assert view["run"]["failure"]["stage"] == "run Host"
    assert view["run"]["failure"]["code"] == "runtime"

    again = await operations.settled(await avatar.start(OWNER, "demo", []))
    assert again.state == OperationState.SUCCEEDED and len(built) == 2
    await operations.settled(await avatar.stop(OWNER))


async def test_a_start_canceled_before_ready_stops_its_runtime(paths):
    avatar, operations, built = service(paths, runtimes=[StandIn(ready_after=30)])
    starting = await avatar.start(OWNER, "demo", [])
    while not built:
        await asyncio.sleep(0.01)
    operations.cancel(OWNER, starting.id)
    await operations.settled(starting)
    assert starting.state == OperationState.CANCELED
    assert built[0].stop_event.is_set() and built[0].closed
    assert avatar.run.state == AvatarState.STOPPED and avatar.run.failure is None


async def test_the_service_answers_while_a_start_loads(paths):
    release = threading.Event()

    def slow(target, overrides):
        release.wait(10)  # Off the loop, as loading a configuration is.
        return configured(paths)

    avatar, operations, _ = service(paths, load=slow)
    starting = await avatar.start(OWNER, "demo", [])
    began = time.monotonic()
    view = await asyncio.wait_for(avatar.describe(OWNER), 1)
    assert time.monotonic() - began < 0.5
    assert view["state"] == "starting" and view["operation"] == starting.id
    with pytest.raises(ManagementError) as refused:
        await avatar.stop(OWNER)
    assert refused.value.code == "operation_in_progress"
    release.set()
    await operations.settled(starting)
    await operations.settled(await avatar.stop(OWNER))


async def test_a_saved_file_marks_the_running_avatar_restart_required(paths):
    avatar, operations, _ = service(paths)
    await operations.settled(await avatar.start(OWNER, "demo", []))
    assert (await avatar.describe(OWNER))["restart_required"] is False
    (paths.configs.bundles_dir / "demo.yaml").write_text("avatar:\n  id: demo\n# saved\n")
    view = await avatar.describe(OWNER)
    assert view["restart_required"] is True and view["changed_files"] == ["bundles/demo"]
    await operations.settled(await avatar.stop(OWNER))


async def test_stopping_the_avatar_leaves_the_home_and_workspace_as_they_were(paths):
    avatar, operations, _ = service(paths)
    workspace = paths.avatars_dir / "demo"
    workspace.mkdir(parents=True)
    (workspace / "memory.db").write_text("kept")
    await operations.settled(await avatar.start(OWNER, "demo", []))
    before = sorted(str(p) for p in paths.root.rglob("*"))
    await operations.settled(await avatar.stop(OWNER))
    assert sorted(str(p) for p in paths.root.rglob("*")) == before
    assert (workspace / "memory.db").read_text() == "kept"


async def test_a_start_canceled_while_loading_ends_its_run_and_a_new_start_runs(paths):
    release = threading.Event()

    def slow(target, overrides):
        release.wait(10)
        return configured(paths)

    avatar, operations, _ = service(paths, load=slow)
    starting = await avatar.start(OWNER, "demo", [])
    await asyncio.sleep(0.05)
    operations.cancel(OWNER, starting.id)
    release.set()
    await operations.settled(starting)
    assert starting.state == OperationState.CANCELED
    assert avatar.run.state == AvatarState.STOPPED  # Not left starting

    avatar._load = lambda target, overrides: configured(paths)
    again = await operations.settled(await avatar.start(OWNER, "demo", []))
    assert again.state == OperationState.SUCCEEDED
    await operations.settled(await avatar.stop(OWNER))


async def test_a_stop_for_one_run_never_stops_the_next(paths):
    avatar, operations, built = service(paths)
    first = await operations.settled(await avatar.start(OWNER, "demo", []))
    await operations.settled(await avatar.stop(OWNER, run_id=first.result["id"]))
    second = await operations.settled(
        await avatar.start(OWNER, "demo", [])
    )  # As an App replaces it

    with pytest.raises(ManagementError) as refused:
        await avatar.stop(
            OWNER, run_id=first.result["id"]
        )  # The CLI that followed the first, interrupted
    assert refused.value.code == "avatar_changed"
    assert avatar.run.id == second.result["id"] and avatar.run.state == AvatarState.RUNNING
    await operations.settled(await avatar.stop(OWNER, run_id=second.result["id"]))
