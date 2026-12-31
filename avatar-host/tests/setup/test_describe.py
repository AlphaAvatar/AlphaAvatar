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
"""What setup asks the new environment: its installed packages describe a bundle, in an
interpreter of their own, JSON in and out."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.tools.setup.environment import (
    ConfigurationRefused,
    SetupError,
    describe_bundle,
)
from alphaavatar.host.workspace.schemas import ApplicationPaths

SECRET = "sk-openai-fictional-0042"


@pytest.fixture
def environment(tmp_path: Path) -> Path:
    """A new environment whose interpreter is this checkout's, which holds every package; it
    runs isolated, so ``-B`` keeps the checkout unwritten."""
    python = tmp_path / "env" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.write_text(f'#!/bin/sh\nexec "{sys.executable}" -B "$@"\n')
    python.chmod(0o755)
    return python.parents[1]


def test_a_new_bundle_is_described_by_names_never_values(environment: Path, tmp_path: Path) -> None:
    home = str(tmp_path / "home")
    request = {"home": home, "name": "alpha", "avatar_id": "alpha", "given": {}}
    answer = describe_bundle(environment, request, os.environ | {"OPENAI_API_KEY": SECRET})
    assert SECRET not in str(answer)
    assert "bundles/alpha.yaml" in answer["texts"]
    paths = [tuple(found["path"]) for found in answer["models"]]
    assert ("loop", "init_config", "model") in paths
    loop = answer["models"][paths.index(("loop", "init_config", "model"))]
    assert "openai" in [provider["name"] for provider in loop["providers"]]
    needs = {need["name"]: need for need in answer["needs"]}
    assert needs["OPENAI_API_KEY"]["required"] and needs["LIVEKIT_URL"]["required"]
    # Each capability its schema marks, with what it uses while on.
    switches = {".".join(found["path"]): found for found in answer["switches"]}
    env_memory = switches["memory.init_config.environment.enabled"]
    assert env_memory["value"] is True
    assert [model["task"] for model in env_memory["models"]] == ["memory.env_delta"]
    assert env_memory["credentials"] == [{"name": "GOOGLE_API_KEY", "required": False}]
    assert switches["persona.init_config.face.enabled"]["local"]  # Runs on this machine.
    # What the runners of the capabilities on require: the second stage of the installation.
    face = "alpha-avatar-plugins-persona[face]"
    assert face in {found["requirement"] for found in answer["requires"]}
    off = request | {"given": {"persona": {"init_config": {"face": {"enabled": False}}}}}
    answer = describe_bundle(environment, off, dict(os.environ))
    assert face not in {found["requirement"] for found in answer["requires"]}


def test_an_existing_bundle_is_described_by_the_credentials_its_parts_read(
    environment: Path, tmp_path: Path
) -> None:
    from alphaavatar.host.configs.template import create_bundle

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(
        paths, "alpha", avatar_id="alpha", given={"tools": {"deepresearch": {"plugin": None}}}
    )
    answer = describe_bundle(
        environment, {"home": str(paths.root), "bundle": "alpha"}, dict(os.environ)
    )
    names = {need["name"] for need in answer["needs"]}
    assert "OPENAI_API_KEY" in names and "TAVILY_API_KEY" not in names  # Off: it reads none.


def test_a_bundle_the_packages_refuse_is_refused_by_the_setting(
    environment: Path, tmp_path: Path
) -> None:
    given = {"voice": {"tts": {"init_config": {"speed": 9.0}}}}
    request = {
        "home": str(tmp_path / "home"),
        "name": "alpha",
        "avatar_id": "alpha",
        "given": given,
    }
    with pytest.raises(SetupError, match="The new environment refuses the bundle") as refused:
        describe_bundle(environment, request, dict(os.environ))
    assert "voice.tts.init_config.speed" in str(refused.value)


def test_a_mark_its_field_cannot_answer_refuses_the_bundle_by_its_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An installed implementation marking a setting it cannot answer, such as a switch that
    is no bool: nothing of the bundle is asked, and the field is named."""
    from pydantic import BaseModel, Field

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.setup_marks import SWITCH
    from alphaavatar.host.tools.setup.describe import switches
    from alphaavatar.plugins.memory.factory import MemoryPlugin

    class Settings(BaseModel):
        retention: str = Field(default="long", json_schema_extra=SWITCH)

    monkeypatch.setattr(MemoryPlugin, "settings", lambda self: {"init_config": Settings})
    with pytest.raises(ValueError, match="memory.init_config.retention: a switch is a bool"):
        switches(AvatarConfig.model_validate({"avatar": {"id": "alpha"}}))


def test_an_upgrade_reads_a_bundle_without_the_settings_this_version_does_not_have(
    environment: Path, tmp_path: Path
) -> None:
    """As an upgrade asks: a section's setting and a part's own one this version does not have
    are left out and named, the runners and what they require those of the bundle without
    them; once installed, every selection is, and the runners are counted as config check
    counts them. Asked otherwise, the bundle is refused, where it is written; its files stay."""
    from config_samples import LAYOUT

    from alphaavatar.host.configs.template import create_bundle

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    request = {"home": str(paths.root), "bundle": "alpha", "left_out": True, "installed": True}
    plain = describe_bundle(environment, request, dict(os.environ))
    assert plain["left_out"] == [] and plain["runners"] > 0

    profiles = paths.root / "configs" / "profiles" / "alpha"
    for section, old, new in (
        ("voice", "stt:\n", "stt:\n  model_size: large\n"),
        ("memory", "init_config:\n", "init_config:\n  recall_depth: 3\n"),
    ):
        path = profiles / f"{LAYOUT[section]}.yaml"
        path.write_text(path.read_text().replace(old, new, 1))
    before = {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()}

    answer = describe_bundle(environment, request, dict(os.environ))
    assert answer["left_out"] == ["voice.stt.model_size", "memory.init_config.recall_depth"]
    assert (answer["requires"], answer["runners"]) == (plain["requires"], plain["runners"])
    with pytest.raises(ConfigurationRefused) as refused:
        describe_bundle(environment, {"home": str(paths.root), "bundle": "alpha"}, {**os.environ})
    origins = [origin["location"] for origin in refused.value.described["origins"]]
    assert "voice.stt.model_size" in origins
    assert {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()} == before


def test_installed_an_upgrade_finds_a_package_its_settings_need_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The installation's check: what the bundle's settings select must be installed, read as
    the upgrade planned from them; describing alone asks nothing of what is installed."""
    from alphaavatar.host.configs.diagnosis import capabilities
    from alphaavatar.host.configs.diagnosis.capabilities import MissingCapabilities
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    monkeypatch.setattr(
        capabilities, "missing_requirements", lambda found: {found.needs[0]: ["not installed"]}
    )
    request = {"home": str(paths.root), "bundle": "alpha", "left_out": True}
    assert "runners" not in describe(request)
    with pytest.raises(MissingCapabilities, match="miss packages"):
        describe(request | {"installed": True})


def _edited(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert text.count(old) == 1, old
    path.write_text(text.replace(old, new), encoding="utf-8")


def _line(path: Path, written: str) -> int:
    lines = path.read_text(encoding="utf-8").splitlines()
    return next(number for number, line in enumerate(lines, 1) if written in line)


def test_a_bundle_edited_by_hand_reads_back_as_written_and_where_each_setting_is(
    tmp_path: Path,
) -> None:
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    voice = paths.configs.profiles_dir / "alpha/plugins/foundation/voice/main.yaml"
    # By hand: a model outside its options, a server of one's own, a parameter, a comment, and
    # a setting taken out, which its default then holds.
    _edited(voice, "    model: gpt-4o-transcribe\n", "    # Mine.\n    model: my-transcriber\n")
    _edited(
        voice,
        "in place of OpenAI's; null: OpenAI.\n    base_url: null\n",
        "in place of OpenAI's; null: OpenAI.\n    base_url: http://127.0.0.1:8000/v1\n",
    )
    _edited(voice, "    activation_threshold: 0.5\n", "    activation_threshold: 0.42\n")
    _edited(voice, "    prompt: null\n", "")
    # A merge key: the key written beside it is the one loading keeps.
    _edited(
        voice,
        "    max_retries: 1\n    retry_interval: 0.1\n",
        "    <<: {max_retries: 3, retry_interval: 0.3}\n    max_retries: 1\n",
    )
    # A part switched off, against its schema's default.
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml"
    _edited(
        tools,
        "deepresearch:\n  # Tool plugin name. Set to null to disable this tool.\n  plugin: default\n",
        "deepresearch:\n  # Tool plugin name. Set to null to disable this tool.\n  plugin: null\n",
    )
    # Another bundle sharing the voice profile, and one that does not read.
    bundles = paths.configs.bundles_dir
    (bundles / "beta.yaml").write_text(
        "avatar: {id: beta}\nprofiles: {voice: alpha/plugins/foundation/voice/main}\n"
    )
    (bundles / "gamma.yaml").write_text("avatar: [\n")

    form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})

    parts = {part["location"]: part for part in form["parts"]}
    assert parts["voice.stt.plugin"]["value"] == "openai_segment"
    assert {"name": "openai_segment", "installed": True, "package": None} in parts[
        "voice.stt.plugin"
    ]["offered"]
    models = {tuple(found["path"]): found for found in form["models"]}
    model = models[("voice", "stt", "init_config", "model")]
    assert (model["value"], model["default"], model["custom"]) == ("my-transcriber", None, True)
    assert models[("voice", "stt", "init_config", "base_url")]["value"] == (
        "http://127.0.0.1:8000/v1"
    )
    stt = form["values"]["voice"]["stt"]["init_config"]
    assert stt["model"] == "my-transcriber" and stt["prompt"] is None
    assert form["values"]["voice"]["vad"]["init_config"]["activation_threshold"] == 0.42
    tts = form["values"]["voice"]["tts"]["init_config"]
    assert (tts["max_retries"], tts["retry_interval"]) == (1, 0.3)
    research = parts["tools.deepresearch.plugin"]
    assert (research["value"], research["default"]) == (None, "default")

    # Each key where it is written, a profile's under its section; one taken out is not.
    written = {tuple(key["path"]): key for key in form["written"]}
    threshold = ("voice", "vad", "init_config", "activation_threshold")
    assert written[threshold]["line"] == _line(voice, "activation_threshold: 0.42")
    assert written[("voice", "stt", "init_config", "model")]["line"] == _line(
        voice, "model: my-transcriber"
    )
    assert ("voice", "stt", "init_config", "prompt") not in written
    tts_keys = ("voice", "tts", "init_config")
    assert written[(*tts_keys, "max_retries")]["line"] == _line(voice, "    max_retries: 1")
    assert written[(*tts_keys, "retry_interval")]["line"] == _line(voice, "<<: {max_retries")
    assert written[("avatar", "id")]["line"] == _line(bundles / "alpha.yaml", "  id: alpha")
    sections = {section["section"]: section for section in form["sections"]}
    assert sections["voice"]["file"] == "profiles/alpha/plugins/foundation/voice/main"
    assert sections["voice"]["layer"] == "plugins/foundation"
    assert sections["avatar"]["file"] == "bundles/alpha"
    files = {file["name"]: file["bundles"] for file in form["files"]}
    assert files["profiles/alpha/plugins/foundation/voice/main"] == ["alpha", "beta"]
    assert files["bundles/alpha"] == ["alpha"] and form["unread_bundles"] == ["gamma"]

    # A part's own settings, by their schema, as its implementation declares them.
    own = {tuple(found["path"]): found for found in form["settings"]}
    vad = own[("voice", "vad", "init_config")]
    assert vad["implementation"] == "silero" and vad["location"] == "voice.vad.plugin"
    assert "activation_threshold" in vad["schema"]["properties"]
    needs = {(found["location"], found["requirement"]): found for found in form["dependencies"]}
    assert needs[("voice.vad.plugin", "alpha-avatar-plugins-voice[silero]")]["missing"] == []
    # MCP with no server, idle: its own settings, its servers' headers among them, and what
    # installs it, as any part's.
    servers = own[("tools", "mcp", "servers")]
    assert servers["location"] == "tools.mcp.plugin" and "headers" in str(servers["schema"])
    assert needs[("tools.mcp.plugin", "alpha-avatar-plugins-mcp")]["missing"] == []


def test_a_form_masks_credentials_and_marks_what_loading_resolves(tmp_path: Path) -> None:
    import json
    from unittest import mock

    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    profiles = paths.configs.profiles_dir / "alpha/plugins"
    _edited(
        profiles / "perception/persona/main.yaml", "  api_key: null\n", f"  api_key: {SECRET}\n"
    )
    _edited(
        profiles / "foundation/voice/main.yaml",
        "    prompt: null\n",
        "    prompt: ${oc.env:ALPHA_PROMPT}\n",
    )

    with mock.patch.dict(os.environ, {"ALPHA_PROMPT": "Names: Ada"}):
        form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})
    assert SECRET not in json.dumps(form)
    assert form["values"]["persona"]["vdb_config"]["api_key"] == "[redacted]"
    written = {tuple(key["path"]): key["expression"] for key in form["written"]}
    assert written[("voice", "stt", "init_config", "prompt")] is True
    assert written[("voice", "stt", "init_config", "model")] is False
    assert form["values"]["voice"]["stt"]["init_config"]["prompt"] == "Names: Ada"


def test_a_form_names_sections_parts_switches_and_models_as_their_modules_do(
    tmp_path: Path,
) -> None:
    """What an interface shows a person comes from the modules (``shown``, by language), a model's
    name from the nearest setting holding it; each credential with its service and the parts
    reading it, never their values."""
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})

    sections = {found["section"]: found["shown"] for found in form["sections"]}
    assert sections["memory"]["title"] == {"en": "Memory", "zh": "记忆"}
    assert sections["persona"]["title"]["zh"] == "用户画像"
    assert sections["avatar"] == {"title": {}, "purpose": {}, "use": {}}  # None given: none said
    parts = {found["location"]: found["shown"] for found in form["parts"]}
    assert parts["voice.stt.plugin"]["use"] == {"en": "speech recognition", "zh": "语音识别"}
    assert parts["host.rtc.backend"]["title"]["en"] == "Session transport"

    switches = {".".join(found["path"]): found["shown"] for found in form["switches"]}
    assert switches["vision.enabled"]["title"] == {"en": "Image input", "zh": "图像输入"}
    assert switches["persona.init_config.profiler.enabled"]["title"]["en"] == "Personal details"

    models = {".".join(found["path"]): found for found in form["models"]}
    # A task in a dict, named by the processor holding it; a field asked, by itself.
    task = "memory.init_config.conversation.provider.gateway.tasks.memory.conversation_delta"
    assert models[task]["shown"]["title"] == {"en": "Conversation", "zh": "对话"}
    assert models["memory.vdb_config.embedding"]["shown"]["title"]["en"] == "Embedding"
    assert models["voice.tts.init_config.speaker"]["shown"]["title"] == {
        "en": "Voice",
        "zh": "声音",
    }
    assert models["loop.init_config.model"]["shown"]["title"]["en"] == "Model"

    needs = {found["name"]: found for found in form["needs"]}
    openai = needs["OPENAI_API_KEY"]
    assert openai["service"] == "OpenAI"
    assert {"loop.plugin", "voice.stt.plugin", "memory.plugin"} <= set(openai["readers"])
    assert needs["LIVEKIT_API_KEY"]["readers"] == ["host.rtc.backend"]
    assert needs["TAVILY_API_KEY"]["service"] == "Tavily"


def test_a_form_reads_the_session_backends_own_settings_by_their_schema(tmp_path: Path) -> None:
    """The Host's session backend's settings as its installed package declares them: each
    value as written, by its schema, never hidden as an untyped mapping's; its credentials,
    which only the environment holds, nowhere."""
    import json
    from unittest import mock

    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    _edited(
        paths.configs.profiles_dir / "alpha/host/host/main.yaml",
        "    connection_mode: dispatch\n    room_name: null\n    device_id: null\n",
        "    connection_mode: direct\n    room_name: studio-7\n    device_id: kitchen-display\n",
    )

    with mock.patch.dict(
        os.environ, {"LIVEKIT_API_KEY": "lk-key-0042", "LIVEKIT_API_SECRET": SECRET}
    ):
        form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})
    session = form["values"]["host"]["rtc"]["init_config"]
    assert (session["connection_mode"], session["room_name"], session["device_id"]) == (
        "direct",
        "studio-7",
        "kitchen-display",
    )
    own = {tuple(found["path"]): found for found in form["settings"]}
    settings = own[("host", "rtc", "init_config")]
    assert (settings["location"], settings["implementation"]) == ("host.rtc.backend", "livekit")
    assert {"connection_mode", "room_name", "device_id"} <= set(settings["schema"]["properties"])
    assert SECRET not in json.dumps(form) and "lk-key-0042" not in json.dumps(form)


def test_a_form_refuses_a_bundle_whose_file_is_outside_the_homes_bundles(tmp_path: Path) -> None:
    """Chosen as start chooses it, whoever asks: a link out of the home's bundles is refused,
    and what it leads to is never read."""
    from alphaavatar.host.configs import ConfigReferenceError
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    outside = tmp_path / "outside.yaml"
    outside.write_bytes((paths.configs.bundles_dir / "alpha.yaml").read_bytes())
    (paths.configs.bundles_dir / "linked.yaml").symlink_to(outside)

    with pytest.raises(ConfigReferenceError, match="resolves outside"):
        describe({"home": str(paths.root), "bundle": "linked", "form": True})


# beta's voice profile: alpha's by its own name, a link beside alpha's in its directory, or a
# copy of its own; the bundles alpha's form, then beta's, list as reading their file, each form
# naming it as its bundle does; and, where beta's name is itself a link, what it leads to and who
# reads through it. A bundle linked out of the home, which start refuses to select, reads none.
BESIDE = {"target": "profiles/alpha/plugins/foundation/voice/main", "bundles": ["beta"]}
SHARING = {
    "shared": ("alpha/plugins/foundation/voice/main", ["alpha", "beta"], ["alpha", "beta"], None),
    "beside-a-link": (
        "alpha/plugins/foundation/voice/near",
        ["alpha", "beta"],
        ["alpha", "beta"],
        BESIDE,
    ),
    "not-shared": ("other/plugins/foundation/voice/main", ["alpha"], ["beta"], None),
}


@pytest.mark.parametrize("case", list(SHARING))
def test_a_profile_lists_every_bundle_reading_its_file_by_the_name_each_gives_it(
    tmp_path: Path, case: str
) -> None:
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    reference, *sharing, link = SHARING[case]
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    profiles = paths.configs.profiles_dir
    voice = profiles / "alpha/plugins/foundation/voice/main.yaml"
    voice.with_name("near.yaml").symlink_to("main.yaml")
    (profiles / "other/plugins/foundation/voice").mkdir(parents=True)
    (profiles / "other/plugins/foundation/voice/main.yaml").write_bytes(voice.read_bytes())
    (paths.configs.bundles_dir / "beta.yaml").write_text(
        f"avatar: {{id: beta}}\nprofiles: {{voice: {reference}}}\n"
    )
    outside = tmp_path / "outside.yaml"
    outside.write_bytes((paths.configs.bundles_dir / "alpha.yaml").read_bytes())
    (paths.configs.bundles_dir / "escape.yaml").symlink_to(outside)

    references = ("alpha/plugins/foundation/voice/main", reference)
    for bundle, name, expected in zip(("alpha", "beta"), references, sharing, strict=True):
        form = describe({"home": str(paths.root), "bundle": bundle, "form": True})
        files = {file["name"]: file for file in form["files"]}
        assert files[f"profiles/{name}"]["bundles"] == expected, bundle
        assert files[f"profiles/{name}"]["link"] == (link if bundle == "beta" else None), bundle


def test_a_form_reads_a_bundle_selecting_implementations_not_installed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Edited by hand to select implementations no installed package serves: one this Host's
    setup installs, one nothing here offers, one idle (MCP with no server). Read rather than
    refused: each named with what serves it, its settings' schema unavailable and its settings
    shown untyped, the rest read as ever; a start still refuses it, and every file is as it
    was."""
    import json

    from alphaavatar.host.configs import load_application, select_bundle
    from alphaavatar.host.configs.diagnosis import capabilities
    from alphaavatar.host.configs.diagnosis.capabilities import MissingCapabilities
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    profiles = paths.configs.profiles_dir / "alpha/plugins"
    research = "  # Tool plugin name. Set to null to disable this tool.\n  plugin: default\n"
    _edited(
        profiles / "tools/tools/main.yaml",
        f"deepresearch:\n{research}  # Custom initialization parameters for this tool plugin.\n"
        "  init_config: {}\n",
        f"deepresearch:\n{research.replace('default', 'elsewhere')}"
        "  init_config: {depth: 3, region: eu-west-zz9}\n",
    )
    _edited(profiles / "foundation/voice/main.yaml", "  plugin: silero\n", "  plugin: nowhere\n")
    mcp = "mcp:\n  # MCP tool plugin name. Set to null to disable MCP tool creation.\n  plugin: "
    _edited(profiles / "tools/tools/main.yaml", f"{mcp}default\n", f"{mcp}nowhere\n")
    package = "alpha-avatar-plugins-elsewhere"
    catalog = {"tools.deepresearch": {"elsewhere": package}}
    monkeypatch.setattr(capabilities, "offered", lambda: catalog)
    monkeypatch.setattr(capabilities, "catalog_requirements", lambda: frozenset({package}))
    before = {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()}

    form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})

    unavailable = {part["location"]: part for part in form["unavailable"]}
    assert unavailable["tools.deepresearch.plugin"] == {
        "location": "tools.deepresearch.plugin",
        "module": "tools.deepresearch",
        "implementation": "elsewhere",
        "problem": "no installed package provides tools.deepresearch 'elsewhere'",
        "missing": True,
        "package": package,
        "installs": True,
    }
    for location in ("voice.vad.plugin", "tools.mcp.plugin"):
        found = unavailable[location]
        assert (found["implementation"], found["package"], found["installs"]) == (
            "nowhere",
            None,
            False,
        )
    own = {tuple(found["path"]): found for found in form["settings"]}
    untyped = ("tools", "deepresearch"), ("voice", "vad"), ("tools", "mcp")
    for keys in ((*where, "init_config") for where in untyped):
        assert (own[keys]["available"], own[keys]["schema"]) == (False, None)
    stt = own[("voice", "stt", "init_config")]
    assert stt["available"] is True and "model" in stt["schema"]["properties"]
    assert form["values"]["tools"]["deepresearch"]["init_config"] == {
        "depth": 3,
        "region": "[hidden]",
    }
    assert "eu-west-zz9" not in json.dumps(form)
    assert {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()} == before

    with pytest.raises(MissingCapabilities):  # Start reads it as strictly as ever.
        load_application(select_bundle(paths, "alpha"))


def test_a_form_shows_mcp_servers_by_their_schema_and_masks_what_may_be_a_credential(
    tmp_path: Path,
) -> None:
    """MCP's servers by the schema its implementation declares for each (``settings``): their
    settings as written, what may be a credential masked (a header, whatever it is called; a
    URL's query); the credentials their headers read among the needs, by the setting reading
    each, and none of them once MCP is off."""
    import json
    from unittest import mock

    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    _edited(
        paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml",
        "  servers: {}\n",
        "  servers:\n"
        "    docs:\n"
        "      url: https://mcp.invalid/x?key=q-0042\n"
        "      transport: sse\n"
        "      instruction: Search the product docs\n"
        "      max_tools: 12\n"
        "      headers:\n"
        "        Authorization: Bearer ${oc.env:GITHUB_PAT}\n"
        "        X-Token: ${oc.env:DOCS_TOKEN}\n"
        "        X-Region: eu-west-zz9\n"
        "    code:\n"
        "      url: https://code.invalid/\n"
        "      headers: {Authorization: Bearer <CODE_AUTH>, X-Token: <CODE_PAT>}\n",
    )

    # Each header, Authorization or any other, reads by either syntax.
    held = {
        "GITHUB_PAT": "gh-0042",
        "DOCS_TOKEN": "docs-0042",
        "CODE_AUTH": "auth-0042",
        "CODE_PAT": "code-0042",
    }
    with mock.patch.dict(os.environ, held):
        form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})

    servers = form["values"]["tools"]["mcp"]["servers"]
    docs = servers["docs"]
    assert (docs["url"], docs["transport"], docs["instruction"], docs["max_tools"]) == (
        "https://mcp.invalid/x",
        "sse",
        "Search the product docs",
        12,
    )
    assert docs["headers"] == dict.fromkeys(("Authorization", "X-Token", "X-Region"), "[redacted]")
    assert servers["code"]["headers"] == {"Authorization": "[redacted]", "X-Token": "[redacted]"}
    own = {tuple(found["path"]): found for found in form["settings"]}
    declared = own[("tools", "mcp", "servers")]
    assert (declared["location"], declared["available"]) == ("tools.mcp.plugin", True)
    (entry,) = declared["schema"]["$defs"].values()
    assert {"url", "transport", "instruction", "headers"} <= set(entry["properties"])
    assert own[("tools", "mcp", "init_config")]["schema"]["properties"] == {}
    needs = {need["name"]: need for need in form["needs"]}
    reading = {
        "GITHUB_PAT": "docs.headers.Authorization",
        "DOCS_TOKEN": "docs.headers.X-Token",
        "CODE_AUTH": "code.headers.Authorization",
        "CODE_PAT": "code.headers.X-Token",
    }
    assert {name: (needs[name]["purpose"], needs[name]["required"]) for name in reading} == {
        name: (f"tools.mcp.servers.{at}", True) for name, at in reading.items()
    }
    text = json.dumps(form)
    assert not any(value in text for value in (*held.values(), "eu-west-zz9", "q-0042"))

    # MCP off, nothing creates its servers: what they read is needed no longer.
    tools = paths.configs.profiles_dir / "alpha/plugins/tools/tools/main.yaml"
    mcp = "  # MCP tool plugin name. Set to null to disable MCP tool creation.\n"
    _edited(tools, f"{mcp}  plugin: default\n", f"{mcp}  plugin: null\n")
    with mock.patch.dict(os.environ, held):
        form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})
    assert not set(reading) & {need["name"] for need in form["needs"]}


def _broken_backend(site: Path) -> None:
    """An installed package declaring session backend ``broken``, whose code does not load."""
    (site / "broken_rtc.py").write_text("raise RuntimeError('its code fails')\n")
    info = site / "alpha_avatar_rtc_broken-1.0.dist-info"
    info.mkdir(parents=True)
    (info / "METADATA").write_text(
        "Metadata-Version: 2.1\nName: alpha-avatar-rtc-broken\nVersion: 1.0\n"
    )
    (info / "entry_points.txt").write_text("[alphaavatar.host.rtc]\nbroken = broken_rtc:Plugin\n")


PACKAGE = "alpha-avatar-rtc-elsewhere"
# The backend a bundle names, what the form says of it, and the package it depends on: none
# declares it, which the catalog installs, and nothing is assumed of it; or one declares it,
# and its code does not load, as an Avatar part's declared but not loading: its package.
SERVED = {
    "missing": (
        "not_installed",
        {
            "problem": "Unsupported RTC backend: 'not_installed'; no installed package declares it",
            "missing": True,
            "package": PACKAGE,
            "installs": True,
        },
        [],
    ),
    "does-not-load": (
        "broken",
        {
            "problem": "host.rtc 'broken' from alpha-avatar-rtc-broken does not load: "
            "RuntimeError: its code fails",
            "missing": False,
            "package": None,
            "installs": False,
        },
        ["alpha-avatar-rtc-broken"],
    ),
}


@pytest.mark.parametrize("case", list(SERVED))
def test_a_form_reads_a_bundle_whose_session_backend_is_not_installed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    """The Host's session transport edited by hand to a backend no installed package serves:
    read rather than refused, as an Avatar part's is: named with what serves it, its settings'
    schema unavailable and its settings shown untyped, nothing it would read assumed; the rest
    read as ever; a start still refuses it, and every file is as it was."""
    import json

    from alphaavatar.agents.runtime.plugin import PluginError
    from alphaavatar.host.configs import load_application, select_bundle
    from alphaavatar.host.configs.diagnosis import capabilities
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.describe import describe

    backend, said, depended = SERVED[case]
    if case == "does-not-load":
        site = tmp_path / "site"
        site.mkdir()
        _broken_backend(site)
        monkeypatch.syspath_prepend(str(site))
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    host = paths.configs.profiles_dir / "alpha/host/host/main.yaml"
    _edited(host, "  backend: livekit\n", f"  backend: {backend}\n")
    _edited(host, "    room_name: null\n", "    room_name: studio-zz9\n")
    monkeypatch.setattr(capabilities, "offered", lambda: {"host.rtc": {"not_installed": PACKAGE}})
    monkeypatch.setattr(capabilities, "catalog_requirements", lambda: frozenset({PACKAGE}))
    before = {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()}

    form = describe({"home": str(paths.root), "bundle": "alpha", "form": True})

    (unserved,) = form["unavailable"]
    assert unserved == {
        "location": "host.rtc.backend",
        "module": "host.rtc",
        "implementation": backend,
        **said,
    }
    own = {tuple(found["path"]): found for found in form["settings"]}
    session = own[("host", "rtc", "init_config")]
    assert (session["available"], session["schema"]) == (False, None)
    assert own[("voice", "stt", "init_config")]["available"] is True
    rtc = form["values"]["host"]["rtc"]["init_config"]
    assert (rtc["room_name"], rtc["connect_timeout"]) == ("[hidden]", 30.0)
    # What only a backend that loads says, the credentials it reads, is not assumed.
    assert not any(need["name"].startswith("LIVEKIT_") for need in form["needs"])
    rtc_needs = [found for found in form["dependencies"] if found["location"] == "host.rtc.backend"]
    assert [found["requirement"] for found in rtc_needs] == depended
    assert "studio-zz9" not in json.dumps(form)
    assert {path: path.read_bytes() for path in paths.root.rglob("*") if path.is_file()} == before

    with pytest.raises(PluginError, match=f"'{backend}'"):  # Start reads it as strictly as ever.
        load_application(select_bundle(paths, "alpha"))
