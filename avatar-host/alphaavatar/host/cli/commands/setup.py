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
"""`alphaavatar setup`: install what a bundle needs, check it, then enable it.

Asked in a terminal, setup starts from the reference configuration `config init` writes and
asks for each part, the credentials, then whether to install the plan. Given an existing
bundle, as `config init` makes it or as edited since, it installs what that bundle's settings
need, with the credentials the environment holds: CI and unattended installs take this way.
Asked for, credentials are stored privately only if the person says so, a stored value other
bundles may read replaced only on a yes, and only once everything they serve is installed and
checked. Nothing here starts a session, runner or model.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.core.log.records import clean
from alphaavatar.host.cli.enums import ReportStatus
from alphaavatar.host.cli.render import ATTENTION, STATUS, Report, home_relative
from alphaavatar.host.cli.schemas import Line, Option, Span

if TYPE_CHECKING:
    import argparse

LOCAL_SERVER = "http://localhost:8000/v1"
# How the speech implementations are offered.
SPEECH = {
    "openai_segment": "OpenAI, segment by segment",
    "openai_realtime": "OpenAI Realtime, as it is spoken",
    "openai": "OpenAI",
    "voiceai": "Voice.ai",
}
# What each part's questions call it.
PARTS = {
    "loop": "the conversation",
    "conversation": "memory",
    "tool": "tool memory",
    "profiler": "persona profiles",
    "environment": "ENV memory",
    "embedding": "embeddings",
    "transcription": "speech recognition",
    "synthesis": "speech synthesis",
}
# What the install summary calls each part running a model.
LABELS = {
    "loop": "Conversation",
    "conversation": "Memory",
    "tool": "Tool memory",
    "environment": "ENV memory",
    "profiler": "Persona",
    "embedding": "Embedding",
}
PROVIDER = 13  # A model row's provider column: "Your server" and its gap.


def _ask(out: Report, question: str, default: str) -> str:
    answer = out.ask(f"{question} [{default}]: ").strip()
    return answer or default


def _needed(out: Report, question: str, default: str = "") -> str:
    while not (
        answer := _ask(out, question, default) if default else out.ask(f"{question}: ").strip()
    ):
        pass
    return answer


def _server(out: Report, question: str, *, speech: bool, default: str) -> str:
    from alphaavatar.host.tools.setup.choices import server_problem

    while True:
        url = _needed(out, question, default).rstrip("/")
        if (problem := server_problem(url, speech=speech)) is None:
            return url

        out.wrapped(problem[0].upper() + problem[1:], indent=6)


def _yes(out: Report, question: str, default: bool = True) -> bool:
    while True:
        answer = out.ask(f"{question} [{'Y/n' if default else 'y/N'}]: ").strip().lower()
        if not answer:
            return default
        if answer in ("y", "yes", "n", "no"):
            return answer.startswith("y")


def _tools(tools: tuple[str, ...], bundle: str, *, new: bool) -> tuple[Line, ...]:
    """The tools on; none, how to switch one on: no fault, as none is the default."""
    if tools:
        return (" · ".join(tools),)

    return (
        Span("None enabled (default)" if new else "None enabled", ATTENTION),
        "Enable DeepResearch or MCP in the tools profile,",
        [Span("then run: "), Span.command(f"alphaavatar setup {bundle}")],
        "RAG is not available through setup in this release.",
    )


def _switches(out: Report) -> dict[str, Any]:
    """The capabilities on or off, and where vectors are kept."""
    out.wrapped(
        "Each question starts from the reference configuration: Enter keeps its answer.", indent=4
    )
    voice = _yes(out, "Voice: speech in and out, voice activity detected on this machine?")
    vision = _yes(out, "Vision: camera frames reach the model?")
    local = _yes(
        out, "Models on this machine: turn taking, addressing, face and speaker recognition?"
    )
    env = _yes(
        out,
        "ENV memory: memories drawn from the session's audio and video by Google's Gemini, "
        "an external model?",
    )
    stores = [Option("LanceDB in the Avatar workspace", "lancedb"), Option("Your Qdrant", "qdrant")]
    store = out.choose("Vectors for memory and persona", stores)
    out.field("Tools", *_tools((), "<bundle>", new=True), indent=4, column=len("Tools") + 2)
    return {
        "voice": voice,
        "vision": vision,
        "local_models": local,
        "env_memory": env,
        "vector_store": store,
    }


def _model(out: Report, part: str, chosen: dict[str, Any], servers: list[str]):
    """A part's provider, from a list with the reference's marked, or a model chosen for an
    earlier part; then its model: the reference's offered only from the reference's provider."""
    from alphaavatar.host.tools.setup.choices import (
        NAMES,
        PROVIDERS,
        REFERENCE,
        REUSE,
        SERVED,
        Model,
        default_model,
        reusable,
    )

    what = PARTS[part]
    options = [Option(NAMES[provider], provider) for provider in PROVIDERS[part]]
    if part in SERVED:
        api = "OpenAI's Responses API" if part == "loop" else "OpenAI's API"
        options.append(Option(f"A server of your own with {api}", "server"))
    default = [option.value for option in options].index(REFERENCE[part].provider)
    for earlier in REUSE.get(part, ()):
        model = chosen[earlier]
        taken = [option.value for option in options]
        if reusable(part, model) and model != REFERENCE[part] and model not in taken:
            options.insert(0, Option(f"As for {PARTS[earlier]}: {model.describe()}", model))
            default += 1

    if len(options) == 1:
        out.wrapped(f"{what[0].upper()}{what[1:]}: from {options[0].label}, the only one", indent=4)
        picked = options[0].value
    else:
        picked = out.choose(f"Provider for {what}", options, default)
    if isinstance(picked, Model):
        return picked

    server = None
    if picked == "server":
        server = _server(
            out, f"  Server URL for {what}", speech=False, default=(servers or [LOCAL_SERVER])[-1]
        )
        servers.append(server)
        picked = "openai"
    model = _needed(out, f"  Model for {what}", default_model(part, picked, server) or "")
    return Model(picked, model, server)


def _speech(out: Report, servers: list[str]) -> dict[str, Any]:
    """Speech in and out: each implementation, or a server of one's own with OpenAI's audio
    API; its model; for speech out, its voice and speed where it takes them."""
    from alphaavatar.agents.configs.plugins.foundation.voice_config import TTSConfig
    from alphaavatar.host.tools.setup.choices import (
        REFERENCE,
        SPEECH_SERVED,
        SYNTHESIS,
        TRANSCRIPTION,
        Synthesis,
        Transcription,
        default_model,
        server_problem,
    )

    def implementation(part: str, offered: tuple[str, ...]) -> tuple[str, str | None, str]:
        """The implementation, the server if one's own, and the model."""
        what = PARTS[part]
        options = [Option(f"{SPEECH[plugin]} ({plugin})", plugin) for plugin in offered]
        served = SPEECH_SERVED[part]
        options.append(Option(f"A server of your own with OpenAI's audio API ({served})", None))
        plugin, url = out.choose(f"Provider for {what}", options), None
        if plugin is None:
            # The speech server typed before, else a model server speech may use as well.
            fit = [typed for typed in servers if server_problem(typed, speech=True) is None]
            default = (fit or [LOCAL_SERVER])[-1]
            url = _server(out, f"  Server URL for {what}", speech=True, default=default)
            servers.append(url)
            plugin = served
        model = _needed(out, f"  Model for {what}", default_model(part, plugin, url) or "")
        return plugin, url, model

    plugin, url, model = implementation("transcription", TRANSCRIPTION)
    stt = Transcription(plugin, model, url)

    plugin, url, model = implementation("synthesis", SYNTHESIS)
    reference = REFERENCE["synthesis"]
    if plugin == "voiceai":
        speaker = out.ask("  Voice ID (Enter: the model's own): ").strip() or None
    elif url is None and plugin == reference.plugin:
        speaker = _needed(out, "  Voice", reference.speaker)
    else:
        speaker = _needed(out, "  Voice")

    if not TTSConfig.takes_instructions(plugin, model):
        out.note(f"{model} takes no instructions: the reference's are left out.", indent=6)

    speed = None
    if not TTSConfig.takes_speed(plugin):
        out.note(f"{SPEECH[plugin]} speaks at 1.0: it takes no speed.", indent=6)
    else:
        while True:
            answer = _ask(out, "  Speed, 0.25 to 4.0", f"{REFERENCE['speed']:g}")
            try:
                speed = float(answer)
            except ValueError:
                out.wrapped("A number", indent=6)
                continue
            try:
                Synthesis(plugin, model, speaker, speed, url)
                break
            except ValueError as error:  # Out of range.
                out.wrapped(str(error), indent=6)

    return {"transcription": stt, "synthesis": Synthesis(plugin, model, speaker, speed, url)}


def _models(out: Report, switches: dict[str, Any]) -> dict[str, Any]:
    """Each running part's provider and model, then speech's if voice is on."""
    chosen: dict[str, Any] = {}
    servers: list[str] = []  # Each server typed, offered again to the next.
    for part in ("loop", "conversation", "tool", "profiler", "environment", "embedding"):
        if part != "environment" or switches["env_memory"]:
            chosen[part] = _model(out, part, chosen, servers)
    if switches["voice"]:
        chosen |= _speech(out, servers)
    return chosen


def _name(out: Report, paths, given: str | None) -> str:
    """A new bundle's name: given, or asked until it is one whose files, bundle and profiles,
    do not exist yet; nothing there is ever written over."""
    from alphaavatar.host.configs import ConfigReferenceError
    from alphaavatar.host.configs.bundles import bundle_path
    from alphaavatar.host.configs.template import taken

    while True:
        name = given or _ask(out, "Bundle name", "avatar")
        try:
            path = taken(paths, name)
            if path == bundle_path(paths, name):
                raise ConfigReferenceError(
                    f"Bundle {name!r} exists: {path}; choose another name, or set it up as it "
                    f"is: `alphaavatar setup {name}`"
                )
            if path is not None:
                raise ConfigReferenceError(
                    f"Profiles named {name!r} exist: {path}, and other bundles may use them; "
                    "choose another name"
                )
        except ConfigReferenceError as error:
            if given is not None:
                raise

            out.wrapped(str(error), indent=6)
            continue
        return name


def _described(*, voice: bool, vision: bool, local: bool, env: bool | None, qdrant: bool) -> str:
    """What a bundle runs with, on one line; a switch not told, said so."""
    on = {True: "on", False: "off", None: "not told"}
    parts = [f"Voice {on[voice]}", f"Vision {on[vision]}", f"Local models {on[local]}"]
    parts.append(f"ENV memory {on[env]}")
    return " · ".join([*parts, *(["Qdrant"] if qdrant else [])])


def _models_line(selection) -> str:
    """The providers the running parts' models come from, each once."""
    from alphaavatar.host.tools.setup.choices import NAMES

    parts = list(selection.models().values()) + list(selection.speech() or ())
    found = ["your server" if part.server else NAMES[part.provider] for part in parts]
    return " · ".join(dict.fromkeys(found))


def _bundle_line(shown) -> str:
    """An existing bundle's switches, as its settings and its plan have them."""
    return _described(
        voice=shown.voice,
        vision=shown.vision,
        local=shown.local_models,
        env=shown.env_memory,
        qdrant=any(backend == "qdrant" for backend, _ in shown.vectors.values()),
    )


def _summary(
    out: Report,
    shown,
    *,
    bundle: str,
    avatar_id: str,
    default: bool,
    new: bool,
    plan,
    target: Path,
    reused: bool,
    kept: list[str],
) -> None:
    """What will be installed and enabled, in groups: the bundle, its switches, each part's
    model, speech, where vectors are kept and the tools, then the plan."""
    from alphaavatar.agents.configs.plugins.foundation.voice_config import TTSConfig
    from alphaavatar.host.tools.setup.choices import NAMES
    from alphaavatar.host.tools.setup.environment import megabytes

    on = {True: "On", False: "Off"}

    def model(part, *users: str) -> list[Span]:
        # As it runs; off, with the model its settings keep; else why it is not told.
        provider = "Your server" if part.server else NAMES.get(part.provider, part.provider)
        where = [Span(f" · {part.server}")] if part.server else []
        used = [Span(f" · {', '.join(users)}")] if users else []
        if part.on is False:
            kept = [Span(f"configured: {provider} {part.model}"), *where] if part.model else []
            return [Span("Off".ljust(PROVIDER)), *kept]
        if part.unknown is not None:
            return [Span(f"Not told: {part.unknown}")]
        return [Span(provider.ljust(PROVIDER)), Span(part.model), *where, *used]

    def speech(part, *more: str) -> str:
        if part is None:
            return "Off"

        return " · ".join(
            [part.provider, part.model, *([part.server] if part.server else []), *more]
        )

    def store(backend: str, where: str | None) -> str:
        if backend == "qdrant":
            return f"Qdrant · {where or 'your server, from QDRANT_URL'}"
        return f"LanceDB · {home_relative(where) if where else 'Avatar workspace'}"

    tts = shown.synthesis
    speaking = [
        ("STT", speech(shown.transcription)),
        ("TTS", speech(tts, *([] if shown.instructions or tts is None else ["no instructions"]))),
    ]
    if tts is not None and shown.speed is not None:
        fixed = "" if TTSConfig.takes_speed(tts.provider) else " (fixed)"
        voice = shown.speaker or "the model's own"
        speaking.append(("Voice / Speed", f"{voice} · {float(shown.speed)}{fixed}"))
    env = shown.models.get("environment")
    env_memory = on.get(shown.env_memory) or f"Not told: {env.unknown if env else 'its switch'}"
    # One embedding for every store as one row; several, a line each with its stores.
    many = len(shown.embeddings) > 1
    embeddings = tuple(model(part, *(users if many else ())) for part, users in shown.embeddings)
    # Memory's and persona's stores, once where they are one.
    stores = {store(*found) for found in shown.vectors.values()}
    vectors: tuple[Line, ...] = (stores.pop(),) if len(stores) == 1 else ("None",)
    if len(stores) > 1:
        vectors = tuple(f"{name.capitalize()}: {store(*at)}" for name, at in shown.vectors.items())
    becomes = "already the default" if default else "will become the default"
    size = "None · installed already" if reused else megabytes(plan.download_bytes)

    groups: dict[str, list[tuple[str, tuple[Line, ...]]]] = {
        "Configuration": [
            ("Bundle", (f"{bundle} · {becomes}",)),
            ("Avatar ID", (avatar_id,)),
            ("Version", (f"{plan.version} · {plan.platform}",)),
        ],
        "Capabilities": [
            ("Voice", (on[shown.voice],)),
            ("Vision", (on[shown.vision],)),
            ("Local models", (on[shown.local_models],)),
            ("ENV memory", (env_memory,)),
        ],
        "Models": [
            *((LABELS[name], (model(part),)) for name, part in shown.models.items()),
            *([("Embedding", embeddings)] if embeddings else []),
        ],
        "Speech": [(label, (value,)) for label, value in speaking],
        "Storage & Tools": [("Vectors", vectors), ("Tools", _tools(shown.tools, bundle, new=new))],
        "Installation": [
            ("Packages", (str(len(plan.artifacts)),)),
            *([("Kept", (f"{', '.join(kept)} · from the current environment",))] if kept else []),
            ("Download", (size,)),
            ("Plan", (plan.id[:16],)),
            ("Environment", (home_relative(target) + (" · reused" if reused else ""),)),
        ],
    }
    # One column whatever is shown: as wide with voice off as on.
    column = out.column(
        ["Voice / Speed", *(label for rows in groups.values() for label, _ in rows)]
    )
    for title, rows in groups.items():
        if rows:
            out.group(title, indent=4)
        for label, lines in rows:
            out.field(label, *lines, indent=6, column=column)
    out.write()


def _session_credentials(rtc, env, *, typed: bool = False) -> None:
    """Start's session transport credentials, as start reads them, checked offline before
    anything is stored or installed: a bundle setup enables can start. The error names the
    variables, never their values."""
    from pydantic import ValidationError

    from alphaavatar.core.log import error_fields
    from alphaavatar.host.service.sessions.factory import check_session_credentials
    from alphaavatar.host.tools.setup.environment import SetupError

    try:
        check_session_credentials(rtc, env)
    except ValidationError as error:
        # The bundle's own transport settings: the validator quotes their values, which may
        # be a secret written where none belongs, so only the fields are named.
        fields = ", ".join(f"host.rtc.init_config.{field}" for field in error_fields(error))
        raise SetupError(
            f"The session transport ({rtc.backend}) cannot start: its settings are not valid "
            f"(fields: {fields or 'host.rtc.init_config'}); fix them in the bundle's host profile"
        ) from None
    except ValueError as error:
        raise SetupError(
            f"The session transport ({rtc.backend}) cannot start: {error}, "
            + ("as typed or " * typed)
            + "in the environment, .env or the stored credentials"
        ) from None


def _credentials(selection, paths, out: Report, rtc) -> tuple[dict[str, str], dict[str, str]]:
    """The values the check and the bundle read, asked for, and those to store: stored only on
    a yes, and a stored value, which other bundles may read, replaced only on another. The
    values that take effect, typed or set already, are checked before either."""
    import getpass

    from alphaavatar.agents.utils import credential as configured
    from alphaavatar.host.configs.credentials import stored_credentials
    from alphaavatar.host.tools.setup.choices import credentials
    from alphaavatar.host.tools.setup.environment import SetupError

    values, missing = {}, []
    for credential in credentials(selection):
        present = configured(credential.name)
        keep = " (set; Enter keeps it)" if present else ""
        question = f"{credential.name}, for {credential.purpose}{keep}: "
        answer = getpass.getpass(out.prompt(question)) if credential.secret else out.ask(question)
        value = answer.strip() or present or ""
        if value:
            values[credential.name] = value
        elif credential.required:
            missing.append(credential.name)

    if missing:
        raise SetupError(f"Missing credentials: {', '.join(missing)} (set them in the environment)")

    _session_credentials(rtc, os.environ | values, typed=True)

    stored = stored_credentials(paths)
    new = {name: value for name, value in values.items() if stored.get(name) != value}
    if not new:
        return values, {}

    where = clean(str(paths.settings_dir))
    if not _yes(out, f"Store {', '.join(new)} in {where}, readable only by you?", False):
        out.write("    Not stored: start reads them from the environment or .env")
        return values, {}

    saved = {}
    for name, value in new.items():
        if stored.get(name) is not None and not _yes(
            out,
            f"  {name} is stored already and other bundles may read it; replace it for all?",
            False,
        ):
            out.wrapped(
                f"{name} stays as stored; this bundle reads it unless the environment sets it",
                indent=4,
            )
            continue

        saved[name] = value
    return values, saved


def _host(texts: dict[str, str], name: str):
    """A new bundle's Host settings, from its host profile alone: the Avatar's sections may read
    credentials, such as QDRANT_URL, that are still to be asked for."""
    import yaml

    from alphaavatar.host.service.application.host_config import HostConfig

    profile = yaml.safe_load(texts[f"bundles/{name}.yaml"])["profiles"]["host"]
    return HostConfig.model_validate(yaml.safe_load(texts[f"profiles/{profile}.yaml"]))


def _vectors(
    paths, catalog: dict[str, Any], avatar_id: str, root: str | None, settings: dict[str, Any]
) -> None:
    """The vector stores the Avatar keeps where the bundle's plugins open them: one the bundle
    names another embedding for than made it is refused before anything is installed, as start
    would refuse it. The plugins are found by the modules the catalog records, uninstalled."""
    from alphaavatar.agents.utils.vdb.space import recorded_conflicts
    from alphaavatar.agents.workspace import WorkspacePaths
    from alphaavatar.host.tools.setup.environment import SetupError

    if not isinstance(modules := catalog.get("modules"), dict):
        raise SetupError("This build's catalog does not name its plugins' modules")

    workspace = WorkspacePaths.from_root(root) if root else paths.workspace(avatar_id)
    if found := recorded_conflicts(settings, workspace, modules):
        raise SetupError("\n".join(found))


def _unpublished(build: str) -> str:
    return (
        f"AlphaAvatar {build} is not a release, so its own wheels are published nowhere: give "
        "their directory, such as the one its package came from, or URL, with "
        "`alphaavatar setup --artifacts DIR`"
    )


def _single_file(texts: dict[str, str], name: str, home: Path, target: Path) -> None:
    """The bundle with its profiles inlined, as config check reads it before files exist."""
    import yaml

    bundle = yaml.safe_load(texts[f"bundles/{name}.yaml"])
    for section, reference in bundle.pop("profiles").items():
        bundle[section] = yaml.safe_load(texts[f"profiles/{reference}.yaml"])
    bundle["application"] = {"home": str(home)}
    target.write_text(yaml.safe_dump(bundle, sort_keys=False, allow_unicode=True), "utf-8")


def _apart(out: Report, started: int) -> None:
    """A blank line after what the steps printed, before the result on stderr."""
    if out.lines > started:
        out.write()


def _refused(args: argparse.Namespace, diagnostic: str) -> None:
    """With --plan, stdout holds JSON even for a refusal: why, as the report shows it."""
    if args.plan:
        print(json.dumps({"error": {"diagnostic": diagnostic}}, indent=1))


def _interrupt(signum: int, frame: Any) -> None:
    raise SystemExit(128 + signum)


def _setup(args: argparse.Namespace) -> int:
    import yaml

    from alphaavatar.host.configs import (
        application_paths,
        format_failure,
        load_selections,
        select_configuration,
    )
    from alphaavatar.host.configs.bundles import check_bundle_name, read_settings
    from alphaavatar.host.configs.credentials import (
        fill_configured,
        load_environment,
        stored_credentials,
    )
    from alphaavatar.host.configs.settings import set_default_bundle
    from alphaavatar.host.configs.template import create_bundle, render_bundle
    from alphaavatar.host.tools.setup import choices
    from alphaavatar.host.tools.setup.environment import (
        Installation,
        SetupError,
        Sources,
        check_environment,
        check_machine,
        install,
        megabytes,
    )
    from alphaavatar.host.tools.setup.plan import PlanError, plan_install

    existing = args.bundle  # Set up as its settings say; without one, each part is asked.
    terminal = sys.stdin.isatty()
    # The steps, and the questions under them; with --plan, stdout holds the plan alone.
    out = Report(sys.stderr if args.plan else sys.stdout)
    errors = Report(sys.stderr)
    enabled: list[str] = []
    out.title("Setup")
    out.write()
    started = out.lines

    try:
        if existing is None and not terminal:
            raise SetupError(
                "No terminal to ask in: set up an existing bundle, `alphaavatar setup <bundle>`; "
                "`alphaavatar config init <bundle> --avatar-id <id>` creates one"
            )

        settings = load_environment()  # Credentials already set or stored count as given.
        installation = Installation.running()
        manifest, catalog = installation.manifest, installation.catalog
        paths = application_paths()
        read_settings(paths)  # Unreadable settings refuse before anything happens.
        sources = Sources(args.artifacts, manifest.get("release"))
        if existing is None and not args.plan and not sources.own:
            # Said before any question: every new bundle installs this build's own wheels.
            raise SetupError(_unpublished(manifest["id"]))

        if existing is None:
            out.begin(1, "Capabilities")
            switches = _switches(out)
            name = _name(out, paths, args.name)
            avatar_id = args.avatar_id or _ask(out, "Avatar ID", name)
            line = _described(
                voice=switches["voice"],
                vision=switches["vision"],
                local=switches["local_models"],
                env=switches["env_memory"],
                qdrant=switches["vector_store"] == "qdrant",
            )
            out.step(1, "Capabilities", f"Bundle {name} · {line}")

            out.begin(2, "Models")
            selection = choices.Selection(**switches, **_models(out, switches))
            out.step(2, "Models", _models_line(selection))

            shown = choices.shown(selection)
            sections = choices.sections(selection)
            environment = [(c.name, c.purpose) for c in choices.credentials(selection)]
            texts = render_bundle(name, avatar_id, sections=sections, environment=environment)
            profiles = yaml.safe_load(texts[f"bundles/{name}.yaml"])["profiles"]
            chosen = {
                section: yaml.safe_load(texts[f"profiles/{profiles[section]}.yaml"])
                for section in ("memory", "persona", "tools")
            }
            _vectors(paths, catalog, avatar_id, None, chosen)
            needed = choices.requirements(selection)
        else:
            name = check_bundle_name(existing)
            # Planned from the bundle's own settings, with no plugin installed yet.
            host, avatar = load_selections(select_configuration(name, (), settings), (), settings)
            found, unserved = choices.bundle_requirements(host, avatar, catalog.get("plugins", {}))
            if unserved:
                raise SetupError(
                    "This release's setup installs nothing for: " + "; ".join(unserved)
                )

            shown = choices.bundle_shown(avatar, found)
            out.step(1, "Capabilities", f"Bundle {name} · {_bundle_line(shown)}")
            out.step(2, "Models", "As the bundle's settings choose them")
            workspace_root = avatar.avatar.workspace_root
            _vectors(paths, catalog, avatar.avatar.id, workspace_root, avatar.model_dump())
            needed = tuple(sorted(found))

        # Installing for this bundle never takes from another: what the current environment
        # holds stays planned, and the same plan reuses it.
        kept = installation.installed_requirements()
        plan = plan_install(catalog, {*needed, *kept}, base=manifest["id"])
        if args.plan:
            document = plan.document() | {"id": plan.id, "download_bytes": plan.download_bytes}
            print(json.dumps(document, indent=1))
            return 0

        check_machine(installation, plan)
        target = installation.environment(plan)
        reused = installation.reusable(plan)
        if not reused and not sources.own:
            raise SetupError(_unpublished(manifest["id"]))

        if existing is None:
            out.begin(3, "Credentials")
            # What the new bundle reads, filled where the environment holds none from .env or
            # the stored credentials, as start fills them: Enter keeps those as well.
            fill_configured([variable for variable, _ in environment], settings)
            values, saved = _credentials(selection, paths, out, _host(texts, name).rtc)
            out.step(3, "Credentials", f"Ready · {len(saved)} to store" if saved else "Ready")
        else:
            values, saved = {}, {}
            _session_credentials(host.rtc, os.environ)
            out.step(3, "Credentials", "From the environment, .env or those stored")

        size = "installed already" if reused else megabytes(plan.download_bytes)
        planned = f"{len(plan.artifacts)} packages · {size}"
        out.begin(4, "Install")
        extra = sorted(set(kept) - set(needed))
        if extra and not terminal:
            out.wrapped(f"Kept from the current environment: {', '.join(extra)}", indent=4)

        if terminal:
            # What is chosen and the plan, before anything is installed.
            _summary(
                out,
                shown,
                bundle=name,
                avatar_id=avatar_id if existing is None else avatar.avatar.id,
                default=existing is not None and read_settings(paths).get("default_bundle") == name,
                new=existing is None,
                plan=plan,
                target=target,
                reused=reused,
                kept=extra,
            )
            if not _yes(out, "Install and enable?"):
                out.write()
                errors.status(ReportStatus.WARN, "Cancelled; nothing was enabled")
                errors.write()
                return 1

            out.begin(4, "Install")  # Its progress, on the step's line again.

        def check(environment: Path) -> None:
            out.step(4, "Install", planned)
            out.begin(5, "Validate")
            count = check_environment(environment, config if existing is None else name, env)
            out.step(5, "Validate", "PASS" + (f" · {count} runners" if count is not None else ""))

        def progress(line: str) -> None:
            # Each artifact, then the check: the step's line on a terminal shows the latest.
            if line.startswith("Checking the environment"):
                return

            out.progress(line)

        def enable() -> None:
            # Signals wait meanwhile; one settings replacement makes the bundle the default
            # and names the credentials it stores, so even a kill leaves both or neither.
            try:
                if existing is not None:
                    set_default_bundle(paths, name)
                else:
                    create_bundle(
                        paths,
                        name,
                        avatar_id=avatar_id,
                        sections=sections,
                        environment=environment,
                        make_default=True,
                        credentials=saved,
                    )
            except BaseException:
                if read_settings(paths).get("default_bundle") != name:
                    raise
                # The settings replacement committed: the bundle is the default, enabled.
            enabled.append(name)

        def replan(installed: tuple[str, ...]):
            return plan_install(catalog, {*needed, *installed}, base=manifest["id"])

        with tempfile.TemporaryDirectory() as scratch:
            config = Path(scratch) / f"{name}.yaml"
            if existing is None:
                _single_file(texts, name, paths.root, config)
            env = os.environ | values
            target = install(
                installation,
                plan,
                sources,
                check=check,
                enable=enable,
                replan=replan,
                progress=progress,
            )
    except (KeyboardInterrupt, SystemExit) as stop:
        done = f"bundle {enabled[0]} was enabled first" if enabled else "nothing was enabled"
        _apart(out, started)
        stopped = "Interrupted" if isinstance(stop, KeyboardInterrupt) else "Stopped"
        errors.status(ReportStatus.WARN, f"{stopped}; {done}")
        errors.write()
        if isinstance(stop, KeyboardInterrupt):
            return 130
        return stop.code if isinstance(stop.code, int) else 1
    except EOFError:
        # The input ended at a question: nothing chosen is kept.
        _apart(out, started)
        errors.status(ReportStatus.WARN, "The input ended; nothing was enabled")
        errors.write()
        return 1
    except (SetupError, PlanError) as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, "Setup failed; nothing was enabled")
        errors.verbatim(str(error), indent=STATUS)
        errors.write()
        _refused(args, str(error))
        return 1
    except Exception as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, "Setup failed; nothing was enabled")
        errors.verbatim(format_failure(error))
        errors.write()
        _refused(args, format_failure(error))
        return 2

    found_stored = stored_credentials(paths)
    out.write()
    out.status(ReportStatus.OK, "Bundle enabled")
    facts = {"Default": name, "Environment": home_relative(target)}
    column = out.column(list(facts))
    for key, value in facts.items():
        out.row(key, value, indent=STATUS, column=column)
    if unstored := [key for key in values if found_stored.get(key) is None]:
        out.note(f"Start reads {', '.join(unstored)} from the environment or .env.", indent=STATUS)

    out.heading("Next")
    out.command(f"alphaavatar doctor {name}")
    out.write()
    return 0


def setup(args: argparse.Namespace) -> int:
    # SIGTERM and SIGHUP unwind like Ctrl-C, so the installation's cleanups run.
    handlers = {
        signum: signal.signal(signum, _interrupt) for signum in (signal.SIGTERM, signal.SIGHUP)
    }
    try:
        return _setup(args)
    finally:
        for signum, handler in handlers.items():
            signal.signal(signum, handler)
