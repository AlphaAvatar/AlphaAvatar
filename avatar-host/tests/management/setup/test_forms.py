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
from pathlib import Path

import pytest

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


# Where a credential is held: only in the .env file, only stored, or set empty in the Host's
# environment, which counts as unset, with the .env file's value; and where a start reads it.
HELD = {
    "env-file": ({"env_file": "gh-file"}, "env_file"),
    "stored": ({"stored": "gh-stored"}, "stored"),
    "empty-in-the-environment": ({"environment": "", "env_file": "gh-file"}, "env_file"),
}
# The header reading it, and how: Authorization or another, by interpolation or placeholder.
# Set empty in the environment, a credential counts as unset where start fills it as one: an
# Authorization's interpolation, and a placeholder anywhere.
READING = {
    "authorization-interpolated": ("Authorization", "Bearer ${oc.env:GITHUB_PAT}"),
    "authorization-placeholder": ("Authorization", "Bearer <GITHUB_PAT>"),
    "x-token-interpolated": ("X-Token", "${oc.env:GITHUB_PAT}"),
    "x-token-placeholder": ("X-Token", "<GITHUB_PAT>"),
}
CASES = [
    pytest.param(held, source, header, text, id=f"{where}-{how}")
    for where, (held, source) in HELD.items()
    for how, (header, text) in READING.items()
    if where != "empty-in-the-environment" or how != "x-token-interpolated"
]


@pytest.mark.parametrize(("held", "source", "header", "text"), CASES)
async def test_a_form_reads_the_credentials_its_bundle_names_as_start_reads_them(
    paths, tmp_path, held, source, header, text
):
    """A credential an MCP server's header reads, Authorization or any other, by interpolation
    or placeholder, held where start reads it but not in the Host's environment: the form loads
    too, and needs it, for that header, where a start reads it; its value is nowhere in the form,
    and every file is as it was. (An X-Token's interpolation is an ordinary variable to start,
    as the configuration guide says: set empty in the environment, it is sent so.)"""
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools.yaml"
    server = "    docs:\n      url: https://mcp.invalid/\n      headers:\n"
    _edited(tools, "  servers: {}\n", f"  servers:\n{server}        {header}: {text}\n")
    env_file = tmp_path / "host.env"
    if "env_file" in held:
        env_file.write_text(f"GITHUB_PAT={held['env_file']}\n")
    if "stored" in held:
        files.update_credentials(paths, {"GITHUB_PAT": held["stored"]}, [])
    before = {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}

    # The Host's own environment names no home: its children read the home it serves.
    environ = ENVIRON | {"ENV_FILE": str(env_file), "HOME": os.environ["HOME"]}
    if "environment" in held:
        environ["GITHUB_PAT"] = held["environment"]
    form = await _setup(paths, environ).form(OWNER, "alpha")
    SetupForm.model_validate(form)
    assert list(form["values"]["tools"]["mcp"]["servers"]) == ["docs"]
    needs = {need["name"]: need for need in form["needs"]}
    assert (needs["GITHUB_PAT"]["source"], needs["GITHUB_PAT"]["purpose"]) == (
        source,
        f"tools.mcp.servers.docs.headers.{header}",
    )
    assert not any(value and value in json.dumps(form) for value in held.values())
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
