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
from typing import TYPE_CHECKING

import pytest

from alphaavatar.host.service.management.api.schemas import UpgradeAnswer
from alphaavatar.host.service.management.components.configuration import ConfigurationService
from alphaavatar.host.service.management.components.operations import Operations
from alphaavatar.host.service.management.components.setup import SetupService
from alphaavatar.host.service.management.components.sign_in import CHANGES
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.tools.setup.environment import Installation, SetupError
from alphaavatar.host.tools.upgrade.handover import OUTCOME, outcome, write_outcome
from alphaavatar.host.workspace.schemas import ApplicationPaths

if TYPE_CHECKING:
    from pathlib import Path

ENVIRON = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}
# A refusal as the target's config check describes it: what an outcome keeps of it.
REFUSAL = {
    "diagnostic": "error: ValidationError\n  fields: voice.stt.init_config.model",
    "configuration": True,
    "origins": [
        {
            "location": "voice.stt.init_config.model",
            "problem": "is not one of the values it takes",
            "section": "voice",
            "part": "Voice",
            "file": "configs/profiles/studio/plugins/foundation/voice/main.yaml",
            "key": "stt.init_config.model",
            "line": 12,
            "written": True,
            "reference": "profiles.voice",
            "bundles": ["studio"],
        }
    ],
}


@pytest.fixture
def prefix(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The installation this Host runs from."""
    prefix = tmp_path / "prefix"
    (prefix / "versions" / "base").mkdir(parents=True)
    installation = Installation(prefix, prefix / "versions" / "base")
    monkeypatch.setattr(Installation, "running", classmethod(lambda cls: installation))
    return prefix


def _setup(tmp_path: Path) -> SetupService:
    paths = ApplicationPaths.from_root(tmp_path / "home")
    operations = Operations()
    configuration = ConfigurationService(paths, operations, environ=ENVIRON, changes=CHANGES)
    return SetupService(paths, operations, configuration, environ=ENVIRON)


async def test_the_last_upgrade_is_told_as_the_installation_keeps_it(tmp_path, prefix):
    """Upgraded with a bundle to repair, located as its target checked it, never a value; and
    one whose check did not tell; pending and failed as kept; none, before any is kept."""
    setup = _setup(tmp_path)
    assert await setup.upgrade(OWNER) == {"upgrade": None, "problem": None}

    builds = {"previous": "0.6.9-a", "target": "0.7.0-b"}
    repaired = [("studio", REFUSAL)]
    write_outcome(
        prefix,
        outcome(
            "upgraded", **builds, current="0.7.0-b", repair=repaired, unchecked=[("home", "why")]
        ),
    )
    told = await setup.upgrade(OWNER)
    UpgradeAnswer.model_validate(told)  # As the API checks an answer before sending it.
    last = told["upgrade"]
    assert (last["state"], last["current"], last["checked"], told["problem"]) == (
        "upgraded",
        "0.7.0-b",
        True,
        None,
    )
    ((repair,),) = [last["repair"]]
    assert repair["bundle"] == "studio" and repair["detail"] == REFUSAL["diagnostic"]
    assert repair["problems"] == [
        {
            "location": "voice.stt.init_config.model",
            "problem": "is not one of the values it takes",
            "section": "voice",
            "part": "Voice",
            "file": "configs/profiles/studio/plugins/foundation/voice/main.yaml",
            "line": 12,
        }
    ]
    assert last["unchecked"] == [{"bundle": "home", "problems": [], "detail": "why"}]

    for state, found in (("pending", {"repair": repaired}), ("failed", {"failure": "no room"})):
        write_outcome(prefix, outcome(state, **builds, current="0.6.9-a", **found))
        told = await setup.upgrade(OWNER)
        UpgradeAnswer.model_validate(told)
        assert (told["upgrade"]["state"], told["upgrade"]["current"]) == (state, "0.6.9-a")


@pytest.mark.parametrize("kept", ["not json", "another format", "a field more", "a link"])
async def test_what_is_kept_that_is_no_outcome_is_said_so(tmp_path, prefix, kept):
    path = prefix / OUTCOME
    document = outcome("failed", previous=None, target=None, current=None, failure="x")
    if kept == "not json":
        path.write_text("{not json")
    elif kept == "another format":
        path.write_text(json.dumps(document | {"format": 2}))
    elif kept == "a field more":
        path.write_text(json.dumps(document | {"secret": "sk-not-shown"}))
    else:
        (tmp_path / "elsewhere.json").write_text(json.dumps(document))
        os.symlink(tmp_path / "elsewhere.json", path)
    told = await _setup(tmp_path).upgrade(OWNER)
    UpgradeAnswer.model_validate(told)
    assert told["upgrade"] is None and "is not an upgrade's outcome" in told["problem"]
    assert "sk-not-shown" not in json.dumps(told)


async def test_a_host_running_from_no_installed_package_tells_no_upgrade(
    tmp_path, monkeypatch: pytest.MonkeyPatch
):
    def outside(cls):
        raise SetupError("setup installs into an AlphaAvatar package")

    monkeypatch.setattr(Installation, "running", classmethod(outside))
    assert await _setup(tmp_path).upgrade(OWNER) == {"upgrade": None, "problem": None}
