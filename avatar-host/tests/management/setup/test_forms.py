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
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.tools.setup import describe
from alphaavatar.host.workspace import ApplicationPaths

SECRET = "sk-stored-secret-value"
# The environment the Host began with, as its children start from it: no bytecode written.
ENVIRON = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    return paths


def _setup(paths: ApplicationPaths, environ: dict[str, str] = ENVIRON) -> SetupService:
    return SetupService(
        paths, ConfigurationService(paths, Operations(), environ=environ), environ=environ
    )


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


async def test_a_bundle_that_does_not_load_is_refused_with_its_settings_located(paths):
    voice = paths.configs.profiles_dir / "alpha/plugins/foundation/voice.yaml"
    text = voice.read_text()
    edited = text.replace("stt:\n", "stt:\n  model_size: written-value\n", 1)
    voice.write_text(edited)

    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, "alpha")
    assert refused.value.code == "config_refused"
    (origin,) = refused.value.result["origins"]
    assert (origin["location"], origin["file"], origin["line"]) == (
        "voice.stt.model_size",
        "configs/profiles/alpha/plugins/foundation/voice.yaml",
        text.splitlines().index("stt:") + 2,
    )
    assert voice.read_text() == edited and "written-value" not in json.dumps(refused.value.result)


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


# What the Host's environment holds for the variable, and where else it is held.
HELD = {
    "set": {"environment": "gh-env", "env_file": "gh-file"},
    "empty": {"environment": "", "env_file": "gh-file"},
    "blank": {"environment": "  ", "env_file": "gh-file"},
    "unset-env-file": {"env_file": "gh-file"},
    "unset-stored": {"stored": "gh-stored"},
}
# The header reading it, and how: Authorization or another, by interpolation or placeholder.
READING = {
    "authorization-interpolated": ("Authorization", "Bearer ${oc.env:GITHUB_PAT}"),
    "authorization-placeholder": ("Authorization", "Bearer <GITHUB_PAT>"),
    "x-token-interpolated": ("X-Token", "${oc.env:GITHUB_PAT}"),
    "x-token-placeholder": ("X-Token", "<GITHUB_PAT>"),
}
# Start reads it as a credential (an empty or blank value counting as unset, the next source's
# taking its place) by placeholder anywhere, and by interpolation in Authorization; an X-Token's
# interpolation reads an ordinary variable, as the environment holds it, empty or blank too.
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
    }
)
# What start sends: a header of each variable.
SENT = """
import json, sys
from alphaavatar.host.configs import load_application, select_bundle
from alphaavatar.host.configs.credentials.sources import load_environment
from alphaavatar.host.workspace import ApplicationPaths
paths = ApplicationPaths.from_root(sys.argv[1])
settings = load_environment(paths=paths)
config = load_application(select_bundle(paths, "alpha", settings), (), settings)
print(json.dumps(config.avatar.tools.mcp.servers[sys.argv[2]]["headers"][sys.argv[3]]))
"""


def _sent(paths: ApplicationPaths, environ: dict[str, str], header: str, server="docs") -> str:
    """A server's header as start sends it, loading the bundle in a process of its own as start
    does."""
    import subprocess
    import sys

    run = subprocess.run(
        [sys.executable, "-B", "-c", SENT, str(paths.root), server, header],
        env=environ,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def _reading(paths, tmp_path, held, header, text, *more) -> dict[str, str]:
    """The bundle's MCP server reading the variable by ``header`` and ``text``, and as many
    others as ``more`` names, each by its name, header and text; the Host's environment, the
    .env file and the stored credentials holding it as ``held`` says."""
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools.yaml"
    servers = "".join(
        f"    {name}:\n      url: https://mcp.invalid/{name}\n      headers:\n"
        f"        {header}: {text}\n"
        for name, header, text in (("docs", header, text), *more)
    )
    _edited(tools, "  servers: {}\n", f"  servers:\n{servers}")
    env_file = tmp_path / "host.env"
    if "env_file" in held:
        env_file.write_text(f"GITHUB_PAT={held['env_file']}\n")
    if "stored" in held:
        files.update_credentials(paths, {"GITHUB_PAT": held["stored"]}, [])
    # The Host's own environment names no home: its children read the home it serves.
    environ = ENVIRON | {"ENV_FILE": str(env_file), "HOME": os.environ["HOME"]}
    if "environment" in held:
        environ["GITHUB_PAT"] = held["environment"]
    return environ


@pytest.mark.parametrize(
    ("where", "how"), list(EXPECTED), ids=[f"{where}-{how}" for where, how in EXPECTED]
)
async def test_a_form_says_where_start_reads_each_credential_and_what_it_holds(
    paths, tmp_path, where, how
):
    """A credential an MCP server's header reads, Authorization or another, by interpolation or
    placeholder, the Host's environment holding it, empty, blank or not at all, and the .env
    file or the stored credentials holding it too: the form says where start reads its value
    and whether that holds one, as start sends it; never a value, and every file as it was."""
    held, (header, text) = HELD[where], READING[how]
    environ = _reading(paths, tmp_path, held, header, text)
    before = {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}

    form = await _setup(paths, environ).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    needs = {need["name"]: need for need in form["needs"]}
    found = needs["GITHUB_PAT"]
    source, state = EXPECTED[where, how]
    assert found["source"] == source
    assert found["purpose"] == f"tools.mcp.servers.docs.headers.{header}"
    assert found["stored"] is ("stored" in held)
    assert not any(value.strip() and value in json.dumps(form) for value in held.values())
    assert {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()} == before

    # As start sends it: the value of the source the form names, holding one or not.
    prefix = "Bearer " if header == "Authorization" else ""
    assert _sent(paths, environ, header) == prefix + held[source]
    assert found["state"] == state


async def test_an_ordinary_variable_set_empty_and_held_nowhere_else_is_read_empty(paths, tmp_path):
    """An X-Token's interpolation reads an ordinary variable: set empty in the Host's
    environment and held nowhere else, the bundle loads, its header sent empty, and the form
    says so; no source holds a value it could have taken."""
    environ = _reading(paths, tmp_path, {"environment": ""}, *READING["x-token-interpolated"])
    form = await _setup(paths, environ).form(OWNER, "alpha")
    found = {need["name"]: need for need in form["needs"]}["GITHUB_PAT"]
    assert (found["source"], found["stored"]) == ("environment", False)
    assert _sent(paths, environ, "X-Token") == ""
    assert found["state"] == "blank"


# One variable two servers read, by interpolation and by placeholder, in a header other than
# Authorization: the Host's environment holding it, empty or blank, the .env file too; what the
# form says of each server's header, as start sends it.
BOTH = {
    "set": [("environment", "set", ("docs", "code"))],
    "empty": [("environment", "blank", ("docs",)), ("env_file", "set", ("code",))],
    "blank": [("environment", "blank", ("docs",)), ("env_file", "set", ("code",))],
}


@pytest.mark.parametrize("where", list(BOTH))
async def test_one_variable_read_two_ways_is_said_of_each_use_as_that_use_reads_it(
    paths, tmp_path, where
):
    """An ordinary interpolation reads the variable as the environment holds it, empty or blank
    too, before a placeholder's reading it as a credential fills it from the .env file: the form
    says each value read with the uses reading it, as start sends each; the variable once where
    they read the same. Never a value, and every file as it was."""
    held = HELD[where]
    environ = _reading(
        paths, tmp_path, held, *READING["x-token-interpolated"], ("code", "X-Token", "<GITHUB_PAT>")
    )
    before = {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}
    for source, _, uses in BOTH[where]:  # As start sends each server's header.
        assert all(_sent(paths, environ, "X-Token", server) == held[source] for server in uses)

    form = await _setup(paths, environ).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    found = [need for need in form["needs"] if need["name"] == "GITHUB_PAT"]
    assert {(n["source"], n["state"], frozenset(n["purpose"].split(", "))) for n in found} == {
        (source, state, frozenset(f"tools.mcp.servers.{s}.headers.X-Token" for s in uses))
        for source, state, uses in BOTH[where]
    }
    assert len(found) == len(BOTH[where])  # Each once, in the order first read.
    assert all(not need["stored"] and need["required"] for need in found)
    assert not any(value.strip() and value in json.dumps(form) for value in held.values())
    assert {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()} == before


async def test_a_bundle_whose_session_backend_is_not_installed_is_read_not_refused(paths):
    """The Host's session transport edited by hand to a backend no installed package declares:
    read, never a failure of the Host's, the selection named; every file as it was."""
    host = paths.configs.profiles_dir / "alpha/host/host.yaml"
    _edited(host, "  backend: livekit\n", "  backend: not_installed\n")
    before = {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()}

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    (unserved,) = form["unavailable"]
    assert (unserved["location"], unserved["module"], unserved["implementation"]) == (
        "host.rtc.backend",
        "host.rtc",
        "not_installed",
    )
    own = {tuple(found["path"]): found for found in form["settings"]}
    assert own[("host", "rtc", "init_config")]["available"] is False
    assert {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()} == before


async def test_a_bundle_the_host_cannot_read_is_refused_as_unreadable_not_absent(paths):
    bundle = paths.configs.bundles_dir / "alpha.yaml"
    bundle.chmod(0)
    try:
        with pytest.raises(ManagementError) as refused:
            await _setup(paths).form(OWNER, "alpha")
    finally:
        bundle.chmod(0o644)
    assert refused.value.code == "unreadable"


@pytest.mark.parametrize("target", ["outside", "inside"])
async def test_a_bundle_linked_outside_the_home_is_refused_one_inside_is_read(
    paths, tmp_path, target
):
    """As start selects a bundle: one whose file is outside the home's bundles is refused by its
    name, never read; one linked to another bundle there is read by the name it is chosen by."""
    bundles = paths.configs.bundles_dir
    real = bundles / "alpha.yaml"
    if target == "outside":
        real = tmp_path / "outside.yaml"
        real.write_bytes((bundles / "alpha.yaml").read_bytes())
    (bundles / "linked.yaml").symlink_to(real)

    if target == "outside":
        with pytest.raises(ManagementError) as refused:
            await _setup(paths).form(OWNER, "linked")
        assert refused.value.code == "invalid_name"
        return
    form = await _setup(paths).form(OWNER, "linked")
    shared = {file["name"]: file for file in form["files"]}["bundles/linked"]
    assert shared["bundles"] == ["alpha", "linked"]
    assert shared["link"] == {"target": "bundles/alpha", "bundles": ["linked"]}


@pytest.mark.parametrize(
    ("name", "code"), [("absent", "not_found"), ("Not A Name", "invalid_name")]
)
async def test_a_form_of_no_bundle_is_refused_by_its_name(paths, name, code):
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, name)
    assert refused.value.code == code


async def test_a_bundle_selecting_an_implementation_not_installed_is_read_not_refused(paths):
    """Edited by hand to select an implementation no installed package serves: read, never a
    failure of the Host's, that selection named; every file as it was."""
    voice = paths.configs.profiles_dir / "alpha/plugins/foundation/voice.yaml"
    _edited(voice, "  plugin: silero\n", "  plugin: nowhere\n")
    before = {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()}

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    (unserved,) = form["unavailable"]
    assert (unserved["location"], unserved["implementation"], unserved["missing"]) == (
        "voice.vad.plugin",
        "nowhere",
        True,
    )
    own = {tuple(found["path"]): found for found in form["settings"]}
    assert own[("voice", "vad", "init_config")]["available"] is False
    assert {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()} == before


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
    a link to alpha's. Every bundle reading a file is named with it, whatever name each gives
    it; a name that is itself a link says what it leads to and who reads through it: a save by
    it replaces the link, so it reaches those alone, while changing the file it leads to
    reaches every reader. Reading changes nothing."""
    bundles, profiles = paths.configs.bundles_dir, paths.configs.profiles_dir
    (bundles / "beta.yaml").symlink_to("alpha.yaml")
    (bundles / "gamma.yaml").symlink_to("beta.yaml")
    voice = "plugins/foundation/voice"
    (profiles / f"delta/{voice}.yaml").parent.mkdir(parents=True)
    (profiles / f"delta/{voice}.yaml").symlink_to(profiles / f"alpha/{voice}.yaml")
    delta = f"avatar: {{id: delta}}\nprofiles: {{voice: delta/{voice}}}\n"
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
    profile = shared["delta"][f"profiles/delta/{voice}"]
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


# Profiles beside the bundle's own, and the sections each fits (None: it says none).
OTHERS = {
    "bare": (
        "plugin: default\n",
        [(s, "loads") for s in ("context", "status", "router", "memory", "persona")],
    ),
    "host": ("log:\n  level: DEBUG\n", [("host", "loads")]),
    "empty": ("", None),
    "shared": ("init_config: {}\n", None),
}


def _choices(form: dict) -> dict[str, dict]:
    return {choice["name"]: choice for choice in form["profiles"]}


def _fits(choice: dict) -> list[tuple[str, str]]:
    return [(fit["section"], fit["state"]) for fit in choice["fits"]]


async def test_each_profile_is_a_choice_for_the_sections_it_says_it_fills_and_loads_in(paths):
    """Every profile of the home, at its revision, with the bundles reading it: each of a
    bundle's own fits its section alone, though another section's validates there too; one
    selecting an implementation several types have fits each it loads in; one writing nothing,
    or only what several sections have, which every one of them would take, fits none. The
    bundle's sections stay where they are; nothing is changed, no value answered."""
    files.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    (paths.configs.profiles_dir / "other").mkdir()
    for name, (text, _) in OTHERS.items():
        (paths.configs.profiles_dir / f"other/{name}.yaml").write_text(text)
    create_bundle(paths, "beta", avatar_id="beta")
    context = "plugins/foundation/context"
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
    for name, (_, fits) in OTHERS.items():
        choice = choices[f"profiles/other/{name}"]
        assert (choice["bundles"], choice["link"], choice["refused"]) == ([], None, [])
        if fits is None:
            assert (choice["fits"], choice["problem"]["kind"]) == ([], "undetermined")
        else:
            assert (_fits(choice), choice["problem"]) == (fits, None)
    assert SECRET not in json.dumps(form)
    assert _state(paths.root) == before


async def test_a_profile_written_or_changed_by_hand_is_judged_by_what_it_holds_now(paths):
    """A profile made or edited by hand is judged again by what it holds, at that revision: a
    copy of the loop's fits the loop; a key the loop's implementation does not read refuses it
    there, located by its file and line, with no other section to fit; rewritten with Host
    settings, it fits the Host alone."""
    loop = paths.configs.profiles_dir / "alpha/plugins/foundation/loop.yaml"
    mine = paths.configs.profiles_dir / "mine/loop.yaml"
    mine.parent.mkdir()
    mine.write_bytes(loop.read_bytes())

    async def judged() -> dict:
        form = await _setup(paths).form(OWNER, "alpha")
        SetupForm.model_validate(form)
        choice = _choices(form)["profiles/mine/loop"]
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
                    "file": "configs/profiles/mine/loop.yaml",
                    "line": line,
                }
            ],
        }
    ]

    mine.write_text("log:\n  level: DEBUG\n")
    assert _fits(await judged()) == [("host", "loads")]


# Profiles not read as one, by their names under bad/, and why each is no section's choice.
PROBLEMS = {
    "yaml": {"kind": "unreadable", "detail": "is not valid YAML", "line": 2},
    "list": {"kind": "unreadable", "detail": "must be a mapping", "line": None},
    "nested": {"kind": "unreadable", "detail": "names profiles; only bundles do", "line": None},
    "locked": {"kind": "unreadable", "detail": "cannot be read (Permission denied)", "line": None},
    "away": {"kind": "outside", "detail": None, "line": None},
}


async def test_a_profile_not_read_as_one_or_leading_outside_is_named_and_spoils_no_other(
    paths, tmp_path
):
    """Each profile not read as one is named with why, the others read all the same: not YAML
    (at its line), not a mapping, naming profiles itself, not readable (no revision); one
    linked outside the home's profiles is named so, never read, where it leads not answered;
    one linked inside is read, its link said; a selection no installed package serves fits,
    but not installed, its own settings unread."""
    profiles = paths.configs.profiles_dir
    bad = profiles / "bad"
    bad.mkdir()
    (bad / "yaml.yaml").write_text("plugin: [unclosed\n")
    (bad / "list.yaml").write_text("- plugin: default\n")
    (bad / "nested.yaml").write_text("profiles:\n  loop: alpha/plugins/foundation/loop\n")
    (bad / "locked.yaml").write_text("plugin: default\n")
    (bad / "locked.yaml").chmod(0)
    assert not os.access(bad / "locked.yaml", os.R_OK)  # Not as root, which reads it anyway.
    outside = tmp_path / "outside.yaml"
    outside.write_text("log:\n  level: DEBUG\n")
    (bad / "away.yaml").symlink_to(outside)
    (bad / "near.yaml").symlink_to(profiles / "alpha/plugins/foundation/loop.yaml")
    (bad / "voice.yaml").write_text("tts:\n  plugin: elsewhere\n")

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    problems = {name: choices[f"profiles/bad/{name}"]["problem"] for name in PROBLEMS}
    assert problems == PROBLEMS
    assert all(choices[f"profiles/bad/{name}"]["fits"] == [] for name in PROBLEMS)
    assert choices["profiles/bad/locked"]["revision"] is None
    assert str(outside) not in json.dumps(form)

    near = choices["profiles/bad/near"]
    assert (_fits(near), near["bundles"]) == ([("loop", "loads")], ["alpha"])
    assert near["link"] == {"target": "profiles/alpha/plugins/foundation/loop", "bundles": []}
    voice = choices["profiles/bad/voice"]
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
    assert _fits(choices["profiles/alpha/plugins/foundation/loop"]) == [("loop", "loads")]


async def test_a_section_the_bundle_writes_itself_stays_so_and_a_profile_is_checked_in_it(paths):
    """A section written in the bundle itself stays its source; a profile is checked in its
    place, as in place of a referenced one: the loop's profile fits there. Another section's
    selection no installed package serves is that section's alone: the loop's still loads;
    the character's own profile, naming an implementation nothing here knows of, says no
    section it fills, and stays the character's source all the same."""
    bundle = paths.configs.bundles_dir / "alpha.yaml"
    _edited(bundle, "  loop: alpha/plugins/foundation/loop\n", "")
    _edited(bundle, "\navatar:\n", "\nloop:\n  plugin: realtime\n\navatar:\n")
    character = paths.configs.profiles_dir / "alpha/plugins/perception/character.yaml"
    _edited(character, "plugin: null\n", "plugin: elsewhere\n")

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    sections = {s["section"]: s["file"] for s in form["sections"]}
    assert sections["loop"] == "bundles/alpha"
    assert sections["character"] == "profiles/alpha/plugins/perception/character"
    assert [part["location"] for part in form["unavailable"]] == ["character.plugin"]
    choices = _choices(form)
    loop = choices["profiles/alpha/plugins/foundation/loop"]
    assert (_fits(loop), loop["bundles"]) == ([("loop", "loads")], [])
    character = choices["profiles/alpha/plugins/perception/character"]
    assert (character["fits"], character["problem"]["kind"]) == ([], "undetermined")


async def test_a_profile_reading_a_credential_is_checked_with_it_never_answering_it(paths):
    """A tools profile whose MCP server reads a stored credential fits; one reading a variable
    nothing holds is refused at the header reading it, by the variable's name; no value is
    answered."""
    files.update_credentials(paths, {"GITHUB_PAT": SECRET}, [])
    tools = (paths.configs.profiles_dir / "alpha/plugins/tools/tools.yaml").read_text()
    (paths.configs.profiles_dir / "mcp").mkdir()
    for name, variable in (("held", "GITHUB_PAT"), ("unheld", "NOWHERE_PAT")):
        server = f"    docs:\n      url: https://mcp.invalid/\n      headers:\n        X-Token: <{variable}>\n"
        text = tools.replace("  servers: {}\n", f"  servers:\n{server}")
        (paths.configs.profiles_dir / f"mcp/{name}.yaml").write_text(text)

    form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    assert _fits(choices["profiles/mcp/held"]) == [("tools", "loads")]
    unheld = choices["profiles/mcp/unheld"]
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
# it by placeholder (a credential, filled from the file: it loads), a Host profile by
# interpolation (an ordinary variable, read as it is, empty: refused); by their names under
# mine/, in the order checked, and whether the bundle reads it too.
ISOLATION = {
    "the MCP profile first": ("a-mcp", "b-host", False),
    "the Host profile first": ("b-mcp", "a-host", False),
    "the bundle reading it too": ("a-mcp", "b-host", True),
}
SERVER = "  servers:\n    docs:\n      url: https://mcp.invalid/\n      headers:\n        X-Token: <TOKEN>\n"
# What a new start makes of the bundle with the overrides given: it loads, or the failure's type.
STARTED = """
import sys
from alphaavatar.host.configs import load_application, select_bundle
from alphaavatar.host.configs.credentials.sources import load_environment
from alphaavatar.host.workspace import ApplicationPaths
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
    placeholder fills for a Host interpolation reading it as it is, in either order; each
    checked as start, loading the bundle with it there, makes of it."""
    mcp, host, bundle_reads = ISOLATION[case]
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools.yaml"
    (paths.configs.profiles_dir / "mine").mkdir()
    text = tools.read_text().replace("  servers: {}\n", SERVER)
    (paths.configs.profiles_dir / f"mine/{mcp}.yaml").write_text(text)
    (paths.configs.profiles_dir / f"mine/{host}.yaml").write_text(
        "log:\n  level: ${oc.env:TOKEN}\n"
    )
    if bundle_reads:
        _edited(tools, "  servers: {}\n", SERVER)
    (tmp_path / "host.env").write_text("TOKEN=INFO\n")
    environ = ENVIRON | {"ENV_FILE": str(tmp_path / "host.env"), "HOME": os.environ["HOME"]}
    environ["TOKEN"] = ""

    form = await _setup(paths, environ).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    assert _fits(choices[f"profiles/mine/{mcp}"]) == [("tools", "loads")]
    refused = choices[f"profiles/mine/{host}"]
    assert (refused["fits"], [r["section"] for r in refused["refused"]]) == ([], ["host"])
    assert [p["location"] for p in refused["refused"][0]["problems"]] == ["host.log.level"]

    # As a new start makes of each, the bundle loading it there.
    assert _started(paths, environ, f"profiles.tools=mine/{mcp}") == "loads"
    assert _started(paths, environ, f"profiles.host=mine/{host}") == "ValidationError"


async def test_a_profile_linked_outside_the_home_is_never_opened_nor_given_a_revision(
    paths, tmp_path
):
    """A profile linked outside the home's profiles is refused before anything reads it, as
    loading refuses it: neither the Host's scan of revisions nor the form's own read opens it,
    by its link or where it leads; it is ``outside``, its revision null, neither where it leads
    nor its contents' digest answered. A profile linked inside is read, its revision checked."""
    outside = tmp_path / "outside.yaml"
    outside.write_text("log:\n  level: DEBUG\n")
    host = paths.configs.profiles_dir / "alpha/host/host.yaml"
    (paths.configs.profiles_dir / "mine").mkdir()
    (paths.configs.profiles_dir / "mine/away.yaml").symlink_to(outside)
    (paths.configs.profiles_dir / "mine/near.yaml").symlink_to(host)

    with recorded() as scanned:  # The Host's own reads.
        form = await _setup(paths).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    choices = _choices(form)
    away, near = choices["profiles/mine/away"], choices["profiles/mine/near"]
    assert (away["problem"]["kind"], away["revision"], away["fits"]) == ("outside", None, [])
    assert (_fits(near), near["revision"]) == (
        [("host", "loads")],
        files.revision(host.read_bytes()),
    )
    answered = json.dumps(form)
    assert str(outside) not in answered and files.revision(outside.read_bytes()) not in answered
    assert opened(host, scanned) and not opened(outside, scanned)

    # The form's own read, the child's, here: it opens the inside one only, too.
    with recorded() as read, mock.patch.dict(os.environ, {"ENV_FILE": str(tmp_path / "none.env")}):
        answer = describe._form({"home": str(paths.root), "bundle": "alpha"})
    assert {c["name"]: c["problem"] for c in answer["profiles"]}["profiles/mine/away"][
        "kind"
    ] == "outside"
    assert opened(host, read) and not opened(outside, read)


@pytest.mark.parametrize("meanwhile", [False, True])
async def test_a_bundle_naming_a_profile_linked_outside_is_refused_never_reading_it(
    paths, tmp_path, monkeypatch, meanwhile
):
    """Review of 96aee88c: the bundle's own profile a link outside the home's profiles, the form
    is refused as loading refuses it, and the Host's revisions of what it reads, before the read
    and after, never open where the link leads; nor, with a file saved meanwhile, do the
    revisions answered then hold anything of it: ``outside``, never its contents' digest."""
    host = paths.configs.profiles_dir / "alpha/host/host.yaml"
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
        assert refused.value.result["profiles/alpha/host/host"] == "outside"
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

    tools = (paths.configs.profiles_dir / "alpha/plugins/tools/tools.yaml").read_text()
    mcp = tools.replace("  servers: {}\n", SERVER)
    (paths.configs.profiles_dir / "mine").mkdir()
    (paths.configs.profiles_dir / "mine/mcp.yaml").write_text(mcp)
    (paths.configs.profiles_dir / "mine/host.yaml").write_text("log:\n  level: nowhere\n")
    (tmp_path / "host.env").write_text("TOKEN=INFO\n")
    with mock.patch.dict(os.environ, {"ENV_FILE": str(tmp_path / "host.env"), "TOKEN": ""}):
        settings = load_environment(paths=paths)
        reading = (settings, dict(os.environ))
        source = select_bundle(paths, "alpha", settings)
        os.environ["HELD"] = "before"  # Not start's: no check reads it.
        before = dict(os.environ)

        loads = describe._checked(source, reading, "mine/mcp", "tools", yaml.safe_load(mcp))
        assert (loads["state"], dict(os.environ)) == ("loads", before)  # TOKEN filled, then not.
        refused = describe._checked(source, reading, "mine/host", "host", {"log": {}})
        assert (refused["state"], dict(os.environ)) == ("refused", before)

        def failing(*arguments, **options):
            assert "HELD" not in os.environ and os.environ["TOKEN"] == ""
            os.environ["TOKEN"] = "filled"
            raise RuntimeError("not the configuration's")

        monkeypatch.setattr("alphaavatar.host.configs.load_application", failing)
        failed = describe._checked(source, reading, "mine/host", "host", {"log": {}})
        assert (failed["state"], failed["detail"]) == ("unchecked", "RuntimeError")
        assert dict(os.environ) == before
