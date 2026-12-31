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
"""``alphaavatar``: its arguments, each command's own (``_parser``); what argparse cannot check of
them, checked before anything runs (``_checked``); and each command run by its own module under
``commands``, imported only when it runs (``_run``)."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import TYPE_CHECKING

from alphaavatar.host.version import __version__

if TYPE_CHECKING:
    from collections.abc import Sequence

VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?")  # As install.sh takes one
SHA256 = re.compile(r"[0-9a-f]{64}")


def _configured(command: argparse.ArgumentParser, *, json_output: bool) -> None:
    """A configuration to run with: a bundle or file, and KEY=VALUE overrides."""
    command.add_argument(
        "config",
        nargs="?",
        help="Bundle name, or a YAML/JSON file path; omitted: the default bundle",
    )
    command.add_argument("overrides", nargs="*", metavar="KEY=VALUE")
    if json_output:
        command.add_argument("--json", action="store_true", help="Print JSON for tools")


def _add_runs(commands: argparse._SubParsersAction) -> None:
    """``dev``, ``start`` and ``stop``: an Avatar run."""
    _configured(
        commands.add_parser("dev", help="Run the runtime alone in development mode"),
        json_output=False,
    )
    _configured(
        commands.add_parser(
            "start",
            help="Start an Avatar on the Host running for this home, or on a Host of its own that "
            "ends with it; Ctrl+C stops the Avatar",
        ),
        json_output=False,
    )
    commands.add_parser("stop", help="Stop the Avatar of the running Host; the Host keeps running")


def _add_host(commands: argparse._SubParsersAction) -> None:
    """``host``: the Host management service and what it manages, and the relay service."""
    host = commands.add_parser(
        "host", help="Run the Host management service, or manage the running Host"
    )
    actions = host.add_subparsers(dest="action", required=True)

    serve = actions.add_parser(
        "start", help="Run the Host management service in the foreground, no Avatar until asked"
    )
    serve.add_argument(
        "--local-port", type=int, help="The local entry's port on this computer (default 8091)"
    )
    serve.add_argument("--bind", help="The network entry's address (default: no network entry)")
    serve.add_argument("--port", type=int, help="The network entry's port (default 8092)")
    serve.add_argument(
        "--url",
        metavar="URL",
        help="Where devices reach the Host from elsewhere, when not where it listens: a public "
        "IP, an EIP, a name or a forwarder in front (https://ADDRESS:PORT)",
    )
    serve.add_argument(
        "--artifacts",
        metavar="DIR|URL",
        help="Where this build's own wheels are, if not its release, for what Setup installs "
        "from an App: the CI build's directory",
    )

    status = actions.add_parser("status", help="Show the running Host and its Avatar")
    status.add_argument("--json", action="store_true", help="Print JSON for tools")
    actions.add_parser("stop", help="Stop the running Host and its Avatar")
    restart = actions.add_parser(
        "restart",
        help="Start the running Host again as it was started, with the packages installed since",
    )
    restart.add_argument(
        "--stop-avatar",
        action="store_true",
        help="Stop its running Avatar, and the sessions with it, to restart",
    )
    actions.add_parser(
        "locate",
        help="Print, as JSON for tools, this application home and its running Host, if any",
    )

    pair = actions.add_parser(
        "pair", help="Create a pairing code and decide the requests made with it"
    )
    decision = pair.add_mutually_exclusive_group()
    decision.add_argument("--approve", metavar="REQUEST", help="Approve one pairing request")
    decision.add_argument("--reject", metavar="REQUEST", help="Reject one pairing request")
    pair.add_argument(
        "--url",
        metavar="URL",
        help="The HTTPS address the invitation names, when devices reach the Host by another",
    )
    devices = actions.add_parser("devices", help="List the paired devices")
    devices.add_argument("--revoke", metavar="DEVICE", help="Stop authorizing one device")

    relay = actions.add_parser(
        "relay",
        help="Run a relay service in the foreground, for devices no direct route reaches: on a "
        "server both they and the Hosts reach",
    )
    relay.add_argument(
        "--config", required=True, metavar="FILE", help="The relay's settings (YAML)"
    )


def _add_config(commands: argparse._SubParsersAction) -> None:
    """``config``: a bundle made, or a configuration checked."""
    config = commands.add_parser("config", help="Create or check application configuration")
    actions = config.add_subparsers(dest="action", required=True)
    init = actions.add_parser("init", help="Create a minimal bundle and its profiles")
    init.add_argument("name", help="Bundle name: lowercase letters, digits, '-' or '_'")
    init.add_argument("--avatar-id", required=True, help="Stable Avatar identifier")
    check = actions.add_parser("check", help="Validate a configuration without starting anything")
    _configured(check, json_output=False)
    output = check.add_mutually_exclusive_group()
    output.add_argument("--json", action="store_true", help="Print JSON for tools")
    output.add_argument(
        "--report",
        action="store_true",
        help="Print each check as it changes, one JSON line each, then the answer",
    )
    check.add_argument(
        "--credentials",
        action="store_true",
        help="Also check that each credential the configuration needs holds a value, as start "
        "reads them",
    )
    check.add_argument(
        "--reach",
        action="store_true",
        help="Also reach each service the configuration's parts reach as they run: its server "
        "answering a connection, nothing asked of it and no credential sent",
    )
    check.add_argument(
        "--keep",
        action="append",
        default=[],
        metavar="CHECK",
        help="A part's check (part:<setting>) passed earlier over files and packages unchanged "
        "since: not run again, standing as passed",
    )


def _add_setup(commands: argparse._SubParsersAction) -> None:
    setup = commands.add_parser(
        "setup",
        help="Install what a bundle needs, check it, then enable it: an existing bundle, or "
        "one asked for part by part, each part at its default",
    )
    setup.add_argument(
        "bundle",
        nargs="?",
        help="An existing bundle, as config init makes it or as edited: no questions, the "
        "credentials from the environment. Omitted: asked in a terminal",
    )
    setup.add_argument("--name", help="The new bundle's name, when asked (default: avatar)")
    setup.add_argument("--avatar-id", help="The new bundle's Avatar ID (default: the name)")
    setup.add_argument(
        "--artifacts",
        metavar="DIR|URL",
        help="Where this build's own wheels are, if not its release: the CI build's directory",
    )
    setup.add_argument(
        "--plan", action="store_true", help="Print the install plan as JSON; change nothing"
    )


def _add_upgrade(commands: argparse._SubParsersAction) -> None:
    upgrade = commands.add_parser(
        "upgrade",
        help="Upgrade this installation to another build, the latest release by default: its "
        "environment for the default bundle prepared and checked before current switches",
    )
    upgrade.add_argument(
        "--check", action="store_true", help="Show the current and target builds; change nothing"
    )
    target = upgrade.add_mutually_exclusive_group()
    target.add_argument("--version", metavar="X.Y.Z", help="That release's package")
    target.add_argument(
        "--file",
        metavar="PACKAGE",
        help="A downloaded package, such as a CI build: its own wheels are looked for beside it",
    )
    upgrade.add_argument(
        "--sha256", metavar="HEX", help="The package's SHA-256 (default: the .sha256 beside it)"
    )
    upgrade.add_argument(
        "--artifacts",
        metavar="DIR|URL",
        help="Where the target build's own wheels are, if neither beside --file nor its release",
    )
    # The handover (tools/upgrade/handover.py): an installer starts the target build's command
    # with the document on FD; never typed by a person.
    handed = upgrade.add_mutually_exclusive_group()
    handed.add_argument("--continue", dest="handover", type=int, help=argparse.SUPPRESS)
    handed.add_argument("--recover", dest="recovery", type=int, help=argparse.SUPPRESS)


def _add_cleanup(commands: argparse._SubParsersAction) -> None:
    cleanup = commands.add_parser(
        "cleanup",
        help="Remove the environments and builds current does not use, as upgrades leave them; "
        "with every alphaavatar start of this installation stopped",
    )
    cleanup.add_argument(
        "--dry-run",
        action="store_true",
        help="List what would be removed, the space it takes, and what stays and why; change "
        "nothing",
    )


def _add_doctor(commands: argparse._SubParsersAction) -> None:
    doctor = commands.add_parser(
        "doctor",
        help="Diagnose the installation and a configuration: static checks, then the runtime "
        "diagnosis on fixed samples, each scenario in rounds (once agreed, or authorized)",
    )
    _configured(doctor, json_output=True)
    doctor.add_argument("--list", action="store_true", help="List the checks without running")
    doctor.add_argument(
        "--no-metrics",
        action="store_true",
        help="Static checks alone: no runtime diagnosis, no runner, nothing contacted",
    )
    doctor.add_argument(
        "--rounds",
        type=int,
        default=5,
        metavar="N",
        help="How many times each scenario runs, each in a session of its own (default 5)",
    )


def _parser() -> argparse.ArgumentParser:
    """Every command's arguments, the commands in the order their help lists them."""
    parser = argparse.ArgumentParser(
        prog="alphaavatar", description="Run and configure an AlphaAvatar Host."
    )
    parser.add_argument("--version", action="version", version=f"AlphaAvatar {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)
    for add in (
        _add_runs,
        _add_host,
        _add_config,
        _add_setup,
        _add_upgrade,
        _add_cleanup,
        _add_doctor,
    ):
        add(commands)
    return parser


def _checked(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    """What argparse cannot check of ``args``, refused (``parser.error`` exits) before any command
    runs. A KEY=VALUE given as the configuration is an override, never a bundle or file: the
    default bundle applies."""
    if "=" in (getattr(args, "config", None) or ""):
        args.overrides.insert(0, args.config)
        args.config = None
    for item in getattr(args, "overrides", ()):
        if "=" not in item or not item.partition("=")[0]:
            parser.error("Configuration overrides must use KEY=VALUE")

    command, action = args.command, getattr(args, "action", None)
    if command == "host" and action == "start" and args.port is not None:
        if not 0 <= args.port <= 65535:
            parser.error("--port takes 0 to 65535")
    if command == "setup" and args.bundle is not None and (args.name or args.avatar_id):
        parser.error("--name and --avatar-id name a new bundle; an existing one has both")
    if command == "upgrade" and args.version is not None and not VERSION.fullmatch(args.version):
        parser.error("--version takes a release's X.Y.Z")
    if command == "upgrade" and args.sha256 is not None and not SHA256.fullmatch(args.sha256):
        parser.error("--sha256 takes 64 hex digits")
    if command == "upgrade" and (args.handover, args.recovery) != (None, None):
        given = (args.check, args.version, args.file, args.sha256, args.artifacts)
        if any(value not in (None, False) for value in given):
            parser.error("--continue and --recover take the handover document alone")
    if command == "doctor" and not 1 <= args.rounds <= 50:
        parser.error("--rounds takes 1 to 50")
    if command == "doctor" and args.list and (args.config is not None or args.overrides):
        parser.error("--list takes no configuration")


def _host(args: argparse.Namespace) -> int:
    """``stop`` and ``host``: a running Host asked (one that does not answer, or is of another
    release, said so), or the Host or a relay run in the foreground."""
    from alphaavatar.host.service.management.client import HostIncompatible, HostUnavailable

    from .commands import host

    if args.command == "host" and args.action == "relay":
        return host.relay(Path(args.config))

    try:
        if args.command == "stop":
            return host.stop()
        if args.action == "start":
            return host.serve(args.bind, args.port, args.local_port, args.url, args.artifacts)
        if args.action == "status":
            return host.status(as_json=args.json)
        if args.action == "stop":
            return host.shutdown()
        if args.action == "restart":
            return host.restart(stop_avatar=args.stop_avatar)
        if args.action == "locate":
            return host.locate()
        if args.action == "pair":
            return host.pair(approve=args.approve, reject=args.reject, url=args.url)
        return host.devices(revoke=args.revoke)
    except HostUnavailable as error:
        print(f"The Host does not answer: {error}", file=sys.stderr)
        return host.NO_HOST
    except HostIncompatible as error:
        print(str(error), file=sys.stderr)
        return 1


def _run(args: argparse.Namespace) -> int:
    """Run the command ``args`` name, by its own module: its exit code."""
    if args.command == "setup":
        from .commands.setup import setup

        return setup(args)
    if args.command == "upgrade":
        from .commands.upgrade import upgrade

        return upgrade(args)
    if args.command == "cleanup":
        from .commands.cleanup import cleanup

        return cleanup(args)
    if args.command in ("dev", "start"):
        from .commands.run import run

        return run(args.config, args.overrides, devmode=args.command == "dev")
    if args.command in ("stop", "host"):
        return _host(args)
    if args.command == "doctor":
        from .commands.doctor import doctor

        return doctor(
            args.config,
            args.overrides,
            as_json=args.json,
            listing=args.list,
            metrics=not args.no_metrics,
            rounds=args.rounds,
        )

    from .commands import config as configuration

    if args.action == "check":
        return configuration.check(
            args.config,
            args.overrides,
            as_json=args.json,
            report=args.report,
            credentials=args.credentials,
            reach=args.reach,
            keep=args.keep,
        )
    return configuration.init(args.name, avatar_id=args.avatar_id)


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    _checked(parser, args)
    return _run(args)
