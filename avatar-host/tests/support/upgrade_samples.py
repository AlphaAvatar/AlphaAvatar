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
"""Builds of one version, as build.sh lays them out, and an installation of one.

A build is its package (manifest, catalog, commands, Python) with its .sha256, and its own
wheels beside it. The commands stand in for AlphaAvatar's, each recording in ``UPGRADE_LOG``
what ran and where current pointed: the base's answers ``--version``, ``--help`` and
``setup <bundle> --plan`` with the requirements the build plans; the environment's, from the
``host`` wheel each build makes, ``--version``, setup's probe and ``config check``; each
records ``UPGRADE_SECRET`` too when it is set, as a credential the target reads.
``UPGRADE_LOAD``, Python code ``UPGRADE_PYTHON`` runs with the bundle's name, stands in for how
the plan and the check load the bundle: they record what it prints as the credential read.
The environment's setup describe, asked as an upgrade asks (``left_out``) and refusing
otherwise, answers what the runners of the bundle require, none unless ``UPGRADE_REQUIRES``,
Python code ``UPGRADE_PYTHON`` runs with the request, prints them, as the target's own reads
the bundle's settings; asked once installed (``installed``, recorded as ``installed``), it
counts two runners, the installation's check. ``UPGRADE_PLAN=refuse``,
``UPGRADE_DESCRIBE=refuse`` and ``UPGRADE_CHECK=refuse`` make the plan, the description and the
installation's check refuse; ``UPGRADE_REFUSE=<bundle>`` makes that check refuse that bundle
alone. With ``repair`` they refuse the configuration as written instead, as the target's
commands describe it (``describe_error``): a setting at fault in a profile, ``REFUSED``'s;
``UPGRADE_CHECK=repair`` and ``UPGRADE_REPAIR=<bundle>`` make config check refuse every
bundle's, or that bundle's, and ``UPGRADE_INSTALLED=repair`` the installation's check.
``UPGRADE_UNCHECKED=<bundle>:<mode>`` makes config check of that bundle end otherwise
(``UNCHECKED``): an error not the configuration's, a non-zero exit or a zero one without its
JSON, or killed.

The base's ``upgrade --continue`` and ``--recover``, the handover to the build's executor, run
AlphaAvatar's own CLI (``main``) as that build, its installation its own base, recording
``continue`` or ``recover`` first. ``UPGRADE_FAULT`` names a fault the executor meets
(``FAULTS``); ``UPGRADE_RELEASES`` is where it finds releases. Given ``UPGRADE_PAUSE``, the
description writes ``<path>.ready`` with the executor's process ID and waits until
``<path>.go`` exists: a point to signal the executor or its installer at, while the
executor's transaction is under way; ``UPGRADE_PAUSE_AT=check`` moves that point to the new
environment's config check, once the environment is made, and ``UPGRADE_PAUSE_AT=create`` into
the process the executor starts to create that environment, before it writes anything: there
``.ready`` holds the executor's ID, then that process's. ``UPGRADE_PYTHON_FAILS`` makes the
package's Python fail any command naming it.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import signal
import sys
import tarfile
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path

from alphaavatar.host.tools.setup.environment import (
    INSTALL_MARK,
    OWNER,
    Installation,
    SetupError,
    Sources,
    install,
)
from alphaavatar.host.tools.setup.plan import plan_install
from alphaavatar.host.tools.upgrade.handover import HANDOVER, OUTCOME

VERSION = "9.9.9"
# How config check of a bundle ends without its answer (UPGRADE_UNCHECKED's modes).
UNCHECKED = ("error", "garbled", "zero-garbled", "killed")
OUTSIDE = "is not a setting of this version"
# Where each refusal of the configuration as written locates its setting at fault, by command:
# the plan, the description and the installation's check refuse a value, from which what to
# install is unknown; config check, once installed, a setting the version does not have.
REFUSED = {
    command: {
        "location": f"{section}.{key}",
        "problem": problem,
        "section": section,
        "part": section.title(),
        "file": f"configs/profiles/avatar/{section}.yaml",
        "key": key,
        "line": line,
        "written": True,
        "reference": f"profiles.{section}",
        "bundles": ["avatar"],
    }
    for command, section, key, line, problem in (
        ("plan", "voice", "stt.plugin", 6, "is not of the type it takes"),
        ("describe", "memory", "init_config.retrieval.enabled", 9, "is not of the type it takes"),
        ("installed", "persona", "init_config.face.enabled", 15, "is not of the type it takes"),
        ("check", "router", "init_config.audio_activity.enabled", 12, OUTSIDE),
    )
}


def refusal(command: str) -> str:
    """The refusal ``command`` answers with JSON for, of the configuration as written."""
    found = REFUSED[command]
    diagnostic = f"  error: ValidationError\n    fields: {found['location']}"
    return json.dumps({"diagnostic": diagnostic, "configuration": True, "origins": [found]})


BASE = """\
#!/bin/sh
log() {{ [ -z "$UPGRADE_LOG" ] || echo "$1 {id} $(readlink "$UPGRADE_PREFIX/current")" >> "$UPGRADE_LOG"; }}
case "$1" in
  --version) echo "AlphaAvatar {shown}" ;;
  --help) echo "usage: alphaavatar" ;;
  setup)
    [ -z "$UPGRADE_LOAD" ] || UPGRADE_SECRET=$("$UPGRADE_PYTHON" -c "$UPGRADE_LOAD" "$2") || exit 2
    log "plan:$2${{UPGRADE_SECRET:+:$UPGRADE_SECRET}}"
    if [ "$UPGRADE_PLAN" = refuse ]; then
      printf '%s\\n' '{{"error": {{"diagnostic": "  error: ValidationError\\n    voice.stt.init_config.model: String should match pattern"}}}}'
      exit 2
    fi
    if [ "$UPGRADE_PLAN" = repair ]; then
      printf '%s\\n' '{{"error": {refused}}}'
      exit 2
    fi
    printf '%s\\n' '{{"requirements": {needs}}}' ;;
  upgrade) exec "{python}" -c '{executor}' "$(dirname -- "$0")/.." "$@" ;;
  *) exit 2 ;;
esac
"""
# The build's executor: AlphaAvatar's own CLI, run as this build, its installation the base it
# was started from. Single quotes stay out of it: the base's command quotes it with them.
EXECUTOR = """\
import os, sys
from pathlib import Path
from unittest import mock

base, argv = Path(sys.argv[1]).resolve(), sys.argv[2:]
if os.environ.get("UPGRADE_LOG"):
    current = os.readlink(os.environ["UPGRADE_PREFIX"] + "/current")
    with open(os.environ["UPGRADE_LOG"], "a") as log:
        log.write(f"{{argv[1][2:]}} {id} {{current}}\\n")

sys.path.insert(0, "{support}")
from upgrade_samples import FAULTS, paused_creation
from alphaavatar.host.cli.app import main
from alphaavatar.host.tools.setup import environment

FAULTS[os.environ.get("UPGRADE_FAULT", "")](base.parent.parent)
if os.environ.get("UPGRADE_PAUSE_AT") == "create":
    paused_creation(base.parent.parent)
if releases := os.environ.get("UPGRADE_RELEASES"):
    environment.RELEASES = releases
installation = environment.Installation(base.parent.parent, base)
with mock.patch.object(environment.Installation, "running", return_value=installation):
    sys.exit(main(argv))
"""
MAIN = """\
import json, os, sys, time

def main():
    args = sys.argv[1:]
    if args == ["--version"]:
        return print("AlphaAvatar {version}")
    if (pause := os.environ.get("UPGRADE_PAUSE")) and os.environ.get("UPGRADE_PAUSE_AT") == "check":
        with open(pause + ".ready", "w") as ready:
            ready.write(str(os.getppid()))
        while not os.path.exists(pause + ".go"):
            time.sleep(0.02)
    current = os.readlink(os.environ["UPGRADE_PREFIX"] + "/current")
    secret = os.environ.get("UPGRADE_SECRET")
    if os.environ.get("UPGRADE_LOAD"):
        import subprocess
        load = [os.environ["UPGRADE_PYTHON"], "-c", os.environ["UPGRADE_LOAD"], args[2]]
        secret = subprocess.run(load, capture_output=True, text=True, check=True).stdout.strip()
    with open(os.environ["UPGRADE_LOG"], "a") as log:
        log.write(f"check:{{args[2]}}{{':' + secret if secret else ''}} {id} {{current}}\\n")
    if os.environ.get("UPGRADE_CHECK") == "refuse" or args[2] == os.environ.get("UPGRADE_REFUSE"):
        why = "  error: ValidationError\\n    loop.init_config.model: Field required"
        print(json.dumps({{"valid": False, "error": {{"diagnostic": why}}}}))
        return 2
    if os.environ.get("UPGRADE_CHECK") == "repair" or args[2] == os.environ.get("UPGRADE_REPAIR"):
        print(json.dumps({{"valid": False, "error": json.loads({refused!r})}}))
        return 2
    bundle, _, mode = os.environ.get("UPGRADE_UNCHECKED", "").partition(":")
    if args[2] == bundle:
        if mode == "error":
            why = "  error: MissingCapabilities\\n    voice.stt.plugin: elsewhere: not installed"
            error = {{"diagnostic": why, "configuration": False, "origins": []}}
            print(json.dumps({{"valid": False, "error": error}}))
            return 2
        if mode == "killed":
            import signal
            os.kill(os.getpid(), signal.SIGKILL)
        print("not what config check says")
        return 0 if mode == "zero-garbled" else 1
    print(json.dumps({{"valid": True, "inference": {{"a": 1, "b": 2}}}}))
"""
DESCRIBE = """\
import json, os, subprocess, sys, time

request = json.load(sys.stdin)
installed = request.get("installed")
current = os.readlink(os.environ["UPGRADE_PREFIX"] + "/current")
with open(os.environ["UPGRADE_LOG"], "a") as log:
    log.write(f"{{'installed' if installed else 'describe'}}:{{request['bundle']}} {id} {{current}}\\n")
if not installed and (pause := os.environ.get("UPGRADE_PAUSE")) and os.environ.get("UPGRADE_PAUSE_AT", "describe") == "describe":
    with open(pause + ".ready", "w") as ready:
        ready.write(str(os.getppid()))
    while not os.path.exists(pause + ".go"):
        time.sleep(0.02)
if not request.get("left_out"):
    print(json.dumps({{"error": {{"diagnostic": "not asked as an upgrade asks"}}}}))
    sys.exit(1)
refuse = os.environ.get("UPGRADE_CHECK" if installed else "UPGRADE_DESCRIBE")
if refuse == "refuse" or installed and request["bundle"] == os.environ.get("UPGRADE_REFUSE"):
    why = "  error: ValidationError\\n    persona.init_config.face: Extra inputs are not permitted"
    print(json.dumps({{"error": {{"diagnostic": why}}}}))
    sys.exit(1)
if os.environ.get("UPGRADE_INSTALLED" if installed else "UPGRADE_DESCRIBE") == "repair":
    print(json.dumps({{"error": json.loads({installed!r} if installed else {refused!r})}}))
    sys.exit(1)
requires = []
if code := os.environ.get("UPGRADE_REQUIRES"):
    found = [os.environ["UPGRADE_PYTHON"], "-c", code, json.dumps(request)]
    requires = json.loads(subprocess.run(found, capture_output=True, text=True, check=True).stdout)
print(json.dumps({{"requires": requires, "left_out": []}} | ({{"runners": 2}} if installed else {{}})))
"""
PYTHON = """\
#!/bin/sh
if [ -n "$UPGRADE_PYTHON_FAILS" ]; then
  case "$*" in *"$UPGRADE_PYTHON_FAILS"*) exit 1 ;; esac
fi
exec "{python}" "$@"
"""
# The creation of an environment, its Python running already, waiting until it may go on: the
# executor's ID and its own in .ready; then venv, as `-m venv` runs it.
CREATING = """\
import os, runpy, sys, time

pause = os.environ["UPGRADE_PAUSE"]
with open(pause + ".ready", "w") as ready:
    ready.write(f"{os.getppid()} {os.getpid()}")
while not os.path.exists(pause + ".go"):
    time.sleep(0.02)
sys.argv = ["venv", *sys.argv[1:]]
runpy.run_module("venv", run_name="__main__", alter_sys=True)
"""


@dataclass(frozen=True, slots=True)
class Build:
    id: str
    package: Path
    directory: Path  # The build's files: the package, its .sha256 and its own wheels.

    @property
    def catalog(self) -> dict:
        with tarfile.open(self.package) as archive:
            member = next(m for m in archive if m.name.endswith("/catalog.json"))
            return json.load(archive.extractfile(member))


def _wheel(directory: Path, name: str, files: dict[str, str]) -> Path:
    path = directory / f"{name}-1.0-py3-none-any.whl"
    info = f"{name}-1.0.dist-info"
    files = {
        **files,
        f"{info}/METADATA": f"Metadata-Version: 2.1\nName: {name}\nVersion: 1.0\n",
        f"{info}/WHEEL": "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    }
    with zipfile.ZipFile(path, "w") as archive:
        for member, text in files.items():
            archive.writestr(member, text)
        archive.writestr(f"{info}/RECORD", "".join(f"{m},,\n" for m in [*files, f"{info}/RECORD"]))
    return path


def _add(archive: tarfile.TarFile, name: str, text: str, mode: int = 0o644) -> None:
    data = text.encode()
    member = tarfile.TarInfo(name)
    member.size, member.mode = len(data), mode
    archive.addfile(member, io.BytesIO(data))


def build(
    root: Path,
    commit: str,
    *,
    version: str = VERSION,
    needs: tuple[str, ...] = ("beta", "host"),
    local: tuple[str, ...] = (),
    release: bool = False,
    runs: bool = True,
    handover: int | None = HANDOVER,
) -> Build:
    """A build of ``commit``: a release's (named by its version) or a CI build's. The bundle it
    plans needs ``needs``; its catalog has each of ``local``, an extra a runner may require
    (``name[extra]``), in a wheel of its own; ``runs=False`` makes its command report another
    version; its manifest declares the handover revision ``handover``, if any."""
    id = f"{version}-{commit}"
    name = f"alphaavatar-{version if release else id}-linux-x86_64"
    directory = root / id
    directory.mkdir(parents=True)
    wheels = {
        "alpha": _wheel(directory, "alpha", {"alpha/__init__.py": "VALUE = 1\n"}),
        "beta": _wheel(directory, "beta", {"beta/__init__.py": "VALUE = 2\n"}),
        # The environment's command, this build's own: its wheel differs from another build's.
        "host": _wheel(
            directory,
            "host",
            {
                "alphaavatar/host/main.py": MAIN.format(
                    version=version, id=id, refused=refusal("check")
                ),
                "alphaavatar/host/tools/setup/probe.py": "",
                "alphaavatar/host/tools/setup/describe.py": DESCRIBE.format(
                    id=id, refused=refusal("describe"), installed=refusal("installed")
                ),
            },
        ),
    }
    requirements = {key: [key] for key in wheels}
    for extra in local:
        name, module = extra.split("[")[0], extra.replace("-", "_").replace("[", "_").rstrip("]")
        wheels[module] = _wheel(directory, module, {f"{module}/__init__.py": ""})
        requirements |= {name: requirements.get(name, []), extra: [module]}
    catalog = {
        "format": 1,
        "version": version,
        "platform": "linux-x86_64",
        "base": ["core"],
        "requirements": requirements,
        "distributions": {"core": {"version": version}}
        | {
            key: {
                "version": "1.0",
                "file": path.name,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                "size": path.stat().st_size,
                "url": None,
                "glibc": None,
                "cpu": [],
            }
            for key, path in wheels.items()
        },
    }
    manifest = {
        "id": id,
        "version": version,
        "commit": commit,
        "release": f"v{version}" if release else None,
        "platform": "linux-x86_64",
        "glibc": "2.17",
        "cpu": [],
        "imports": ["json"],
    } | ({} if handover is None else {"handover": handover})
    package = directory / f"{name}.tar.gz"
    shown = version if runs else "0.0.0"
    with tarfile.open(package, "w:gz") as archive:
        _add(archive, f"{name}/share/alphaavatar/manifest.json", json.dumps(manifest, indent=2))
        _add(archive, f"{name}/share/alphaavatar/catalog.json", json.dumps(catalog))
        # The package's own Python, as relocatable as the real one: no link out of it.
        python = PYTHON.format(python=sys._base_executable)
        _add(archive, f"{name}/python/bin/python3", python, 0o755)
        executor = EXECUTOR.format(id=id, support=Path(__file__).parent)
        command = BASE.format(
            id=id,
            shown=shown,
            needs=json.dumps(list(needs)),
            python=sys.executable,
            executor=executor,
            refused=refusal("plan"),
        )
        _add(archive, f"{name}/bin/alphaavatar", command, 0o755)
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    Path(f"{package}.sha256").write_text(f"{digest}  {package.name}\n")
    return Build(id, package, directory)


def installed(prefix: Path, build: Build, requirements: tuple[str, ...] | None) -> Installation:
    """The build installed into ``prefix`` as install.sh does, then, given ``requirements``,
    set up as setup does: current is their environment."""
    (prefix / "versions").mkdir(parents=True)
    with tarfile.open(build.package) as archive:
        archive.extractall(prefix / "versions", filter="data")
        top = archive.getnames()[0].split("/")[0]
    base = prefix / "versions" / build.id
    os.rename(prefix / "versions" / top, base)
    os.symlink(f"versions/{build.id}", prefix / "current")
    installation = Installation(prefix, base)
    if requirements is not None:
        plan = plan_install(build.catalog, requirements, base=build.id)
        sources = Sources(str(build.directory))
        install(installation, plan, sources, check=lambda env: None, enable=lambda: None)
    return installation


def listing(root: Path) -> list[str]:
    """Everything under ``root`` but the last upgrade's outcome, which every run keeps there
    (``OUTCOME``): checked apart, as what that run says of itself."""
    return sorted(str(path.relative_to(root)) for path in root.rglob("*") if path.name != OUTCOME)


def stopped_rmtree(*marks: str):
    """shutil.rmtree, stopped by Ctrl-C partway, as it may take any order: what it removed
    first is the mark, when one is inside what it was given, or else one of what it holds."""
    rmtree = shutil.rmtree

    def stopped(path, *args, **kwargs) -> None:
        path = Path(path)
        if found := [path / mark for mark in marks if (path / mark).is_file()]:
            found[0].unlink()
        elif children := sorted(path.iterdir()):
            if children[0].is_dir() and not children[0].is_symlink():
                rmtree(children[0])
            else:
                children[0].unlink()
        else:
            path.rmdir()
        raise KeyboardInterrupt

    return stopped


class Interrupted(BaseException):
    """Nothing catches it: an error the executor meets after its check."""


def _current_does_not_run(prefix: Path) -> None:
    from alphaavatar.host.tools.upgrade import executor

    reports = executor.reports

    def through_current(command: Path, *args) -> None:
        if "current" in Path(command).parts:
            raise SetupError(f"{command} does not run AlphaAvatar {VERSION}")
        reports(command, *args)

    executor.reports = through_current


def _interrupted(prefix: Path) -> None:
    from alphaavatar.host.tools.upgrade import executor

    checked = executor.check_upgraded

    def interrupted(*args):
        checked(*args)
        raise Interrupted

    executor.check_upgraded = interrupted


def _default_credential(prefix: Path) -> None:
    from alphaavatar.host.configs.credentials import needs as credentials

    credentials.default_credentials = lambda: ("UPGRADE_SECRET",)


def _signalled(call: str, directory: str):
    """SIGTERM to the executor the moment its ``call`` makes something appear in
    ``directory``: a stage made, or an environment renamed into place."""

    def fault(prefix: Path) -> None:
        module = os if call == "rename" else tempfile
        made = getattr(module, call)

        def signalled(*args, **kwargs):
            found = made(*args, **kwargs)
            appeared = args[1] if call == "rename" else found
            if Path(appeared).parent == prefix / directory:
                signal.raise_signal(signal.SIGTERM)
            return found

        setattr(module, call, signalled)

    return fault


def _stopped_removal(prefix: Path) -> None:
    shutil.rmtree = stopped_rmtree(INSTALL_MARK, OWNER)


def _killed_at_record(after: bool, recovery_fails: bool = False):
    """The executor killed by SIGKILL as it records its transaction, before the record is
    written or just after; its recovery, given ``recovery_fails``, failing too."""

    def fault(prefix: Path) -> None:
        from alphaavatar.host.tools.upgrade import executor

        write = executor.write_transaction

        def killed(*args) -> None:
            if after:
                write(*args)
            os.kill(os.getpid(), signal.SIGKILL)

        def failing(*args) -> str:
            raise SetupError("The recovery meets a fault")

        executor.write_transaction = killed
        if recovery_fails:
            executor.recover = failing

    return fault


def paused_creation(prefix: Path) -> None:
    """The transaction's environment, ``envs/<plan>``, created by the Python process the
    executor starts, which waits before it writes anything (``CREATING``)."""
    import subprocess

    run = subprocess.run

    def paused(command, *args, **kwargs):
        if command[2:4] == ["-m", "venv"] and Path(command[-1]).parent == prefix / "envs":
            command = [*command[:2], "-c", CREATING, *command[4:]]
        return run(command, *args, **kwargs)

    subprocess.run = paused


# Faults the executor meets, by the name UPGRADE_FAULT gives, each applied before it runs.
FAULTS = {
    "": lambda prefix: None,
    "current does not run it": _current_does_not_run,
    "interrupted": _interrupted,
    "a default credential": _default_credential,
    "rename in envs": _signalled("rename", "envs"),
    "mkdtemp in envs": _signalled("mkdtemp", "envs"),
    "stopped removal": _stopped_removal,
    "killed before its record": _killed_at_record(after=False),
    "killed after its record": _killed_at_record(after=True),
    "killed after its record, its recovery failing": _killed_at_record(True, recovery_fails=True),
}
