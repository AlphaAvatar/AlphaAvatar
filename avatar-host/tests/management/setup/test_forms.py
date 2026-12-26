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


def _setup(paths: ApplicationPaths) -> SetupService:
    return SetupService(
        paths, ConfigurationService(paths, Operations(), environ=ENVIRON), environ=ENVIRON
    )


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


@pytest.mark.parametrize(
    ("name", "code"), [("absent", "not_found"), ("Not A Name", "invalid_name")]
)
async def test_a_form_of_no_bundle_is_refused_by_its_name(paths, name, code):
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).form(OWNER, name)
    assert refused.value.code == code
