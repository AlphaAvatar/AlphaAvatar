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
# environment, which counts as unset, with the .env file's value.
HELD = {
    "env-file": {"env_file": "gh-file"},
    "stored": {"stored": "gh-stored"},
    "empty-in-the-environment": {"environment": "", "env_file": "gh-file"},
}


@pytest.mark.parametrize("held", list(HELD.values()), ids=list(HELD))
async def test_a_form_reads_the_credentials_its_bundle_names_as_start_reads_them(
    paths, tmp_path, held
):
    """A credential an MCP server's header interpolates, held where start reads it but not in
    the Host's environment: the form loads too; its value is nowhere in the form, and every
    file is as it was."""
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools.yaml"
    server = "    docs:\n      url: https://mcp.invalid/\n      headers:\n"
    _edited(
        tools,
        "  servers: {}\n",
        f"  servers:\n{server}        Authorization: Bearer ${{oc.env:GITHUB_PAT}}\n",
    )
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
    assert not any(value and value in json.dumps(form) for value in held.values())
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
    assert {file["name"]: file["bundles"] for file in form["files"]}["bundles/linked"] == ["linked"]


@pytest.mark.parametrize(
    ("name", "code"), [("absent", "not_found"), ("Not A Name", "invalid_name")]
)
async def test_a_form_of_no_bundle_is_refused_by_its_name(paths, name, code):
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, name)
    assert refused.value.code == code
