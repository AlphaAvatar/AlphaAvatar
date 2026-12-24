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
"""Where a configuration that does not check is at fault: each setting in the file loading read
it from (the bundle, a profile it places under a section and every bundle naming that profile,
or an override), at its key's line, with what is wrong, never its value; every file as it
was."""

from __future__ import annotations

import json
import os
from pathlib import Path
from unittest import mock

import pytest
from config_samples import LAYOUT, SECRETS

from alphaavatar.host.cli.app import main
from alphaavatar.host.version import __version__

BUNDLE = "configs/bundles/alpha.yaml"


def profile(section: str) -> str:
    return f"configs/profiles/alpha/{LAYOUT[section]}.yaml"


def contents(root: Path) -> dict[str, bytes]:
    return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def inserted(home: Path, file: str, after: str, line: str) -> int:
    """``line`` written below the first line ``after`` in ``file``: its line number."""
    path = home / file
    lines = path.read_text().splitlines(keepends=True)
    at = next(index for index, text in enumerate(lines) if text.rstrip("\n") == after) + 1
    path.write_text("".join([*lines[:at], f"{line}\n", *lines[at:]]))
    return at + 1


def removed(home: Path, file: str, line: str) -> int:
    """``line`` taken out of ``file``: the line number of the one above it."""
    path = home / file
    lines = path.read_text().splitlines(keepends=True)
    at = lines.index(f"{line}\n")
    path.write_text("".join([*lines[:at], *lines[at + 1 :]]))
    return at


# Each setting at fault: where it goes in, and where it is located (file, key, bundles naming
# the file through which reference), its line taken from the edit.
CASES = {
    # A section a profile fills, the profile named by two bundles.
    "profile": (
        lambda home: inserted(home, profile("voice"), "stt:", f"  model: {SECRETS['vdb']}"),
        ("voice.stt.model", profile("voice"), "stt.model", "profiles.voice", ["alpha", "beta"]),
    ),
    # The Avatar's identity, in the bundle itself.
    "bundle": (
        lambda home: inserted(home, BUNDLE, "avatar:", f"  surname: {SECRETS['vdb']}"),
        ("avatar.surname", BUNDLE, "avatar.surname", None, []),
    ),
    # The Host's section: its session backend's own settings.
    "host": (
        lambda home: inserted(
            home, profile("host"), "  init_config:", f"    api_secret: {SECRETS['vdb']}"
        ),
        (
            "host.rtc.init_config.api_secret",
            profile("host"),
            "rtc.init_config.api_secret",
            "profiles.host",
            ["alpha"],
        ),
    ),
    # A plugin's own settings, as its own schema validates them.
    "plugin": (
        lambda home: inserted(home, profile("router"), "  audio_activity:", "    enabled: true"),
        (
            "router.init_config.audio_activity.enabled",
            profile("router"),
            "init_config.audio_activity.enabled",
            "profiles.router",
            ["alpha"],
        ),
    ),
}


@pytest.fixture
def bundles(home: Path, capsys: pytest.CaptureFixture) -> Path:
    """Bundle alpha as `config init` writes it; beta naming alpha's voice profile."""
    with mock.patch.dict(os.environ, {"COLUMNS": "200"}):
        assert main(["config", "init", "alpha", "--avatar-id", "alpha"]) == 0
    beta = home / "configs/bundles/beta.yaml"
    beta.write_text(f"avatar:\n  id: beta\nprofiles:\n  voice: alpha/{LAYOUT['voice']}\n")
    capsys.readouterr()
    return home


@pytest.mark.parametrize("case", list(CASES))
def test_each_setting_at_fault_is_located_where_loading_read_it(
    bundles: Path, capsys: pytest.CaptureFixture, case: str
) -> None:
    edit, (location, file, key, reference, named) = CASES[case]
    line = edit(bundles)
    before = contents(bundles)

    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    with mock.patch.dict(os.environ, {"COLUMNS": "200"}):
        assert main(["config", "check", "alpha"]) == 2
    said = capsys.readouterr().err

    assert error["configuration"] is True
    (found,) = [origin for origin in error["origins"] if origin["location"] == location]
    assert (found["file"], found["key"], found["line"], found["written"]) == (file, key, line, True)
    assert (found["reference"], found["bundles"]) == (reference, named)
    assert found["problem"] == "is not a setting of this version"
    shown = "bundle alpha" if named == ["alpha"] else "bundles alpha, beta"
    for text in (
        f"configuration is not compatible with AlphaAvatar {__version__}; repair it:",
        f"    {file}\n",
        f"      line {line}  {key} is not a setting of this version\n",
        *([f"      {reference} of {shown}\n"] if reference else []),
    ):
        assert text in said, said
    # Never a value, and every file as it was.
    assert SECRETS["vdb"] not in said + json.dumps(error)
    assert contents(bundles) == before


def test_a_setting_not_written_is_located_at_the_key_nearest_it(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    line = removed(bundles, BUNDLE, "  id: alpha")
    assert main(["config", "check", "alpha", "--json"]) == 2
    (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
    assert (found["location"], found["file"], found["key"]) == ("avatar.id", BUNDLE, "avatar.id")
    assert (found["line"], found["written"], found["problem"]) == (
        line,
        False,
        "is required and not set",
    )


def test_an_override_is_located_in_no_file(bundles: Path, capsys: pytest.CaptureFixture) -> None:
    assert main(["config", "check", "alpha", "voice.stt.model=x", "--json"]) == 2
    (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
    assert (found["location"], found["file"], found["line"]) == ("voice.stt.model", None, None)


def test_what_is_not_installed_is_not_the_configurations(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """A selection no installed package serves fails the check, but the configuration as
    written is not at fault: nothing is to repair in a file; with a setting this version does
    not have beside it, that setting is named first."""
    path = bundles / profile("voice")
    path.write_text(path.read_text().replace("plugin: openai_segment", "plugin: elsewhere", 1))
    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    assert error["type"] == "MissingCapabilities"
    assert (error["configuration"], error["origins"]) == (False, [])

    # A setting this version does not have beside it: the configuration's own problem first.
    line = inserted(bundles, profile("voice"), "stt:", "  model_size: large")
    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    assert error["configuration"] is True
    assert [(o["location"], o["line"]) for o in error["origins"]] == [
        ("voice.stt.model_size", line)
    ]


def test_every_setting_at_fault_is_located_past_the_diagnostics_bound(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """The diagnostic names the first fields at fault; where to repair them names every one."""
    path = bundles / profile("voice")
    keys = [f"retired_{index}" for index in range(24)]
    path.write_text(path.read_text() + "".join(f"{key}: 1\n" for key in keys))
    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    assert len(error["fields"]) < len(keys)
    assert [origin["key"] for origin in error["origins"]] == keys


def test_every_setting_this_version_does_not_have_is_named_at_once(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """A section's setting and a part's own one this version does not have, refused in one
    check: loading goes on without each, so the parts' settings are read too, a value refused
    there named with them, and one round of repair takes them all; every file as it was."""
    section = inserted(bundles, profile("voice"), "stt:", "  model_size: large")
    plugin = inserted(bundles, profile("router"), "  audio_activity:", "    enabled: true")
    path = bundles / profile("memory")
    lines = path.read_text().splitlines(keepends=True)
    value = lines.index("    recall_num: 6\n") + 1
    path.write_text("".join(lines).replace("    recall_num: 6\n", "    recall_num: many\n"))
    before = contents(bundles)
    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    assert {o["location"]: (o["line"], o["problem"]) for o in error["origins"]} == {
        "voice.stt.model_size": (section, "is not a setting of this version"),
        "router.init_config.audio_activity.enabled": (plugin, "is not a setting of this version"),
        "memory.init_config.retrieval.recall_num": (value, "is not of the type it takes"),
    }
    assert contents(bundles) == before
