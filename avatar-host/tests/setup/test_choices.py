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
"""What setup plans and writes: what a bundle's settings need installed, as start resolves
them, and each server of one's own with the key named after it."""

from __future__ import annotations

import asyncio
import importlib.util
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

import pytest
import yaml
from omegaconf import OmegaConf
from pydantic import BaseModel
from setup_catalog import ROOT, catalog_keys, catalog_plugins

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.agents.utils.env_utils import server_key
from alphaavatar.host.configs import resolve_capabilities, validate_application
from alphaavatar.host.configs.credentials.needs import configuration_needs
from alphaavatar.host.configs.schemas import ConfigSource
from alphaavatar.host.configs.template import create_bundle, render_bundle
from alphaavatar.host.tools.setup.choices import (
    bundle_requirements,
    choices,
    given,
    parts,
    server_problem,
)
from alphaavatar.host.tools.setup.plan import local_inference, plan_install
from alphaavatar.host.workspace.schemas import ApplicationPaths

OPENAI_KEY = "OPENAI_API_KEY"
# Models and the libraries that run them, besides Silero's ONNX Runtime; and CUDA.
LOCAL = {
    "insightface",
    "llama-cpp-python",
    "onnx",
    "safetensors",
    "scikit-image",
    "scipy",
    "tokenizers",
    "torch",
    "torchaudio",
    "transformers",
}
TASKS = ("provider", "gateway", "tasks")
# Where setup writes a model a person chose, by the keys leading to it.
CHAT = {
    "loop": ("loop", "init_config", "model"),
    "memory": ("memory", "init_config", "conversation", *TASKS, "memory.conversation_delta"),
    "tool memory": ("memory", "init_config", "tool", *TASKS, "memory.tool_delta"),
    "persona": ("persona", "init_config", "profiler", *TASKS, "persona.profile_delta"),
}
EMBEDDINGS = (("memory", "vdb_config", "embedding"), ("persona", "vdb_config", "embedding"))


def offered(answered: dict[tuple[str, ...], Any] | None = None) -> dict[str, Any]:
    """The settings setup writes for its catalog's parts at their defaults, with ``answered``
    as its questions write them."""
    plugins = catalog_plugins(catalog_keys())
    return given({choice.location: choice.default for choice in choices(plugins)}, answered)


def own_servers(models: str | None, speech: str | None) -> dict[tuple[str, ...], Any]:
    """Every chat model and embedding from the server ``models``, and speech in and out from
    ``speech``, as setup's questions write a server of one's own."""
    answered: dict[tuple[str, ...], Any] = {}
    if models is not None:
        extra = {"base_url": models, "api_key_env": server_key(models)}
        for path in CHAT.values():
            answered[path] = {"provider": "openai", "model": "chat", "extra": extra}
        for path in EMBEDDINGS:
            answered[path] = {"provider": "openai", "model": "embed", "extra": extra}
    if speech is not None:
        for part in ("stt", "tts"):
            answered[("voice", part, "init_config", "base_url")] = speech
            answered[("voice", part, "init_config", "api_key_env")] = server_key(speech)
    return answered


def inlined(settings: dict[str, Any]) -> dict:
    """A bundle setup writes with ``settings`` in place, its profiles inlined."""
    texts = render_bundle("chosen", "chosen", settings)
    bundle = yaml.safe_load(texts["bundles/chosen.yaml"])
    for section, reference in bundle.pop("profiles").items():
        bundle[section] = yaml.safe_load(texts[f"profiles/{reference}.yaml"])
    return bundle


def validated(bundle: dict, home: Path):
    resolved = OmegaConf.to_container(OmegaConf.create(bundle), resolve=True)
    return validate_application(resolved, paths=ApplicationPaths.from_root(home))


def test_a_server_of_ones_own_has_one_key_variable_for_its_url_alone() -> None:
    same = (
        "http://gpu.invalid:8000/v1",
        "http://GPU.invalid:8000/v1/",
        "http://gpu.invalid:8000/v1/",
    )
    assert len({server_key(url) for url in same}) == 1
    # Another port, path, scheme or host is another server: never the same variable.
    others = (
        "http://gpu.invalid:8000/v1",
        "http://gpu.invalid:8001/v1",
        "http://gpu.invalid:8000/v2",
        "https://gpu.invalid:8000/v1",
        "http://cpu.invalid:8000/v1",
    )
    assert len({server_key(url) for url in others}) == len(others)
    assert server_key("https://gpu.invalid/v1") == server_key("https://gpu.invalid:443/v1")


# Each place setup names a server's key variable beside the URL it is sent to, and the
# location validation gives when they disagree. Persona checks its own settings as it plans
# its runners, from its init_config.
KEYED = {
    "loop": (("loop", "init_config", "model", "extra"), "loop.init_config.model"),
    "memory task": (
        (*CHAT["memory"], "extra"),
        "memory.init_config.conversation.provider.gateway.tasks.memory.conversation_delta",
    ),
    "persona task": (
        (*CHAT["persona"], "extra"),
        "persona.init_config.profiler.provider.gateway.tasks.persona.profile_delta",
    ),
    "memory embeddings": (
        ("memory", "vdb_config", "embedding", "extra"),
        "memory.vdb_config.embedding",
    ),
    "persona embeddings": (
        ("persona", "vdb_config", "embedding", "extra"),
        "persona.vdb_config.embedding",
    ),
    "transcription": (("voice", "stt", "init_config"), "voice.stt.init_config"),
    "synthesis": (("voice", "tts", "init_config"), "voice.tts.init_config"),
}


@pytest.mark.parametrize("where", KEYED)
def test_a_key_variable_named_after_a_server_is_sent_to_that_server_alone(
    where: str, tmp_path: Path
) -> None:
    """A bundle made for one server, its base_url alone moved: validation, before any client
    exists, refuses the variable for the URL in effect. A variable of one's own may go anywhere."""
    from pydantic import ValidationError

    from alphaavatar.core.log.diagnostics import error_fields

    models, speech = "http://gpu.invalid:8000/v1", "https://speech.invalid:8001/v1"
    bundle = inlined(offered(own_servers(models, speech)))
    (*parents, place), location = KEYED[where]
    url = speech if parents[0] == "voice" else models

    def moved(base_url: str | None, **changes: str):
        document = yaml.safe_load(yaml.safe_dump(bundle))
        parent = document
        for key in parents:
            parent = parent[key]
        parent[place] = {**parent[place], "base_url": base_url, **changes}
        return validated(document, tmp_path / "home")

    moved(url + "/")  # The same URL, however spelled.
    moved(url.replace(".invalid", ".INVALID"))
    # Another port, another path, or none: the backend's own default URL.
    for other in (url.replace(":800", ":900"), url.replace("/v1", "/v2"), None):
        with pytest.raises((ValidationError, RuntimeError)) as refused:
            moved(other)
        error = refused.value
        error = error if isinstance(error, ValidationError) else error.__cause__
        assert "holds the key of the server it is named after" in str(error)
        assert error_fields(error) == (location,)
        if other is not None:
            moved(other, api_key_env="MY_SERVER_KEY")


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:8000/v1",
        "http://localhost:8000/v1",
        "http://[::1]:8000/v1",
        "https://gpu.invalid/v1",
        "http://gpu.invalid:8000/v1",
        "https://user:pw@gpu.invalid/v1",
        "https://gpu.invalid/v1?key=1",
        "https://gpu.invalid/v1#x",
        "ftp://gpu.invalid/v1",
        "gpu.invalid:8000/v1",
        "https://@gpu.invalid/v1",
        "https://:@gpu.invalid/v1",
        "https://gpu.invalid:99999/v1",
        "https://gpu.invalid:0/v1",
        "https://gpu.invalid:port/v1",
        "http://localhost:65535/v1",
    ],
)
def test_a_server_url_is_taken_where_the_backends_it_serves_take_it(url: str) -> None:
    """The wizard's rule is the backends' own: refused before setup enables anything."""
    from alphaavatar.plugins.provider.openai.llms.config import OpenAIClientConfig
    from alphaavatar.plugins.voice.tts.openai import OpenAITTS

    def accepts(build) -> bool:
        try:
            build()
        except ValueError:
            return False
        return True

    models = accepts(lambda: OpenAIClientConfig(base_url=url))
    speech = accepts(lambda: OpenAITTS(model="m", speaker="s", api_key="k", base_url=url))
    assert (server_problem(url, remote_https=False) is None) == models
    assert (server_problem(url, remote_https=True) is None) == speech


class Server:
    """A server of one's own: it refuses every request, keeping the key each one carried."""

    def __init__(self) -> None:
        keys = self.keys = []

        class Refuse(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                keys.append(self.headers.get("Authorization"))
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                body = b'{"error": {"message": "refused", "type": "invalid_request_error"}}'
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                self.close_connection = True

            def log_message(self, *args: object) -> None:
                pass

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Refuse)
        self.url = f"http://127.0.0.1:{self.http.server_port}/v1"
        threading.Thread(target=self.http.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.http.shutdown()
        self.http.server_close()


async def _request_each(avatar, models: bool, speech: bool) -> None:
    """One request from each backend the session would point at a server of one's own."""
    from alphaavatar.agents.avatar.provider.enums import ModelRole
    from alphaavatar.agents.avatar.provider.factory import create_llm_model
    from alphaavatar.agents.avatar.provider.schemas import (
        ModelInput,
        ModelInputMessage,
        ModelRequest,
        ModelTextPart,
    )
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.core.media import AudioFrame

    class Answer(BaseModel):
        text: str

    said = ModelInput((ModelInputMessage("m", ModelRole.USER, (ModelTextPart("Hello"),)),))
    attempts = []
    if models:
        loop = create_llm_model(ProviderTaskConfig.model_validate(avatar.loop.init_config["model"]))
        tasks = avatar.persona.init_config["profiler"]["provider"]["gateway"]["tasks"]
        task = create_llm_model(ProviderTaskConfig.model_validate(tasks["persona.profile_delta"]))

        async def responses() -> None:
            async with loop.stream(ModelRequest(said)) as events:
                async for _ in events:
                    pass

        attempts += [responses(), task.ainvoke_structured(said, output_schema=Answer)]
    if speech:
        stt, tts = avatar.voice.stt.get_plugin(), avatar.voice.tts.get_plugin()

        async def transcription() -> None:
            async with stt.stream(source_id="probe") as stream:
                stream.push_frame(AudioFrame(16000, 1, 8000, bytes(16000)), segment_id="s")
                stream.commit_segment("s")
                stream.end_input()
                async for _ in stream:
                    pass

        async def synthesis() -> None:
            async for _ in tts.synthesize("Hello."):
                pass

        attempts += [transcription(), synthesis()]
    for attempt in attempts:
        try:
            await asyncio.wait_for(attempt, 30)
        except Exception:
            pass  # Refused: what matters is the key the request carried.
    if speech:
        await tts.aclose()


def check_keys(own: str, model_server: Server, speech_server: Server, tmp_path: Path) -> None:
    from alphaavatar.agents.avatar.provider.factory import create_embedding_model

    models = model_server.url if own != "speech" else None
    speech = speech_server.url if own != "models" else None
    MODELS_KEY, SPEECH_KEY = server_key(model_server.url), server_key(speech_server.url)
    keys = {OPENAI_KEY: "sk-openai-fictional", MODELS_KEY: "models-fictional"}
    if SPEECH_KEY != MODELS_KEY:
        keys[SPEECH_KEY] = "speech-fictional"
    proxies = dict.fromkeys(("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy"), "")
    with mock.patch.dict(os.environ, keys | proxies):
        # RAG reads OpenAI's own key, whatever the tasks' servers: off, the servers' alone.
        answered = own_servers(models, speech) | {("tools", "rag", "plugin"): None}
        config = validated(inlined(offered(answered)), tmp_path / "home")
        names = {need.name for need in configuration_needs(config)}
        avatar = config.avatar
        asyncio.run(_request_each(avatar, own != "speech", own != "models"))
        embedder = create_embedding_model(avatar.memory.vdb_config.embedding)
    model_key = f"Bearer {keys[MODELS_KEY]}"
    if own == "one server":
        assert len(model_server.keys) == 4 and set(model_server.keys) == {model_key}
        assert SPEECH_KEY == MODELS_KEY and names >= {MODELS_KEY} and OPENAI_KEY not in names
    if own in ("models", "both"):
        # The loop's Responses request and a task's, each with the model server's key.
        assert len(model_server.keys) == 2 and set(model_server.keys) == {model_key}
        assert embedder._model.openai_api_key.get_secret_value() == keys[MODELS_KEY]
    if own in ("speech", "both"):
        # A transcription and a synthesis, each with the speech server's key.
        assert len(speech_server.keys) == 2
        assert set(speech_server.keys) == {f"Bearer {keys[SPEECH_KEY]}"}
    # What goes to OpenAI reads OpenAI's key, and it is asked for only then.
    assert (OPENAI_KEY in names) == (own in ("models", "speech"))
    if own == "speech":
        assert (avatar.loop.init_config["model"].get("extra") or {}).get("api_key_env") is None
        assert embedder._model.openai_api_key.get_secret_value() == keys[OPENAI_KEY]
    if own == "models":
        speech = (avatar.voice.stt.init_config, avatar.voice.tts.init_config)
        assert [settings.get("api_key_env") for settings in speech] == [None, None]


@pytest.mark.parametrize("own", ["models", "speech", "both", "one server"])
def test_each_server_of_ones_own_receives_its_own_key_and_never_openais(
    own: str, tmp_path: Path, owned_addresses: set[object]
) -> None:
    model_server, speech_server = Server(), Server()
    if own == "one server":
        speech_server.close()
        speech_server = model_server
    for server in (model_server, speech_server):
        owned_addresses.add(server.http.server_address[:2])
    try:
        check_keys(own, model_server, speech_server, tmp_path)
    finally:
        for server in {id(model_server): model_server, id(speech_server): speech_server}.values():
            server.close()


@pytest.mark.parametrize(
    ("plugin", "answered", "taken"),
    [
        ("openai", {"model": "gpt-4o-mini-tts"}, {"instructions": True, "speed": 1.15}),
        ("openai", {"model": "tts-1", "speaker": "alloy"}, {"instructions": False, "speed": 1.15}),
        ("voiceai", {"voice_id": "a931a6af"}, {}),
    ],
    ids=["gpt-4o-mini-tts", "tts-1", "voiceai"],
)
def test_speech_out_is_written_with_what_its_implementation_and_model_take(
    plugin: str, answered: dict[str, str], taken: dict[str, object], tmp_path: Path
) -> None:
    """Chosen speech out is written as its implementation's schema makes its settings of the
    answers: instructions where its model reads them, none where not, and no speed nor
    instructions where the implementation takes neither, so the bundle loads as written."""
    paths = {("voice", "tts", "init_config", name): value for name, value in answered.items()}
    tts = validated(inlined(given({"voice.tts.plugin": plugin}, paths)), tmp_path / "home")
    written = tts.avatar.voice.tts.init_config
    assert tts.avatar.voice.tts.plugin == plugin and answered.items() <= written.items()
    found = {"instructions": bool(written["instructions"])} if "instructions" in written else {}
    assert found | ({"speed": written["speed"]} if "speed" in written else {}) == taken


def test_the_parts_plan_no_package_of_local_inference_nor_its_accelerators(tmp_path: Path) -> None:
    """From uv.lock through the Linux build's own catalog logic to setup's first stage: the
    parts, whatever their switches, hold no library local inference runs with; the second stage
    at most holds them all, and never a CUDA library."""
    spec = importlib.util.spec_from_file_location("catalog", ROOT / "packaging/linux/catalog.py")
    assert spec is not None and spec.loader is not None
    catalog = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(catalog)
    keys = catalog.requirement_keys(catalog.Lock(ROOT), ROOT)
    names = sorted({name for closure in keys.values() for name in closure})
    artifact = {"version": "0", "sha256": "0" * 64, "size": 1, "url": None}
    document = {
        "format": 1,
        "version": "0",
        "platform": catalog.PLATFORM,
        "base": sorted({*catalog.base_names(ROOT), *catalog.BASE_MEMBERS}),
        "requirements": {key: sorted(closure) for key, closure in keys.items()},
        "distributions": {name: artifact | {"file": f"{name}.whl"} for name in names},
    }
    plugins = catalog_plugins(sorted(keys))
    remote = {
        ("router", "init_config", "turn_taking", "enabled"): False,
        ("router", "init_config", "addressing", "semantic", "enabled"): False,
        ("persona", "init_config", "speaker", "enabled"): False,
        ("persona", "init_config", "face", "enabled"): False,
        ("tools", "rag", "plugin"): None,  # Its document parsing runs layout models here.
    }
    silent = remote | {("voice", part, "plugin"): None for part in ("vad", "stt", "tts")}

    def planned(answered: dict) -> tuple[set[str], set[str]]:
        config = validated(inlined(offered(answered)), tmp_path / "home")
        needs, unserved = bundle_requirements(config.host, config.avatar, plugins)
        assert unserved == {}
        local = local_inference(needs, document["requirements"])
        stages = (
            plan_install(document, needs, base="base"),
            plan_install(document, {*needs, *local}, base="base"),
        )
        return tuple({item.name for item in stage.artifacts} for stage in stages)

    (_, upper), (remote, _), (silent, _) = planned({}), planned(remote), planned(silent)
    assert LOCAL <= upper  # At most, every package local inference of the parts may need.
    assert not LOCAL & remote and "onnxruntime" in remote  # Silero VAD's, by its selection.
    assert not LOCAL & silent and "onnxruntime" not in silent
    for plan in (upper, remote, silent):
        # No CUDA library, and only the headless OpenCV.
        assert not {n for n in plan if n.startswith("nvidia-") or n in ("triton", "opencv-python")}
        assert not plan & set(document["base"])


def test_the_catalog_gives_setup_each_plugin_s_storage_namespace(tmp_path: Path) -> None:
    """The module the Linux build records for each implementation, from its wheel's entry
    point, gives the storage namespace its runner keeps data under, for every plugin installed
    here: setup finds the data before the plugin is installed."""
    import zipfile
    from importlib import metadata

    from alphaavatar.agents.runtime.plugin import AvatarModule, resolve_plugin
    from alphaavatar.agents.runtime.plugin.schemas.resolved_plugin import ResolvedPlugin

    spec = importlib.util.spec_from_file_location("catalog", ROOT / "packaging/linux/catalog.py")
    assert spec is not None and spec.loader is not None
    catalog = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(catalog)

    wheel = tmp_path / "alpha_avatar_plugins_memory-1-py3-none-any.whl"
    with zipfile.ZipFile(wheel, "w") as archive:
        archive.writestr(
            "alpha_avatar_plugins_memory-1.dist-info/entry_points.txt",
            "[alphaavatar.memory]\ndefault = alphaavatar.plugins.memory.factory:MemoryPlugin\n",
        )
    declared = catalog.plugins(wheel, "alpha-avatar-plugins-memory", {})
    assert declared == {
        "memory": {"default": ("alpha-avatar-plugins-memory", "alphaavatar.plugins.memory.factory")}
    }

    for module in AvatarModule:
        for entry in metadata.entry_points(group=module.group):
            namespace = resolve_plugin(module, entry.name).namespace
            assert ResolvedPlugin.namespace_of(entry.module) == namespace, entry


def installed_plugins() -> dict[str, dict[str, str]]:
    """What installs each implementation installed here, as a build's catalog records it."""
    from importlib import metadata

    from alphaavatar.host.configs.diagnosis.capabilities import with_extra

    found: dict[str, dict[str, str]] = {}
    for entry in metadata.entry_points():
        if entry.group.startswith("alphaavatar."):
            kind = entry.group.removeprefix("alphaavatar.")
            found.setdefault(kind, {})[entry.name] = with_extra(entry.dist.name, entry.name)
    return found


def assert_plans_what_start_resolves(config) -> None:
    """Everything start resolves is planned, in the installation's two stages: the parts
    (``bundle_requirements``), then what the runners of their capabilities on require, as the
    installed parts say it (``requires``). Besides, only the provider backends offered, which
    serve the tasks plugins' own settings may name."""
    from alphaavatar.host.tools.setup.describe import requires

    plugins = installed_plugins()
    needs, unserved = bundle_requirements(config.host, config.avatar, plugins)
    second = {found["requirement"] for found in requires(config.avatar)}
    resolved = {need.requirement for need in resolve_capabilities(config).needs}
    backends = {*plugins["provider.llm"].values(), *plugins["provider.embedding"].values()}
    assert unserved == {} and resolved <= {*needs, *second} and second <= resolved
    assert set(needs) - resolved <= backends


# A bundle as config init writes it, then edited a switch or a backend at a time.
EDITS = {
    "as written": (),
    "no face": ("persona.init_config.face.enabled=false",),
    "no speaker": ("persona.init_config.speaker.enabled=false",),
    "no turn taking": ("router.init_config.turn_taking.enabled=false",),
    "no semantic addressing": ("router.init_config.addressing.semantic.enabled=false",),
    "no speech in": ("voice.stt.plugin=null",),
    "no voice": ("voice.vad.plugin=null", "voice.stt.plugin=null", "voice.tts.plugin=null"),
    "qdrant": ("memory.vdb_config.url=http://q.invalid:6333",),
    "the loop by langchain": ("loop.init_config.model.backend=langchain",),
}


@pytest.mark.parametrize("edit", EDITS)
def test_an_edited_bundle_plans_what_start_resolves_once_installed(
    edit: str, tmp_path: Path
) -> None:
    """Planned from the settings alone, as a bare base must; resolved as start resolves them."""
    from alphaavatar.host.configs import load_application

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "edited", avatar_id="edited")
    source = ConfigSource(paths.configs.bundles_dir / "edited.yaml", "edited", home=paths.root)
    config = load_application(source, EDITS[edit])
    assert_plans_what_start_resolves(config)


def _drop(body: dict, *path: str) -> None:
    for key in path[:-1]:
        body = body[key]
    del body[path[-1]]


# Edits made in the profiles themselves, by profile: what overrides cannot write.
PROFILE_EDITS = {
    # A switch left out takes its default, on: its runner still starts.
    "switches left out": {
        "perception/router": lambda body: (
            _drop(body, "init_config", "turn_taking", "enabled"),
            _drop(body, "init_config", "addressing", "semantic", "enabled"),
        ),
        "perception/persona": lambda body: (
            _drop(body, "init_config", "speaker", "enabled"),
            _drop(body, "init_config", "face", "enabled"),
        ),
    },
    # A part switched off creates nothing: a backend nothing installs is not needed for it.
    "off, on a backend nothing installs": {
        "perception/persona": lambda body: body["init_config"]["profiler"].update(
            enabled=False,
            provider={
                "gateway": {
                    "tasks": {
                        "persona.profile_delta": {
                            "backend": "nowhere",
                            "provider": "openai",
                            "model": "m",
                        }
                    }
                }
            },
        )
    },
    # A task that names its model alone: its kind and backend are the schema's defaults.
    "a task on the schema's defaults": {
        "foundation/loop": lambda body: body["init_config"].update(model={"model": "gpt-4o"})
    },
}


def edited_bundle(home: Path, edit: str) -> ConfigSource:
    """``config init``'s bundle with one of ``PROFILE_EDITS`` made in its profile files."""
    paths = ApplicationPaths.from_root(home)
    create_bundle(paths, "edited", avatar_id="edited")
    for profile, change in PROFILE_EDITS[edit].items():
        path = paths.configs.profiles_dir / "edited" / "plugins" / profile / "main.yaml"
        body = yaml.safe_load(path.read_text())
        change(body)
        path.write_text(yaml.safe_dump(body))
    return ConfigSource(paths.configs.bundles_dir / "edited.yaml", "edited", home=paths.root)


@pytest.mark.parametrize("edit", PROFILE_EDITS)
def test_a_bundle_edited_in_its_profiles_plans_what_start_resolves(
    edit: str, tmp_path: Path
) -> None:
    from alphaavatar.host.configs import load_application

    source = edited_bundle(tmp_path / "home", edit)
    config = load_application(source)
    assert_plans_what_start_resolves(config)


def test_what_setup_does_not_install_is_named_by_the_setting_that_selects_it(
    tmp_path: Path,
) -> None:
    from alphaavatar.host.configs import load_application

    plugins = installed_plugins()
    del plugins["tools.rag"]  # A plugin the catalog has nothing for.
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "rag", avatar_id="rag")
    source = ConfigSource(paths.configs.bundles_dir / "rag.yaml", "rag", home=paths.root)
    config = load_application(source, ["tools.rag.plugin=default"])
    _, unserved = bundle_requirements(config.host, config.avatar, plugins)
    assert unserved == {"tools.rag.plugin": "tools.rag 'default'"}


BARE = """
import importlib.abc, json, os, sys
from pathlib import Path


class Bare(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        if name.split(".")[:2] == ["alphaavatar", "plugins"]:
            raise ModuleNotFoundError(f"No module named {name!r}", name=name)


sys.meta_path.insert(0, Bare())
from alphaavatar.host.configs import load_selections
from alphaavatar.host.configs.schemas import ConfigSource
from alphaavatar.host.service.sessions.factory import check_session_credentials
from alphaavatar.host.tools.setup.choices import bundle_requirements

home, plugins, bundle = Path(sys.argv[1]), json.loads(sys.argv[2]), Path(sys.argv[3])
host, avatar = load_selections(ConfigSource(bundle, bundle.stem, home=home))
needs, unserved = bundle_requirements(host, avatar, plugins)
try:
    check_session_credentials(host.rtc, os.environ)
    credentials = None
except ValueError as error:
    credentials = str(error)
loaded = sorted(name for name in sys.modules if name.startswith("alphaavatar.plugins"))
print(json.dumps({"needs": sorted(needs), "unserved": unserved, "plugins": loaded, "credentials": credentials}))
"""


def bare(home: Path, bundle: Path, plugins: dict, env: dict[str, str] | None = None) -> dict:
    """``BARE`` in a process of its own, with no plugin importable and an environment of
    ``env`` alone: nothing installed or exported here stands in for what is missing. That
    environment drops PYTHONDONTWRITEBYTECODE too, so ``-B`` keeps the checkout unwritten."""
    import json
    import subprocess
    import sys

    argv = [sys.executable, "-B", "-c", BARE, str(home), json.dumps(plugins), str(bundle)]
    environ = {"PATH": os.environ["PATH"], "HOME": str(home)} | (env or {})
    result = subprocess.run(argv, capture_output=True, text=True, check=True, env=environ)
    return json.loads(result.stdout)


def test_a_bare_base_plans_a_bundle_without_importing_any_plugin(tmp_path: Path) -> None:
    """Before setup installs anything, no plugin is there to import: the plan comes from the
    bundle's settings and the catalog alone, the same as with every plugin installed; a part
    selected but idle is planned as any other."""
    from alphaavatar.host.configs import load_application

    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "reference", avatar_id="reference")
    bundle = paths.configs.bundles_dir / "reference.yaml"
    found = bare(paths.root, bundle, installed_plugins())
    config = load_application(ConfigSource(bundle, "reference", home=paths.root))
    needs, _ = bundle_requirements(config.host, config.avatar, installed_plugins())
    assert (found["needs"], found["unserved"], found["plugins"]) == (sorted(needs), {}, [])
    # MCP as config init writes it, with no server: idle, installed all the same.
    assert config.avatar.tools.mcp.idle and needs["alpha-avatar-plugins-mcp"] == "tools.mcp.plugin"


def test_a_bare_base_plans_a_task_left_to_the_schemas_defaults(tmp_path: Path) -> None:
    """The loop's task names its model alone: the plan needs the schema's default backend,
    here one the catalog does not serve, so setup names it where it is."""
    source = edited_bundle(tmp_path / "home", "a task on the schema's defaults")
    plugins = installed_plugins()
    del plugins["provider.llm"]["langchain"]
    found = bare(source.home, source.path, plugins)
    assert found["unserved"]["loop.init_config.model"] == "provider.llm 'langchain'"
    assert found["plugins"] == []


def test_a_bare_base_checks_the_session_transport_credentials_offline(tmp_path: Path) -> None:
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "reference", avatar_id="reference")
    bundle = paths.configs.bundles_dir / "reference.yaml"
    missing = bare(paths.root, bundle, installed_plugins())
    assert missing["credentials"] == (
        "LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required"
    )
    given_env = {
        "LIVEKIT_URL": "wss://livekit.invalid",
        "LIVEKIT_API_KEY": "lk-fictional",
        "LIVEKIT_API_SECRET": "lk-fictional-secret",
    }
    assert bare(paths.root, bundle, installed_plugins(), given_env)["credentials"] is None


def test_the_session_transport_is_a_part_its_catalog_offers_and_installs() -> None:
    """The Host's session backend is offered and planned as every part is: from what the catalog
    records packages declaring (entry points ``alphaavatar.host.rtc``), never a name the Host
    knows; one no installed package declares is refused by its setting."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import PluginError
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.service.sessions.factory import validate_session_config

    relay = {"livekit": "alpha-avatar-host[livekit]", "relay": "alpha-avatar-relay"}
    plugins = catalog_plugins(catalog_keys()) | {"host.rtc": relay}
    first = choices(plugins)[0]
    assert (first.location, first.title, first.offered, first.default, first.optional) == (
        "host.rtc.backend",
        "Session transport",
        ("livekit", "relay"),
        "livekit",
        False,
    )

    host = HostConfig.model_validate(given({"host.rtc.backend": "relay"})["host"])
    avatar = AvatarConfig.model_validate({"avatar": {"id": "relay"}})
    needs, unserved = bundle_requirements(host, avatar, plugins)
    assert needs["alpha-avatar-relay"] == "host.rtc.backend" and unserved == {}
    assert "alpha-avatar-host[livekit]" not in needs
    with pytest.raises(PluginError, match="'relay'; no installed package declares it"):
        validate_session_config(host.rtc)


def test_a_part_offers_what_the_catalog_installs_and_what_is_installed_each_as_it_is() -> None:
    """What an interface offers a part: the catalog's implementations and the installed ones,
    each saying whether it is installed and what installs it; outside an installed package,
    what is installed, none of it with a package."""
    relay = {"livekit": "alpha-avatar-host[livekit]", "relay": "alpha-avatar-relay"}
    offered = {part["location"]: part for part in parts({"host.rtc": relay})}
    session = offered["host.rtc.backend"]
    assert session["offered"] == [
        {"name": "livekit", "installed": True, "package": "alpha-avatar-host[livekit]"},
        {"name": "relay", "installed": False, "package": "alpha-avatar-relay"},
    ]
    # Installed here, though this catalog offers it no package.
    assert {"name": "silero", "installed": True, "package": None} in offered["voice.vad.plugin"][
        "offered"
    ]

    alone = {part["location"]: part for part in parts(None)}
    assert alone["host.rtc.backend"]["offered"] == [
        {"name": "livekit", "installed": True, "package": None}
    ]


def test_each_host_setting_selecting_an_implementation_has_the_group_it_is_declared_in() -> None:
    """A Host setting marked SELECTS selects from the entry point group its section's path
    names, ``alphaavatar.<type>``: each group the installed packages declare under
    ``alphaavatar.host`` has its setting, the Host creates the implementation from that very
    group, and the setting's default is declared there."""
    from importlib.metadata import entry_points

    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.service.sessions import factory

    groups = {f"alphaavatar.{kind}": at for at, kind in HostConfig.selections().items()}
    declared = {group for group in entry_points().groups if group.startswith("alphaavatar.host.")}
    assert groups.keys() == declared and declared
    assert groups[factory.GROUP] == "host.rtc.backend"  # Where start finds its session backend.
    for group, location in groups.items():
        *keys, name = location.split(".")
        model = HostConfig
        for key in keys[1:]:
            model = model.model_fields[key].annotation
        assert model.model_fields[name].default in {e.name for e in entry_points(group=group)}
