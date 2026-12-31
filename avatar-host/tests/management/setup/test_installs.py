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
import json
import sys
from typing import TYPE_CHECKING

import pytest

import alphaavatar.plugins.persona.factory  # noqa: F401  # OpenCV sets its library path as it loads
from alphaavatar.host.configs import create_bundle
from alphaavatar.host.configs.diagnosis import capabilities
from alphaavatar.host.configs.files.editing import Change
from alphaavatar.host.service.management.components.configuration import ConfigurationService, files
from alphaavatar.host.service.management.components.operations import (
    Operations,
    Progress,
    requested,
)
from alphaavatar.host.service.management.components.setup import (
    SetupService,
    service as setup_service,
)
from alphaavatar.host.service.management.components.setup.schemas import FormSave
from alphaavatar.host.service.management.components.sign_in import CHANGES
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.workspace.schemas import ApplicationPaths

if TYPE_CHECKING:
    from pathlib import Path

ENVIRON = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}
LANGUAGE = ("voice", "stt", "init_config", "language")
KEY = "SW5zdGFsbC1yZXF1ZXN0LT"  # 22 base64url characters
# The installation's child as the Host runs it, standing in for tools.setup.additional: it keeps
# the request it is given, reports as that does, and answers as MODE says; stopped (SIGINT) it
# answers as one stopped before current switched, or, ``late``, after.
CHILD = """
import json, signal, sys, time
from pathlib import Path

here = Path(sys.argv[1])
mode = (here / "mode").read_text()
(here / "request.json").write_text(sys.stdin.read())
def say(line):
    print(json.dumps(line), flush=True)
if json.loads((here / "request.json").read_text()).get("plan"):
    if mode == "fails":
        say({"error": {"code": "install_failed", "message": "This machine lacks glibc 2.39"}})
        sys.exit(1)
    say({"result": {"holds": False, "packages": 2, "download_bytes": 30,
                    "local_inference_packages": 1, "local_inference_up_to_bytes": 70,
                    "room_bytes": 1000000, "needs_bytes": 400, "machine": [],
                    "unpublished": False}})
    sys.exit(0)
def stopped(signum, frame):
    if mode == "late":
        say({"result": {"environment": "envs/late", "packages": [], "download_bytes": 0,
                        "restart_required": True}})
        sys.exit(0)
    say({"error": {"code": "canceled", "message": "The installation was stopped"}})
    sys.exit(130)
signal.signal(signal.SIGINT, stopped)
say({"phase": "planning"})
print("a line no JSON reads", file=sys.stderr, flush=True)
say({"phase": "downloading"})
say({"count": {"completed": 0, "total": 30, "item": "first-1.0-py3-none-any.whl"}})
say({"count": {"completed": 10, "total": 30, "item": "second-1.0-py3-none-any.whl"}})
say({"count": {"completed": 30, "total": 30, "item": None}})
say({"phase": "installing"})
if mode in ("stopped", "late"):
    (here / "ready").touch()
    while True:
        time.sleep(0.05)
if mode == "fails":
    say({"error": {"code": "install_failed", "message": "Cannot get first-1.0: no route"}})
    sys.exit(1)
if mode == "refused":
    say({"error": {"code": "config_refused", "message": "refused", "configuration": True,
                   "origins": [{"location": "voice.stt.plugin", "problem": "is not offered"}]}})
    sys.exit(1)
say({"phase": "checking"})
say({"result": {"environment": "envs/0123456789abcdef", "packages": ["second"],
                "download_bytes": 20, "restart_required": True}})
"""


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    return paths


@pytest.fixture
def child(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The stand-in child, run where this Host's Setup installs packages (a catalog offered)."""
    here = tmp_path / "child"
    here.mkdir()
    (here / "child.py").write_text(CHILD)
    (here / "mode").write_text("ok")
    command = (sys.executable, "-I", "-B", str(here / "child.py"), str(here))
    setup = setup_service.setup_command
    monkeypatch.setattr(
        setup_service,
        "setup_command",
        lambda tool: command if tool == "additional" else setup(tool),
    )
    monkeypatch.setattr(capabilities, "offered", lambda: {})
    return here


def _setup(paths: ApplicationPaths, artifacts: str | None = None) -> SetupService:
    operations = Operations()
    configuration = ConfigurationService(paths, operations, environ=ENVIRON, changes=CHANGES)
    return SetupService(paths, operations, configuration, environ=ENVIRON, artifacts=artifacts)


def _asked(paths: ApplicationPaths, *changes: Change) -> FormSave:
    return FormSave(files.snapshot(paths, "alpha"), changes, {}, ())


def _configs(paths: ApplicationPaths) -> dict[str, bytes]:
    return {
        str(path): path.read_bytes() for path in paths.configs.root.rglob("*") if path.is_file()
    }


async def test_a_host_whose_setup_installs_nothing_refuses_an_installation(paths):
    """Not an installed package: nothing is asked of setup, nothing runs."""
    setup = _setup(paths)
    with pytest.raises(ManagementError) as refused:
        await setup.install(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "en")))
    assert refused.value.code == "install_unavailable"
    assert setup._operations.recent() == []


async def test_an_installation_is_planned_before_it_is_asked_and_nothing_is_written(paths, child):
    """Read before asking: the form's configuration as the save would write it, planned by the
    installation's child, nothing installed, saved or started; one it cannot plan says why."""
    before = _configs(paths)
    setup = _setup(paths, artifacts="/srv/wheels")
    planned = await setup.plan(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "en")))
    assert planned["packages"] == 2 and planned["needs_bytes"] == 400
    asked = json.loads((child / "request.json").read_text())
    assert asked["plan"] is True and asked["artifacts"] == "/srv/wheels" and asked["save"]
    assert asked["stage"] == "whole"
    assert setup._operations.recent() == [] and _configs(paths) == before

    # The parts alone, as a first Setup's first stage asks them: the child is told so.
    await setup.plan(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "en")), "parts")
    assert json.loads((child / "request.json").read_text())["stage"] == "parts"

    (child / "mode").write_text("fails")
    with pytest.raises(ManagementError) as refused:
        await setup.plan(OWNER, "alpha", _asked(paths))
    assert refused.value.code == "install_unavailable" and "glibc" in refused.value.message


async def test_an_installation_reports_each_package_and_saves_nothing(
    paths, child, monkeypatch: pytest.MonkeyPatch
):
    """Asked over the configuration as the save would write it, where this build's own wheels
    are; each phase and package reported as the child says them, its result the operation's;
    the same request ID answers the same operation; the configuration is never written."""
    counted: list[tuple[int, int | None, str, str | None]] = []
    count = Progress.count

    def heard(progress, completed, total, unit, item=None):
        counted.append((completed, total, unit, item))
        count(progress, completed, total, unit, item)

    monkeypatch.setattr(Progress, "count", heard)
    before = _configs(paths)
    setup = _setup(paths, artifacts="/srv/wheels")
    asked = _asked(paths, Change(LANGUAGE, "en"))
    request = requested(OWNER, KEY, "setup.install", {"asked": 1}, params={"name": "alpha"})

    operation = await setup.install(OWNER, "alpha", asked, request=request)
    assert (operation.kind, operation.target, operation.cancellable) == (
        "setup.install",
        {"bundle": "alpha", "stage": "whole"},
        True,
    )
    assert await setup.install(OWNER, "alpha", asked, request=request) is operation
    await setup._operations.settled(operation)

    assert operation.state == "succeeded" and operation.error is None
    assert operation.result == {
        "environment": "envs/0123456789abcdef",
        "packages": ["second"],
        "download_bytes": 20,
        "restart_required": True,
    }
    assert counted == [
        (0, 30, "bytes", "first-1.0-py3-none-any.whl"),
        (10, 30, "bytes", "second-1.0-py3-none-any.whl"),
        (30, 30, "bytes", None),
    ]
    assert operation.phase == "checking"
    given = json.loads((child / "request.json").read_text())
    voice = paths.configs.profiles_dir / "alpha/plugins/foundation/voice/main.yaml"
    assert (given["home"], given["bundle"], given["artifacts"]) == (
        str(paths.root),
        "alpha",
        "/srv/wheels",
    )
    assert "language: en" in given["save"][str(voice)]
    assert _configs(paths) == before


@pytest.mark.parametrize("mode", ["fails", "refused"])
async def test_an_installation_that_fails_says_why_and_saves_nothing(paths, child, mode):
    (child / "mode").write_text(mode)
    before = _configs(paths)
    setup = _setup(paths)
    operation = await setup.install(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "en")))
    await setup._operations.settled(operation)
    assert operation.state == "failed" and operation.error["code"] == "install_failed"
    if mode == "fails":
        assert operation.error["message"] == "Cannot get first-1.0: no route"
        assert "configuration" not in operation.result
    else:
        located = operation.result["configuration"]["origins"]
        assert located == [{"location": "voice.stt.plugin", "problem": "is not offered"}]
    assert "a line no JSON reads" in operation.result["log"]
    assert _configs(paths) == before


@pytest.mark.parametrize("late", [False, True])
async def test_a_canceled_installation_ends_as_its_child_did(paths, child, late):
    """Stopped before current switches, it is canceled; switched first, its result stands."""
    (child / "mode").write_text("late" if late else "stopped")
    setup = _setup(paths)
    operation = await setup.install(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "en")))
    while not (child / "ready").exists():
        await asyncio.sleep(0.02)

    second = _asked(paths, Change(LANGUAGE, "de"))
    with pytest.raises(ManagementError) as refused:
        await setup.install(OWNER, "alpha", second)
    assert refused.value.code == "operation_in_progress"

    setup._operations.cancel(OWNER, operation.id)
    await setup._operations.settled(operation)
    if late:
        assert operation.state == "succeeded" and operation.result["environment"] == "envs/late"
    else:
        assert operation.state == "canceled" and operation.error["code"] == "canceled"


async def test_an_installation_is_checked_as_the_save_is_before_it_runs(paths, child):
    """A configuration that would not load is refused as a review refuses it: nothing runs."""
    setup = _setup(paths)
    asked = _asked(paths, Change(("runtime", "engine", "loop_limits", "max_model_steps"), "many"))
    with pytest.raises(ManagementError) as refused:
        await setup.install(OWNER, "alpha", asked)
    assert refused.value.code == "config_refused"
    assert setup._operations.recent() == [] and not (child / "request.json").exists()
