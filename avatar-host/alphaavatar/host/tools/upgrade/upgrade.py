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
"""Upgrading a Linux installation to another build, carried out by the target build's own code.

    <prefix>/versions/<target id>/   the target's base package, unpacked and checked as
                                     install.sh checks one, current left as it is
    <prefix>/envs/<plan id>/         when current is a setup environment: the target's own,
                                     for the default bundle, beside the current one

A build is told by its ID, ``<version>-<commit>``: two builds of one version are two builds.
The target is the latest release, a release's version, or a package file such as a CI build's.
A release publishes its manifest beside its package, so its build is known before anything is
downloaded; a file's is read from inside it. The package's SHA-256 is given or the .sha256
beside it, as for install.sh; each artifact's comes from the target's catalog.

Everything happens under the lock install.sh and setup take. A package file is checked where
it is first, its SHA-256 and the build it holds: the build current runs already ends the run
there, copying nothing and making no stage. A target whose manifest declares no handover of
this build's revision is refused before anything is unpacked. Otherwise this run's own copy,
checked again, is what unpacks, and its base is checked as install.sh checks one.

Then the upgrade is the target's (``handover``): its executor, started with the lock and the
handover, plans the default bundle's environment as its setup installs one, installs and checks it
with its own commands, and switches current once (``executor``). This run waits, passes on a signal
it alone receives, and ends as the executor ends: a failure it reported, the exit status it gave;
ended by a signal, its transaction recovered by its own code first. The base this run unpacked
stays its own to remove until the executor has recorded the transaction, which owns it from then
on; one the executor ended ``PENDING`` with, what to install waiting for the configuration's
repair, stays for the next run. Until the switch a failure or signal leaves current, the command,
configurations, credentials, workspaces and model caches as they were. The previous version and
environment stay; ``alphaavatar cleanup`` removes them.
"""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import uuid
import zlib
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.tools.setup.environment import (
    INSTALL_MARK,
    INSTALL_STAGE,
    RELEASES,
    Installation,
    SetupError,
    discard,
    download,
    locked,
    machine_problems,
    remove_marked,
    remove_stages,
    sha256,
    signals_deferred,
)

from .enums import Verdict
from .handover import HANDOVER, PENDING, TRANSACTIONS, recover_unfinished, run_executor
from .schemas import Handover, Source, Upgraded

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from alphaavatar.host.workspace.schemas import ApplicationPaths

LATEST = "https://github.com/AlphaAvatar/AlphaAvatar/releases/latest/download"
MANIFEST = "alphaavatar-linux-x86_64.manifest.json"  # Beside a release's package (build.sh).
PLATFORM = "linux-x86_64"
_ID = re.compile(r"[0-9A-Za-z][0-9A-Za-z.+-]*")
_INSIDE = re.compile(r"[^/]+/share/alphaavatar/manifest\.json")
_IMPORTS = "import importlib, sys\nfor name in sys.argv[1:]:\n    importlib.import_module(name)"
_UNREADABLE = (tarfile.TarError, OSError, EOFError, zlib.error)


class ExecutorEnded(RuntimeError):
    """The target's executor ended the upgrade having said why, on this run's output: its exit
    status, for the command to end with."""

    def __init__(self, code: int) -> None:
        super().__init__(f"The target's executor ended with exit status {code}")
        self.code = code


def _checked(text: bytes, version: str | None = None) -> dict[str, Any]:
    """A package's manifest, as install.sh reads it, and holding ``version`` if one is asked."""
    try:
        manifest = json.loads(text)
    except ValueError:
        manifest = None
    fields = {"id": str, "version": str, "glibc": str, "cpu": list, "imports": list}
    if not (
        isinstance(manifest, dict)
        and all(isinstance(manifest.get(key), kind) for key, kind in fields.items())
        and _ID.fullmatch(manifest["id"])
        and manifest.get("platform") == PLATFORM
        and all(isinstance(item, str) for item in (*manifest["cpu"], *manifest["imports"]))
    ):
        raise SetupError(f"Not an AlphaAvatar {PLATFORM} package: no readable manifest")
    if version is not None and manifest["version"] != version:
        raise SetupError(f"The package holds AlphaAvatar {manifest['version']}, not {version}")
    return manifest | {"release": manifest.get("release") or None}


def release(
    version: str | None = None, *, sha256: str | None = None, artifacts: str | None = None
) -> Source:
    """The latest release's package, or ``version``'s, by the manifest published beside it."""
    if version is None:
        where, named = LATEST, "The latest release"
    else:
        where, named = f"{RELEASES}/v{version}", f"Release v{version}"
    found, problems = io.BytesIO(), []
    if not download(f"{where}/{MANIFEST}", found, problems):
        raise SetupError(
            f"{named} publishes no {PLATFORM} package:\n  " + "\n  ".join(dict.fromkeys(problems))
        )

    manifest = _checked(found.getvalue(), version)
    if manifest["release"] != f"v{manifest['version']}":
        raise SetupError(f"{named}'s manifest names no release of AlphaAvatar")

    package = (
        f"{RELEASES}/{manifest['release']}/alphaavatar-{manifest['version']}-{PLATFORM}.tar.gz"
    )
    return Source(package, sha256, manifest, artifacts)


def package_file(
    path: str | Path, *, sha256: str | None = None, artifacts: str | None = None
) -> Source:
    return Source(Path(path).expanduser().absolute(), sha256, None, artifacts)


def _expected(source: Source) -> str:
    """The package's SHA-256: given, or the first field of the .sha256 beside it."""
    if source.sha256 is not None:
        found = source.sha256
    elif isinstance(source.package, Path):
        beside = Path(f"{source.package}.sha256")
        try:
            found = (beside.read_text(encoding="utf-8").split() or [""])[0]
        except (OSError, UnicodeDecodeError):
            raise SetupError(
                f"No SHA-256: pass --sha256, or keep {beside.name} beside {source.package}"
            ) from None
    else:
        text, problems = io.BytesIO(), []
        if not download(f"{source.package}.sha256", text, problems):
            raise SetupError(f"No SHA-256 for {source.package}:\n  " + "\n  ".join(problems))

        found = (text.getvalue().decode("ascii", "replace").split() or [""])[0]
    if not re.fullmatch(r"[0-9a-f]{64}", found):
        raise SetupError(f"The SHA-256 of {source.package} is not 64 hex digits")
    return found


def _inside(package: Path) -> tuple[str, bytes]:
    """The package's top directory and its manifest's bytes."""
    try:
        with tarfile.open(package, "r:gz") as archive:
            for member in archive:
                if member.isfile() and _INSIDE.fullmatch(member.name) and member.size < 1 << 20:
                    extracted = archive.extractfile(member)
                    if extracted is not None:
                        return member.name.split("/")[0], extracted.read()
    except _UNREADABLE:
        pass
    raise SetupError("Not an AlphaAvatar package: no manifest")


def _read(package: Path, expected: str) -> dict[str, Any]:
    """A package file's manifest, read where the file is once it matches its SHA-256."""
    try:
        found = sha256(package) if package.is_file() else None
    except OSError as error:
        reason = error.strerror or type(error).__name__
        raise SetupError(f"Cannot read {package}: {reason}") from None
    if found is None:
        raise SetupError(f"No package at {package}")
    if found != expected:
        raise SetupError(
            f"{package} does not match its SHA-256: an incomplete download or another file"
        )
    return _checked(_inside(package)[1])


def inspect(source: Source) -> dict[str, Any]:
    """The target's manifest, changing nothing: a release's as published, a file's from inside
    it once the file matches its SHA-256."""
    if source.manifest is not None:
        return source.manifest
    return _read(Path(source.package), _expected(source))


def compare(current: Mapping[str, Any], target: Mapping[str, Any]) -> Verdict:
    """``current`` for the same build, ``older`` for an earlier version, else ``upgrade``."""
    from packaging.version import InvalidVersion, Version

    if target["id"] == current["id"]:
        return Verdict.CURRENT

    try:
        older = Version(target["version"]) < Version(current["version"])
    except InvalidVersion:
        raise SetupError(f"AlphaAvatar {target['version']} has no comparable version") from None
    return Verdict.OLDER if older else Verdict.UPGRADE


def accepted(manifest: Mapping[str, Any]) -> None:
    """The target takes the upgrade over by this build's revision of the handover. One that
    declares another has an install.sh of its own speaking it, which upgrades this installation
    itself; one that declares none carries out no upgrade it is handed."""
    declared = manifest.get("handover")
    if declared == HANDOVER and not isinstance(declared, bool):
        return
    if isinstance(declared, int) and not isinstance(declared, bool):
        raise SetupError(
            f"AlphaAvatar {manifest['id']} takes an upgrade over by revision {declared} of the "
            f"handover, and this build hands it over by revision {HANDOVER}: install it with its "
            "own install.sh, which carries out the upgrade itself"
        )
    raise SetupError(
        f"AlphaAvatar {manifest['id']} does not take an upgrade over: it declares no handover, "
        "and this build carries out none itself"
    )


def current_manifest(installation: Installation) -> dict[str, Any]:
    """The manifest of the build current runs, which must be the one running this command."""
    if (base := installation.current_base()) != installation.base.name:
        raise SetupError(
            f"{installation.prefix / 'current'} runs {f'AlphaAvatar {base}' if base else 'nothing'}"
            f", not AlphaAvatar {installation.base.name}, which runs this upgrade; run "
            "`alphaavatar upgrade` again"
        )
    return installation.manifest


def _package(source: Source, expected: str, stage: Path, progress: Callable[[str], None]) -> Path:
    """The package, this run's own copy in the stage, matching its SHA-256: what is checked is
    what unpacks, whatever happens to the source meanwhile."""
    package = stage / "package.tar.gz"
    if isinstance(source.package, Path):
        try:
            shutil.copyfile(source.package, package)
        except OSError as error:
            reason = error.strerror or type(error).__name__
            raise SetupError(f"Cannot copy {source.package}: {reason}") from None
    else:
        progress(f"Downloading {source.package}")
        problems: list[str] = []
        with package.open("wb") as stream:
            if not download(source.package, stream, problems):
                raise SetupError("Cannot download the package:\n  " + "\n  ".join(problems))
    if sha256(package) != expected:
        raise SetupError(
            f"{source.package} does not match its SHA-256: an incomplete download or another file"
        )
    return package


def _unpack(package: Path, stage: Path, top: str) -> Path:
    """The package unpacked in the stage, nothing outside it: one top directory."""
    tree = stage / "tree"
    tree.mkdir()
    try:
        with tarfile.open(package, "r:gz") as archive:
            archive.extractall(tree, filter="data")
    except _UNREADABLE as error:
        raise SetupError(f"The package does not unpack: {error}") from None
    found = list(tree.iterdir())
    if len(found) != 1 or found[0].name != top or found[0].is_symlink() or not found[0].is_dir():
        raise SetupError("Not an AlphaAvatar package: expected one top-level directory")
    return found[0]


def reports(command: Path, version: str, environ: Mapping[str, str]) -> None:
    """``command`` runs from /, as AlphaAvatar ``version``."""
    run = subprocess.run(
        [command, "--version"], cwd="/", env=environ, capture_output=True, text=True
    )
    if run.returncode != 0 or run.stdout.strip() != f"AlphaAvatar {version}":
        said = (run.stdout + run.stderr).strip()[-2000:] or f"exit status {run.returncode}"
        raise SetupError(f"{command} does not run AlphaAvatar {version}:\n{said}")


def _check_base(base: Path, manifest: Mapping[str, Any], environ: Mapping[str, str]) -> None:
    """As install.sh checks a base, from /: its command, its help, and each native library it
    loads before anything switches to it."""
    reports(base / "bin" / "alphaavatar", manifest["version"], environ)
    python = [base / "python" / "bin" / "python3", "-I", "-c", _IMPORTS, *manifest["imports"]]
    for name, command in (
        ("--help", [base / "bin" / "alphaavatar", "--help"]),
        ("imports", python),
    ):
        run = subprocess.run(command, cwd="/", env=environ, capture_output=True, text=True)
        if run.returncode != 0:
            said = (run.stdout + run.stderr).strip()[-2000:]
            raise SetupError(
                f"AlphaAvatar {manifest['id']} does not run on this machine ({name}):\n{said}"
            )


def upgrade(
    installation: Installation,
    source: Source,
    *,
    paths: ApplicationPaths,
    environ: Mapping[str, str],
    file: Mapping[str, str] | None = None,
    step: Callable[[int, str, str | None], None] = lambda number, name, summary: None,
    progress: Callable[[str], None] = lambda line: None,
) -> Upgraded:
    """Upgrade current to the target build, carried out by the target's own executor. Under the
    lock, its package is checked and its base unpacked and checked here, step 1; then the
    upgrade is handed over with the lock, and the executor numbers its steps from 2. It is
    given ``environ``, with the .env file's values ``file`` to read in place of one, and reads
    the default bundle and its credentials of the home of ``paths`` itself. Ended by a failure
    it reported, ``ExecutorEnded`` gives its exit status; ended by a signal, its transaction is
    recovered by its own code, then the run fails. ``step`` hears step 1 begin (summary None)
    and end; ``progress`` what goes on within it."""
    from alphaavatar.host.configs.credentials.sources import FILE_VALUES

    prefix = installation.prefix
    with locked(prefix) as lock:
        current = current_manifest(installation)
        if source.manifest is not None and compare(current, source.manifest) == Verdict.CURRENT:
            return Upgraded(current["id"], current["id"])

        step(1, "Package", None)
        expected = _expected(source)
        # A file is read where it is: the build current runs already needs no copy, nor a stage.
        found = source.manifest or _read(Path(source.package), expected)
        verdict = compare(current, found)
        if verdict == Verdict.CURRENT:
            step(1, "Package", f"AlphaAvatar {found['id']} · current already")
            return Upgraded(current["id"], current["id"])
        if verdict == Verdict.OLDER:
            raise SetupError(
                f"AlphaAvatar {found['id']} is older than the current {current['version']}"
                "; upgrade does not go back"
            )
        accepted(found)
        if problems := machine_problems(found["glibc"], found["cpu"]):
            raise SetupError(f"AlphaAvatar {found['id']} needs " + "; ".join(problems))

        versions = prefix / "versions"
        remove_stages(versions, INSTALL_STAGE, INSTALL_MARK)  # install.sh's, or this one's.
        stage: Path | None = None
        fresh: Path | None = None
        record: Path | None = None  # The transaction's, which owns fresh while it is there.
        code: int | None = None  # The executor's exit status, once it has ended.
        try:
            with signals_deferred():  # It appears marked, and this run's to remove.
                stage = Path(tempfile.mkdtemp(prefix=INSTALL_STAGE, dir=versions))
                (stage / INSTALL_MARK).touch()

            package = _package(source, expected, stage, progress)
            top, text = _inside(package)
            manifest = _checked(text, found["version"])
            if manifest["id"] != found["id"]:
                named = "its release's manifest names" if source.manifest else "it held when read"
                raise SetupError(
                    f"{source.package} holds AlphaAvatar {manifest['id']}, not the "
                    f"{found['id']} {named}"
                )

            accepted(manifest)
            base = versions / manifest["id"]
            if base.exists() or base.is_symlink():
                # Unpacked by install.sh or a run that is gone: the same manifest, or not ours.
                try:
                    same = (base / "share/alphaavatar/manifest.json").read_bytes() == text
                except OSError:
                    same = False
                if not (same and installation.reached(base)):
                    raise SetupError(f"{base} exists and holds something else; left as it is")

                progress(f"AlphaAvatar {manifest['id']} is unpacked already; checking it")
            else:
                progress("Unpacking the package")
                tree = _unpack(package, stage, top)
                with signals_deferred():  # In place and this run's at once, whatever arrives.
                    os.rename(tree, base)
                    fresh = base  # Removed at the end, unless current runs it or a record holds it.

            package.unlink()
            progress(f"Checking AlphaAvatar {manifest['id']}")
            _check_base(base, manifest, environ)
            step(1, "Package", f"AlphaAvatar {manifest['id']} · SHA-256 checked")

            sources = source.sources(manifest).absolute()  # The executor runs from /.
            link = prefix / "current"
            handover = Handover(
                revision=HANDOVER,
                transaction=uuid.uuid4().hex,
                prefix=prefix,
                lock=lock,
                source=current["id"],
                target=manifest["id"],
                unpacked=fresh is not None,
                home=paths.root,
                current=os.readlink(link) if link.is_symlink() else None,
                artifacts=sources.location,
                release=sources.release,
                step=2,
                result=stage / "result.json",
            )
            handed = dict(environ) | {FILE_VALUES: json.dumps(dict(file or {}))}
            record = prefix / TRANSACTIONS / f"{handover.transaction}.json"
            code = run_executor(base, "continue", handover.document(), lock, handed)
            if recorded := record.exists():
                # Ended where it could not finish: its own code recovers what it left.
                recover_unfinished(prefix, lock, environ)
            if code < 0:
                left = "what it left is recovered" if recorded else "it had taken nothing over"
                raise SetupError(
                    f"AlphaAvatar {manifest['id']}'s executor was ended by signal {-code}; {left}"
                )
            if code != 0:
                raise ExecutorEnded(code)
            return Upgraded.read(json.loads(handover.result.read_text(encoding="utf-8")))
        finally:
            # Only once the executor has ended: its record, kept by a recovery that failed,
            # holds the base for the next to recover; without one, it is this run's.
            with signals_deferred():
                held = record is not None and record.exists()
                # Ready, the target stays for the run that follows the configuration's repair.
                held = held or code == PENDING
                if fresh is not None and not held and installation.current_base() != fresh.name:
                    with suppress(OSError):
                        discard(fresh, INSTALL_STAGE, INSTALL_MARK)
                if stage is not None:
                    with suppress(OSError):
                        remove_marked(stage, INSTALL_MARK)
