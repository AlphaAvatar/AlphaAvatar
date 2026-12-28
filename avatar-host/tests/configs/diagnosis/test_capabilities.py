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
"""config check names what each selection needs and lacks, by the setting that selects it."""

from __future__ import annotations

import json
import os
from importlib import metadata
from pathlib import Path
from unittest import mock

import pytest

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.cli.app import main

FACE = (
    "persona.plugin (runner alphaavatar.persona.face.analysis): "
    "alpha-avatar-plugins-persona[face]: insightface is not installed"
)


def check(capsys: pytest.CaptureFixture, *overrides: str) -> tuple[int, str]:
    # Wide: each diagnostic on one line; where a narrow one splits is the renderer's test.
    with mock.patch.dict(os.environ, {"COLUMNS": "1000"}):
        code = main(["config", "check", *overrides])
    output = capsys.readouterr()
    return code, output.out + output.err


def test_each_selection_is_checked_against_what_is_installed(
    tmp_path: Path, capsys: pytest.CaptureFixture
) -> None:
    assert main(["config", "init", "alpha", "--avatar-id", "alpha"]) == 0
    capsys.readouterr()
    real = metadata.distribution

    def without_insightface(name: str) -> metadata.Distribution:
        if name.lower() == "insightface":
            raise metadata.PackageNotFoundError(name)
        return real(name)

    with mock.patch.object(metadata, "distribution", without_insightface):
        code, output = check(capsys)
        assert code == 2 and FACE in output and "Selected capabilities miss packages" in output
        # A checkout is no installed package: nothing claims setup would install it.
        assert "alphaavatar setup" not in output
        # The runner that needs it is not planned once its processor is off.
        assert check(capsys, "persona.init_config.face.enabled=false")[0] == 0


def test_an_installed_package_says_which_missing_plugins_setup_installs(
    tmp_path: Path, capsys: pytest.CaptureFixture
) -> None:
    from alphaavatar.host.tools.setup.environment import Installation

    base = tmp_path / "prefix" / "versions" / "base-1"
    (base / "share" / "alphaavatar").mkdir(parents=True)
    plugins = {
        "loop": {"nowhere": "alpha-avatar-plugins-loop"},  # Offered by a setup choice.
        # No choice of an asked setup selects it; `setup <bundle>` installs it all the same.
        "tools.deepresearch": {"elsewhere": "alpha-avatar-plugins-deepresearch"},
        # Idle, with no server: selected all the same, so needed installed as any part.
        "tools.mcp": {"elsewhere": "alpha-avatar-plugins-mcp"},
    }
    (base / "share/alphaavatar/catalog.json").write_text(json.dumps({"plugins": plugins}))
    assert main(["config", "init", "alpha", "--avatar-id", "alpha"]) == 0
    capsys.readouterr()
    # The same selections as a file of their own: setup takes bundles alone.
    file = tmp_path / "avatar.json"
    home = {"home": str(tmp_path / "home")}
    file.write_text(json.dumps({"application": home, "avatar": {"id": "file"}}))
    selections = (
        "loop.plugin=nowhere",
        "tools.deepresearch.plugin=elsewhere",
        "tools.mcp.plugin=elsewhere",
        "router.plugin=x",
    )
    installed = Installation(base.parent.parent, base)
    with mock.patch.object(Installation, "running", return_value=installed):
        code, output = check(capsys, *selections)  # The default bundle, alpha
        assert code == 2
        filed, from_file = check(capsys, str(file), *selections)
        assert filed == 2
        main(["config", "check", "alpha", *selections, "--json"])
        failure = json.loads(capsys.readouterr().out)["error"]
    for location, name, package in (
        ("loop", "nowhere", "alpha-avatar-plugins-loop"),
        ("tools.deepresearch", "elsewhere", "alpha-avatar-plugins-deepresearch"),
        ("tools.mcp", "elsewhere", "alpha-avatar-plugins-mcp"),
    ):
        missing = f"{location}.plugin: no installed package provides {location} {name!r}"
        # For a bundle, the command that installs it; a file gets no command setup cannot run.
        assert f"{missing}; `alphaavatar setup alpha` installs it ({package})" in output
        assert f"{missing}; setup installs it for a bundle, not a file ({package})" in from_file
    not_offered = (
        "router.plugin: no installed package provides router 'x'; "
        "this release's `alphaavatar setup` does not offer it"
    )
    assert not_offered in output and not_offered in from_file
    assert "`alphaavatar setup " not in from_file
    # JSON: each problem with its parts, and the next step for the bundle checked.
    assert failure["type"] == "MissingCapabilities"
    assert failure["fields"] == [
        "loop.plugin",
        "router.plugin",
        "tools.deepresearch.plugin",
        "tools.mcp.plugin",
    ]
    assert failure["problems"][0] | {"line": None} == {
        "line": None,
        "location": "loop.plugin",
        "problem": "no installed package provides loop 'nowhere'",
        "package": "alpha-avatar-plugins-loop",
        "action": "`alphaavatar setup alpha` installs it",
        "variable": None,
    }
    assert failure["action"].startswith("Run `alphaavatar setup alpha` for what it installs")
    # What the check says setup installs, `setup <bundle>` plans from the same catalog.
    from alphaavatar.host.configs import load_selections, select_configuration
    from alphaavatar.host.tools.setup.choices import bundle_requirements

    selected = ["tools.deepresearch.plugin=elsewhere", "tools.mcp.plugin=elsewhere"]
    host, avatar = load_selections(select_configuration("alpha", selected), selected)
    found, unserved = bundle_requirements(host, avatar, plugins)
    assert avatar.tools.mcp.idle and found["alpha-avatar-plugins-mcp"] == "tools.mcp.plugin"
    assert found["alpha-avatar-plugins-deepresearch"] == "tools.deepresearch.plugin"
    assert not {"tools.deepresearch.plugin", "tools.mcp.plugin"} & set(unserved)


def test_the_next_step_naming_the_bundle_passes_the_output_boundary(
    tmp_path: Path, capsys: pytest.CaptureFixture
) -> None:
    """A fictional credential's value that is also the bundle's name: the next step that names
    the bundle hides it, as the problems and the diagnostic do."""
    from alphaavatar.host.tools.setup.environment import Installation

    base = tmp_path / "prefix" / "versions" / "base-1"
    (base / "share" / "alphaavatar").mkdir(parents=True)
    plugins = {"loop": {"nowhere": "alpha-avatar-plugins-loop"}}
    (base / "share/alphaavatar/catalog.json").write_text(json.dumps({"plugins": plugins}))
    name = "fictional-route-0042"
    assert main(["config", "init", name, "--avatar-id", "alpha"]) == 0
    capsys.readouterr()
    installed = Installation(base.parent.parent, base)
    environ = {"ROUTE_API_KEY": name, "COLUMNS": "1000"}
    with (
        mock.patch.object(Installation, "running", return_value=installed),
        mock.patch.dict(os.environ, environ),
    ):
        assert main(["config", "check", name, "loop.plugin=nowhere", "--json"]) == 2
        failure = json.loads(capsys.readouterr().out)["error"]
        assert main(["config", "check", name, "loop.plugin=nowhere"]) == 2
        text = capsys.readouterr().err
    assert failure["type"] == "MissingCapabilities"
    assert failure["action"].startswith("Run `alphaavatar setup [redacted]` for what it installs")
    assert failure["problems"][0]["action"] == "`alphaavatar setup [redacted]` installs it"
    assert name not in json.dumps(failure) and name not in text
