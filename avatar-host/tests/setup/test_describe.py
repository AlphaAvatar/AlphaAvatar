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
"""What setup asks the new environment: its installed packages describe a bundle, in an
interpreter of their own, JSON in and out."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.tools.setup.environment import (
    ConfigurationRefused,
    SetupError,
    describe_bundle,
)
from alphaavatar.host.workspace import ApplicationPaths

SECRET = "sk-openai-fictional-0042"


@pytest.fixture
def environment(tmp_path: Path) -> Path:
    """A new environment whose interpreter is this checkout's, which holds every package; it
    runs isolated, so ``-B`` keeps the checkout unwritten."""
    python = tmp_path / "env" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.write_text(f'#!/bin/sh\nexec "{sys.executable}" -B "$@"\n')
    python.chmod(0o755)
    return python.parents[1]


def test_a_new_bundle_is_described_by_names_never_values(environment: Path, tmp_path: Path) -> None:
    home = str(tmp_path / "home")
    request = {"home": home, "name": "alpha", "avatar_id": "alpha", "given": {}}
    answer = describe_bundle(environment, request, os.environ | {"OPENAI_API_KEY": SECRET})
    assert SECRET not in str(answer)
    assert "bundles/alpha.yaml" in answer["texts"]
    paths = [tuple(found["path"]) for found in answer["models"]]
    assert ("loop", "init_config", "model") in paths
    loop = answer["models"][paths.index(("loop", "init_config", "model"))]
    assert "openai" in [provider["name"] for provider in loop["providers"]]
    needs = {need["name"]: need for need in answer["needs"]}
    assert needs["OPENAI_API_KEY"]["required"] and needs["LIVEKIT_URL"]["required"]
    # Each capability its schema marks, with what it uses while on.
    switches = {".".join(found["path"]): found for found in answer["switches"]}
    env_memory = switches["memory.init_config.environment.enabled"]
    assert env_memory["value"] is True
    assert [model["task"] for model in env_memory["models"]] == ["memory.env_delta"]
    assert env_memory["credentials"] == [{"name": "GOOGLE_API_KEY", "required": False}]
    assert switches["persona.init_config.face.enabled"]["local"]  # Runs on this machine.
    # What the runners of the capabilities on require: the second stage of the installation.
    face = "alpha-avatar-plugins-persona[face]"
    assert face in {found["requirement"] for found in answer["requires"]}
    off = request | {"given": {"persona": {"init_config": {"face": {"enabled": False}}}}}
    answer = describe_bundle(environment, off, dict(os.environ))
    assert face not in {found["requirement"] for found in answer["requires"]}


def test_an_existing_bundle_is_described_by_the_credentials_its_parts_read(
    environment: Path, tmp_path: Path
) -> None:
    from alphaavatar.host.configs.template import create_bundle

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(
        paths, "alpha", avatar_id="alpha", given={"tools": {"deepresearch": {"plugin": None}}}
    )
    answer = describe_bundle(
        environment, {"home": str(paths.root), "bundle": "alpha"}, dict(os.environ)
    )
    names = {need["name"] for need in answer["needs"]}
    assert "OPENAI_API_KEY" in names and "TAVILY_API_KEY" not in names  # Off: it reads none.


def test_a_bundle_the_packages_refuse_is_refused_by_the_setting(
    environment: Path, tmp_path: Path
) -> None:
    given = {"voice": {"tts": {"init_config": {"speed": 9.0}}}}
    request = {
        "home": str(tmp_path / "home"),
        "name": "alpha",
        "avatar_id": "alpha",
        "given": given,
    }
    with pytest.raises(SetupError, match="The new environment refuses the bundle") as refused:
        describe_bundle(environment, request, dict(os.environ))
    assert "voice.tts.init_config.speed" in str(refused.value)


def test_a_mark_its_field_cannot_answer_refuses_the_bundle_by_its_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An installed implementation marking a setting it cannot answer, such as a switch that
    is no bool: nothing of the bundle is asked, and the field is named."""
    from pydantic import BaseModel, Field

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.setup_marks import SWITCH
    from alphaavatar.host.tools.setup.describe import switches
    from alphaavatar.plugins.memory.factory import MemoryPlugin

    class Settings(BaseModel):
        retention: str = Field(default="long", json_schema_extra=SWITCH)

    monkeypatch.setattr(MemoryPlugin, "settings", lambda self, value: Settings())
    with pytest.raises(ValueError, match="memory.init_config.retention: a switch is a bool"):
        switches(AvatarConfig.model_validate({"avatar": {"id": "alpha"}}))


def test_an_upgrade_reads_a_bundle_without_the_settings_this_version_does_not_have(
    environment: Path, tmp_path: Path
) -> None:
    """As an upgrade asks: a section's setting and a part's own one this version does not have
    are left out and named, the runners and what they require those of the bundle without
    them; once installed, every selection is, and the runners are counted as config check
    counts them. Asked otherwise, the bundle is refused, where it is written; its files stay."""
    from config_samples import LAYOUT

    from alphaavatar.host.configs.template import create_bundle

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    request = {"home": str(paths.root), "bundle": "alpha", "left_out": True, "installed": True}
    plain = describe_bundle(environment, request, dict(os.environ))
    assert plain["left_out"] == [] and plain["runners"] > 0

    profiles = paths.root / "configs" / "profiles" / "alpha"
    for section, old, new in (
        ("voice", "stt:\n", "stt:\n  model_size: large\n"),
        ("memory", "init_config:\n", "init_config:\n  recall_depth: 3\n"),
    ):
        path = profiles / f"{LAYOUT[section]}.yaml"
        path.write_text(path.read_text().replace(old, new, 1))
    before = {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()}

    answer = describe_bundle(environment, request, dict(os.environ))
    assert answer["left_out"] == ["voice.stt.model_size", "memory.init_config.recall_depth"]
    assert (answer["requires"], answer["runners"]) == (plain["requires"], plain["runners"])
    with pytest.raises(ConfigurationRefused) as refused:
        describe_bundle(environment, {"home": str(paths.root), "bundle": "alpha"}, {**os.environ})
    origins = [origin["location"] for origin in refused.value.described["origins"]]
    assert "voice.stt.model_size" in origins
    assert {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()} == before


def test_installed_an_upgrade_finds_a_package_its_settings_need_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The installation's check: what the bundle's settings select must be installed, read as
    the upgrade planned from them; describing alone asks nothing of what is installed."""
    from alphaavatar.host.configs import capabilities
    from alphaavatar.host.configs.capabilities import MissingCapabilities
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    monkeypatch.setattr(
        capabilities, "missing_requirements", lambda found: {found.needs[0]: ["not installed"]}
    )
    request = {"home": str(paths.root), "bundle": "alpha", "left_out": True}
    assert "runners" not in describe(request)
    with pytest.raises(MissingCapabilities, match="miss packages"):
        describe(request | {"installed": True})
