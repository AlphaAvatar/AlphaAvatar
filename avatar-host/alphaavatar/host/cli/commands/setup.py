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
"""`alphaavatar setup`: choose a bundle's parts, install what they need, check, then enable.

In a terminal, setup makes a new bundle as `config init` makes one: it asks each setting that
selects an implementation, its schema's default first; installs what they need; then, from
the installed packages, asks each model their settings choose and the credentials their parts
read, and writes the bundle as those packages describe it. Given an existing bundle, it installs
what that bundle's settings need, with the credentials the environment holds: CI and
unattended installs take this way. Asked for, credentials are stored privately only if the
person says so, a stored value other bundles may read replaced only on a yes, and only once
everything they serve is installed and checked. Nothing here starts a session, runner or model.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.cli.enums import ReportStatus
from alphaavatar.host.cli.render import STATUS, Report, home_relative
from alphaavatar.host.cli.schemas import Option

if TYPE_CHECKING:
    import argparse

    from alphaavatar.host.tools.setup.schemas import Choice

LOCAL_SERVER = "http://localhost:8000/v1"
TYPED = object()  # The option to type another value than those listed.


def _ask(out: Report, question: str, default: str) -> str:
    answer = out.ask(f"{question} [{default}]: ").strip()
    return answer or default


def _needed(out: Report, question: str, default: str = "") -> str:
    while not (
        answer := _ask(out, question, default) if default else out.ask(f"{question}: ").strip()
    ):
        pass
    return answer


def _server(out: Report, question: str, *, remote_https: bool, default: str) -> str:
    from alphaavatar.host.tools.setup.choices import server_problem

    while True:
        url = _needed(out, question, default).rstrip("/")
        if (problem := server_problem(url, remote_https=remote_https)) is None:
            return url

        out.wrapped(problem[0].upper() + problem[1:], indent=6)


def _picked_or_typed(
    out: Report, question: str, options: list[str], default: str | None, *, typed: bool
) -> str:
    """One of ``options``, ``default`` marked (else the first), or, where ``typed``, another
    typed; typed alone where there are none."""
    if not options:
        return _needed(out, question, default or "")

    listed = [Option(option, option) for option in options]
    if typed:
        listed.append(Option("Another: type it", TYPED))
    picked = out.choose(question, listed, options.index(default) if default in options else 0)
    return _needed(out, f"  {question}") if picked is TYPED else picked


def _asked(out: Report, where: str, found: dict[str, Any]) -> str | None:
    """A setting a schema marks for setup to ask: one of the options its implementation has,
    its value marked where it is one; another typed where it takes one; none where it may be
    unset."""
    if not found["options"] and found["optional"]:
        return out.ask(f"{where} (Enter: none): ").strip() or None
    if not found["optional"]:
        return _picked_or_typed(
            out, where, found["options"], found["default"], typed=found["custom"]
        )

    listed = [Option(option, option) for option in found["options"]] + [Option("None", None)]
    if found["custom"]:
        listed.append(Option("Another: type it", TYPED))
    values = [option.value for option in listed]
    default = found["default"] if found["value"] is not None else None
    picked = out.choose(where, listed, values.index(default) if default in values else 0)
    return _needed(out, f"  {where}") if picked is TYPED else picked


def _yes(out: Report, question: str, default: bool = True) -> bool:
    while True:
        answer = out.ask(f"{question} [{'Y/n' if default else 'y/N'}]: ").strip().lower()
        if not answer:
            return default
        if answer in ("y", "yes", "n", "no"):
            return answer.startswith("y")


def _name(out: Report, paths, given: str | None) -> str:
    """A new bundle's name: given, or asked until it is one whose files, bundle and profiles,
    do not exist yet; nothing there is ever written over."""
    from alphaavatar.host.configs import ConfigReferenceError
    from alphaavatar.host.configs.files.names import bundle_path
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


def _implementations(out: Report, offered: tuple[Choice, ...]) -> dict[str, str | None]:
    """Each setting that selects an implementation, chosen however few there are: one of those
    offered, its schema's default marked, or off where it can be."""
    chosen: dict[str, str | None] = {}
    for choice in offered:
        options = [Option(name, name) for name in choice.offered]
        if choice.optional:
            options.append(Option("Off", None))
        if not options:
            continue

        values = [option.value for option in options]
        chosen[choice.location] = out.choose(choice.title, options, values.index(choice.default))
    return chosen


def _capability(found: dict[str, Any]) -> tuple[str, str]:
    """A capability as listed: what its schema says of it and its setting; then what it uses
    while on, as the installed packages say."""
    said = (found.get("description") or "").rstrip(".")
    where = ".".join(found["path"])
    uses = [f"model {m['task']}: {m['provider']} {m['model']}" for m in found["models"]]
    uses += [
        f"key {need['name']}" + ("" if need["required"] else " if set")
        for need in found["credentials"]
    ]
    if found["local"]:
        uses.append(f"runs on this machine: {', '.join(found['local'])}")
    return (f"{said} ({where})" if said else where), " · ".join(uses)


def _listed(out: Report, found: dict[str, Any], value: bool, number: int | None = None) -> None:
    """One capability: its number where it can be switched, on or off, then what it is and
    uses, each line under its text."""
    text, uses = _capability(found)
    lead = ("" if number is None else f"{number:<3}") + ("on   " if value else "off  ")
    indent = 4 if number is None else 6
    out.item(lead, text, indent=indent)
    if uses:
        out.wrapped(uses, indent=indent + len(lead))


def _picked(answer: str, described: list[dict[str, Any]]) -> tuple[set[int], list[str]]:
    """The capabilities an answer names: by number, or by text only one's setting or
    description holds; and the words naming none or more than one."""
    picked, unknown = set(), []
    for word in answer.replace(",", " ").split():
        if word.isdigit() and 1 <= int(word) <= len(described):
            picked.add(int(word) - 1)
            continue

        held = [
            index
            for index, found in enumerate(described)
            if word.casefold() in ".".join(found["path"]).casefold()
            or word.casefold() in (found.get("description") or "").casefold()
        ]
        if len(held) == 1:
            picked.add(held[0])
        else:
            unknown.append(word)
    return picked, unknown


def _switches(out: Report, described: list[dict[str, Any]]) -> dict[tuple[str, ...], bool]:
    """Each capability the installed packages mark as one a person switches, listed as its
    schema has it: taken as listed with Enter, or switched by number or name first, each
    switched one listed again, until Enter takes them all."""
    values = [bool(found["value"]) for found in described]
    if described:
        out.wrapped(
            "Each as its schema has it; switch any by its number or name, or press Enter to "
            "take them as listed.",
            indent=4,
        )
        for number, (found, value) in enumerate(zip(described, values, strict=True), 1):
            _listed(out, found, value, number)
        while answer := out.ask("Switch which (Enter takes them as listed): ").strip():
            picked, unknown = _picked(answer, described)
            if unknown:
                out.wrapped(
                    f"{', '.join(unknown)}: a number from 1 to {len(described)}, or text only "
                    "one capability holds",
                    indent=6,
                )
                continue
            for index in sorted(picked):
                values[index] = not values[index]
                _listed(out, described[index], values[index], index + 1)
    return {tuple(found["path"]): value for found, value in zip(described, values, strict=True)}


def _shown_switches(out: Report, described: list[dict[str, Any]]) -> None:
    """Each capability an existing bundle's settings switch, listed as they switch it."""
    for found in described:
        _listed(out, found, bool(found["value"]))


def _task_answer(found: dict[str, Any], chosen: dict[str, Any]) -> dict[tuple[str, ...], Any]:
    """A task's provider and model ``chosen``, and its server of one's own if any (``server``),
    with that server's key variable named after it, each where the task's module declares it."""
    from alphaavatar.agents.utils.env_utils import server_key

    answer: dict[tuple[str, ...], Any] = {
        tuple(found["path"]): {"provider": chosen["provider"], "model": chosen["model"]}
    }
    if (url := chosen["server"]) is not None:
        answer[tuple(found["server_path"])] = url
        answer[tuple(found["key_path"])] = server_key(url)
    return answer


def _models(out: Report, described: list[dict[str, Any]]) -> dict[tuple[str, ...], Any]:
    """Each model the installed packages say the settings choose, by the keys leading to it:
    a task's provider, from those its backend serves (a model already chosen for one of its
    kind offered first; a server of one's own where a provider's API can stand in), then its
    model; a setting its schema marks, its value; speech's server of one's own, if wanted,
    with the key variable named after it."""
    from alphaavatar.agents.utils.env_utils import server_key

    answered: dict[tuple[str, ...], Any] = {}
    # Kind, where, and what was chosen: provider, model and a server of one's own (None: none).
    earlier: list[tuple[str, str, dict[str, Any]]] = []
    servers: list[str] = []  # Each server typed, offered again to the next.
    for found in described:
        path = tuple(found["path"])
        where = path[-1] if "tasks" in path else ".".join(path)
        if found["kind"] == "setting":
            answered[path] = _asked(out, where, found)
            continue
        if found["kind"] == "server":
            question = f"{where}: a server of your own with {found['of']}'s API?"
            if _yes(out, question, found["value"] is not None):
                url = found["value"] or (servers or [LOCAL_SERVER])[-1]
                url = _server(
                    out,
                    f"  Server URL for {where}",
                    remote_https=found["remote_https"],
                    default=url,
                )
                servers.append(url)
                answered[path] = url
                answered[tuple(found["key_path"])] = server_key(url)
            continue

        served = found["providers"]
        options = [Option(provider["title"], provider["name"]) for provider in served]
        names = [provider["name"] for provider in served]
        for kind, other, chosen in earlier:
            if kind == found["kind"] and chosen["provider"] in names and other != where:
                options.insert(0, Option(f"As for {other}: {chosen['model']}", chosen))
        if stands_in := next((provider for provider in served if provider["server"]), None):
            options.append(
                Option(f"A server of your own with {stands_in['title']}'s API", "server")
            )
        default = next(
            (index for index, option in enumerate(options) if option.value == found["provider"]), 0
        )

        picked = out.choose(f"Provider for {where}", options, default)
        if isinstance(picked, dict):
            answered |= _task_answer(found, picked)
            continue

        url = None
        if picked == "server":
            url = _server(
                out,
                f"  Server URL for {where}",
                remote_https=False,
                default=(servers or [LOCAL_SERVER])[-1],
            )
            servers.append(url)
            picked = stands_in["name"]
        same = picked == found["provider"] and url is None
        # Its provider's models offered, the one chosen already first; a server's, typed.
        offered = [] if url else next(p["models"] for p in served if p["name"] == picked)
        if same and found["model"] not in offered:
            offered = [found["model"], *offered] if offered else []
        current = found["model"] if same else None
        model = _picked_or_typed(out, f"  Model for {where}", offered, current, typed=True)
        chosen = {"provider": picked, "model": model, "server": url}
        answered |= _task_answer(found, chosen)
        earlier.append((found["kind"], where, chosen))
    return answered


def _shown(out: Report, described: list[dict[str, Any]]) -> None:
    """Each model the installed packages say an existing bundle's settings choose, as they
    choose it: a task's provider and model (a server of its own named so, its address kept
    back), a setting's value, speech's server if it has one."""
    for found in described:
        path = tuple(found["path"])
        where = path[-1] if "tasks" in path else ".".join(path)
        if found["kind"] == "setting":
            out.wrapped(f"{where}: {found['value'] or 'none'}", indent=4)
        elif found["kind"] == "server":
            if found["value"]:
                out.wrapped(f"{where}: a server of your own", indent=4)
        else:
            titles = {provider["name"]: provider["title"] for provider in found["providers"]}
            served = " · a server of your own" if found["server"] else ""
            provider = titles.get(found["provider"], found["provider"])
            out.wrapped(f"{where}: {provider} {found['model']}{served}", indent=4)


def _credentials(
    needs: list[dict[str, Any]], paths, out: Report, rtc
) -> tuple[dict[str, str], dict[str, str]]:
    """The values the check and the bundle read, asked for, and those to store: stored only on
    a yes, and a stored value, which other bundles may read, replaced only on another. Those
    read only where set are listed, not asked. The values that take effect, typed or set
    already, are checked before either."""
    from alphaavatar.agents.utils import credential as configured
    from alphaavatar.host.configs.credentials.sources import stored_credentials
    from alphaavatar.host.tools.setup.environment import SetupError

    if optional := [need for need in needs if not need["required"]]:
        listed = "; ".join(f"{need['name']}, for {need['purpose']}" for need in optional)
        out.wrapped(f"Read if set: {listed}", indent=4)

    values, missing = {}, []
    for need in (need for need in needs if need["required"]):
        present = configured(need["name"])
        keep = " (set; Enter keeps it)" if present else ""
        question = f"{need['name']}, for {need['purpose']}{keep}: "
        answer = out.secret(question) if need["secret"] else out.ask(question)
        if value := answer.strip() or present or "":
            values[need["name"]] = value
        else:
            missing.append(need["name"])

    if missing:
        raise SetupError(f"Missing credentials: {', '.join(missing)} (set them in the environment)")

    _session_credentials(rtc, os.environ | values, typed=True)

    stored = stored_credentials(paths)
    new = {name: value for name, value in values.items() if stored.get(name) != value}
    if not new:
        return values, {}

    where = home_relative(paths.settings_dir)  # As the environment's directory is shown.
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


def _parts(host, avatar) -> list[tuple[str, tuple[str, ...]]]:
    """Each part by its name, the Host's and the Avatar's, as its setting selects it: its
    implementation, with why it creates nothing yet where its settings say (``idle``), or
    off."""
    from alphaavatar.host.tools.setup.choices import selections, title

    rows = []
    for location in selections():
        *keys, name = location.split(".")
        section = host if keys[0] == "host" else avatar
        for key in keys[1:] if keys[0] == "host" else keys:
            section = getattr(section, key)
        selected = getattr(section, name)
        idle = getattr(section, "idle", None) if selected else None
        value = f"{selected} · {idle}" if idle else selected or "Off"
        rows.append((title(location), (value,)))
    return rows


def _summary(
    out: Report, host, avatar, *, bundle: str, default: bool, plan, upper, kept: list[str]
) -> None:
    """What will be installed and enabled: the bundle, each part's implementation, then the
    installation's two stages: the parts now, then at most the packages for the local
    inference of the capabilities kept (``upper``); model weights are no package of either.
    The models and credentials follow, as the installed packages say."""
    from alphaavatar.host.tools.setup.environment import megabytes

    becomes = "already the default" if default else "will become the default"
    later = len(upper.artifacts) - len(plan.artifacts)
    groups = {
        "Configuration": [
            ("Bundle", (f"{bundle} · {becomes}",)),
            ("Avatar ID", (avatar.avatar.id,)),
            ("Version", (f"{plan.version} · {plan.platform}",)),
        ],
        "Parts": _parts(host, avatar),
        "Installation": [
            ("Packages", (f"{len(plan.artifacts)}, then up to {later} for local inference",)),
            *([("Kept", (f"{', '.join(kept)} · from the current environment",))] if kept else []),
            (
                "Download",
                (
                    f"{megabytes(plan.download_bytes)}, then up to "
                    f"{megabytes(upper.download_bytes - plan.download_bytes)} of packages for "
                    "the local inference of the capabilities you keep",
                ),
            ),
            ("Model weights", ("Not included: each runner fetches its own as it first starts",)),
        ],
    }
    column = out.column([label for rows in groups.values() for label, _ in rows])
    for title, rows in groups.items():
        out.group(title, indent=4)
        for label, lines in rows:
            out.field(label, *lines, indent=6, column=column)
    out.write()


def _vectors(paths, catalog: dict[str, Any], avatar) -> None:
    """The vector stores the Avatar keeps where the bundle's plugins open them: one the bundle
    names another embedding for than made it is refused before anything is installed, as start
    would refuse it. The plugins are found by the modules the catalog records, uninstalled."""
    from alphaavatar.agents.utils.vdb.space import recorded_conflicts
    from alphaavatar.agents.workspace import WorkspacePaths
    from alphaavatar.host.tools.setup.environment import SetupError

    if not isinstance(modules := catalog.get("modules"), dict):
        raise SetupError("This build's catalog does not name its plugins' modules")

    root = avatar.avatar.workspace_root
    workspace = WorkspacePaths.from_root(root) if root else paths.workspace(avatar.avatar.id)
    if found := recorded_conflicts(avatar, workspace, modules):
        raise SetupError("\n".join(found))


def _unpublished(build: str) -> str:
    return (
        f"AlphaAvatar {build} is not a release, so its own wheels are published nowhere: give "
        "their directory, such as the one its package came from, or URL, with "
        "`alphaavatar setup --artifacts DIR`"
    )


def _inlined(texts: dict[str, str], name: str) -> dict[str, Any]:
    """The bundle's settings with its profiles inlined, as plain data."""
    import yaml

    bundle = yaml.safe_load(texts[f"bundles/{name}.yaml"])
    for section, reference in bundle.pop("profiles").items():
        bundle[section] = yaml.safe_load(texts[f"profiles/{reference}.yaml"])
    return bundle


def _single_file(texts: dict[str, str], name: str, home: Path, target: Path) -> None:
    """The bundle in one file, as config check reads it before its files exist."""
    import yaml

    bundle = _inlined(texts, name) | {"application": {"home": str(home)}}
    target.write_text(yaml.safe_dump(bundle, sort_keys=False, allow_unicode=True), "utf-8")


def _apart(out: Report, started: int) -> None:
    """A blank line after what the steps printed, before the result on stderr."""
    if out.lines > started:
        out.write()


def _refused(args: argparse.Namespace, error: BaseException, source) -> None:
    """With --plan, stdout holds JSON even for a refusal: why, as the report shows it; whether
    the configuration as written is at fault, and where (``describe_error``). A selection this
    release installs nothing for is the configuration's, at the setting that chooses it."""
    from dataclasses import asdict

    from alphaavatar.host.configs import describe_error
    from alphaavatar.host.configs.diagnosis.problems import path
    from alphaavatar.host.configs.loading.origins import locate
    from alphaavatar.host.tools.setup.choices import Unserved
    from alphaavatar.host.tools.setup.environment import SetupError
    from alphaavatar.host.tools.setup.plan import PlanError

    if not args.plan:
        return
    if isinstance(error, Unserved):
        chosen = [
            (location, f"chooses {what}, which this release's setup installs nothing for")
            for location, what in error.unserved.items()
            if path(*location.split(".")) == location  # A setting, not what reads one.
        ]
        found = locate(source, chosen) if source is not None else ()
        described = {
            "diagnostic": str(error),
            "configuration": True,
            "origins": [asdict(origin) for origin in found],
        }
    elif isinstance(error, SetupError | PlanError):
        described = {"diagnostic": str(error), "configuration": False, "origins": []}
    else:
        described = describe_error(error, source)
    print(json.dumps({"error": described}, indent=1))


def _interrupt(signum: int, frame: Any) -> None:
    raise SystemExit(128 + signum)


def _setup(args: argparse.Namespace) -> int:
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.utils import credential
    from alphaavatar.host.configs import (
        application_paths,
        format_failure,
        load_selections,
        select_configuration,
    )
    from alphaavatar.host.configs.credentials.sources import (
        fill_configured,
        load_environment,
        stored_credentials,
    )
    from alphaavatar.host.configs.diagnosis.problems import path
    from alphaavatar.host.configs.files.names import check_bundle_name
    from alphaavatar.host.configs.host_config import HostConfig
    from alphaavatar.host.configs.settings import read_settings, set_default_bundle
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup import choices
    from alphaavatar.host.tools.setup.environment import (
        Installation,
        SetupError,
        Sources,
        check_environment,
        check_machine,
        check_room,
        describe_bundle,
        holds,
        install,
        megabytes,
        plan_whole,
    )
    from alphaavatar.host.tools.setup.plan import PlanError, plan_install, plan_upper

    existing = args.bundle  # Set up as its settings say; without one, each part is asked.
    source = None  # The existing bundle's, once selected: where a refusal locates its settings.
    # With --plan, the settings this version does not have, left out of the plan: they decide
    # nothing it installs. Setting up refuses them, as every other command does.
    unknown: list | None = [] if args.plan else None
    terminal = sys.stdin.isatty()
    # The steps, and the questions under them; with --plan, stdout holds the plan alone.
    out = Report(sys.stderr if args.plan else sys.stdout)
    errors = Report(sys.stderr)
    enabled: list[str] = []
    values: dict[str, str] = {}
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

        plugins = catalog.get("plugins", {})
        chosen: dict[str, str | None] = {}
        if existing is None:
            out.begin(1, "Parts")
            out.wrapped("Each part starts from its default: Enter keeps it.", indent=4)
            name = _name(out, paths, args.name)
            avatar_id = args.avatar_id or _ask(out, "Avatar ID", name)
            chosen = _implementations(out, choices.choices(plugins))
            given = choices.given(chosen)
            parts = {section: value for section, value in given.items() if section != "host"}
            avatar = AvatarConfig.model_validate({"avatar": {"id": avatar_id}, **parts})
            host = HostConfig.model_validate(given.get("host", {}))
            out.step(1, "Parts", f"Bundle {name} · {len(avatar.implementations())} parts")
        else:
            name = check_bundle_name(existing)
            # Planned from the bundle's own settings, with no plugin installed yet.
            source = select_configuration(name, (), settings)
            host, avatar = load_selections(source, (), settings, unknown=unknown)
            out.step(1, "Parts", f"Bundle {name} · as its settings choose them")

        _vectors(paths, catalog, avatar)
        found, unserved = choices.bundle_requirements(host, avatar, plugins)
        if unserved:
            raise choices.Unserved(unserved)

        # Installing for this bundle never takes from another: what the current environment
        # holds stays planned, and the same plan reuses it.
        needed = tuple(sorted(found))
        kept = installation.installed_requirements()
        plan = plan_install(catalog, {*needed, *kept}, base=manifest["id"])
        # The second stage at most, before the capabilities are chosen: the packages the local
        # inference of every capability of the parts may need. It bounds the room alone: this
        # machine must run what installs, the parts now and the capabilities on later.
        upper = plan_upper(catalog, plan)
        if args.plan:
            document = plan.document() | {"id": plan.id, "download_bytes": plan.download_bytes}
            document["local_inference_up_to_bytes"] = upper.download_bytes - plan.download_bytes
            document["left_out"] = [path(*item["loc"]) for item in unknown or ()]
            print(json.dumps(document, indent=1))
            return 0

        check_machine(plan)
        check_room(installation, upper)
        if not sources.own and not holds(installation, plan):
            raise SetupError(_unpublished(manifest["id"]))
        if existing is not None:
            _session_credentials(host.rtc, os.environ)  # Its start's, before installing.

        out.begin(2, "Install")
        extra = sorted(set(kept) - set(needed))
        if extra and not terminal:
            out.wrapped(f"Kept from the current environment: {', '.join(extra)}", indent=4)
        if terminal:
            _summary(
                out,
                host,
                avatar,
                bundle=name,
                default=existing is not None and read_settings(paths).get("default_bundle") == name,
                plan=plan,
                upper=upper,
                kept=extra,
            )
            asked = (
                "Install and enable?"
                if existing
                else "Install, then choose the capabilities and models, and enable?"
            )
            if not _yes(out, asked):
                out.write()
                errors.status(ReportStatus.WARN, "Cancelled; nothing was enabled")
                errors.write()
                return 1

            out.begin(2, "Install")  # Its progress, on the step's line again.

        written: dict[str, Any] = {}
        saved: dict[str, str] = {}
        asked_of: dict[str, Any] = {}  # What 03 chose, and how its step ends, for 04 on.
        env, home = dict(os.environ), str(paths.root)

        def capabilities(parts: Path, installed) -> Any:
            """03, in the environment holding the parts: each capability, asked of a new
            bundle, shown as an existing one's settings choose it; then the whole plan, the
            parts' and the packages the runners of the capabilities on require for local
            inference, which this machine must run."""
            out.step(2, "Install", f"{len(installed.artifacts)} packages")
            out.begin(3, "Capabilities")
            if existing is None:
                request = {"home": home, "name": name, "avatar_id": avatar_id, "given": given}
                switched = _switches(out, describe_bundle(parts, request, env)["switches"])
                request["given"] = choices.given(chosen, switched)
                requires = describe_bundle(parts, request, env)["requires"]
                on = sum(switched.values())
                chosen_as = f"{on} on · {len(switched) - on} off"
                asked_of.update(request=request, switched=switched)
            else:
                described = describe_bundle(parts, {"home": home, "bundle": name}, env)
                _shown_switches(out, described["switches"])
                requires = described["requires"]
                chosen_as = "As the bundle's settings choose them"

            whole = plan_whole(catalog, installed, requires)
            if not sources.own and not installation.reusable(whole):
                raise SetupError(_unpublished(manifest["id"]))
            added = len(whole.artifacts) - len(installed.artifacts)
            size = megabytes(whole.download_bytes - installed.download_bytes)
            local = f"{added} packages, {size}" if added else "no packages to add"
            asked_of["step"] = f"{chosen_as} · local inference: {local}"
            out.begin(3, "Capabilities")  # Their packages' progress, on its line.
            return whole

        def check(environment: Path) -> None:
            out.step(3, "Capabilities", asked_of["step"])
            if existing is None:
                # Asked of what the installed packages say: each model of the capabilities
                # on, then the credentials they read.
                request, switched = asked_of["request"], asked_of["switched"]
                out.begin(4, "Models")
                answered = _models(out, describe_bundle(environment, request, env)["models"])
                request["given"] = choices.given(chosen, switched | answered)
                described = describe_bundle(environment, request, env)
                written.update(described["texts"])
                # The embeddings now chosen, against the vectors the Avatar keeps.
                document = _inlined(written, name)
                document.pop("host", None)
                _vectors(paths, catalog, AvatarConfig.model_validate(document))
                out.step(4, "Models", f"{len(answered)} chosen")

                out.begin(5, "Credentials")
                # Filled where the environment holds none from .env or the stored ones, as
                # start fills them: Enter keeps those as well.
                fill_configured([need["name"] for need in described["needs"]], settings)
                typed, kept_values = _credentials(described["needs"], paths, out, host.rtc)
                values.update(typed)
                saved.update(kept_values)
                out.step(5, "Credentials", f"Ready · {len(saved)} to store" if saved else "Ready")
            else:
                # Its models, shown as its settings choose them; then what its installed parts
                # read, filled as start fills it. Nothing is asked.
                described = describe_bundle(environment, {"home": home, "bundle": name}, env)
                out.begin(4, "Models")
                _shown(out, described["models"])
                out.step(4, "Models", "As the bundle's settings choose them")

                out.begin(5, "Credentials")
                fill_configured([need["name"] for need in described["needs"]], settings)
                needs = [need["name"] for need in described["needs"] if need["required"]]
                if missing := [need for need in needs if credential(need) is None]:
                    raise SetupError(
                        f"Missing credentials: {', '.join(missing)}, in the environment, .env "
                        "or the stored credentials"
                    )
                out.step(5, "Credentials", "From the environment, .env or those stored")

            out.begin(6, "Validate")
            with tempfile.TemporaryDirectory() as scratch:
                config = Path(scratch) / f"{name}.yaml"
                if existing is None:
                    _single_file(written, name, paths.root, config)
                count = check_environment(
                    environment, config if existing is None else name, env | values
                )
            out.step(6, "Validate", "PASS" + (f" · {count} runners" if count is not None else ""))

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
                        texts=written,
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

        target = install(
            installation,
            plan,
            sources,
            check=check,
            enable=enable,
            describe=capabilities,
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
        _refused(args, error, source)
        return 1
    except Exception as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, "Setup failed; nothing was enabled")
        errors.verbatim(format_failure(error))
        errors.write()
        _refused(args, error, source)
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
