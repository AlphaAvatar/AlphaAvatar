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

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from alphaavatar.host.tools.setup import additional, environment


class _Installation:
    """An installation as installing reads it: what current and the running Host are, where a
    plan's environment would be."""

    manifest = {"id": "base"}
    catalog: dict[str, Any] = {}

    def __init__(self, root: Path) -> None:
        self.prefix = root

    def current(self) -> Path:
        return self.prefix / "envs" / "old"

    def runs(self) -> Path:
        return self.current()

    def environment(self, plan: Any) -> Path:
        return self.prefix / "envs" / "new"

    def reusable(self, plan: Any) -> bool:
        return False


@pytest.fixture
def installing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Installing over stand-ins for the installation and its environments: what `install` was
    given, and the new environment described with a capability's local inference package
    missing."""
    seen: dict[str, Any] = {}
    plan = SimpleNamespace(artifacts=(), download_bytes=0, glibc=None, cpu=None)
    planned = (SimpleNamespace(root=tmp_path), _Installation(tmp_path), SimpleNamespace(own=True))
    monkeypatch.setattr(additional, "_planned", lambda request: (*planned, (), plan, plan))
    monkeypatch.setattr(environment, "check_machine", lambda found: None)
    monkeypatch.setattr(environment, "check_room", lambda installation, found: None)
    monkeypatch.setattr(environment, "holds", lambda installation, found: False)
    monkeypatch.setattr(environment, "check_native", lambda found, env: None)
    lacking = {"location": "persona.plugin (runner face)", "missing": ["face-package"]}
    described = {"unavailable": [], "dependencies": [lacking]}
    monkeypatch.setattr(environment, "describe_bundle", lambda found, asked, env: described)

    def install(installation: Any, found: Any, sources: Any, **given: Any) -> Path:
        seen.update(given)
        given["check"](installation.environment(found))
        return installation.environment(found)

    monkeypatch.setattr(environment, "install", install)
    return seen


def test_the_parts_alone_are_installed_never_the_local_inference_of_the_capabilities(
    installing: dict[str, Any], tmp_path: Path
) -> None:
    request = {"home": str(tmp_path), "bundle": "alpha", "save": {}, "stage": "parts"}
    result = additional.install_additional(request, lambda line: None)
    # No second stage, and a capability's package missing is the next stage's, not a refusal.
    assert installing["describe"] is None
    assert result["environment"] == "envs/new" and result["restart_required"] is True


def test_the_whole_is_installed_with_the_capabilities_and_checked_for_what_they_need(
    installing: dict[str, Any], tmp_path: Path
) -> None:
    request = {"home": str(tmp_path), "bundle": "alpha", "save": {}, "stage": "whole"}
    with pytest.raises(environment.SetupError, match="face-package"):
        additional.install_additional(request, lambda line: None)
    assert callable(installing["describe"])


def test_the_whole_plan_is_exact_for_the_capabilities_chosen_where_current_holds_the_parts(
    installing: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    whole = SimpleNamespace(artifacts=(1, 2, 3), download_bytes=30, glibc=None, cpu=None)
    monkeypatch.setattr(environment, "holds", lambda installation, found: True)
    monkeypatch.setattr(environment, "machine_problems", lambda glibc, cpu: [])
    monkeypatch.setattr(additional, "_whole", lambda installation, request, plan: whole)
    request = {"home": str(tmp_path), "bundle": "alpha", "save": {}, "plan": True}
    exact = additional.plan_additional(request | {"stage": "whole"})
    assert exact["local_inference_exact"] is True
    assert (exact["local_inference_packages"], exact["local_inference_up_to_bytes"]) == (3, 30)
    assert exact["needs_bytes"] == 120  # The room for what this stage installs
    # The parts' stage plans the parts: what the capabilities add stays the most they may.
    assert (
        additional.plan_additional(request | {"stage": "parts"})["local_inference_exact"] is False
    )


def test_installing_counts_the_room_its_plan_said_the_stage_needs(
    installing: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The parts' plan, the most the capabilities may add, and the exact whole current allows.
    parts = SimpleNamespace(artifacts=(), download_bytes=10, glibc=None, cpu=None)
    most = SimpleNamespace(artifacts=(), download_bytes=900, glibc=None, cpu=None)
    whole = SimpleNamespace(artifacts=(), download_bytes=30, glibc=None, cpu=None)
    planned = (SimpleNamespace(root=tmp_path), _Installation(tmp_path), SimpleNamespace(own=True))
    monkeypatch.setattr(additional, "_planned", lambda request: (*planned, (), parts, most))
    monkeypatch.setattr(additional, "_whole", lambda installation, request, plan: whole)
    counted: list[Any] = []
    monkeypatch.setattr(
        environment, "check_room", lambda installation, found: counted.append(found)
    )
    request = {"home": str(tmp_path), "bundle": "alpha", "save": {}}

    additional.install_additional(request | {"stage": "parts"}, lambda line: None)
    monkeypatch.setattr(environment, "holds", lambda installation, found: True)
    with pytest.raises(environment.SetupError):  # Its capability's package still missing
        additional.install_additional(request | {"stage": "whole"}, lambda line: None)
    monkeypatch.setattr(environment, "holds", lambda installation, found: False)
    with pytest.raises(environment.SetupError):
        additional.install_additional(request | {"stage": "whole"}, lambda line: None)
    assert counted == [parts, whole, most]


def test_33403078_review_installing_reports_the_packages_installed_as_their_count(
    installing: dict[str, Any], tmp_path: Path
) -> None:
    heard: list[dict[str, Any]] = []
    request = {"home": str(tmp_path), "bundle": "alpha", "save": {}, "stage": "parts"}
    additional.install_additional(request, heard.append)
    installing["installing"](128, 213, "numpy-2.3.whl")
    assert heard[-1] == {
        "count": {"completed": 128, "total": 213, "item": "numpy-2.3.whl", "unit": "packages"}
    }
