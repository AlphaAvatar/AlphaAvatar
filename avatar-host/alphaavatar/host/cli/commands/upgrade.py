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
"""`alphaavatar upgrade`: this Linux installation to another build, switched to once checked.

``--check`` reads the current build and the target's, and changes nothing. Otherwise the
target's package is verified and unpacked beside the current version, then the upgrade is
handed to the target's own command (``--continue``): when setup made the environment current
runs, it plans the default bundle's environment, installs it beside the current one and checks
it, then switches current once. The default bundle and its credentials are read under the
installation's lock, by the target. A failure or signal before that leaves what a person uses
as it was, and says what current runs on stderr. ``--recover`` is the target's command
recovering a transaction its executor left, for an installer that holds the lock. Nothing here
starts a session, runner or model, nor writes to the application home; ``alphaavatar cleanup``
removes what the previous build leaves.
"""

from __future__ import annotations

import json
import os
import shlex
import signal
import sys
from typing import TYPE_CHECKING, Any

from alphaavatar.host.cli.enums import ReportStatus
from alphaavatar.host.cli.render import STATUS, Report, home_relative

if TYPE_CHECKING:
    import argparse


def _interrupt(signum: int, frame: Any) -> None:
    raise SystemExit(128 + signum)


def _stopped_once(signum: int, frame: Any) -> None:
    """The first Ctrl-C, SIGTERM or SIGHUP stops the executor; those after it, such as the
    copy the installer passes on of a Ctrl-C its process group got, leave it undoing that."""
    for other in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(other, signal.SIG_IGN)
    if signum == signal.SIGINT:
        raise KeyboardInterrupt
    raise SystemExit(128 + signum)


def _installation():
    from alphaavatar.host.tools.setup.environment import Installation, SetupError

    try:
        return Installation.running()
    except SetupError:
        raise SetupError(
            "upgrade replaces an AlphaAvatar package install.sh installed; "
            f"{sys.base_prefix} is not one. In a checkout, `git pull` and "
            "`uv sync --all-packages --locked` update it"
        ) from None


def _source(args: argparse.Namespace):
    from alphaavatar.host.tools.upgrade.upgrade import package_file, release

    if args.file is not None:
        return package_file(args.file, sha256=args.sha256, artifacts=args.artifacts)
    return release(args.version, sha256=args.sha256, artifacts=args.artifacts)


def _again(args: argparse.Namespace) -> str:
    """The upgrade --check looked for."""
    words = ["alphaavatar", "upgrade"]
    for option in ("version", "file", "sha256", "artifacts"):
        if (value := getattr(args, option)) is not None:
            words += [f"--{option}", value]
    return shlex.join(words)


def _check(args: argparse.Namespace, installation, out: Report) -> int:
    from alphaavatar.host.tools.setup.environment import SetupError
    from alphaavatar.host.tools.upgrade.enums import Verdict
    from alphaavatar.host.tools.upgrade.upgrade import accepted, compare, current_manifest, inspect

    current = current_manifest(installation)
    source = _source(args)
    target = inspect(source)
    verdict = compare(current, target)
    refused = None
    if verdict == Verdict.UPGRADE:
        try:
            accepted(target)
        except SetupError as error:
            refused = str(error)

    if refused is not None:
        out.status(ReportStatus.WARN, f"Not upgradable from this build: AlphaAvatar {target['id']}")
    else:
        out.status(
            *{
                Verdict.CURRENT: (
                    ReportStatus.OK,
                    f"The target is current already: AlphaAvatar {current['id']}",
                ),
                Verdict.UPGRADE: (ReportStatus.OK, f"Upgradable to AlphaAvatar {target['id']}"),
                Verdict.OLDER: (
                    ReportStatus.WARN,
                    f"Not an upgrade: AlphaAvatar {target['version']} is older",
                ),
            }[verdict]
        )

    facts = {"Current": current["id"], "Target": target["id"], "From": str(source.package)}
    column = out.column(list(facts))
    for key, value in facts.items():
        out.row(key, value, indent=STATUS, column=column)
    if refused is not None:
        out.note(refused, indent=STATUS)

    if verdict == Verdict.UPGRADE and refused is None:
        out.heading("Next")
        out.command(_again(args))
    out.write()
    return 0


def _apart(out: Report, started: int) -> None:
    """A blank line after what the steps printed, before the result on stderr."""
    if out.lines > started:
        out.write()


def _outcome(installation, before: str | None) -> str:
    """What current runs as the upgrade ends, as the disk has it."""
    from alphaavatar.host.tools.setup.environment import SetupError

    try:
        now = installation.current_base() if installation is not None else None
    except SetupError:
        now = None
    if before is None:
        return "nothing changed"
    if now is None or now == before:
        return f"AlphaAvatar {before} stays current"
    return f"AlphaAvatar {now} is current"


def _upgrade(args: argparse.Namespace) -> int:
    from alphaavatar.host.configs import application_paths, format_failure
    from alphaavatar.host.configs.credentials import load_env_file
    from alphaavatar.host.tools.setup.environment import SetupError
    from alphaavatar.host.tools.setup.plan import PlanError
    from alphaavatar.host.tools.upgrade.upgrade import ExecutorEnded, upgrade as upgrading

    out, errors = Report(), Report(sys.stderr)
    out.title("Upgrade")
    out.write()
    started = out.lines
    installation = before = None
    failed = "Check failed" if args.check else "Upgrade failed"

    def step(number: int, name: str, summary: str | None) -> None:
        if summary is None:
            out.begin(number, name)
        else:
            out.step(number, name, summary)

    def progress(line: str) -> None:
        if not line.startswith("Checking the environment"):  # Validate is its own step.
            out.progress(line)

    try:
        installation = _installation()
        before = installation.current_base()
        if args.check:
            return _check(args, installation, out)

        file = load_env_file()  # The one start reads; the stored ones are read under the lock.
        result = upgrading(
            installation,
            _source(args),
            paths=application_paths(),
            environ=dict(os.environ),
            file=file,
            step=step,
            progress=progress,
        )
    except ExecutorEnded as ended:
        return ended.code  # The target's executor said why, on this command's output.
    except (KeyboardInterrupt, SystemExit) as stop:
        _apart(out, started)
        stopped = "Interrupted" if isinstance(stop, KeyboardInterrupt) else "Stopped"
        errors.status(ReportStatus.WARN, f"{stopped}; {_outcome(installation, before)}")
        errors.write()
        if isinstance(stop, KeyboardInterrupt):
            return 130
        return stop.code if isinstance(stop.code, int) else 1
    except (SetupError, PlanError) as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, f"{failed}; {_outcome(installation, before)}")
        errors.verbatim(str(error), indent=STATUS)
        errors.write()
        return 1
    except Exception as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, f"{failed}; {_outcome(installation, before)}")
        errors.verbatim(format_failure(error))
        errors.write()
        return 2

    if result.current == result.previous:
        out.status(
            ReportStatus.OK, f"AlphaAvatar {result.current} is current already; nothing to do"
        )
        out.write()
        return 0

    out.write()
    out.status(ReportStatus.OK, f"Upgraded to AlphaAvatar {result.current}")
    bundle = result.bundle
    facts = {"Previous": result.previous, "Current": home_relative(result.path)}
    if bundle is not None:
        facts["Bundle"] = bundle
    column = out.column(list(facts))
    for key, value in facts.items():
        out.row(key, value, indent=STATUS, column=column)

    kept = "version and its environment stay" if bundle is not None else "version stays"
    removed = "them" if bundle is not None else "it"
    out.note(f"The previous {kept} until `alphaavatar cleanup` removes {removed}.", indent=STATUS)

    out.heading("Next")
    out.command(f"alphaavatar doctor {bundle}" if bundle is not None else "alphaavatar setup")
    out.write()
    return 0


def carried_out(installation, descriptor: int) -> int:
    """``upgrade --continue FD``: the upgrade an installer hands this build, ``installation``,
    carried out by its executor, which says its steps; its result is written for the installer
    to say. A failure or a stop is said here, on stderr; then, the executor's last step, what
    the transaction made goes, this build's base last."""
    from alphaavatar.host.configs import application_paths, format_failure
    from alphaavatar.host.configs.credentials import load_env_file
    from alphaavatar.host.tools.setup.environment import SetupError
    from alphaavatar.host.tools.setup.plan import PlanError
    from alphaavatar.host.tools.upgrade.executor import carry_out, finish
    from alphaavatar.host.tools.upgrade.handover import MEMBER, received
    from alphaavatar.host.tools.upgrade.schemas import Handover

    out, errors = Report(), Report(sys.stderr)
    handover = None

    def step(number: int, name: str, summary: str | None) -> None:
        if summary is None:
            out.begin(number, name)
        else:
            out.step(number, name, summary)

    def progress(line: str) -> None:
        if not line.startswith("Checking the environment"):  # Validate is its own step.
            out.progress(line)

    def failed(label: str, status: ReportStatus) -> None:
        out.write()  # Apart from the steps above it, the installer's or this run's.
        source = handover.source if handover is not None else None
        errors.status(status, f"{label}; {_outcome(installation, source)}")

    succeeded = False
    try:
        handover = Handover.read(received(descriptor))
        # Each process this one starts is the transaction's: nothing of it is removed while
        # one runs on, whatever ends this process.
        os.environ[MEMBER] = handover.transaction
        file = load_env_file()  # Or the values the installer read, as it hands them over.
        result = carry_out(
            installation,
            handover,
            paths=application_paths(),
            environ=dict(os.environ),
            file=file,
            step=step,
            progress=progress,
        )
        handover.result.write_text(json.dumps(result.document()), encoding="utf-8")
        succeeded = True
        return 0
    except (KeyboardInterrupt, SystemExit) as stop:
        stopped = "Interrupted" if isinstance(stop, KeyboardInterrupt) else "Stopped"
        failed(stopped, ReportStatus.WARN)
        errors.write()
        if isinstance(stop, KeyboardInterrupt):
            return 130
        return stop.code if isinstance(stop.code, int) else 1
    except (SetupError, PlanError) as error:
        failed("Upgrade failed", ReportStatus.FAIL)
        errors.verbatim(str(error), indent=STATUS)
        errors.write()
        return 1
    except Exception as error:
        failed("Upgrade failed", ReportStatus.FAIL)
        errors.verbatim(format_failure(error))
        errors.write()
        return 2
    finally:
        # The last step of a run that did not switch, however it ended: what it made goes.
        if handover is not None and not succeeded:
            try:
                finish(installation, handover.transaction)
            except (OSError, SetupError, KeyboardInterrupt, SystemExit) as error:
                why = str(error) or type(error).__name__
                errors.verbatim(
                    f"What this upgrade made is not all removed ({why}); its record stays, and "
                    "the next installation into this prefix removes it",
                    indent=STATUS,
                )
                errors.write()


def recovered(installation, descriptor: int) -> int:
    """``upgrade --recover FD``: a transaction an executor of this build left, recovered under
    the lock the installer hands over; what happened is said on stderr."""
    from alphaavatar.host.configs import format_failure
    from alphaavatar.host.tools.setup.environment import SetupError
    from alphaavatar.host.tools.upgrade.executor import recover
    from alphaavatar.host.tools.upgrade.handover import received
    from alphaavatar.host.tools.upgrade.schemas import Recovery

    errors = Report(sys.stderr)
    try:
        said = recover(installation, Recovery.read(received(descriptor)), os.environ)
    except SetupError as error:
        errors.status(ReportStatus.FAIL, "Recovery failed")
        errors.verbatim(str(error), indent=STATUS)
        errors.write()
        return 1
    except Exception as error:
        errors.status(ReportStatus.FAIL, "Recovery failed")
        errors.verbatim(format_failure(error))
        errors.write()
        return 2

    errors.status(ReportStatus.WARN, said)
    errors.write()
    return 0


def upgrade(args: argparse.Namespace) -> int:
    if args.recovery is not None:
        return recovered(_installation(), args.recovery)

    if args.handover is not None:
        stops = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
        handlers = {signum: signal.signal(signum, _stopped_once) for signum in stops}
        try:
            return carried_out(_installation(), args.handover)
        finally:
            for signum, handler in handlers.items():
                signal.signal(signum, handler)

    # SIGTERM and SIGHUP unwind like Ctrl-C, so the upgrade's cleanups run.
    handlers = {
        signum: signal.signal(signum, _interrupt) for signum in (signal.SIGTERM, signal.SIGHUP)
    }
    try:
        return _upgrade(args)
    finally:
        for signum, handler in handlers.items():
            signal.signal(signum, handler)
