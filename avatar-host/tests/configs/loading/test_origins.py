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


# A file loading cannot read as configuration: what goes in it, the problem said of it, and the
# line the parser stopped at (None: no line to name). A secret on the broken line is never said.
VALUE = "has a value its YAML type cannot hold"
UNREADABLE = {
    "not YAML": (f"avatar: [ {SECRETS['vdb']}\n".encode(), "is not valid YAML", 2),
    "not a date": (b"avatar: {id: alpha}\ninvalid_date: 2026-13-01\n", VALUE, 2),
    "not an int": (
        f"avatar: {{id: alpha}}\nold_number: !!int {SECRETS['vdb']}\n".encode(),
        VALUE,
        2,
    ),
    # UTF-8 text holding a character YAML does not allow, refused before the parser starts.
    "a NUL": (
        f"avatar: {{id: alpha}}\nname: {SECRETS['vdb']}\x00\n".encode(),
        "is not valid YAML",
        2,
    ),
    "a vertical tab": (
        f"avatar: {{id: alpha}}\nname: {SECRETS['vdb']}\x0b\n".encode(),
        "is not valid YAML",
        2,
    ),
    "not UTF-8": (b"avatar:\n  id: \xff\n", "is not UTF-8 text", None),
    "not a mapping": (b"- avatar\n", "must be a mapping", None),
    "unreadable": (b"avatar: {id: alpha}\n", "cannot be read (Permission denied)", None),
}


@pytest.mark.parametrize("where", ["bundle", "profile"])
@pytest.mark.parametrize("fault", list(UNREADABLE))
def test_a_file_loading_cannot_read_is_named_to_repair(
    bundles: Path, capsys: pytest.CaptureFixture, where: str, fault: str
) -> None:
    """A bundle another than the default, or the profile it places under a section, that is not
    a configuration file at all: the configuration's own problem, the file named where it is
    (and, for the profile, the bundles naming it), at the line the parser stopped at; never a
    line of it. Every file as it was."""
    text, problem, line = UNREADABLE[fault]
    file = "configs/bundles/broken.yaml" if where == "bundle" else profile("voice")
    if where == "bundle":
        (bundles / "configs/bundles/alpha.yaml").rename(bundles / file)
    path = bundles / file
    path.write_bytes(text)
    if fault == "unreadable":
        path.chmod(0)
    target = "broken" if where == "bundle" else "beta"
    try:
        before = {p: p.stat().st_mtime_ns for p in bundles.rglob("*") if p.is_file()}
        assert main(["config", "check", target, "--json"]) == 2
        error = json.loads(capsys.readouterr().out)["error"]
        with mock.patch.dict(os.environ, {"COLUMNS": "200"}):
            assert main(["config", "check", target]) == 2
        said = capsys.readouterr().err
    finally:
        path.chmod(0o644)

    assert error["configuration"] is True
    (found,) = error["origins"]
    reference, named = ("profiles.voice", ["alpha", "beta"]) if where == "profile" else (None, [])
    assert (found["file"], found["line"], found["problem"]) == (file, line, problem)
    assert (found["key"], found["reference"], found["bundles"]) == (None, reference, named)
    at = f"line {line}  " if line else ""
    assert f"{at}the file {problem}\n" in said, said
    assert SECRETS["vdb"] not in said + json.dumps(error)
    assert {p: p.stat().st_mtime_ns for p in bundles.rglob("*") if p.is_file()} == before


def test_an_override_of_another_setting_leaves_the_file_where_it_is(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """An override sets its own path only: a setting it does not set, in the section it
    overrides elsewhere, is still where the profile holds it, with the bundles naming that."""
    line = inserted(bundles, profile("voice"), "stt:", "  model: retired")
    override = "voice.tts.init_config.speaker=ash"
    assert main(["config", "check", "alpha", override, "--json"]) == 2
    (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
    assert (found["location"], found["file"], found["line"]) == (
        "voice.stt.model",
        profile("voice"),
        line,
    )
    assert (found["reference"], found["bundles"]) == ("profiles.voice", ["alpha", "beta"])


@pytest.mark.parametrize(
    ("override", "location"),
    [
        ("voice.tts.init_config=5", "voice.tts.init_config"),
        ("voice.stt.plugin={}", "voice.stt.plugin"),
        ("voice.stt.plugin={bad: x}", "voice.stt.plugin"),
        ("voice.stt.plugin.bad=x", "voice.stt.plugin"),
    ],
    ids=["scalar", "empty-mapping", "mapping", "dotted"],
)
def test_an_override_replacing_a_node_holds_what_fails_under_it(
    bundles: Path, capsys: pytest.CaptureFixture, override: str, location: str
) -> None:
    """A value an override puts in place of a whole node, a mapping where the profile holds
    none included: a failure at it is the override's, in no file; one beside it is still the
    file's."""
    line = inserted(bundles, profile("voice"), "tts:", "  retired: 1")
    assert main(["config", "check", "alpha", override, "--json"]) == 2
    found = {o["location"]: o for o in json.loads(capsys.readouterr().out)["error"]["origins"]}
    assert (found[location]["file"], found[location]["line"]) == (None, None)
    assert (found["voice.tts.retired"]["file"], found["voice.tts.retired"]["line"]) == (
        profile("voice"),
        line,
    )


@pytest.mark.parametrize("target", ["bundle", "file"])
def test_an_override_that_does_not_read_is_named_by_its_place(
    bundles: Path, capsys: pytest.CaptureFixture, target: str
) -> None:
    """An override whose value is not YAML, or not one its type can hold: the configuration's,
    named by its place among the overrides, its setting and where its value stops; never the
    value. Every file as it was."""
    given = "alpha" if target == "bundle" else str(bundles / BUNDLE)
    before = contents(bundles)
    for overrides, message in (
        (
            ["voice.stt.init_config.model=["],
            "Override 1 (voice.stt.init_config.model) is not KEY=VALUE as the configuration "
            "reads it: its value stops at column 2",
        ),
        (
            [
                "voice.tts.init_config.speed=1.2",
                f"voice.stt.init_config.model=!!int {SECRETS['vdb']}",
            ],
            "Override 2 (voice.stt.init_config.model) is not KEY=VALUE as the configuration "
            "reads it",
        ),
    ):
        assert main(["config", "check", given, *overrides, "--json"]) == 2
        error = json.loads(capsys.readouterr().out)["error"]
        assert (error["type"], error["configuration"]) == ("ConfigReferenceError", True)
        assert error["diagnostic"].endswith(f"\n    {message}"), error["diagnostic"]
        assert SECRETS["vdb"] not in json.dumps(error)
    assert contents(bundles) == before


@pytest.mark.parametrize("unread", ["!!int {}", "{}\x00"], ids=["not-an-int", "a-nul"])
def test_a_bundle_that_does_not_read_leaves_the_others_located(
    bundles: Path, capsys: pytest.CaptureFixture, unread: str
) -> None:
    """Another bundle of the home that does not read: the setting at fault is still located in
    the profile, with the bundles naming it that do read; that one named by its own check."""
    line = inserted(bundles, profile("voice"), "stt:", "  model_size: large")
    broken = bundles / "configs/bundles/broken.yaml"
    broken.write_text(
        f"avatar: {{id: broken}}\nprofiles: {{voice: alpha/{LAYOUT['voice']}}}\n"
        f"old_number: {unread.format(SECRETS['vdb'])}\n"
    )
    before = contents(bundles)
    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    (found,) = error["origins"]
    assert (found["location"], found["file"], found["line"]) == (
        "voice.stt.model_size",
        profile("voice"),
        line,
    )
    assert found["bundles"] == ["alpha", "beta"]
    assert SECRETS["vdb"] not in json.dumps(error)
    assert contents(bundles) == before


def test_an_override_choosing_another_profile_locates_in_that_profile(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """``profiles.voice=<name>`` places that profile under the section: a setting at fault is
    there, the reference its override's, no bundle naming it."""
    name = "other/plugins/foundation/voice/main"
    other = bundles / f"configs/profiles/{name}.yaml"
    other.parent.mkdir(parents=True)
    other.write_text((bundles / profile("voice")).read_text())
    line = inserted(bundles, f"configs/profiles/{name}.yaml", "stt:", "  model: retired")
    assert main(["config", "check", "alpha", f"profiles.voice={name}", "--json"]) == 2
    (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
    assert (found["file"], found["line"]) == (f"configs/profiles/{name}.yaml", line)
    assert (found["reference"], found["bundles"]) == ("profiles.voice", [])


@pytest.mark.parametrize(
    ("suffix", "text", "problem"),
    [
        (".yaml", "a: " + "[" * 5000 + "]" * 5000 + "\n", "nests too deeply to read"),
        (".json", "[" * 200000 + "]" * 200000, "nests too deeply to read"),
        (".json", '{"a": ' + "1" * 5000 + "}", "has a number too long to read"),
    ],
    ids=["yaml-deep", "json-deep", "json-number"],
)
def test_a_file_given_its_parser_cannot_read_is_named(
    tmp_path: Path, capsys: pytest.CaptureFixture, suffix: str, text: str, problem: str
) -> None:
    """A configuration file given by its path that its parser gives up on, past what it can
    hold rather than at a place in it: the configuration's to repair, the file named."""
    path = tmp_path / f"avatar{suffix}"
    path.write_text(text)
    assert main(["config", "check", str(path), "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    assert error["configuration"] is True
    (found,) = error["origins"]
    assert (found["file"], found["line"], found["problem"]) == (str(path), None, problem)


def test_a_file_given_that_is_not_there_is_named(
    bundles: Path, tmp_path: Path, capsys: pytest.CaptureFixture
) -> None:
    """A configuration file given by its path that is not there: the configuration's to repair,
    named where it was given."""
    missing = tmp_path / "elsewhere" / "avatar.yaml"
    assert main(["config", "check", str(missing), "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    assert error["configuration"] is True
    (found,) = error["origins"]
    assert (found["file"], found["problem"]) == (
        str(missing),
        "cannot be read (No such file or directory)",
    )


@pytest.mark.parametrize("fault", ["setting", "file"])
def test_a_profile_reached_through_a_link_in_its_directory_names_every_bundle_reading_it(
    bundles: Path, capsys: pytest.CaptureFixture, fault: str
) -> None:
    """beta names a link beside alpha's voice profile, in the same directory: the same file, so
    what is at fault in it is named with both bundles, whichever is checked. gamma reaches it
    through a group directory linked to alpha's: out of its own directory, refused at its
    reference, and no reader of the file."""
    profiles = bundles / "configs/profiles"
    near = (bundles / profile("voice")).with_name("near.yaml")
    near.symlink_to("main.yaml")
    (profiles / "linked").symlink_to(profiles / "alpha", target_is_directory=True)
    for name, voice in (
        ("beta", f"alpha/{LAYOUT['voice'][:-4]}near"),
        ("gamma", f"linked/{LAYOUT['voice']}"),
    ):
        text = f"avatar:\n  id: {name}\nprofiles:\n  voice: {voice}\n"
        (bundles / f"configs/bundles/{name}.yaml").write_text(text)
    if fault == "setting":
        inserted(bundles, profile("voice"), "stt:", "  model_size: large")
    else:
        (bundles / profile("voice")).write_text("stt: [\n")

    for target in ("alpha", "beta"):
        assert main(["config", "check", target, "--json"]) == 2
        (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
        assert found["bundles"] == ["alpha", "beta"], target
    assert main(["config", "check", "gamma", "--json"]) == 2
    (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
    assert (found["location"], found["file"]) == ("profiles.voice", "configs/bundles/gamma.yaml")


def test_a_server_its_implementation_refuses_is_refused_where_it_is_written(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """MCP's servers, each as its implementation reads one (its ``settings``): one it refuses,
    here a URL holding a user and password, is refused as the configuration loads, before
    anything starts, located where it is written; neither its URL nor its header shown."""
    tools = bundles / profile("tools")
    text = tools.read_text()
    assert text.count("  servers: {}\n") == 1
    tools.write_text(
        text.replace(
            "  servers: {}\n",
            "  servers:\n    docs:\n"
            f"      url: https://user:{SECRETS['vdb']}@mcp.invalid/x\n"
            f"      headers: {{X-Signature: {SECRETS['MCP_DOCS_TOKEN']}}}\n",
        )
    )
    line = tools.read_text().splitlines().index("    docs:") + 1

    assert main(["config", "check", "alpha", "--json"]) == 2
    error = json.loads(capsys.readouterr().out)["error"]
    (found,) = error["origins"]
    assert (found["location"], found["file"], found["line"]) == (
        "tools.mcp.servers.docs",
        profile("tools"),
        line,
    )
    assert found["problem"] == "is not accepted by its check"
    assert not any(SECRETS[name] in json.dumps(error) for name in ("vdb", "MCP_DOCS_TOKEN"))


def test_an_init_config_its_implementation_takes_none_of_is_refused_as_the_bundle_loads(
    bundles: Path, capsys: pytest.CaptureFixture
) -> None:
    """MCP's implementation reads no ``init_config`` option, as its settings declare: with a
    server, so that MCP is created, one written is refused as the configuration loads, at its
    key, not once MCP is created."""
    tools = bundles / profile("tools")
    text = tools.read_text()
    mcp = text.index("\nmcp:\n")
    at = text.index("  init_config: {}\n", mcp)
    servers = "  servers: {}\n"
    assert text.count(servers) == 1
    text = f"{text[:at]}  init_config: {{depth: 1}}\n{text[at + len('  init_config: {}') + 1 :]}"
    tools.write_text(text.replace(servers, "  servers: {docs: {url: 'https://mcp.invalid/'}}\n"))
    line = tools.read_text()[: at + 1].count("\n") + 1

    assert main(["config", "check", "alpha", "--json"]) == 2
    (found,) = json.loads(capsys.readouterr().out)["error"]["origins"]
    assert (found["location"], found["file"], found["line"]) == (
        "tools.mcp.init_config.depth",
        profile("tools"),
        line,
    )
    assert found["problem"] == "is not a setting of this version"
