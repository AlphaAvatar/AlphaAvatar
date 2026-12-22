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
from alphaavatar.host.cli.commands.setup import _described
from alphaavatar.host.tools.setup.environment import SetupError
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
    answer = _described(environment, request, os.environ | {"OPENAI_API_KEY": SECRET})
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
    environment = switches["memory.init_config.environment.enabled"]
    assert environment["value"] is True
    assert [model["task"] for model in environment["models"]] == ["memory.env_delta"]
    assert environment["credentials"] == [{"name": "GOOGLE_API_KEY", "required": False}]
    assert switches["persona.init_config.face.enabled"]["local"]  # Runs on this machine.


def test_an_existing_bundle_is_described_by_the_credentials_its_parts_read(
    environment: Path, tmp_path: Path
) -> None:
    from alphaavatar.host.configs.template import create_bundle

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(
        paths, "alpha", avatar_id="alpha", given={"tools": {"deepresearch": {"plugin": None}}}
    )
    answer = _described(environment, {"home": str(paths.root), "bundle": "alpha"}, dict(os.environ))
    names = {need["name"] for need in answer["needs"]}
    assert "OPENAI_API_KEY" in names and "TAVILY_API_KEY" not in names  # Off: it reads none.


def test_a_bundle_the_packages_refuse_is_refused_by_the_setting(
    environment: Path, tmp_path: Path
) -> None:
    given = {"voice": {"tts": {"speed": 9.0}}}
    request = {
        "home": str(tmp_path / "home"),
        "name": "alpha",
        "avatar_id": "alpha",
        "given": given,
    }
    with pytest.raises(SetupError, match="The new environment refuses the bundle") as refused:
        _described(environment, request, dict(os.environ))
    assert "voice.tts.speed" in str(refused.value)
