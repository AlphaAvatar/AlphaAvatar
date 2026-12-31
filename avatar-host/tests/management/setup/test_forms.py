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
import shutil
import sys
from pathlib import Path
from unittest import mock

import pytest
from opened_files import opened, recorded

# Imported first, as reading a bundle imports them: their import sets variables (Qt's, the
# library path) the environment guard would otherwise see a test change.
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs.template import create_bundle
from alphaavatar.host.service.management.api.schemas import SetupForm
from alphaavatar.host.service.management.components.configuration import ConfigurationService, files
from alphaavatar.host.service.management.components.operations import Operations
from alphaavatar.host.service.management.components.setup import (
    SetupService,
    service as setup_service,
)
from alphaavatar.host.service.management.components.sign_in import CHANGES
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.tools.setup import describe
from alphaavatar.host.workspace.schemas import ApplicationPaths

SECRET = "sk-stored-secret-value"
# The environment the Host began with, as its children start from it: no bytecode written.
ENVIRON = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    return paths


def _setup(paths: ApplicationPaths, environ: dict[str, str] = ENVIRON) -> SetupService:
    operations = Operations()
    configuration = ConfigurationService(paths, operations, environ=environ, changes=CHANGES)
    return SetupService(paths, operations, configuration, environ=environ)


def _edited(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert text.count(old) == 1, old
    path.write_text(text.replace(old, new), encoding="utf-8")


async def test_a_form_names_the_revision_of_each_file_read_and_where_each_credential_is(paths):
    files.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)  # As the API checks an answer before sending it.

    listed = files.list_configs(paths)
    revisions = {
        f"{kind}/{found['name']}": found["revision"]
        for kind in ("bundles", "profiles")
        for found in listed[kind]
    }
    assert {file["name"]: file["revision"] for file in form["files"]} == revisions
    needs = {need["name"]: need for need in form["needs"]}
    assert (needs["OPENAI_API_KEY"]["source"], needs["OPENAI_API_KEY"]["stored"]) == (
        "stored",
        True,
    )
    assert (needs["LIVEKIT_URL"]["source"], needs["LIVEKIT_URL"]["stored"]) == (None, False)
    assert form["bundle"] == "alpha" and SECRET not in json.dumps(form)


async def test_a_bundle_is_read_with_each_setting_it_refuses_left_out_and_located(paths):
    """A setting this version does not have and a value it refuses are each left out, the
    default in its place, and named where they are written, never by value; a refusal that
    cannot be left out (a required setting not written) still refuses the form."""
    voice = paths.configs.profiles_dir / "alpha/plugins/foundation/voice/main.yaml"
    runtime = paths.configs.profiles_dir / "alpha/agent/runtime/main.yaml"
    voice_text, runtime_text = voice.read_text(), runtime.read_text()
    _edited(voice, "stt:\n", "stt:\n  model_size: written-value\n")
    _edited(runtime, "max_model_steps: 6", "max_model_steps: many-written-steps")
    edited = {path: path.read_text() for path in (voice, runtime)}

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    profiles = "configs/profiles/alpha"
    assert sorted(form["refused"], key=lambda found: found["location"]) == [
        {
            "location": "runtime.engine.loop_limits.max_model_steps",
            "problem": "is not of the type it takes",
            "file": f"{profiles}/agent/runtime/main.yaml",
            "line": runtime_text.splitlines().index("    max_model_steps: 6") + 1,
        },
        {
            "location": "voice.stt.model_size",
            "problem": "is not a setting of this version",
            "file": f"{profiles}/plugins/foundation/voice/main.yaml",
            "line": voice_text.splitlines().index("stt:") + 2,
        },
    ]
    assert form["values"]["runtime"]["engine"]["loop_limits"]["max_model_steps"] == 6
    written = {tuple(key["path"]) for key in form["written"]}
    assert ("runtime", "engine", "loop_limits", "max_model_steps") in written
    answer = json.dumps(form)
    assert "written-value" not in answer and "many-written-steps" not in answer
    assert {path: path.read_text() for path in edited} == edited

    bundle = paths.configs.bundles_dir / "alpha.yaml"
    _edited(bundle, "  id: alpha\n", "")
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, "alpha")
    assert refused.value.code == "config_refused"
    # Named with those it left out, as a strict load names every setting at fault at once.
    located = sorted(origin["location"] for origin in refused.value.result["origins"])
    assert located == ["avatar.id", *sorted(found["location"] for found in form["refused"])]


async def test_a_file_saved_as_the_form_is_read_refuses_the_form(paths, monkeypatch):
    """Either revision may be the one read: the form is refused, never answered with one."""
    bundle = paths.configs.bundles_dir / "alpha.yaml"
    reading = setup_service.run_command

    async def saved_meanwhile(*arguments, **options):
        with bundle.open("a") as stream:
            stream.write("# Saved meanwhile.\n")
        return await reading(*arguments, **options)

    monkeypatch.setattr(setup_service, "run_command", saved_meanwhile)
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, "alpha")
    assert refused.value.code == "config_changed"
    assert refused.value.result["bundles/alpha"] == files.revision(bundle.read_bytes())


# Where a variable is held: the Host's environment (its own value, empty or blank), the .env
# file or the stored credentials (its own value).
HELD = {
    "set": {"environment": True, "env_file": True},
    "empty": {"environment": "", "env_file": True},
    "blank": {"environment": "  ", "env_file": True},
    "unset-env-file": {"env_file": True},
    "unset-stored": {"stored": True},
    "empty-nowhere-else": {"environment": ""},
}
# The header reading it, and how: Authorization or another, by interpolation or placeholder.
READING = {
    "authorization-interpolated": ("Authorization", "Bearer ${{oc.env:{}}}"),
    "authorization-placeholder": ("Authorization", "Bearer <{}>"),
    "x-token-interpolated": ("X-Token", "${{oc.env:{}}}"),
    "x-token-placeholder": ("X-Token", "<{}>"),
}
# Start reads it as a credential (an empty or blank value counting as unset, the next source's
# taking its place) by placeholder anywhere, and by interpolation in Authorization; an X-Token's
# interpolation reads an ordinary variable, as the environment holds it, empty or blank too,
# held nowhere else as well. Each case's source and state, a variable and a server of its own.
EXPECTED = (
    {("set", how): ("environment", "set") for how in READING}
    | {
        (where, how): ("env_file", "set")
        for where in ("empty", "blank", "unset-env-file")
        for how in READING
    }
    | {("unset-stored", how): ("stored", "set") for how in READING}
    | {
        ("empty", "x-token-interpolated"): ("environment", "blank"),
        ("blank", "x-token-interpolated"): ("environment", "blank"),
        ("empty-nowhere-else", "x-token-interpolated"): ("environment", "blank"),
    }
)
# One variable two servers read in an X-Token, by interpolation (``docs``) and by placeholder
# (``code``), where it is held: what the form says of each read, by source and state.
BOTH = {
    "set": [("environment", "set", ("docs", "code"))],
    "empty": [("environment", "blank", ("docs",)), ("env_file", "set", ("code",))],
    "blank": [("environment", "blank", ("docs",)), ("env_file", "set", ("code",))],
}
# What start sends: every server's headers.
SENT = """
import json, sys
from alphaavatar.host.configs import load_application, select_bundle
from alphaavatar.host.configs.credentials.sources import load_environment
from alphaavatar.host.workspace.schemas import ApplicationPaths
paths = ApplicationPaths.from_root(sys.argv[1])
settings = load_environment(paths=paths)
config = load_application(select_bundle(paths, "alpha", settings), (), settings)
print(json.dumps({n: s["headers"] for n, s in config.avatar.tools.mcp.servers.items()}))
"""


def _sent(paths: ApplicationPaths, environ: dict[str, str]) -> dict[str, dict[str, str]]:
    """Each server's headers as start sends them, loading the bundle in a process of its own as
    start does."""
    import subprocess

    run = subprocess.run(
        [sys.executable, "-B", "-c", SENT, str(paths.root)],
        env=environ,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def _variable(case: str) -> str:
    return "PAT_" + case.upper().replace("-", "_")


def _held(variable: str, where: str) -> dict[str, str]:
    """What each source holds of ``variable`` as ``where`` says: a value of its own, or one
    empty or blank."""
    return {
        source: f"{variable.lower()}-{source}" if held is True else held
        for source, held in HELD[where].items()
    }


def _reading(paths, tmp_path, reads) -> dict[str, str]:
    """The bundle's MCP servers, each reading one variable (``reads``: the server, the variable,
    where it is held, the header and how it reads it); the Host's environment, the .env file and
    the stored credentials holding each as its ``where`` says."""
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml"
    servers = "".join(
        f"    {server}:\n      url: https://mcp.invalid/{server}\n      headers:\n"
        f"        {header}: {text.format(variable)}\n"
        for server, variable, _, header, text in reads
    )
    _edited(tools, "  servers: {}\n", f"  servers:\n{servers}")
    held = {variable: _held(variable, where) for _, variable, where, _, _ in reads}
    env_file = tmp_path / "host.env"
    env_file.write_text(
        "".join(f"{v}={h['env_file']}\n" for v, h in held.items() if "env_file" in h)
    )
    stored = {v: h["stored"] for v, h in held.items() if "stored" in h}
    if stored:
        files.update_credentials(paths, stored, [])
    # The Host's own environment names no home: its children read the home it serves.
    environ = ENVIRON | {"ENV_FILE": str(env_file), "HOME": os.environ["HOME"]}
    environ |= {v: h["environment"] for v, h in held.items() if "environment" in h}
    return environ


async def test_a_form_says_where_start_reads_each_credential_and_what_it_holds(paths, tmp_path):
    """Credentials MCP servers' headers read, Authorization or another, by interpolation or
    placeholder, the Host's environment holding each, empty, blank or not at all, and the .env
    file or the stored credentials holding it too, each case a variable and a server of its own,
    in one bundle: the form says where start reads each value and whether that holds one, as
    start sends it; one variable two servers read, by interpolation and by placeholder, is said
    of each read as that read reads it, once where they read the same. Never a value, and every
    file as it was."""
    reads = [
        (f"{where}-{how}", _variable(f"{where}-{how}"), where, *READING[how])
        for where, how in EXPECTED
    ]
    reads += [
        (f"both-{where}-{server}", _variable(f"both-{where}"), where, "X-Token", text)
        for where in BOTH
        for server, text in (("docs", "${{oc.env:{}}}"), ("code", "<{}>"))
    ]
    environ = _reading(paths, tmp_path, reads)
    before = {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}

    form = await _setup(paths, environ).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    sent = _sent(paths, environ)  # As start sends each server's header.
    needs: dict[str, list[dict]] = {}
    for need in form["needs"]:
        needs.setdefault(need["name"], []).append(need)

    for (where, how), (source, state) in EXPECTED.items():
        case, (header, _) = f"{where}-{how}", READING[how]
        variable, held = _variable(case), _held(_variable(case), where)
        (found,) = needs[variable]
        assert (found["source"], found["state"]) == (source, state), case
        assert found["purpose"] == f"tools.mcp.servers.{case}.headers.{header}", case
        assert found["stored"] is ("stored" in held), case
        prefix = "Bearer " if header == "Authorization" else ""
        assert sent[case][header] == prefix + held[source], case
    for where, said in BOTH.items():
        variable, held = _variable(f"both-{where}"), _held(_variable(f"both-{where}"), where)
        found = needs[variable]  # Each once, as first read.
        assert {(n["source"], n["state"], frozenset(n["purpose"].split(", "))) for n in found} == {
            (
                source,
                state,
                frozenset(f"tools.mcp.servers.both-{where}-{s}.headers.X-Token" for s in uses),
            )
            for source, state, uses in said
        }, where
        assert len(found) == len(said) and all(not n["stored"] and n["required"] for n in found)
        for source, _, uses in said:
            assert all(sent[f"both-{where}-{s}"]["X-Token"] == held[source] for s in uses), where

    values = {value for _, v, where, _, _ in reads for value in _held(v, where).values()}
    assert not any(value.strip() and value in json.dumps(form) for value in values)
    assert {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()} == before


async def test_a_bundle_the_host_cannot_read_is_refused_as_unreadable_not_absent(paths):
    bundle = paths.configs.bundles_dir / "alpha.yaml"
    bundle.chmod(0)
    try:
        with pytest.raises(ManagementError) as refused:
            await _setup(paths).form(OWNER, "alpha")
    finally:
        bundle.chmod(0o644)
    assert refused.value.code == "unreadable"


async def test_a_bundle_linked_outside_the_home_is_refused_by_its_name(paths, tmp_path):
    """As start selects a bundle: one whose file is outside the home's bundles is refused by its
    name, never read. (One linked inside is read by the name it is chosen by: the links test.)"""
    bundles = paths.configs.bundles_dir
    real = tmp_path / "outside.yaml"
    real.write_bytes((bundles / "alpha.yaml").read_bytes())
    (bundles / "linked.yaml").symlink_to(real)

    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, "linked")
    assert refused.value.code == "invalid_name"


@pytest.mark.parametrize(
    ("name", "code"), [("absent", "not_found"), ("Not A Name", "invalid_name")]
)
async def test_a_form_of_no_bundle_is_refused_by_its_name(paths, name, code):
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, name)
    assert refused.value.code == code


def _state(root: Path) -> dict[str, object]:
    """Each file under ``root`` and each link: what a link names, a file's bytes."""
    return {
        str(path.relative_to(root)): os.readlink(path) if path.is_symlink() else path.read_bytes()
        for path in sorted(root.rglob("*"))
        if path.is_symlink() or path.is_file()
    }


async def test_a_file_shared_through_links_names_who_a_change_and_who_a_save_by_each_name_reach(
    paths,
):
    """beta's bundle file is a link to alpha's, gamma's a link to beta's; delta's voice profile
    a link to alpha's, beside it in its directory. Every bundle reading a file is named with it,
    whatever name each gives
    it; a name that is itself a link says what it leads to and who reads through it: a save by
    it replaces the link, so it reaches those alone, while changing the file it leads to
    reaches every reader. Reading changes nothing."""
    bundles, profiles = paths.configs.bundles_dir, paths.configs.profiles_dir
    (bundles / "beta.yaml").symlink_to("alpha.yaml")
    (bundles / "gamma.yaml").symlink_to("beta.yaml")
    voice, beside = "plugins/foundation/voice/main", "alpha/plugins/foundation/voice/delta"
    (profiles / f"{beside}.yaml").symlink_to("main.yaml")
    delta = f"avatar: {{id: delta}}\nprofiles: {{voice: {beside}}}\n"
    (bundles / "delta.yaml").write_text(delta)
    before = _state(paths.root)

    setup = _setup(paths)
    shared = {}
    for name in ("alpha", "beta", "gamma", "delta"):
        form = await setup.form(OWNER, name)
        shared[name] = {file["name"]: file for file in form["files"]}
    readers = ["alpha", "beta", "gamma"]
    alpha = shared["alpha"]["bundles/alpha"]
    assert alpha["bundles"] == readers
    assert alpha["link"] is None
    assert shared["alpha"][f"profiles/alpha/{voice}"]["bundles"] == [
        "alpha",
        "beta",
        "delta",
        "gamma",
    ]
    assert shared["beta"]["bundles/beta"]["bundles"] == readers
    assert shared["beta"]["bundles/beta"]["link"] == {
        "target": "bundles/alpha",
        "bundles": ["beta", "gamma"],
    }
    assert shared["gamma"]["bundles/gamma"]["link"] == {
        "target": "bundles/alpha",
        "bundles": ["gamma"],
    }
    profile = shared["delta"][f"profiles/{beside}"]
    assert profile["bundles"] == ["alpha", "beta", "delta", "gamma"]
    assert profile["link"] == {"target": f"profiles/alpha/{voice}", "bundles": ["delta"]}
    assert _state(paths.root) == before

    # A change of the file alpha names reaches every reader of it, as its form says.
    text = (bundles / "alpha.yaml").read_text()
    files.write_config(
        paths, "bundles", "alpha", f"{text}# Changed\n", files.revision(text.encode())
    )
    assert all((bundles / f"{name}.yaml").read_text().endswith("# Changed\n") for name in readers)

    # A save by beta's name replaces the link: it reaches beta and gamma, never alpha.
    changed = (bundles / "alpha.yaml").read_bytes()
    files.write_config(paths, "bundles", "beta", f"{text}# Beta's\n", files.revision(changed))
    assert not (bundles / "beta.yaml").is_symlink()
    assert (bundles / "alpha.yaml").read_bytes() == changed
    assert (bundles / "gamma.yaml").read_text().endswith("# Beta's\n")


# Profiles beside the bundle's own, by their names under other/, their text, and what each is:
# the section its directory names fitting or refusing it, or none where no section's holds it.
OTHERS = {
    "plugins/foundation/context/bare": ("plugin: default\n", ("context", "fits")),
    "plugins/foundation/loop/debug": ("log:\n  level: DEBUG\n", ("loop", "refused")),
    "host/host/debug": ("log:\n  level: DEBUG\n", ("host", "fits")),
    "plugins/perception/memory/empty": ("", ("memory", "fits")),
    "plugins/perception/memory": ("init_config: {}\n", None),
    "loose": ("plugin: default\n", None),
}


def _choices(form: dict) -> dict[str, dict]:
    return {choice["name"]: choice for choice in form["profiles"]}


def _fits(choice: dict) -> list[tuple[str, str]]:
    return [(fit["section"], fit["state"]) for fit in choice["fits"]]


async def test_each_profile_is_the_choice_of_the_section_whose_directory_holds_it(paths):
    """Every profile of the home, at its revision, with the bundles reading it, is the choice of
    the section whose directory holds it and of no other, whatever else its settings suit: one
    selecting an implementation several types have (``default``) fits the context alone in the
    context's directory; Host settings in the loop's are refused by the loop, never offered to
    the Host; an empty one is its section's defaults; one no section's directory holds, the old
    layout's name included, is no section's, never checked. Each of a bundle's own fits its
    section. The bundle's sections stay where they are; nothing is changed, no value
    answered."""
    files.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    for name, (text, _) in OTHERS.items():
        path = paths.configs.profiles_dir / f"other/{name}.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    create_bundle(paths, "beta", avatar_id="beta")
    context = "plugins/foundation/context/main"
    _edited(paths.configs.bundles_dir / "beta.yaml", f"beta/{context}", f"alpha/{context}")
    before = _state(paths.root)

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    listed = files.list_configs(paths)["profiles"]
    assert {name: choice["revision"] for name, choice in choices.items()} == {
        f"profiles/{profile['name']}": profile["revision"] for profile in listed
    }

    current = {s["file"]: s["section"] for s in form["sections"] if s["section"] != "avatar"}
    assert len(current) == 12 and all(file.startswith("profiles/alpha/") for file in current)
    for name, choice in choices.items():
        if name.startswith(("profiles/alpha/", "profiles/beta/")):
            own = current[name.replace("profiles/beta/", "profiles/alpha/")]
            assert (_fits(choice), choice["refused"], choice["problem"]) == (
                [(own, "loads")],
                [],
                None,
            )
    assert choices[f"profiles/alpha/{context}"]["bundles"] == ["alpha", "beta"]
    assert choices[f"profiles/beta/{context}"]["bundles"] == []
    for name, (_, placed) in OTHERS.items():
        choice = choices[f"profiles/other/{name}"]
        assert (choice["bundles"], choice["link"]) == ([], None)
        if placed is None:
            assert (choice["fits"], choice["refused"]) == ([], [])
            assert choice["problem"]["kind"] == "undetermined"
        elif placed[1] == "fits":
            assert (_fits(choice), choice["refused"], choice["problem"]) == (
                [(placed[0], "loads")],
                [],
                None,
            )
        else:
            assert (choice["fits"], [r["section"] for r in choice["refused"]]) == ([], [placed[0]])
    assert SECRET not in json.dumps(form)
    assert _state(paths.root) == before


async def test_a_profile_written_or_changed_by_hand_is_judged_by_what_it_holds_now(paths):
    """A profile made or edited by hand in the loop's directory is judged again by what it holds,
    at that revision: a copy of the loop's fits the loop; a key the loop's implementation does
    not read refuses it there, located by its file and line; rewritten with Host settings, the
    loop refuses it still, never offered to the Host, whose directory it is not in."""
    loop = paths.configs.profiles_dir / "alpha/plugins/foundation/loop/main.yaml"
    mine = paths.configs.profiles_dir / "mine/plugins/foundation/loop/mine.yaml"
    mine.parent.mkdir(parents=True)
    mine.write_bytes(loop.read_bytes())

    async def judged() -> dict:
        form = await _setup(paths).form(OWNER, "alpha")
        SetupForm.model_validate(form)
        choice = _choices(form)["profiles/mine/plugins/foundation/loop/mine"]
        assert choice["revision"] == files.revision(mine.read_bytes())
        return choice

    assert _fits(await judged()) == [("loop", "loads")]

    _edited(mine, "  trace:\n", "  unknown_key: 1\n  trace:\n")
    line = mine.read_text().splitlines().index("  unknown_key: 1") + 1
    choice = await judged()
    assert (choice["fits"], choice["problem"]) == ([], None)
    assert choice["refused"] == [
        {
            "section": "loop",
            "problems": [
                {
                    "location": "loop.init_config.unknown_key",
                    "problem": "is not a setting of this version",
                    "file": "configs/profiles/mine/plugins/foundation/loop/mine.yaml",
                    "line": line,
                }
            ],
        }
    ]

    mine.write_text("log:\n  level: DEBUG\n")
    choice = await judged()
    assert (choice["fits"], [r["section"] for r in choice["refused"]]) == ([], ["loop"])


# Profiles not read as one, by their names in bad/'s loop directory, and why each is no choice.
PROBLEMS = {
    "yaml": {"kind": "unreadable", "detail": "is not valid YAML", "line": 2},
    "list": {"kind": "unreadable", "detail": "must be a mapping", "line": None},
    "nested": {"kind": "unreadable", "detail": "names profiles; only bundles do", "line": None},
    "locked": {"kind": "unreadable", "detail": "cannot be read (Permission denied)", "line": None},
    "away": {"kind": "outside", "detail": None, "line": None},
    "across": {"kind": "outside", "detail": None, "line": None},
}


async def test_a_profile_not_read_as_one_or_leading_outside_is_named_and_spoils_no_other(
    paths, tmp_path
):
    """Each profile not read as one is named with why, the others read all the same: not YAML
    (at its line), not a mapping, naming profiles itself, not readable (no revision); one
    linked out of its own directory, out of the home or into another group's, is named so,
    never read, where it leads not answered; one linked within it is read, its link said; a
    selection no installed package serves fits, but not installed, its own settings unread."""
    profiles = paths.configs.profiles_dir
    bad = profiles / "bad/plugins/foundation/loop"
    bad.mkdir(parents=True)
    (bad / "yaml.yaml").write_text("plugin: [unclosed\n")
    (bad / "list.yaml").write_text("- plugin: default\n")
    (bad / "nested.yaml").write_text("profiles:\n  loop: alpha/plugins/foundation/loop/main\n")
    (bad / "locked.yaml").write_text("plugin: default\n")
    (bad / "locked.yaml").chmod(0)
    assert not os.access(bad / "locked.yaml", os.R_OK)  # Not as root, which reads it anyway.
    outside = tmp_path / "outside.yaml"
    outside.write_text("log:\n  level: DEBUG\n")
    (bad / "away.yaml").symlink_to(outside)
    (bad / "across.yaml").symlink_to(profiles / "alpha/plugins/foundation/loop/main.yaml")
    shutil.copy(profiles / "alpha/plugins/foundation/loop/main.yaml", bad / "real.yaml")
    (bad / "near.yaml").symlink_to("real.yaml")
    voice = profiles / "bad/plugins/foundation/voice/elsewhere.yaml"
    voice.parent.mkdir()
    voice.write_text("tts:\n  plugin: elsewhere\n")

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    loop = "profiles/bad/plugins/foundation/loop"
    problems = {name: choices[f"{loop}/{name}"]["problem"] for name in PROBLEMS}
    assert problems == PROBLEMS
    assert all(choices[f"{loop}/{name}"]["fits"] == [] for name in PROBLEMS)
    assert choices[f"{loop}/locked"]["revision"] is None
    assert str(outside) not in json.dumps(form)

    near = choices[f"{loop}/near"]
    assert (_fits(near), near["bundles"]) == ([("loop", "loads")], [])
    assert near["link"] == {"target": f"{loop}/real", "bundles": []}
    voice = choices["profiles/bad/plugins/foundation/voice/elsewhere"]
    assert _fits(voice) == [("voice", "not_installed")]
    (fit,) = voice["fits"]
    assert fit["selects"] == {"voice.tts.plugin": "elsewhere"}
    (unavailable,) = fit["unavailable"]
    assert (unavailable["location"], unavailable["implementation"]) == (
        "voice.tts.plugin",
        "elsewhere",
    )
    assert unavailable["missing"] is True
    assert all(need["location"].startswith("voice.") for need in fit["dependencies"])
    assert _fits(choices["profiles/alpha/plugins/foundation/loop/main"]) == [("loop", "loads")]


async def test_a_section_the_bundle_writes_itself_stays_so_and_a_profile_is_checked_in_it(paths):
    """A section written in the bundle itself stays its source; a profile is checked in its
    place, as in place of a referenced one: the loop's profile fits there. Another section's
    selection no installed package serves is that section's alone: the loop's still loads;
    the character's own profile, naming an implementation nothing here knows of, fits it but
    not installed, and stays the character's source all the same."""
    bundle = paths.configs.bundles_dir / "alpha.yaml"
    _edited(bundle, "  loop: alpha/plugins/foundation/loop/main\n", "")
    _edited(bundle, "\navatar:\n", "\nloop:\n  plugin: realtime\n\navatar:\n")
    character = paths.configs.profiles_dir / "alpha/plugins/perception/character/main.yaml"
    _edited(character, "plugin: null\n", "plugin: elsewhere\n")

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    sections = {s["section"]: s["file"] for s in form["sections"]}
    assert sections["loop"] == "bundles/alpha"
    assert sections["character"] == "profiles/alpha/plugins/perception/character/main"
    assert [part["location"] for part in form["unavailable"]] == ["character.plugin"]
    choices = _choices(form)
    loop = choices["profiles/alpha/plugins/foundation/loop/main"]
    assert (_fits(loop), loop["bundles"]) == ([("loop", "loads")], [])
    character = choices["profiles/alpha/plugins/perception/character/main"]
    assert (_fits(character), character["problem"]) == ([("character", "not_installed")], None)


async def test_a_profile_reading_a_credential_is_checked_with_it_never_answering_it(paths):
    """A tools profile whose MCP server reads a stored credential fits; one reading a variable
    nothing holds is refused at the header reading it, by the variable's name; no value is
    answered."""
    files.update_credentials(paths, {"GITHUB_PAT": SECRET}, [])
    tools = (paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml").read_text()
    mcp = paths.configs.profiles_dir / "mcp/plugins/tools/tools"
    mcp.mkdir(parents=True)
    for name, variable in (("held", "GITHUB_PAT"), ("unheld", "NOWHERE_PAT")):
        server = f"    docs:\n      url: https://mcp.invalid/\n      headers:\n        X-Token: <{variable}>\n"
        text = tools.replace("  servers: {}\n", f"  servers:\n{server}")
        (mcp / f"{name}.yaml").write_text(text)

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    assert _fits(choices["profiles/mcp/plugins/tools/tools/held"]) == [("tools", "loads")]
    unheld = choices["profiles/mcp/plugins/tools/tools/unheld"]
    assert unheld["fits"] == []
    ((section, problems),) = [(r["section"], r["problems"]) for r in unheld["refused"]]
    assert section == "tools"
    assert [p["location"] for p in problems] == ["tools.mcp.servers.docs.headers.X-Token"]
    assert "NOWHERE_PAT" in problems[0]["problem"]
    assert SECRET not in json.dumps(form)


async def test_a_profile_saved_as_the_form_is_read_refuses_the_form(paths, monkeypatch):
    """A profile the bundle does not read, saved meanwhile, refuses the form too: which revision
    was judged as a choice is not known."""
    other = paths.configs.profiles_dir / "other/loop.yaml"
    other.parent.mkdir()
    other.write_text("plugin: realtime\n")
    reading = setup_service.run_command

    async def saved_meanwhile(*arguments, **options):
        answer = await reading(*arguments, **options)
        other.write_text("plugin: realtime\n# Saved meanwhile.\n")
        return answer

    monkeypatch.setattr(setup_service, "run_command", saved_meanwhile)
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, "alpha")
    assert refused.value.code == "config_changed"
    assert refused.value.result["profiles/other/loop"] == files.revision(other.read_bytes())


# A variable the Host's environment holds empty and the .env file a level: an MCP profile reads
# it by placeholder (a credential, filled from the file: it loads), Host profiles by
# interpolation (an ordinary variable, read as it is, empty: refused), one checked before the
# MCP profile and one after, by the groups holding them (``profile_files`` sorts by name); and
# whether the bundle reads it too.
ISOLATION = {"in either order": False, "the bundle reading it too": True}
MCP, HOSTS = "b/plugins/tools/tools/mcp", ("a/host/host/before", "c/host/host/after")
SERVER = "  servers:\n    docs:\n      url: https://mcp.invalid/\n      headers:\n        X-Token: <TOKEN>\n"
# What a new start makes of the bundle with the overrides given: it loads, or the failure's type.
STARTED = """
import sys
from alphaavatar.host.configs import load_application, select_bundle
from alphaavatar.host.configs.credentials.sources import load_environment
from alphaavatar.host.workspace.schemas import ApplicationPaths
paths = ApplicationPaths.from_root(sys.argv[1])
settings = load_environment(paths=paths)
try:
    load_application(select_bundle(paths, "alpha", settings), sys.argv[2:], settings)
except Exception as error:
    print(type(error).__name__)
else:
    print("loads")
"""


def _started(paths: ApplicationPaths, environ: dict[str, str], *overrides: str) -> str:
    """What a new start makes of the bundle with ``overrides``, in a process of its own."""
    import subprocess

    run = subprocess.run(
        [sys.executable, "-B", "-c", STARTED, str(paths.root), *overrides],
        env=environ,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert run.returncode == 0, run.stderr
    return run.stdout.strip()


@pytest.mark.parametrize("case", list(ISOLATION))
async def test_each_profile_is_checked_as_a_new_start_reads_it_whatever_was_read_before(
    paths, tmp_path, case
):
    """Each profile is checked from the environment the Host began with, as a new start reads
    it: neither one checked before it nor the bundle's own read leaves the variable an MCP
    placeholder fills for a Host interpolation reading it as it is, the Host profiles checked
    before and after the MCP's refused alike; each as start, loading the bundle with it there,
    makes of it."""
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml"
    for name in (MCP, *HOSTS):
        (paths.configs.profiles_dir / name).parent.mkdir(parents=True, exist_ok=True)
    text = tools.read_text().replace("  servers: {}\n", SERVER)
    (paths.configs.profiles_dir / f"{MCP}.yaml").write_text(text)
    for host in HOSTS:
        (paths.configs.profiles_dir / f"{host}.yaml").write_text("log:\n  level: ${oc.env:TOKEN}\n")
    if ISOLATION[case]:
        _edited(tools, "  servers: {}\n", SERVER)
    (tmp_path / "host.env").write_text("TOKEN=INFO\n")
    environ = ENVIRON | {"ENV_FILE": str(tmp_path / "host.env"), "HOME": os.environ["HOME"]}
    environ["TOKEN"] = ""

    form = await _setup(paths, environ).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    assert _fits(choices[f"profiles/{MCP}"]) == [("tools", "loads")]
    for host in HOSTS:
        refused = choices[f"profiles/{host}"]
        assert (refused["fits"], [r["section"] for r in refused["refused"]]) == ([], ["host"]), host
        assert [p["location"] for p in refused["refused"][0]["problems"]] == ["host.log.level"]

    if not ISOLATION[case]:  # As a new start makes of each, the bundle loading it there.
        assert _started(paths, environ, f"profiles.tools={MCP}") == "loads"
        assert _started(paths, environ, f"profiles.host={HOSTS[1]}") == "ValidationError"


async def test_a_profile_linked_outside_the_home_is_never_opened_nor_given_a_revision(
    paths, tmp_path
):
    """A profile linked out of its own directory, out of the home or into another group's, is
    refused before anything reads it, as loading refuses it: neither the Host's scan of
    revisions nor the form's own read opens it, by its link or where it leads; it is
    ``outside``, its revision null, neither where it leads nor its contents' digest answered. A
    profile linked within its directory is read, its revision checked."""
    outside = tmp_path / "outside.yaml"
    outside.write_text("log:\n  level: DEBUG\n")
    host = paths.configs.profiles_dir / "alpha/host/host/main.yaml"
    mine = paths.configs.profiles_dir / "mine/host/host"  # The Host's directory: each is read.
    mine.mkdir(parents=True)
    (mine / "away.yaml").symlink_to(outside)
    (mine / "across.yaml").symlink_to(host)
    inside = mine / "real.yaml"
    inside.write_bytes(host.read_bytes() + b"# Mine\n")
    (mine / "near.yaml").symlink_to("real.yaml")

    with recorded() as scanned:  # The Host's own reads.
        form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    away, near = choices["profiles/mine/host/host/away"], choices["profiles/mine/host/host/near"]
    across = choices["profiles/mine/host/host/across"]
    for one in (away, across):
        assert (one["problem"]["kind"], one["revision"], one["fits"]) == ("outside", None, [])
    assert (_fits(near), near["revision"]) == (
        [("host", "loads")],
        files.revision(inside.read_bytes()),
    )
    answered = json.dumps(form)
    assert str(outside) not in answered and files.revision(outside.read_bytes()) not in answered
    assert opened(inside, scanned) and not opened(outside, scanned)

    # The form's own read, the child's, here: it opens the inside one only, too.
    with recorded() as read, mock.patch.dict(os.environ, {"ENV_FILE": str(tmp_path / "none.env")}):
        answer = describe._form({"home": str(paths.root), "bundle": "alpha"})
    problems = {c["name"]: c["problem"] for c in answer["profiles"]}
    assert problems["profiles/mine/host/host/away"]["kind"] == "outside"
    assert problems["profiles/mine/host/host/across"]["kind"] == "outside"
    assert opened(inside, read) and not opened(outside, read)


@pytest.mark.parametrize("meanwhile", [False, True])
async def test_a_bundle_naming_a_profile_linked_outside_is_refused_never_reading_it(
    paths, tmp_path, monkeypatch, meanwhile
):
    """Review of 96aee88c: the bundle's own profile a link outside the home's profiles, the form
    is refused as loading refuses it, and the Host's revisions of what it reads, before the read
    and after, never open where the link leads; nor, with a file saved meanwhile, do the
    revisions answered then hold anything of it: ``outside``, never its contents' digest."""
    host = paths.configs.profiles_dir / "alpha/host/host/main.yaml"
    outside = tmp_path / "outside.yaml"
    outside.write_bytes(host.read_bytes())
    host.unlink()
    host.symlink_to(outside)
    if meanwhile:
        bundle = paths.configs.bundles_dir / "alpha.yaml"
        reading = setup_service.run_command

        async def saved_meanwhile(*arguments, **options):
            with bundle.open("a") as stream:
                stream.write("# Saved meanwhile.\n")
            return await reading(*arguments, **options)

        monkeypatch.setattr(setup_service, "run_command", saved_meanwhile)

    with recorded() as names, pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, "alpha")
    assert refused.value.code == ("config_changed" if meanwhile else "config_refused")
    if meanwhile:
        assert refused.value.result["profiles/alpha/host/host/main"] == "outside"
    assert not opened(outside, names)
    assert files.revision(outside.read_bytes()) not in json.dumps(refused.value.result)


def test_a_check_puts_the_environment_back_as_it_found_it_whatever_happens(
    paths, tmp_path, monkeypatch
):
    """A profile's check loads from the environment start has before it loads a bundle, never
    the one the process holds as it begins, and puts that back after, whether the profile
    loads, is refused or the check fails otherwise: nothing it filled is there after it."""
    import yaml

    from alphaavatar.host.configs import select_bundle
    from alphaavatar.host.configs.credentials.sources import load_environment

    tools = (paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml").read_text()
    mcp = tools.replace("  servers: {}\n", SERVER)
    mcp_name, host_name = "mine/plugins/tools/tools/mcp", "mine/host/host/main"
    for name, text in ((mcp_name, mcp), (host_name, "log:\n  level: nowhere\n")):
        (paths.configs.profiles_dir / f"{name}.yaml").parent.mkdir(parents=True)
        (paths.configs.profiles_dir / f"{name}.yaml").write_text(text)
    (tmp_path / "host.env").write_text("TOKEN=INFO\n")
    with mock.patch.dict(os.environ, {"ENV_FILE": str(tmp_path / "host.env"), "TOKEN": ""}):
        settings = load_environment(paths=paths)
        reading = (settings, dict(os.environ))
        source = select_bundle(paths, "alpha", settings)
        os.environ["HELD"] = "before"  # Not start's: no check reads it.
        before = dict(os.environ)

        loads = describe._checked(source, reading, mcp_name, "tools", yaml.safe_load(mcp))
        assert (loads["state"], dict(os.environ)) == ("loads", before)  # TOKEN filled, then not.
        refused = describe._checked(source, reading, host_name, "host", {"log": {}})
        assert (refused["state"], dict(os.environ)) == ("refused", before)

        def failing(*arguments, **options):
            assert "HELD" not in os.environ and os.environ["TOKEN"] == ""
            os.environ["TOKEN"] = "filled"
            raise RuntimeError("not the configuration's")

        monkeypatch.setattr("alphaavatar.host.configs.load_application", failing)
        failed = describe._checked(source, reading, host_name, "host", {"log": {}})
        assert (failed["state"], failed["detail"]) == ("unchecked", "RuntimeError")
        assert dict(os.environ) == before


TOOLS = "alpha/plugins/tools/tools/main"


def _tools(paths: ApplicationPaths, headers: str, more: str = "") -> Path:
    """The tools profile written with one MCP server, its headers as given."""
    path = paths.configs.profiles_dir / f"{TOOLS}.yaml"
    path.write_text(
        "mcp:\n  plugin: default\n  servers:\n    docs:\n      url: https://mcp.invalid/\n"
        f"      headers:\n{headers}{more}",
        encoding="utf-8",
    )
    return path


async def test_c2c5115c_review_a_file_read_masks_what_the_modules_declare_whatever_its_name(paths):
    """The original file's text masks each value its modules declare a credential's (an MCP
    server's header, whatever it is called), though no credential this Host knows holds it,
    and shows a header that only names its credential; masked, it is not editable."""
    configuration = ConfigurationService(
        paths, Operations(), environ={**ENVIRON, "DOCS_SESSION": "set-elsewhere"}, changes=CHANGES
    )
    secret = "session-0042-not-a-known-key"
    _tools(
        paths, f'        X-Session: "{secret}"\n        X-Session-Name: ${{oc.env:DOCS_SESSION}}\n'
    )
    read = await configuration.read(OWNER, "profiles", TOOLS)
    assert secret not in json.dumps(read)
    assert "X-Session: '[redacted]'" in read["text"]
    assert "X-Session-Name: ${oc.env:DOCS_SESSION}" in read["text"]
    assert "url: https://mcp.invalid/" in read["text"]
    assert (read["editable"], read["problem"]) == (
        False,
        "It holds a credential's value: store it instead",
    )

    # Only names its credential: nothing masked, editable as written.
    written = _tools(paths, "        X-Session: ${oc.env:DOCS_SESSION}\n")
    read = await configuration.read(OWNER, "profiles", TOOLS)
    assert (read["text"], read["editable"]) == (written.read_text(encoding="utf-8"), True)


async def test_c2c5115c_review_a_file_whose_values_cannot_be_told_shows_none_and_is_not_edited(
    paths,
):
    """Where what its modules declare cannot be read (its bundle does not load, or no bundle
    reads it), no text of the file is shown but a credential's name alone; never editable."""
    configuration = ConfigurationService(paths, Operations(), environ=ENVIRON, changes=CHANGES)
    secret = "session-0042-not-a-known-key"
    _tools(paths, f'        X-Custom: "{secret}"\n', more="  refused_setting: 1\n")
    read = await configuration.read(OWNER, "profiles", TOOLS)
    assert secret not in json.dumps(read) and "mcp.invalid" not in read["text"]
    assert read["editable"] is False and "cannot be told here" in read["problem"]

    # A profile no bundle reads: the same.
    other = paths.configs.profiles_dir / "alpha/plugins/tools/tools/spare.yaml"
    other.write_text(f'mcp:\n  servers:\n    docs:\n      headers:\n        X: "{secret}"\n')
    read = await configuration.read(OWNER, "profiles", "alpha/plugins/tools/tools/spare")
    assert secret not in json.dumps(read) and read["editable"] is False
