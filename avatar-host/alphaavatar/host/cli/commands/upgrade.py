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
handed to the target's own command (``--continue``): when setup made the environment current runs,
it plans the default bundle's environment, installs it beside the current one and checks it, then
switches current once. The default bundle and its credentials are read under the installation's
lock, by the target. A failure or signal before that leaves what a person uses as it was, and says
what current runs on stderr. The configuration is never written: once the target is installed and
checked, it checks every bundle, and one it refuses stops nothing, the upgrade ending with its
configuration to repair, each setting at fault named in the file it is written in; one whose check
does not tell is named not checked, never passed. A configuration from which the target cannot tell
what to install (a value it refuses of a setting it has, a selection it does not provide) leaves it
all as it was, the target ready: the upgrade is pending until it is repaired and the same command
runs again. ``--recover`` is the target's command recovering a transaction its executor left, for
an installer that holds the lock. Nothing here starts a session, runner or model, nor writes to the
application home; ``alphaavatar cleanup`` removes what the previous build leaves.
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


def _refusal(report: Report, error: dict[str, Any], version: str, indent: int) -> None:
    """A configuration a build refuses as written: each setting at fault in the file it is
    written in; where nothing told which, its diagnostic as the check said it."""
    if error.get("origins"):
        report.repairs(error["origins"], version=version, indent=indent)
    else:
        report.verbatim(error["diagnostic"], indent=indent)


def _template(report: Report, target: str, command: str, bundle: str, indent: int) -> None:
    """The target's own command writing each section as it takes it, into an empty
    application home: the template to repair a configuration by."""
    report.wrapped(
        f"How AlphaAvatar {target} writes each section, by its own command into an empty "
        "application home, this one left as it is; a part whose packages are not installed "
        "has its own settings (init_config) left empty there:",
        indent=indent,
    )
    report.command(
        f'ALPHAAVATAR_HOME="$(mktemp -d)" {command} config init {bundle} --avatar-id {bundle}'
    )


def _pending(report: Report, error: dict[str, Any], installation, handover) -> None:
    """Why the upgrade waits, under its status: the default bundle's configuration, from
    which the target cannot tell what to install, its files in the application home; then the
    next run, and the target's template."""
    bundle, target = error.get("bundle"), handover.target
    base = installation.prefix / "versions" / target
    named = f"bundle {bundle}'s configuration" if bundle else "the configuration"
    report.wrapped(
        f"AlphaAvatar {target} is ready, in {home_relative(base)}, but cannot tell what to "
        f"install from {named}, its files in {home_relative(handover.home)}:",
        indent=STATUS,
    )
    report.write()
    _refusal(report, error, f"AlphaAvatar {target}", STATUS)
    report.write()
    report.wrapped(
        "Repair it, then run the same install or upgrade command again: it plans from the "
        "configuration again before anything changes, and each part's own settings, read once "
        "its packages are installed, may then name more.",
        indent=STATUS,
    )
    command = shlex.quote(str(base / "bin" / "alphaavatar"))
    _template(report, target, command, bundle or "settings", STATUS)


def _kept(installation) -> int | None:
    """When the outcome kept now was written (None: none is kept): which run wrote it."""
    from alphaavatar.host.tools.upgrade.handover import OUTCOME

    try:
        return os.stat(installation.prefix / OUTCOME, follow_symlinks=False).st_mtime_ns
    except OSError:
        return None


def _noted(installation, document: dict[str, Any], errors: Report) -> None:
    """How this upgrade ended, kept for the Host to tell (``write_outcome``); one that cannot be
    written is said, the upgrade's own end unchanged."""
    from alphaavatar.host.tools.upgrade.handover import write_outcome

    try:
        write_outcome(installation.prefix, document)
    except OSError as error:
        errors.verbatim(
            f"How this upgrade ended is not kept for the Host to tell: {error.strerror or error}",
            indent=STATUS,
        )
        errors.write()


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
    from alphaavatar.host.configs.credentials.sources import load_env_file
    from alphaavatar.host.tools.setup.environment import SetupError
    from alphaavatar.host.tools.setup.plan import PlanError
    from alphaavatar.host.tools.upgrade.handover import outcome
    from alphaavatar.host.tools.upgrade.upgrade import ExecutorEnded, upgrade as upgrading

    out, errors = Report(), Report(sys.stderr)
    out.title("Upgrade")
    out.write()
    started = out.lines
    installation = before = kept = None
    failed = "Check failed" if args.check else "Upgrade failed"

    def step(number: int, name: str, summary: str | None) -> None:
        if summary is None:
            out.begin(number, name)
        else:
            out.step(number, name, summary)

    def progress(line: str) -> None:
        if not line.startswith("Checking the environment"):  # Validate is its own step.
            out.progress(line)

    def ended(state: str, failure: str) -> None:
        """What failed before the target's executor began, kept as this upgrade's outcome: none
        once the executor or a recovery kept one since this command began, which says more."""
        if installation is None or args.check or _kept(installation) != kept:
            return
        try:
            now = installation.current_base()
        except SetupError:
            now = None
        document = outcome(state, previous=before, target=None, current=now, failure=failure)
        _noted(installation, document, errors)

    try:
        installation = _installation()
        before, kept = installation.current_base(), _kept(installation)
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
        ended("stopped", stopped)
        if isinstance(stop, KeyboardInterrupt):
            return 130
        return stop.code if isinstance(stop.code, int) else 1
    except (SetupError, PlanError) as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, f"{failed}; {_outcome(installation, before)}")
        errors.verbatim(str(error), indent=STATUS)
        errors.write()
        ended("failed", str(error))
        return 1
    except Exception as error:
        _apart(out, started)
        errors.status(ReportStatus.FAIL, f"{failed}; {_outcome(installation, before)}")
        errors.verbatim(format_failure(error))
        errors.write()
        ended("failed", format_failure(error))
        return 2

    if result.current == result.previous:
        out.status(
            ReportStatus.OK, f"AlphaAvatar {result.current} is current already; nothing to do"
        )
        out.write()
        return 0

    out.write()
    left = [
        said
        for said, names in (
            ("configuration to repair", result.repair),
            ("bundles not checked", result.unchecked),
        )
        if names
    ]
    if left:
        out.status(ReportStatus.WARN, f"Updated to AlphaAvatar {result.current}; {', '.join(left)}")
    else:
        out.status(ReportStatus.OK, f"Upgraded to AlphaAvatar {result.current}")
    bundle = result.bundle
    facts = {"Previous": result.previous, "Current": home_relative(result.path)}
    if bundle is not None:
        facts["Bundle"] = bundle
    if result.repair:
        facts["Repair"] = ", ".join(result.repair)
    if result.unchecked:
        facts["Unchecked"] = ", ".join(result.unchecked)
    column = out.column(list(facts))
    for key, value in facts.items():
        out.row(key, value, indent=STATUS, column=column)

    kept = "version and its environment stay" if bundle is not None else "version stays"
    removed = "them" if bundle is not None else "it"
    out.note(f"The previous {kept} until `alphaavatar cleanup` removes {removed}.", indent=STATUS)

    if result.repair:
        out.note(
            "AlphaAvatar is updated; the bundles to repair do not start until their "
            "configuration is: repair what is named above, then check each again.",
            indent=STATUS,
        )
    if result.unchecked:
        out.note(
            "The bundles not checked are not known to start: what ended each check is said "
            "above; check each again.",
            indent=STATUS,
        )
    out.heading("Next")
    for name in (*result.repair, *result.unchecked):
        out.command(f"alphaavatar config check {name}")
    out.command(f"alphaavatar doctor {bundle}" if bundle is not None else "alphaavatar setup")
    out.write()
    return 0


def carried_out(installation, descriptor: int) -> int:
    """``upgrade --continue FD``: the upgrade an installer hands this build, ``installation``,
    carried out by its executor, which says its steps; its result is written for the installer
    to say. A failure or a stop is said here, on stderr; then, the executor's last step, what
    the transaction made goes, this build's base last."""
    from alphaavatar.host.configs import application_paths, format_failure
    from alphaavatar.host.configs.credentials.sources import load_env_file
    from alphaavatar.host.tools.setup.environment import ConfigurationRefused, SetupError
    from alphaavatar.host.tools.setup.plan import PlanError
    from alphaavatar.host.tools.upgrade.executor import carry_out, finish
    from alphaavatar.host.tools.upgrade.handover import MEMBER, PENDING, outcome, received
    from alphaavatar.host.tools.upgrade.schemas import Handover

    out, errors = Report(), Report(sys.stderr)
    handover = None
    repairs: list[tuple[str, dict[str, Any]]] = []  # The bundles refused once installed.
    unchecks: list[tuple[str, str]] = []  # The bundles whose check did not tell, and why.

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

    def ended(state: str, **found: Any) -> None:
        """This upgrade's outcome, kept: current as it was, the target's base aside."""
        if handover is not None:
            builds = {"previous": handover.source, "target": handover.target}
            document = outcome(state, **builds, current=handover.source, **found)
            _noted(installation, document, errors)

    succeeded = ready = False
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
            repair=lambda bundle, error: repairs.append((bundle, error)),
            unchecked=lambda bundle, why: unchecks.append((bundle, why)),
        )
        handover.result.write_text(json.dumps(result.document()), encoding="utf-8")
        succeeded = True
        builds = {"previous": handover.source, "target": handover.target}
        done = outcome(
            "upgraded", **builds, current=result.current, repair=repairs, unchecked=unchecks
        )
        _noted(installation, done, errors)
        if repairs:  # Switched: theirs to repair before they run, the installer says.
            out.write()
            out.heading("Configuration to repair")
            for bundle, error in repairs:
                out.group(f"Bundle {bundle}", indent=2)
                _refusal(out, error, f"AlphaAvatar {handover.target}", 4)
            out.write()
            _template(out, handover.target, "alphaavatar", repairs[0][0], 2)
            out.write()
        if unchecks:  # Not told: never said to pass.
            out.write()
            out.heading("Not checked")
            for bundle, why in unchecks:
                out.group(f"Bundle {bundle}", indent=2)
                out.verbatim(why, indent=4)
            out.write()
        return 0
    except ConfigurationRefused as refused:
        # Nothing changed, and this build stays ready for the next run.
        ready = True
        failed("Upgrade pending", ReportStatus.WARN)
        _pending(errors, refused.described, installation, handover)
        errors.write()
        bundle = refused.described.get("bundle") or "settings"
        ended("pending", repair=[(bundle, refused.described)])
        return PENDING
    except (KeyboardInterrupt, SystemExit) as stop:
        stopped = "Interrupted" if isinstance(stop, KeyboardInterrupt) else "Stopped"
        failed(stopped, ReportStatus.WARN)
        errors.write()
        ended("stopped", failure=stopped)
        if isinstance(stop, KeyboardInterrupt):
            return 130
        return stop.code if isinstance(stop.code, int) else 1
    except (SetupError, PlanError) as error:
        failed("Upgrade failed", ReportStatus.FAIL)
        errors.verbatim(str(error), indent=STATUS)
        errors.write()
        ended("failed", failure=str(error))
        return 1
    except Exception as error:
        failed("Upgrade failed", ReportStatus.FAIL)
        errors.verbatim(format_failure(error))
        errors.write()
        ended("failed", failure=format_failure(error))
        return 2
    finally:
        # The last step of a run that did not switch, however it ended: what it made goes,
        # this build's base but when it is ready for the next run.
        if handover is not None and not succeeded:
            try:
                finish(installation, handover.transaction, ready=ready)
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
    from alphaavatar.host.tools.upgrade.handover import outcome, received
    from alphaavatar.host.tools.upgrade.schemas import Recovery

    errors = Report(sys.stderr)
    target = installation.base.name  # Its base: a rolled back recovery removes its manifest.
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
    # Its executor ended before it could say: switched or rolled back, its bundles unchecked.
    try:
        now = installation.current_base()
    except SetupError:
        now = None
    state = "upgraded" if now == target else "stopped"
    found = {"failure": said} if state == "stopped" else {}
    document = outcome(state, previous=None, target=target, current=now, checked=False, **found)
    _noted(installation, document, errors)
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
