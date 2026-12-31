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
import os
import threading
import time
from pathlib import Path
from unittest import mock

import pytest
from management_doubles import StandIn, configured
from opened_files import opened, recorded

# Imported first, as loading the reference bundle imports them: their import sets variables.
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs.files.reading import ConfigReferenceError
from alphaavatar.host.service.management.components.avatar import AvatarLoadError, AvatarService
from alphaavatar.host.service.management.components.avatar.enums import AvatarState
from alphaavatar.host.service.management.components.operations import Operations
from alphaavatar.host.service.management.components.operations.enums import OperationState
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.workspace.schemas import ApplicationPaths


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


async def test_a_run_whose_parts_need_a_credential_holding_none_fails_before_anything_starts(paths):
    """Start's own check, as the service runs it: each credential the bundle's installed parts
    read holds a value, or the run fails naming what is missing, never a value, and builds
    nothing."""
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.service.application import application
    from alphaavatar.host.service.management.components.avatar.schemas import LoadedAvatar
    from alphaavatar.host.service.management.components.configuration.files import revision

    create_bundle(paths, "demo", avatar_id="demo")
    source = ConfigSource(paths.configs.bundles_dir / "demo.yaml", "demo", home=paths.root)
    files = {"bundles/demo": revision(source.path.read_bytes())}
    given = {
        "OPENAI_API_KEY": "sk-fictional-0042",
        "LIVEKIT_URL": "wss://livekit.invalid",
        "LIVEKIT_API_KEY": "lk-fictional",
        "LIVEKIT_API_SECRET": "lk-fictional-secret",
    }
    operations = Operations()
    avatar = AvatarService(
        paths,
        operations,
        environ={},
        load=lambda target, overrides: LoadedAvatar(load_application(source), source, files),
    )
    with mock.patch.object(application, "AvatarHost") as built, mock.patch.dict(os.environ, given):
        os.environ.pop("TAVILY_API_KEY", None)  # DeepResearch's, on by default.
        failed = await operations.settled(await avatar.start(OWNER, "demo", []))
    assert failed.state == OperationState.FAILED and not built.called
    view = await avatar.describe(OWNER)
    failure = view["run"]["failure"]
    assert view["state"] == "failed" and failure["stage"] == "check the credentials"
    assert "TAVILY_API_KEY" in str(failure)
    assert not [value for value in given.values() if value in str(view)]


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


def _loading(paths, *, during=None):
    """Loading as start's chain does it, its evidence included: the configuration selected,
    composed and recorded as read (``during``: run once the file was resolved, before it is
    read). Its environment, plugin and capability checks read no configuration file."""
    from alphaavatar.host.configs import load_application, select_configuration
    from alphaavatar.host.service.management.components.avatar.schemas import LoadedAvatar
    from alphaavatar.host.service.management.components.configuration.files import files_read

    resolve = Path.resolve

    def resolving(self: Path, strict: bool = False) -> Path:
        resolved = resolve(self, strict=strict)
        if strict and during is not None and self.parent == paths.configs.bundles_dir:
            during()
        return resolved

    def load(target, overrides):
        overrides = [f"application.home={paths.root}", *overrides]
        source, files = select_configuration(target, overrides), {}
        with mock.patch.object(Path, "resolve", resolving):
            config = load_application(source, overrides, files=files)
        return LoadedAvatar(config, source, files_read(config.paths, source, files))

    return load


async def test_a_bundle_linked_in_the_home_starts_bound_to_what_was_reviewed(paths):
    """Review of 77cafd02: a bundle reached through a link inside the home, unchanged since it
    was reviewed, starts bound to its revision; saved again after the review, it does not."""
    from alphaavatar.host.service.management.components.configuration import files as home

    home.create_bundle(paths, "original", "demo")
    alias = paths.configs.bundles_dir / "alias.yaml"
    alias.symlink_to("original.yaml")
    reviewed = {"bundles/alias": home.revision(alias.read_bytes())}  # As the list shows it

    avatar, operations, built = service(paths, load=_loading(paths))
    started = await operations.settled(await avatar.start(OWNER, "alias", [], reviewed=reviewed))
    assert started.state == OperationState.SUCCEEDED and len(built) == 1
    assert (await avatar.describe(OWNER))["run"]["files"]["bundles/alias"] == reviewed[
        "bundles/alias"
    ]
    await operations.settled(await avatar.stop(OWNER))

    # Saved again (through the link) after the review: the start fails, nothing is built.
    alias.write_text(alias.read_text() + "# Saved after the review\n")
    avatar, operations, built = service(paths, load=_loading(paths))
    failed = await operations.settled(await avatar.start(OWNER, "alias", [], reviewed=reviewed))
    assert failed.state == OperationState.FAILED and built == []
    assert failed.error["code"] == "configuration_changed"


async def test_a_bundle_beside_profiles_linked_to_its_directory_starts_as_reviewed(paths):
    """Review of 0924e25a, item 2: ``configs/profiles`` a link to ``configs/bundles`` inside the
    home: an unchanged bundle reviewed as ``bundles/demo`` starts; saved again, it does not."""
    from alphaavatar.host.service.management.components.configuration import files as home

    paths.configs.bundles_dir.mkdir(parents=True)
    paths.configs.profiles_dir.symlink_to("bundles")
    home.create_bundle(paths, "demo", "demo")
    bundle = paths.configs.bundles_dir / "demo.yaml"
    reviewed = {"bundles/demo": home.revision(bundle.read_bytes())}

    avatar, operations, built = service(paths, load=_loading(paths))
    started = await operations.settled(await avatar.start(OWNER, "demo", [], reviewed=reviewed))
    assert started.state == OperationState.SUCCEEDED and len(built) == 1
    await operations.settled(await avatar.stop(OWNER))

    bundle.write_text(bundle.read_text() + "# Saved after the review\n")
    avatar, operations, built = service(paths, load=_loading(paths))
    failed = await operations.settled(await avatar.start(OWNER, "demo", [], reviewed=reviewed))
    assert failed.error["code"] == "configuration_changed" and built == []


async def test_a_link_repointed_while_the_start_loads_is_checked_by_what_it_loaded(paths):
    """Review of 77cafd02: repointed once the start's load resolved it, the check is of the bytes
    that load read: what was reviewed and loaded starts; what the link leads to by then fails."""
    from alphaavatar.host.service.management.components.configuration import files as home

    home.create_bundle(paths, "original", "demo")
    home.create_bundle(paths, "other", "demo")
    other = paths.configs.bundles_dir / "other.yaml"
    other.write_text(other.read_text() + "# Another bundle\n")
    alias = paths.configs.bundles_dir / "alias.yaml"

    def repoint():
        alias.unlink()
        alias.symlink_to("other.yaml")

    for reviewed, ends in (
        ("original.yaml", OperationState.SUCCEEDED),
        ("other.yaml", OperationState.FAILED),
    ):
        if alias.is_symlink():
            alias.unlink()
        alias.symlink_to("original.yaml")
        given = {
            "bundles/alias": home.revision((paths.configs.bundles_dir / reviewed).read_bytes())
        }
        avatar, operations, built = service(paths, load=_loading(paths, during=repoint))
        ended = await operations.settled(await avatar.start(OWNER, "alias", [], reviewed=given))
        assert alias.readlink() == Path("other.yaml")  # It changed while the start loaded
        assert (ended.state, len(built)) == (ends, 1 if ends == OperationState.SUCCEEDED else 0)
        if ends == OperationState.SUCCEEDED:
            await operations.settled(await avatar.stop(OWNER))
        else:
            assert ended.error["code"] == "configuration_changed"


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


@pytest.mark.parametrize("leads", ["its directory", "another directory", "outside"])
async def test_a_running_avatar_s_profile_linked_since_is_checked_where_it_leads_now(
    paths, tmp_path, leads
):
    """Review of 96aee88c: a profile the running Avatar loaded, made a link to a copy of what it
    held then: leading to one in its own directory, it is read through the link, unchanged;
    leading to another directory of the home's or out of the home, it is never opened, and has
    changed, as a start would refuse it."""
    from alphaavatar.host.service.management.components.configuration import files as home

    home.create_bundle(paths, "demo", "demo")
    voice = paths.configs.profiles_dir / "demo/plugins/foundation/voice/main.yaml"
    avatar, operations, _ = service(paths, load=_loading(paths))
    await operations.settled(await avatar.start(OWNER, "demo", []))
    copy = {
        "its directory": voice.with_name("copy.yaml"),
        "another directory": paths.configs.profiles_dir / "demo/copy.yaml",
        "outside": tmp_path / "copy.yaml",
    }[leads]
    copy.write_bytes(voice.read_bytes())
    voice.unlink()
    voice.symlink_to(copy)

    with recorded() as names:
        view = await avatar.describe(OWNER)
    assert opened(copy, names) is (leads == "its directory")
    changed = [] if leads == "its directory" else ["profiles/demo/plugins/foundation/voice/main"]
    assert (view["restart_required"], view["changed_files"]) == (bool(changed), changed)
    await operations.settled(await avatar.stop(OWNER))


@pytest.mark.parametrize("leads", ["outside", "inside"])
async def test_a_file_given_by_its_path_in_the_bundles_is_recorded_and_bound_by_that_path(
    paths, tmp_path, leads, monkeypatch
):
    """Review of 6e91f512: ``bundles/external.yaml``, a link to a configuration outside the home
    or to a bundle inside it, given by its path, is that path, as it was chosen: running, it is
    read where it leads, unchanged until it is changed; checked, a start bound to the check's
    revisions runs, and fails once it changed after the check. Chosen by its bundle name, a link
    outside is refused before anything opens where it leads."""
    from alphaavatar.host.service.management.components.configuration import (
        ConfigurationService,
        commands,
        files as home,
    )
    from alphaavatar.host.service.management.components.sign_in import CHANGES

    home.create_bundle(paths, "original", "demo")
    original = paths.configs.bundles_dir / "original.yaml"
    external = paths.configs.bundles_dir / "external.yaml"
    target = tmp_path / "outside.yaml" if leads == "outside" else original
    if leads == "outside":
        target.write_bytes(original.read_bytes())
    external.symlink_to(target)
    given = str(external)

    avatar, operations, _ = service(paths, load=_loading(paths))
    await operations.settled(await avatar.start(OWNER, given, []))
    view = await avatar.describe(OWNER)
    assert (view["restart_required"], view["changed_files"]) == (False, [])
    assert view["run"]["files"][given] == home.revision(target.read_bytes())
    target.write_text(target.read_text() + "# saved since\n")
    view = await avatar.describe(OWNER)
    assert (view["restart_required"], view["changed_files"]) == (True, [given])
    await operations.settled(await avatar.stop(OWNER))

    async def checked(target, overrides, **_):
        return {"exit_code": 0, "check": {"valid": True}}

    monkeypatch.setattr(commands, "check_configuration", checked)
    checks = Operations()
    configuration = ConfigurationService(paths, checks, environ={}, changes=CHANGES)
    reviewed = (await checks.settled(await configuration.check(OWNER, given, []))).result["files"]
    avatar, operations, built = service(paths, load=_loading(paths))
    started = await operations.settled(await avatar.start(OWNER, given, [], reviewed=reviewed))
    assert started.state == OperationState.SUCCEEDED and len(built) == 1, started.error
    await operations.settled(await avatar.stop(OWNER))

    target.write_text(target.read_text() + "# saved after the check\n")
    avatar, operations, built = service(paths, load=_loading(paths))
    failed = await operations.settled(await avatar.start(OWNER, given, [], reviewed=reviewed))
    assert failed.error["code"] == "configuration_changed" and built == []

    if leads == "outside":  # By its bundle name: refused before where it leads is opened.
        avatar, operations, built = service(paths, load=_loading(paths))
        with recorded() as names:
            failed = await operations.settled(await avatar.start(OWNER, "external", []))
        assert failed.state == OperationState.FAILED and built == []
        assert "ConfigReferenceError" in avatar.run.failure["message"]  # As start selects one
        assert avatar.run.files == {}
        assert not opened(target, names)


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
