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
"""The target build's side of an upgrade: its own code carries out what an installer hands it.

The executor checks the handover (``handover``) against the installation first: the prefix is
the one it runs from, the lock is the prefix's and held, it is the target's base, current
points where the installer left it, and the application home is the one named. It records the
transaction, then plans the default bundle's environment as its own setup does, in two stages,
keeping what the current environment holds, installs it beside the current one, checks it with
its own commands and switches current once; a bare base current gives way to its base alone.

The configuration is never written. The plan and the check read it as this build has it: a
setting this build does not have decides nothing it installs, so each is left out of them.
Anything else this build refuses (a value of a setting it has, a selection it does not
provide, a file it cannot read) leaves what to install unknown: the upgrade stops before
anything changes (``ConfigurationRefused``), this build's base kept, ready for the same command
once the configuration is repaired. Once the installation passes its check, every bundle of
the home, the default one first, is checked as start reads it: one refused stops nothing, but
is named, its configuration to repair, and does not start until it is; one whose check ends
without telling (``checked``) is named not checked, never passed. After a failure,
current is as it was, and the executor's last step removes what the transaction made, this
build's base last, then its record. A transaction an executor left unfinished is recovered by
the same code, from where current points: switched, and running the target, it is done;
otherwise current goes back, and what the transaction made goes, once no process the executor
started runs on.
"""

from __future__ import annotations

import dataclasses
import json
import os
import subprocess
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING

from alphaavatar.host.tools.setup.environment import (
    INSTALL_MARK,
    INSTALL_STAGE,
    SETUP_STAGE,
    ConfigurationRefused,
    Installation,
    SetupError,
    Sources,
    check_machine,
    check_room,
    check_upgraded,
    describe_bundle,
    discard,
    install_locked,
    marked,
    megabytes,
    plan_whole,
    remove_marked,
    remove_stages,
    signals_deferred,
    switch_current,
)
from alphaavatar.host.tools.setup.plan import PlanError, plan_install, plan_upper

from .handover import (
    HANDOVER,
    drop_transaction,
    end_processes,
    lock_handed,
    read_transaction,
    write_transaction,
)
from .schemas import Transaction, Upgraded
from .upgrade import reports

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from alphaavatar.host.tools.setup.schemas import Plan
    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from .schemas import Handover, Recovery

FIX = "Fix what it names, then run the same install or upgrade command again"


def _requirements(
    base: Path, target: str, bundle: str, environ: Mapping[str, str]
) -> tuple[str, ...]:
    """What the bundle's parts need, the first stage, as this build's own setup plans it from
    the bundle's settings."""
    run = subprocess.run(
        [base / "bin" / "alphaavatar", "setup", bundle, "--plan"],
        cwd="/",
        env={**environ, "NO_COLOR": "1"},
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
    )
    try:
        document = json.loads(run.stdout)
    except ValueError:
        document = None
    needed = document.get("requirements") if isinstance(document, dict) else None
    if run.returncode == 0 and isinstance(needed, list) and all(isinstance(r, str) for r in needed):
        return tuple(needed)

    try:
        error = document["error"]
        said = error["diagnostic"]  # As its report shows it.
    except (KeyError, TypeError):
        error, said = None, (run.stdout + run.stderr).strip()[-2000:]
    message = f"AlphaAvatar {target} does not plan bundle {bundle}:\n{said}"
    if isinstance(error, dict) and error.get("configuration"):
        raise ConfigurationRefused(message, error)
    raise SetupError(f"{message}\n{FIX}")


def _bundles(paths: ApplicationPaths, bundle: str) -> list[str]:
    """The home's bundles by name, ``bundle`` first."""
    from alphaavatar.host.configs.files.names import NAME

    found = sorted(paths.configs.bundles_dir.glob("*.yaml"))
    return [bundle, *(p.stem for p in found if NAME.fullmatch(p.stem) and p.stem != bundle)]


def checked(environment: Path, bundle: str, environ: Mapping[str, str]) -> dict | str | None:
    """What ``environment``'s ``config check`` says of ``bundle``: None when it passes; its
    description (``describe_error``'s) when it refuses the configuration as written, to
    repair; otherwise why it could not tell (an error not the configuration's, an end without
    its JSON, the command not run). Nothing else is a pass."""
    command = [environment / "bin" / "alphaavatar", "config", "check", bundle, "--json"]
    try:
        run = subprocess.run(command, cwd="/", env=dict(environ), capture_output=True, text=True)
    except OSError as error:
        return f"config check cannot run: {error.strerror or type(error).__name__}"
    try:
        answer = json.loads(run.stdout)
    except ValueError:
        answer = None
    if run.returncode == 0 and isinstance(answer, dict) and answer.get("valid") is True:
        return None

    error = answer.get("error") if isinstance(answer, dict) else None
    if run.returncode == 2 and isinstance(error, dict) and error.get("configuration") is True:
        return error
    if run.returncode != 0 and isinstance(error, dict) and isinstance(error.get("diagnostic"), str):
        return error["diagnostic"].strip()
    ended = f"by signal {-run.returncode}" if run.returncode < 0 else f"with {run.returncode}"
    return f"config check ended {ended}, without its answer"


def _link(prefix: Path) -> str | None:
    """current's link, as written: versions/<id> or envs/<plan>; None without one."""
    link = prefix / "current"
    return os.readlink(link) if link.is_symlink() else None


def _switched(prefix: Path, to: str | None) -> None:
    """current switched to ``to`` (none: removed) while signals wait, through a marked stage of
    this run's own."""
    with signals_deferred():
        stage = Path(tempfile.mkdtemp(prefix=INSTALL_STAGE, dir=prefix / "versions"))
        (stage / INSTALL_MARK).touch()
        try:
            if to is None:
                (prefix / "current").unlink(missing_ok=True)
            else:
                switch_current(prefix, prefix / to, stage)
        finally:
            with suppress(OSError):
                remove_marked(stage, INSTALL_MARK)


def _rolled_back(prefix: Path, record: Transaction, *, ready: bool = False) -> None:
    """What the transaction made and current does not use goes, each whole, its environments
    first and the target's base last, while current runs neither; then its record. ``ready``
    keeps the target's base, for the next run to take up."""
    now = _link(prefix)
    for relative in sorted(record.made, key=lambda made: made.startswith("versions/")):
        path = prefix / relative
        if relative == now or not path.exists():
            continue
        if ready and relative == f"versions/{record.target}":
            continue

        if relative.startswith("envs/") and marked(path):
            discard(path, SETUP_STAGE)
        elif relative.startswith("versions/"):
            # The base current's environment is over stays, whoever switched to it.
            if Installation(prefix, path).current_base() != path.name:
                discard(path, INSTALL_STAGE, INSTALL_MARK)
    drop_transaction(prefix, record.id)


def verify(installation: Installation, handover: Handover, paths: ApplicationPaths) -> None:
    """The handover is this installation's: the prefix this build runs from, its lock held,
    this build the target. Only then is the transaction recorded, its record owning what the
    installer made for it; then current and the application home must be as handed over, and
    current's base the source's."""
    prefix = installation.prefix
    if handover.prefix.resolve() != prefix.resolve():
        raise SetupError(
            f"The upgrade was handed over for {handover.prefix}; this build is installed in "
            f"{prefix}"
        )

    lock_handed(prefix, handover.lock)
    if (
        installation.base != prefix / "versions" / handover.target
        or installation.manifest["id"] != handover.target
    ):
        raise SetupError(
            f"This is AlphaAvatar {installation.manifest['id']} at {installation.base}, not "
            f"AlphaAvatar {handover.target}, which the upgrade was handed to"
        )

    made = [f"versions/{handover.target}"] if handover.unpacked else []
    record = Transaction(
        HANDOVER, handover.transaction, handover.source, handover.target, handover.current, made
    )
    write_transaction(prefix, record)

    if (now := _link(prefix)) != handover.current:
        raise SetupError(
            f"current points to {now or 'nothing'}, not {handover.current or 'nothing'} as when "
            "the upgrade was handed over"
        )
    if (base := installation.current_base()) != handover.source:
        raise SetupError(
            f"current runs AlphaAvatar {base}, not AlphaAvatar {handover.source}, which handed "
            "the upgrade over"
        )
    if paths.root.resolve() != handover.home.resolve():
        raise SetupError(
            f"The upgrade was handed over for the application home {handover.home}; this run's "
            f"is {paths.root}"
        )


def carry_out(
    installation: Installation,
    handover: Handover,
    *,
    paths: ApplicationPaths,
    environ: Mapping[str, str],
    file: Mapping[str, str] | None = None,
    step: Callable[[int, str, str | None], None] = lambda number, name, summary: None,
    progress: Callable[[str], None] = lambda line: None,
    repair: Callable[[str, dict], None] = lambda bundle, error: None,
    unchecked: Callable[[str, str], None] = lambda bundle, why: None,
) -> Upgraded:
    """The upgrade handed over, carried out under the installer's lock by this build's code,
    ``installation`` its own base. One read of the settings of ``paths`` gives the default
    bundle and its stored credentials; the commands run with ``environ`` filled as start fills
    it, the .env file's values ``file`` given to them to read in place of one. Steps are
    numbered from the handover's; ``step`` hears each begin (summary None) and end; ``repair``
    each bundle whose configuration this build refuses once installed, the default one too,
    with what its check said, and ``unchecked`` each whose check did not tell, with why. A
    configuration leaving what to install unknown stops it:
    ``ConfigurationRefused``, naming the default bundle."""
    from alphaavatar.host.configs.credentials.needs import default_credentials
    from alphaavatar.host.configs.credentials.sources import (
        FILE_VALUES,
        fill_credentials,
        read_stored,
    )

    verify(installation, handover, paths)
    prefix, target = installation.prefix, handover.target
    version = installation.manifest["version"]
    record = read_transaction(prefix, handover.transaction)

    def recorded(**changes: object) -> None:
        nonlocal record
        record = dataclasses.replace(record, **changes)
        write_transaction(prefix, record)

    settings = read_stored(paths)
    environ, stored = dict(environ), settings.credentials
    fill_credentials(environ, (*default_credentials(), *stored), file or {}, stored)
    environ[FILE_VALUES] = json.dumps(dict(file or {}))  # In the environment, not argv.

    entry = prefix / "current" / "bin" / "alphaavatar"
    planning, installing, validating = handover.step, handover.step + 1, handover.step + 2
    if handover.current is not None and handover.current.startswith("versions/"):
        step(planning, "Plan", "No setup environment: the base alone")
        recorded(result=f"versions/{target}")
        with signals_deferred():  # Switched and checked, or switched back, before a signal acts.
            _switched(prefix, f"versions/{target}")
            try:
                reports(entry, version, environ)
            except BaseException:
                _switched(prefix, handover.current)
                raise
        drop_transaction(prefix, record.id)
        return Upgraded(handover.source, target, installation.base)

    bundle = settings.checked().get("default_bundle")
    if bundle is None:
        raise SetupError(
            "No default bundle: the environment current runs is for none; "
            "`alphaavatar setup <bundle>` enables one"
        )

    def refused(error: ConfigurationRefused) -> ConfigurationRefused:
        """The default bundle's configuration leaving what to install unknown: said with the
        bundle it is."""
        return ConfigurationRefused(str(error), error.described | {"bundle": bundle})

    step(planning, "Plan", None)
    try:
        needed = _requirements(installation.base, target, bundle, environ)
    except ConfigurationRefused as error:
        raise refused(error) from None
    kept = Installation(prefix, prefix / "versions" / handover.source).installed_requirements()
    try:
        plan = plan_install(installation.catalog, {*needed, *kept}, base=target)
    except PlanError as error:
        raise SetupError(
            f"AlphaAvatar {target} cannot keep what the current environment holds: {error}"
        ) from None

    if extra := sorted(set(kept) - set(needed)):
        progress(f"Kept from the current environment: {', '.join(extra)}")
    # As setup's: this machine runs what installs, the room bounded by the most.
    upper = plan_upper(installation.catalog, plan)
    check_machine(plan)
    check_room(installation, upper)
    later = megabytes(upper.download_bytes - plan.download_bytes)
    planned = f"{len(plan.artifacts)} packages · {megabytes(plan.download_bytes)}"
    step(planning, "Plan", f"Bundle {bundle} · {planned}, then up to {later} for local inference")

    runners: list[int] = []
    installs: list[str] = []
    repairs: list[str] = []
    unchecks: list[str] = []

    def capabilities(parts: Path, installed: Plan) -> Plan:
        """The whole plan: this build's code, installed with the parts, reads the bundle's
        settings as they are now for what the runners of the capabilities on require, as its
        setup's 03 does, each setting it does not have left out."""
        request = {"home": str(paths.root), "bundle": bundle, "left_out": True}
        try:
            requires = describe_bundle(parts, request, environ)["requires"]
            whole = plan_whole(installation.catalog, installed, requires)
        except ConfigurationRefused as error:
            raise refused(error) from None
        except (SetupError, PlanError) as error:
            raise SetupError(f"{error}\n{FIX}") from None

        recorded(result=str(installation.environment(whole).relative_to(prefix)))
        done = installation.reusable(whole)
        size = "installed already" if done else megabytes(whole.download_bytes)
        installs.append(f"{len(whole.artifacts)} packages · {size}")
        return whole

    def making(environment: Path) -> None:
        recorded(made=[*record.made, str(environment.relative_to(prefix))])

    def check(environment: Path) -> None:
        step(installing, "Install", installs[-1])
        step(validating, "Validate", None)
        try:
            reports(environment / "bin" / "alphaavatar", version, environ)
            runners.append(check_upgraded(environment, paths.root, bundle, dict(environ)))
        except ConfigurationRefused as error:
            raise refused(error) from None
        except SetupError as error:
            raise SetupError(f"{error}\n{FIX}") from None
        # Installed and checked: each bundle, as this build's start reads it. One refused, or not
        # told, stops nothing, but is said: its configuration to repair, or what ended its check.
        for name in _bundles(paths, bundle):
            found = checked(environment, name, environ)
            if isinstance(found, dict):
                repairs.append(name)
                repair(name, found)
            elif found is not None:
                unchecks.append(name)
                unchecked(name, found)
        step(validating, "Validate", f"PASS · {runners[0]} runners")

    step(installing, "Install", None)
    environment = install_locked(
        installation,
        plan,
        Sources(handover.artifacts, handover.release),
        check=check,
        # Through current itself: what it points to runs this build.
        enable=lambda: reports(entry, version, environ),
        describe=capabilities,
        making=making,
        replacing=handover.source,
        progress=progress,
    )
    drop_transaction(prefix, record.id)
    return Upgraded(
        handover.source, target, environment, runners[0], bundle, tuple(repairs), tuple(unchecks)
    )


def finish(installation: Installation, transaction: str, *, ready: bool = False) -> None:
    """After a failure or a stop, the executor's last step: what its transaction made and
    current does not use goes, this build's base last (kept, ``ready``, when the
    configuration is what is to repair), then its record. Every command it ran has ended:
    waited for, or killed and waited for when a stop came. Without a record the transaction
    never began, and there is nothing of it to remove."""
    try:
        record = read_transaction(installation.prefix, transaction)
    except SetupError:
        return
    _rolled_back(installation.prefix, record, ready=ready)


def recover(installation: Installation, recovery: Recovery, environ: Mapping[str, str]) -> str:
    """A transaction an executor of this build left, recovered under the lock the installer
    hands over, once none of the processes its executor started runs on: switched, and current
    running this build, it is done; otherwise current goes back to where it pointed, and what
    the transaction made goes. What happened, said."""
    prefix = installation.prefix
    if recovery.prefix.resolve() != prefix.resolve():
        raise SetupError(f"The recovery was handed over for {recovery.prefix}, not {prefix}")

    lock_handed(prefix, recovery.lock)
    record = read_transaction(prefix, recovery.transaction)
    if installation.base != prefix / "versions" / record.target:
        raise SetupError(
            f"The upgrade to AlphaAvatar {record.target} is recovered by its own code, not "
            f"AlphaAvatar {installation.manifest['id']}'s"
        )

    # The executor is gone, its lock free: what it started, writing still, is ended first.
    end_processes(record.id)
    # Under the lock, every setup stage is a stopped run's: the executor's among them.
    remove_stages(prefix / "envs", SETUP_STAGE)
    now = _link(prefix)
    if record.result is not None and now == record.result:
        try:
            reports(
                prefix / "current" / "bin" / "alphaavatar",
                installation.manifest["version"],
                environ,
            )
        except SetupError:
            _switched(prefix, record.original)
        else:
            drop_transaction(prefix, record.id)
            return (
                f"The unfinished upgrade to AlphaAvatar {record.target} had switched; it is current"
            )

    _rolled_back(prefix, record)
    return (
        f"The unfinished upgrade to AlphaAvatar {record.target} is rolled back; current points "
        f"to {_link(prefix) or 'nothing'}"
    )
