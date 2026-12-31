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
from alphaavatar.host.cli.render import Report, home_relative

if TYPE_CHECKING:
    from collections.abc import Sequence

SCOPE = "Configuration and read-only path checks"


def _switches(switched: dict[str, bool]) -> str:
    """Capabilities switched on or off, e.g. ``conversation on, environment off``."""
    return ", ".join(
        f"{name.replace('_', ' ').replace('.', ' ')} {'on' if value else 'off'}"
        for name, value in switched.items()
    )


def _part(part: dict[str, Any]) -> str:
    """A part as the summary has it: its implementation, ``none`` if off, then its stores'
    backends, its switches and why it creates nothing yet; a section only switched, its
    switch, or each of them."""
    if "plugin" not in part:
        switched = part["switches"]
        if len(switched) == 1:
            return "on" if next(iter(switched.values())) else "off"
        return _switches(switched)

    details = [f"vdb: {part['vdb']}"] if part.get("vdb") else []
    if part.get("switches"):
        details.append(_switches(part["switches"]))
    if part.get("idle"):
        details.append(part["idle"])
    name = part["plugin"] if part["plugin"] is not None else "none"
    return name + (f"  ({'; '.join(details)})" if details else "")


def _lines(summary: dict[str, Any]) -> dict[str, dict[str, str]]:
    """Aligned facts by layer, as bundles lay out their profiles; "" holds the selection. Each
    part by the last key of its section, in its profile's layer."""
    from alphaavatar.host.configs import layers

    health = summary["health"]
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

    grouped: dict[str, dict[str, str]] = {
        "": {
            "config": config,
            "avatar_id": summary["avatar_id"],
            "home": summary["home"],
            "workspace": summary["workspace"],
        }
    }
    by_section = layers()
    for layer in by_section.values():
        grouped.setdefault(layer, {})
    for section, part in summary["plugins"].items():
        grouped[by_section[section.split(".")[0]]][section.rpartition(".")[2]] = _part(part)
    grouped[by_section["host"]]["health"] = f"{health['bind']}:{port}"
    grouped[by_section["runtime"]]["inference"] = inference
    return {layer: rows for layer, rows in grouped.items() if rows}


def _bare_package() -> bool:
    """An installed base package with no setup environment: plugins are yet to be installed."""
    from alphaavatar.host.tools.setup.environment import Installation, SetupError

    try:
        Installation.running()
    except SetupError:
        return False
    return sys.prefix == sys.base_prefix


def _reported(target: str | None, overrides: Sequence[str], **options: Any) -> int:
    """The check of ``config check --report``: each change on its own JSON line as it comes,
    then the answer (``{"result": ...}``), alone on stdout, whatever a plugin it loads prints
    going to stderr; the credentials and services checked too where asked (``options``)."""
    from alphaavatar.host.configs.diagnosis.checks import ConfigCheck

    answers = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

    def said(line: dict[str, Any]) -> None:
        answers.write(json.dumps(line, ensure_ascii=False) + "\n")
        answers.flush()

    answer = ConfigCheck(target, overrides, report=said, **options).run()
    said({"result": answer})
    return 0 if answer["valid"] else 2


def check(
    target: str | None,
    overrides: Sequence[str],
    *,
    as_json: bool,
    report: bool = False,
    credentials: bool = False,
    reach: bool = False,
    keep: Sequence[str] = (),
) -> int:
    from alphaavatar.host.configs import ConfigProblems, format_failure
    from alphaavatar.host.configs.diagnosis.checks import ConfigCheck

    options = {"credentials": credentials, "reach": reach, "keep": keep}
    if report:
        return _reported(target, overrides, **options)

    checked = ConfigCheck(target, overrides, **options)
    answer = checked.run()
    if (error := checked.error) is not None:
        if as_json:
            print(json.dumps({"valid": False, "error": answer["error"]}, indent=2))
            return 2

        out = Report(sys.stderr)
        out.title("Config check")
        out.status(ReportStatus.ERROR, f"{SCOPE} failed")
        out.write()
        if isinstance(error, ConfigProblems) and error.items:
            # Each setting at fault on its line, its parts apart on a narrow terminal.
            heading, message = format_failure(error).splitlines()[:2]
            out.verbatim(heading)
            out.wrapped(message.strip(), indent=4)
            out.missing(error.items, indent=6)
        else:
            out.verbatim(format_failure(error))  # The failing fields stay whole.
        if origins := answer["error"]["origins"]:  # The configuration as written: repair there.
            from alphaavatar.host.version import __version__

            out.write()
            out.repairs(origins, version=f"AlphaAvatar {__version__}", indent=2)
        out.write()
        return 2

    summary = {key: value for key, value in answer.items() if key not in ("valid", "checks")}
    if as_json:
        print(json.dumps({"valid": True, **summary}, indent=2, ensure_ascii=False))
        return 0

    layers = _lines(summary)  # Complete before printing anything.
    out = Report()
    out.title("Config check")
    out.status(ReportStatus.OK, f"{SCOPE} passed")

    # Values share one column; the selection, then the facts of each profile layer. A long
    # value goes on under its start, as the router's switches do.
    column = out.column([key for facts in layers.values() for key in facts])
    for layer, facts in layers.items():
        out.group(layer or "Configuration")
        for key, value in facts.items():
            out.field(key, value, column=column)
    out.write()
    return 0


def init(name: str, *, avatar_id: str) -> int:
    from alphaavatar.host.configs import (
        application_paths,
        create_bundle,
        format_failure,
        load_application,
    )
    from alphaavatar.host.configs.credentials.needs import configuration_needs
    from alphaavatar.host.configs.credentials.sources import load_env_file
    from alphaavatar.host.configs.diagnosis.capabilities import MissingCapabilities, offered
    from alphaavatar.host.configs.schemas import ConfigSource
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
