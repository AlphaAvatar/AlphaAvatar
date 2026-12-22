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
"""Configuration commands: no Host, runner, model, client, workspace or log socket.

Text reports go through the shared renderer (``cli.render``), over already redacted text;
JSON stays plain.
"""

from __future__ import annotations

import contextlib
import json
import os
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.core.log.records import clean
from alphaavatar.host.cli.enums import ReportStatus
from alphaavatar.host.cli.render import ATTENTION, Report, home_relative
from alphaavatar.host.cli.schemas import Span

if TYPE_CHECKING:
    from collections.abc import Sequence

SCOPE = "Configuration and read-only path checks"


def _name(plugin: str | None) -> str:
    return plugin if plugin is not None else "none"


def _tool(plugin: str | None) -> str | Span:
    """A tool's plugin; not on, ``none``, worth noticing though no fault."""
    return plugin if plugin is not None else Span("none", ATTENTION)


def _switch(enabled: bool) -> str:
    return "on" if enabled else "off"


def _switches(section: dict[str, Any], skip: tuple[str, ...] = ()) -> str:
    """A plugin's processor switches, e.g. ``turn taking on, environment off``."""
    return ", ".join(
        f"{name.replace('_', ' ')} {_switch(value)}"
        for name, value in section.items()
        if name not in ("plugin", *skip)
    )


def _lines(summary: dict[str, Any]) -> dict[str, dict[str, str | Span]]:
    """Aligned facts by layer, as bundles lay out their profiles; "" holds the selection.

    Plugins, tools and health are summarized, not listed raw; a tool not on is marked so.
    """
    from alphaavatar.host.configs import LAYERS

    plugins, tools, health = summary["plugins"], summary["plugins"]["tools"], summary["health"]

    stores = {}
    for name in ("memory", "persona"):
        store = plugins[name]
        details = [f"vdb: {store['vdb']}"] if store["vdb"] else []
        if switches := _switches(store, ("vdb",)):
            details.append(switches)
        stores[name] = _name(store["plugin"]) + (f"  ({'; '.join(details)})" if details else "")

    router = _name(plugins["router"]["plugin"])
    if switches := _switches(plugins["router"]):
        router += f"  ({switches})"

    vision = plugins["vision"]
    mcp = tools["mcp"]
    if mcp is not None:
        mcp = f"{mcp['plugin']}  ({mcp['servers']} server{'' if mcp['servers'] == 1 else 's'})"
    port = health["port"] if health["port"] is not None else "8081 (dev: free port)"

    runners = summary["inference"]
    parallel = [f"{method} x{workers}" for method, workers in runners.items() if workers > 1]
    inference = f"{len(runners)} runner{'' if len(runners) == 1 else 's'}" if runners else "none"
    if parallel:
        inference += f"  (workers: {', '.join(parallel)})"
    elif runners:
        inference += ", 1 worker each"

    source = summary["config"]
    config = f"bundle {source['bundle']}" if source["bundle"] else source["file"]
    config += "  (default)" if source["default"] else ""

    sections = {
        "host": {"rtc": plugins["rtc"], "health": f"{health['bind']}:{port}"},
        "runtime": {"inference": inference},
        "context": {"context": _name(plugins["context"])},
        "loop": {"loop": _name(plugins["loop"])},
        "voice": {
            "voice": "  ".join(f"{part}={_name(name)}" for part, name in plugins["voice"].items())
        },
        "vision": {"vision": f"on  (input: {vision['input']})" if vision["enabled"] else "off"},
        "status": {"status": _name(plugins["status"])},
        "router": {"router": router},
        "character": {"character": _name(plugins["character"])},
        "memory": {"memory": stores["memory"]},
        "persona": {"persona": stores["persona"]},
        "tools": {
            "deepresearch": _tool(tools["deepresearch"]),
            "rag": _tool(tools["rag"]),
            "mcp": _tool(mcp),
        },
    }

    layers: dict[str, dict[str, str | Span]] = {
        "": {
            "config": config,
            "avatar_id": summary["avatar_id"],
            "home": summary["home"],
            "workspace": summary["workspace"],
        }
    }
    for section, layer in LAYERS.items():
        layers.setdefault(layer, {}).update(sections[section])
    return layers


def _bare_package() -> bool:
    """An installed base package with no setup environment: plugins are yet to be installed."""
    from alphaavatar.host.tools.setup.environment import Installation, SetupError

    try:
        Installation.running()
    except SetupError:
        return False
    return sys.prefix == sys.base_prefix


def check(target: str | None, overrides: Sequence[str], *, as_json: bool) -> int:
    from alphaavatar.host.configs import (
        ConfigProblems,
        check_application_paths,
        check_capabilities,
        describe_error,
        describe_summary,
        format_failure,
        load_application,
        select_configuration,
        validate_plugin_settings,
    )
    from alphaavatar.host.configs.credentials import load_environment

    source = None  # What a failure's next step names, once selected.
    try:
        # The same .env and stored credentials start reads, for interpolated values, and the
        # default bundle from the same read of the settings.
        settings = load_environment(overrides)
        source = select_configuration(target, overrides, settings)
        config = load_application(source, overrides, settings)
        check_application_paths(config)
        validate_plugin_settings(config)
        check_capabilities(config)
        summary = describe_summary(config, source)
    except Exception as error:
        if as_json:
            print(json.dumps({"valid": False, "error": describe_error(error, source)}, indent=2))
            return 2

        report = Report(sys.stderr)
        report.title("Config check")
        report.status(ReportStatus.ERROR, f"{SCOPE} failed")
        report.write()
        if isinstance(error, ConfigProblems) and error.items:
            # Each setting at fault on its line, its parts apart on a narrow terminal.
            heading, message = format_failure(error).splitlines()[:2]
            report.verbatim(heading)
            report.wrapped(message.strip(), indent=4)
            report.missing(error.items, indent=6)
        else:
            report.verbatim(format_failure(error))  # The failing fields stay whole.
        report.write()
        return 2

    if as_json:
        print(json.dumps({"valid": True, **summary}, indent=2, ensure_ascii=False))
        return 0

    layers = _lines(summary)  # Complete before printing anything.
    report = Report()
    report.title("Config check")
    report.status(ReportStatus.OK, f"{SCOPE} passed")

    # Values share one column; the selection, then the facts of each profile layer. A long
    # value goes on under its start, as the router's switches do.
    column = report.column([key for facts in layers.values() for key in facts])
    for layer, facts in layers.items():
        report.group(layer or "Configuration")
        for key, value in facts.items():
            report.field(key, value, column=column)
    report.write()
    return 0


def init(name: str, *, avatar_id: str) -> int:
    from alphaavatar.host.configs import (
        ConfigSource,
        application_paths,
        create_bundle,
        format_failure,
        load_application,
    )
    from alphaavatar.host.configs.capabilities import MissingCapabilities, offered
    from alphaavatar.host.configs.credentials import configuration_needs, load_env_file
    from alphaavatar.host.tools.setup.choices import choices, given

    try:
        load_env_file()  # ALPHAAVATAR_HOME may come from the same .env that start reads.
        # In a package, the parts as setup offers them: one its catalog installs nothing for
        # is off, so setup can install the bundle; elsewhere, each schema's default.
        catalog = offered()
        chosen = given({c.location: c.default for c in choices(catalog)}) if catalog else None
        created = create_bundle(application_paths(), name, avatar_id=avatar_id, given=chosen)
    except FileExistsError as error:
        report = Report(sys.stderr)
        report.title("Config init")
        report.status(
            ReportStatus.ERROR, f"Refusing to overwrite an existing file: {error.filename}"
        )
        report.write()
        return 2
    except Exception as error:
        report = Report(sys.stderr)
        report.title("Config init")
        report.status(ReportStatus.ERROR, "Cannot create the configuration")
        report.write()
        report.verbatim(format_failure(error))
        report.write()
        return 2

    root = Path(os.path.commonpath(created.profiles))
    default = name
    if created.default_bundle != name:
        default = f"{clean(created.default_bundle)} (unchanged)"

    report = Report()
    report.title("Config init")
    report.status(ReportStatus.OK, "Bundle created")
    report.heading("Configuration")
    facts = {"Bundle": name, "Profiles": home_relative(root), "Default": default}
    column = report.column(list(facts))
    for key, value in facts.items():
        report.row(key, value, column=column)

    # Their names only, as the installed parts say they read them: set in the environment or
    # .env, never in the files. Parts not installed yet say nothing: setup asks once it has
    # installed them, and check names what is missing.
    bare, needs = _bare_package(), ()
    if not bare:
        source = ConfigSource(created.bundle, name, home=application_paths().root)
        with contextlib.suppress(MissingCapabilities):
            needs = configuration_needs(load_application(source))
    if needs:
        report.heading("Required credentials")
        for need in (need for need in needs if need.required):
            report.row(need.name)
        if optional := [need.name for need in needs if not need.required]:
            report.heading("Read if set")
            report.row(" · ".join(optional))

    report.heading("Next")
    if bare:
        # Setup installs what this bundle's settings need, then checks and enables it.
        report.command(f"alphaavatar setup {name}")
    else:
        # Checked, then diagnosed, before anything starts.
        report.command(f"alphaavatar config check {name}")
        report.command(f"alphaavatar doctor {name}")
    report.write()
    return 0
