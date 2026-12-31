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

import json
import os
from pathlib import Path
from unittest import mock

import pytest
import yaml
from opened_files import opened, recorded

# Imported first, as loading the reference bundle imports them: their import sets variables
# (Qt's, the library path) the environment guard would otherwise see a test change.
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs.credentials.sources import read_stored
from alphaavatar.host.service.management.components.configuration import files as home
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.workspace.schemas import ApplicationPaths

SECRET = "sk-stored-secret-value"


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def _read(paths: ApplicationPaths, kind: str, name: str, known: list[str]) -> dict:
    """A file read as the Host shows it where the modules declare nothing of its values."""
    return home.read_config(kind, name, *home.config_text(paths, kind, name), known, ())


def test_a_created_bundle_is_listed_read_and_saved_over_its_own_revision(paths):
    created = home.create_bundle(paths, "demo", "demo")
    assert created["default_bundle"] == "demo" and "demo/host/host/main" in created["profiles"]
    listed = home.list_configs(paths)
    assert listed["default_bundle"] == "demo" and [b["name"] for b in listed["bundles"]] == ["demo"]

    read = _read(paths, "profiles", "demo/host/host/main", [])
    saved = home.write_config(
        paths, "profiles", "demo/host/host/main", read["text"] + "# saved\n", read["revision"]
    )
    assert saved["revision"] != read["revision"]
    with pytest.raises(ManagementError) as refused:  # Saved meanwhile: never overwritten
        home.write_config(paths, "profiles", "demo/host/host/main", "{}\n", read["revision"])
    assert refused.value.code == "revision_conflict" and refused.value.result == saved["revision"]
    with pytest.raises(ManagementError) as refused:
        home.write_config(paths, "bundles", "demo", "{}\n", None)
    assert refused.value.code == "exists"
    with pytest.raises(ManagementError) as refused:
        home.create_bundle(paths, "demo", "demo")
    assert refused.value.code == "exists"

    assert home.set_default(paths, "demo") == {"default_bundle": "demo"}
    with pytest.raises(ManagementError) as refused:
        home.set_default(paths, "absent")
    assert refused.value.code == "not_found"


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("a: [\n", "at line 2, column 1"),
        ("a: 1\nsince: 2026-13-01\n", "a value its YAML type cannot hold at line 2, column 8"),
        ("- a list\n", "holds a mapping"),
        ("a: " + "x" * home.MAX_TEXT + "\n", "Larger than"),
    ],
)
def test_only_a_text_read_as_a_mapping_is_saved_and_a_failure_says_where(paths, text, said):
    with pytest.raises(ManagementError, match=said) as refused:
        home.write_config(paths, "bundles", "new", text, None)
    assert refused.value.code == "invalid_config_text"
    assert not (paths.configs.bundles_dir / "new.yaml").exists()


@pytest.mark.parametrize(
    ("kind", "name"), [("bundles", "../x"), ("profiles", "a/../../b"), ("other", "a")]
)
def test_a_name_never_reaches_outside_its_directory(paths, kind, name):
    with pytest.raises(ManagementError):
        home.write_config(paths, kind, name, "{}\n", None)


def test_a_credential_held_inline_is_masked_and_the_file_not_editable(paths):
    home.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    path = paths.configs.bundles_dir / "inline.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(f"loop:\n  api_key: {SECRET}\n")
    read = _read(paths, "bundles", "inline", home.known_secrets(paths, {}))
    assert SECRET not in read["text"] and home.MASK in read["text"]
    assert read["editable"] is False and read["problem"]


def test_credentials_say_where_each_comes_from_and_never_their_values(paths, tmp_path):
    env_file = tmp_path / "credentials.env"
    env_file.write_text("ANTHROPIC_API_KEY=from-the-file\n")
    environ = {"ENV_FILE": str(env_file), "GOOGLE_API_KEY": "from-the-environment"}
    home.update_credentials(paths, {"OPENAI_API_KEY": SECRET, "GOOGLE_API_KEY": "stored"}, [])

    found = home.credentials(paths, environ)
    sources = {item["name"]: item["source"] for item in found["credentials"]}
    assert sources["GOOGLE_API_KEY"] == "environment"  # Read first, as loading reads it
    assert sources["ANTHROPIC_API_KEY"] == "env_file"
    assert sources["OPENAI_API_KEY"] == "stored" and sources["TAVILY_API_KEY"] is None
    assert found["stored_changed_at"] is not None
    assert SECRET not in str(found) and "from-the-file" not in str(found)


def test_storing_and_removing_commit_together_or_not_at_all(paths):
    home.update_credentials(paths, {"OPENAI_API_KEY": SECRET, "TAVILY_API_KEY": "tavily"}, [])
    home.update_credentials(paths, {"QDRANT_URL": "http://qdrant"}, ["TAVILY_API_KEY"])
    assert read_stored(paths).credentials == {
        "OPENAI_API_KEY": SECRET,
        "QDRANT_URL": "http://qdrant",
    }

    for values, remove in (({"BAD": "a\nb"}, ["OPENAI_API_KEY"]), ({}, ["NOT_STORED"]), ({}, [])):
        with pytest.raises(ManagementError):
            home.update_credentials(paths, values, remove)
    assert read_stored(paths).credentials == {
        "OPENAI_API_KEY": SECRET,
        "QDRANT_URL": "http://qdrant",
    }
    assert len(list(paths.settings_dir.glob("credentials-*.env"))) == 1  # None left behind


def test_the_scrubber_masks_known_values_and_keeps_the_rest(paths):
    home.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    with mock.patch.dict(os.environ, {}, clear=False):
        scrub = home.scrubber(paths, {"MY_SERVICE_TOKEN": "token-value-1234", "PATH": "/usr/bin"})
    text = scrub(f"key {SECRET} token token-value-1234 path /usr/bin")
    assert SECRET not in text and "token-value-1234" not in text and "/usr/bin" in text


def test_a_credential_written_only_in_the_file_is_masked_too(paths):
    path = paths.configs.profiles_dir / "demo" / "loop.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(
        "init_config:\n  api_key: sk-only-written-here\n  api_key_env: OPENAI_API_KEY\n"
        "servers:\n  gh:\n    headers:\n      Authorization: Bearer <GITHUB_PAT>\n"
    )
    read = _read(paths, "profiles", "demo/loop", home.known_secrets(paths, {}))
    assert "sk-only-written-here" not in read["text"] and read["editable"] is False
    assert "OPENAI_API_KEY" in read["text"] and "<GITHUB_PAT>" in read["text"]  # Names stay


def test_a_crlf_file_saves_over_the_revision_it_was_read_at(paths):
    path = paths.configs.bundles_dir / "crlf.yaml"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"avatar:\r\n  id: crlf\r\n")
    read = _read(paths, "bundles", "crlf", [])
    assert read["revision"] == home.revision(path.read_bytes()) and "\r\n" in read["text"]
    assert home.current_files(paths, {"bundles/crlf": read["revision"]}) == {
        "bundles/crlf": read["revision"]  # Unchanged: no restart required
    }
    saved = home.write_config(paths, "bundles", "crlf", read["text"], read["revision"])
    assert (
        saved["revision"] == read["revision"] and path.read_bytes() == b"avatar:\r\n  id: crlf\r\n"
    )


def test_the_files_a_load_read_are_what_it_records_overrides_included(paths):
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource

    home.create_bundle(paths, "demo", "demo")
    other = paths.configs.profiles_dir / "other/plugins/foundation/voice/main.yaml"
    other.parent.mkdir(parents=True)
    other.write_bytes(
        (paths.configs.profiles_dir / "demo/plugins/foundation/voice/main.yaml").read_bytes()
    )
    overrides = ["profiles.voice=other/plugins/foundation/voice/main"]
    files = {}
    source = ConfigSource(paths.configs.bundles_dir / "demo.yaml", "demo", home=paths.root)
    load_application(source, overrides, files=files)

    read = home.files_read(paths, source, files)
    assert (
        "profiles/other/plugins/foundation/voice/main" in read
        and "profiles/demo/plugins/foundation/voice/main" not in read
    )
    assert read["bundles/demo"] == home.revision(
        (paths.configs.bundles_dir / "demo.yaml").read_bytes()
    )
    assert home.snapshot(paths, "demo", overrides) == read  # As a command would read it now


def _linked(paths: ApplicationPaths) -> tuple[Path, bytes]:
    """A bundle ``original`` and ``alias.yaml``, a link to it inside the home."""
    home.create_bundle(paths, "original", "demo")
    alias = paths.configs.bundles_dir / "alias.yaml"
    alias.symlink_to("original.yaml")
    return alias, (paths.configs.bundles_dir / "original.yaml").read_bytes()


def test_a_bundle_reached_through_a_link_in_the_home_is_recorded_by_its_name(paths):
    """Review of 77cafd02: a bundle chosen by a link's name is that name in what a load read,
    with the bytes it read through it, as start would read it now."""
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource

    alias, data = _linked(paths)
    files = {}
    source = ConfigSource(alias, "alias", home=paths.root)
    load_application(source, files=files)

    read = home.files_read(paths, source, files)
    assert read["bundles/alias"] == home.revision(data) and "bundles/original" not in read
    assert home.snapshot(paths, "alias") == read


def test_a_home_reached_through_an_alias_records_its_files_by_their_names(paths, tmp_path):
    """Its bundle and profiles named as start would read them now, the alias not resolved."""
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource

    home.create_bundle(paths, "demo", "demo")
    (tmp_path / "alias").symlink_to(paths.root)
    aliased = ApplicationPaths.from_root(tmp_path / "alias")
    files = {}
    source = ConfigSource(aliased.configs.bundles_dir / "demo.yaml", "demo", home=aliased.root)
    load_application(source, files=files)

    read = home.files_read(aliased, source, files)
    assert "bundles/demo" in read and any(name.startswith("profiles/demo/") for name in read)
    assert home.snapshot(aliased, "demo") == read


def test_a_directory_linked_to_another_kind_never_renames_a_file_matched_as_named(paths):
    """Review of 0924e25a, item 2: with ``configs/profiles`` a link to ``configs/bundles`` inside
    the home, a bundle is ``bundles/<name>`` as named, never renamed by the profiles' resolved
    directory, and the profiles keep their names: as start would read them now."""
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource

    paths.configs.bundles_dir.mkdir(parents=True)
    paths.configs.profiles_dir.symlink_to("bundles")
    home.create_bundle(paths, "demo", "demo")
    files = {}
    source = ConfigSource(paths.configs.bundles_dir / "demo.yaml", "demo", home=paths.root)
    load_application(source, files=files)

    read = home.files_read(paths, source, files)
    bundle = (paths.configs.bundles_dir / "demo.yaml").read_bytes()
    assert read["bundles/demo"] == home.revision(bundle) and "profiles/demo" not in read
    assert any(name.startswith("profiles/demo/") for name in read)
    assert home.snapshot(paths, "demo") == read


def test_a_link_repointed_while_its_bundle_loads_records_what_was_loaded(paths):
    """Review of 77cafd02: repointed after loading resolved it, the link's name keeps the bytes
    loaded, never those it leads to by the time the load is compared."""
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource

    alias, data = _linked(paths)
    home.create_bundle(paths, "other", "other-avatar")
    other = (paths.configs.bundles_dir / "other.yaml").read_bytes()
    resolve = Path.resolve

    def repointing(self: Path, strict: bool = False) -> Path:
        resolved = resolve(self, strict=strict)
        if self == alias and strict and alias.readlink() == Path("original.yaml"):
            alias.unlink()
            alias.symlink_to("other.yaml")  # Saved meanwhile, after this load resolved it
        return resolved

    files, source = {}, ConfigSource(alias, "alias", home=paths.root)
    with mock.patch.object(Path, "resolve", repointing):
        config = load_application(source, files=files)

    assert alias.readlink() == Path("other.yaml")  # It changed while it loaded
    assert config.avatar.avatar.id == "demo"  # What was loaded: the original
    read = home.files_read(paths, source, files)
    assert read["bundles/alias"] == home.revision(data) != home.revision(other)


@pytest.mark.parametrize(
    "written",
    [
        'api_key: "sk-review\\u002dinline-secret"\n',  # Escaped: its text is not its value
        "private_key: |-\n  sk-review-inline-\n  secret-second-line\n",  # A block over lines
        "api_key: >\n  sk-review-inline-secret\n",
        "headers:\n  Authorization: 'Bearer sk-review-inline-secret'\n",
    ],
)
def test_a_credential_is_masked_where_it_is_written_however_it_is_written(paths, written):
    path = paths.configs.profiles_dir / "demo" / "loop.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(f"model: gpt\n{written}timeout: 5\n")
    read = _read(paths, "profiles", "demo/loop", [])
    shown = yaml.safe_load(read["text"])  # Still YAML: the other settings as they were
    assert shown["model"] == "gpt" and shown["timeout"] == 5
    assert "sk-review" not in read["text"] and "secret-second-line" not in read["text"]
    assert "sk-review" not in str(shown) and read["editable"] is False


def test_a_known_credential_is_masked_under_any_key(paths):
    home.update_credentials(paths, {"OPENAI_API_KEY": SECRET}, [])
    known = home.known_secrets(paths, {})
    path = paths.configs.bundles_dir / "escaped.yaml"
    path.parent.mkdir(parents=True)
    escaped = SECRET.replace("-", "\\u002d")
    path.write_text(f'note: "{escaped}"  # {SECRET}\n')
    read = _read(paths, "bundles", "escaped", known)
    assert SECRET not in str(yaml.safe_load(read["text"])) and SECRET not in read["text"]


@pytest.mark.parametrize(
    "text",
    [
        "private_key: |-\n  synthetic-secret\nbroken: [\n",  # A block, then a broken flow
        "loop: {api_key: synthetic-secret, broken\n",
        "loop: [\n  api_key: synthetic-secret\n",
    ],
)
def test_a_text_that_is_not_yaml_is_refused_never_shown(paths, text):
    path = paths.configs.bundles_dir / "broken.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(text)
    with pytest.raises(home.ManagementError) as refused:
        _read(paths, "bundles", "broken", [])
    assert refused.value.code == "config_not_yaml"
    assert "synthetic-secret" not in refused.value.message
    assert refused.value.result == {"revision": home.revision(path.read_bytes())}


def test_a_masked_value_keeps_its_anchor_so_its_aliases_resolve(paths):
    path = paths.configs.bundles_dir / "anchored.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(
        "api_key: &key synthetic-secret\nother_api_key: *key\n"
        "token: !!str &typed another-secret\nsame: *typed\nmodel: gpt\n"
    )
    read = _read(paths, "bundles", "anchored", [])
    shown = yaml.safe_load(read["text"])  # Still YAML: every alias defined
    assert shown["api_key"] == shown["other_api_key"] == "[redacted]"
    assert shown["token"] == shown["same"] == "[redacted]" and shown["model"] == "gpt"
    assert "secret" not in read["text"].replace("[redacted]", "")


def test_a_quoted_profile_override_is_in_the_snapshot_as_loading_reads_it(paths):
    from alphaavatar.host.configs import load_application
    from alphaavatar.host.configs.schemas import ConfigSource

    home.create_bundle(paths, "demo", "demo")
    other = paths.configs.profiles_dir / "demo/host/host/other.yaml"
    other.write_bytes((paths.configs.profiles_dir / "demo/host/host/main.yaml").read_bytes())
    overrides = ['profiles.host="demo/host/host/other"']
    files = {}
    source = ConfigSource(paths.configs.bundles_dir / "demo.yaml", "demo", home=paths.root)
    load_application(source, overrides, files=files)

    read = home.files_read(paths, source, files)
    assert "profiles/demo/host/host/other" in read and "profiles/demo/host/host/main" not in read
    assert home.snapshot(paths, "demo", overrides) == read


@pytest.mark.parametrize("suffix", [".yaml", ".json"])
def test_a_configuration_file_s_snapshot_holds_the_profiles_it_names(paths, tmp_path, suffix):
    home.create_bundle(paths, "demo", "demo")
    voice, other = "demo/plugins/foundation/voice/main", "demo/plugins/foundation/loop/main"
    file = tmp_path / f"avatar{suffix}"
    document = {"avatar": {"id": "demo"}, "profiles": {"voice": voice}}
    file.write_text(json.dumps(document) if suffix == ".json" else yaml.safe_dump(document))

    files = home.snapshot(paths, str(file), ["profiles.loop=" + other])
    assert set(files) == {str(file), f"profiles/{voice}", f"profiles/{other}"}


VOICE = "demo/plugins/foundation/voice/main"


def _away(paths: ApplicationPaths, tmp_path: Path, name: str) -> Path:
    """The file ``name`` gives (``bundles/<name>``, ``profiles/<name>``), made a link to a copy
    of it outside the home: the copy."""
    kind, _, rest = name.partition("/")
    directory = paths.configs.bundles_dir if kind == "bundles" else paths.configs.profiles_dir
    path, outside = directory / f"{rest}.yaml", tmp_path / "outside.yaml"
    outside.write_bytes(path.read_bytes())
    path.unlink()
    path.symlink_to(outside)
    return outside


@pytest.mark.parametrize("name", ["bundles/demo", f"profiles/{VOICE}"])
def test_a_bundle_or_profile_linked_outside_the_home_is_never_opened_for_a_revision(
    paths, tmp_path, name
):
    """Review of 96aee88c: refused before it is read, as loading refuses it, by the snapshot of
    what a start would read, by the listing and by a running Avatar's check of its files alike,
    neither through its link nor where it leads: the snapshot holds nothing of such a bundle and
    ``outside`` for such a profile, the listing leaves it out, and the check says ``outside``,
    never a revision of what it leads to, even one a start read before."""
    home.create_bundle(paths, "demo", "demo")
    outside = _away(paths, tmp_path, name)
    loaded = home.revision(outside.read_bytes())  # As a start read it, before it was linked

    with recorded() as names:
        snapshot = home.snapshot(paths, "demo")
        listed = home.list_configs(paths)
        now = home.current_files(paths, {name: loaded})

    assert not opened(outside, names)
    assert opened(paths.configs.profiles_dir / "demo/host/host/main.yaml", names)  # Others are read
    kind, _, rest = name.partition("/")
    if kind == "bundles":
        assert snapshot == {}
    else:
        assert snapshot[name] == "outside" and "bundles/demo" in snapshot
    assert rest not in [found["name"] for found in listed[kind]] and now == {name: "outside"}
    assert loaded not in json.dumps([snapshot, listed, now])


def test_a_link_inside_the_home_a_saved_file_and_a_file_given_by_path_are_read_as_before(
    paths, tmp_path
):
    """Only where a named file leads is checked: a profile linked to another in its own
    directory is read through its link, a file given by its path is read where it is, a link out
    of the home too, as start reads one, and each saved since has its new revision."""
    home.create_bundle(paths, "demo", "demo")
    voice = paths.configs.profiles_dir / f"{VOICE}.yaml"
    near = VOICE.rsplit("/", 1)[0] + "/near"
    voice.with_name("near.yaml").symlink_to("main.yaml")
    file, given = tmp_path / "avatar.yaml", tmp_path / "given.yaml"
    file.write_text(f"avatar:\n  id: demo\nprofiles:\n  voice: {near}\n")
    given.symlink_to(file)

    def revisions() -> dict[str, str]:
        return {
            str(given): home.revision(file.read_bytes()),
            f"profiles/{near}": home.revision(voice.read_bytes()),
        }

    with recorded() as names:
        snapshot = home.snapshot(paths, str(given))
    assert snapshot == revisions() and opened(file, names) and opened(voice, names)
    assert near in [found["name"] for found in home.list_configs(paths)["profiles"]]

    file.write_text(file.read_text() + "# saved\n")
    voice.write_text(voice.read_text() + "# saved\n")
    now = home.current_files(paths, snapshot)
    assert now == revisions() and all(now[name] != snapshot[name] for name in now)


def test_c2c5115c_review_a_credential_key_written_null_is_no_credential_and_leaves_it_editable(
    paths,
):
    """The profiles Setup writes leave a vector store's ``api_key: null``: shown, the file
    editable; under the same key, a text is one, masked."""
    home.create_bundle(paths, "demo", "demo")
    profile = paths.configs.profiles_dir / "demo/loop.yaml"
    profile.write_text("vdb:\n  api_key: null\n  port: 6333\n  token: ~\n")
    read = _read(paths, "profiles", "demo/loop", [])
    assert (read["text"], read["editable"]) == (profile.read_text(), True)
    profile.write_text('vdb:\n  api_key: "qdrant-0042-not-a-known-key"\n')
    read = _read(paths, "profiles", "demo/loop", [])
    assert "qdrant-0042" not in read["text"] and read["editable"] is False
