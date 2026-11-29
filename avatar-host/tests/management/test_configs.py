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
"""Configuration files and stored credentials through the management service."""

from __future__ import annotations

import os
from pathlib import Path
from unittest import mock

import pytest

# Imported first, as loading the reference bundle imports them: their import sets variables
# (Qt's, the library path) the environment guard would otherwise see a test change.
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs.credentials import read_stored
from alphaavatar.host.service.management import configs
from alphaavatar.host.service.management.operations import ManagementError
from alphaavatar.host.workspace import ApplicationPaths

SECRET = "sk-stored-secret-value"


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def test_a_created_bundle_is_listed_read_and_saved_over_its_own_revision(paths):
    created = configs.create_bundle(paths, "demo", "demo")
    assert created["default_bundle"] == "demo" and "demo/host/host" in created["profiles"]
    listed = configs.list_configs(paths)
    assert listed["default_bundle"] == "demo" and [b["name"] for b in listed["bundles"]] == ["demo"]

    read = configs.read_config(paths, "profiles", "demo/host/host", str)
    saved = configs.write_config(
        paths, "profiles", "demo/host/host", read["text"] + "# saved\n", read["revision"]
    )
    assert saved["revision"] != read["revision"]
    with pytest.raises(ManagementError) as refused:  # Saved meanwhile: never overwritten
        configs.write_config(paths, "profiles", "demo/host/host", "{}\n", read["revision"])
    assert refused.value.code == "revision_conflict" and refused.value.result == saved["revision"]
    with pytest.raises(ManagementError) as refused:
        configs.write_config(paths, "bundles", "demo", "{}\n", None)
    assert refused.value.code == "exists"
    with pytest.raises(ManagementError) as refused:
        configs.create_bundle(paths, "demo", "demo")
    assert refused.value.code == "exists"

    assert configs.set_default(paths, "demo") == {"default_bundle": "demo"}
    with pytest.raises(ManagementError) as refused:
        configs.set_default(paths, "absent")
    assert refused.value.code == "not_found"


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("a: [\n", "at line 2, column 1"),
        ("- a list\n", "holds a mapping"),
        ("a: " + "x" * configs.MAX_TEXT + "\n", "Larger than"),
    ],
)
def test_only_a_yaml_mapping_is_saved_and_a_syntax_error_says_where(paths, text, said):
    with pytest.raises(ManagementError, match=said) as refused:
        configs.write_config(paths, "bundles", "new", text, None)
    assert refused.value.code == "invalid_config_text"
    assert not (paths.configs.bundles_dir / "new.yaml").exists()


@pytest.mark.parametrize(
    ("kind", "name"), [("bundles", "../x"), ("profiles", "a/../../b"), ("other", "a")]
)
def test_a_name_never_reaches_outside_its_directory(paths, kind, name):
    with pytest.raises(ManagementError):
        configs.write_config(paths, kind, name, "{}\n", None)


def test_a_credential_held_inline_is_masked_and_the_file_not_editable(paths):
    configs.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    path = paths.configs.bundles_dir / "inline.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(f"loop:\n  api_key: {SECRET}\n")
    read = configs.read_config(
        paths, "bundles", "inline", configs.scrubber(paths, {}, patterns=False)
    )
    assert SECRET not in read["text"] and configs.MASK in read["text"]
    assert read["editable"] is False and read["problem"]


def test_credentials_say_where_each_comes_from_and_never_their_values(paths, tmp_path):
    env_file = tmp_path / "credentials.env"
    env_file.write_text("ANTHROPIC_API_KEY=from-the-file\n")
    environ = {"ENV_FILE": str(env_file), "GOOGLE_API_KEY": "from-the-environment"}
    configs.update_credentials(paths, {"OPENAI_API_KEY": SECRET, "GOOGLE_API_KEY": "stored"}, [])

    found = configs.credentials(paths, environ)
    sources = {item["name"]: item["source"] for item in found["credentials"]}
    assert sources["GOOGLE_API_KEY"] == "environment"  # Read first, as loading reads it
    assert sources["ANTHROPIC_API_KEY"] == "env_file"
    assert sources["OPENAI_API_KEY"] == "stored" and sources["TAVILY_API_KEY"] is None
    assert found["stored_changed_at"] is not None
    assert SECRET not in str(found) and "from-the-file" not in str(found)


def test_storing_and_removing_commit_together_or_not_at_all(paths):
    configs.update_credentials(paths, {"OPENAI_API_KEY": SECRET, "TAVILY_API_KEY": "tavily"}, [])
    configs.update_credentials(paths, {"QDRANT_URL": "http://qdrant"}, ["TAVILY_API_KEY"])
    assert read_stored(paths).credentials == {
        "OPENAI_API_KEY": SECRET,
        "QDRANT_URL": "http://qdrant",
    }

    for values, remove in (({"BAD": "a\nb"}, ["OPENAI_API_KEY"]), ({}, ["NOT_STORED"]), ({}, [])):
        with pytest.raises(ManagementError):
            configs.update_credentials(paths, values, remove)
    assert read_stored(paths).credentials == {
        "OPENAI_API_KEY": SECRET,
        "QDRANT_URL": "http://qdrant",
    }
    assert len(list(paths.settings_dir.glob("credentials-*.env"))) == 1  # None left behind


def test_the_scrubber_masks_known_values_and_keeps_the_rest(paths):
    configs.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    with mock.patch.dict(os.environ, {}, clear=False):
        scrub = configs.scrubber(
            paths, {"MY_SERVICE_TOKEN": "token-value-1234", "PATH": "/usr/bin"}
        )
    text = scrub(f"key {SECRET} token token-value-1234 path /usr/bin")
    assert SECRET not in text and "token-value-1234" not in text and "/usr/bin" in text


def test_a_credential_written_only_in_the_file_is_masked_too(paths):
    path = paths.configs.profiles_dir / "demo" / "loop.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(
        "init_config:\n  api_key: sk-only-written-here\n  api_key_env: OPENAI_API_KEY\n"
        "servers:\n  gh:\n    headers:\n      Authorization: Bearer <GITHUB_PAT>\n"
    )
    read = configs.read_config(
        paths, "profiles", "demo/loop", configs.scrubber(paths, {}, patterns=False)
    )
    assert "sk-only-written-here" not in read["text"] and read["editable"] is False
    assert "OPENAI_API_KEY" in read["text"] and "<GITHUB_PAT>" in read["text"]  # Names stay


def test_a_crlf_file_saves_over_the_revision_it_was_read_at(paths):
    path = paths.configs.bundles_dir / "crlf.yaml"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"avatar:\r\n  id: crlf\r\n")
    read = configs.read_config(paths, "bundles", "crlf", str)
    assert read["revision"] == configs.revision(path.read_bytes()) and "\r\n" in read["text"]
    assert configs.current_files(paths, {"bundles/crlf": read["revision"]}) == {
        "bundles/crlf": read["revision"]  # Unchanged: no restart required
    }
    saved = configs.write_config(paths, "bundles", "crlf", read["text"], read["revision"])
    assert (
        saved["revision"] == read["revision"] and path.read_bytes() == b"avatar:\r\n  id: crlf\r\n"
    )


def test_the_files_a_load_read_are_what_it_records_overrides_included(paths):
    from alphaavatar.host.configs import ConfigSource, load_application

    configs.create_bundle(paths, "demo", "demo")
    other = paths.configs.profiles_dir / "other" / "voice.yaml"
    other.parent.mkdir(parents=True)
    other.write_bytes(
        (paths.configs.profiles_dir / "demo/plugins/foundation/voice.yaml").read_bytes()
    )
    overrides = ["profiles.voice=other/voice"]
    files = {}
    source = ConfigSource(paths.configs.bundles_dir / "demo.yaml", "demo", home=paths.root)
    load_application(source, overrides, files=files)

    read = configs.files_read(paths, files)
    assert "profiles/other/voice" in read and "profiles/demo/plugins/foundation/voice" not in read
    assert read["bundles/demo"] == configs.revision(
        (paths.configs.bundles_dir / "demo.yaml").read_bytes()
    )
    assert configs.snapshot(paths, "demo", overrides) == read  # As a command would read it now
