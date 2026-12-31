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
"""Installing a plan on Linux: a Python environment layered on the base package's Python.

    <prefix>/versions/<base id>/    the base package install.sh unpacked: its Python, the Host,
                                    Agents and Core, the manifest and the catalog
    <prefix>/envs/<plan id>/        a virtual environment over that Python, holding the plan's
                                    artifacts, its own alphaavatar command and plan.json
    <prefix>/current                versions/<base id> or envs/<plan id>: what the alphaavatar
                                    command runs

One installation into a prefix at a time, under the lock install.sh takes; under it the base
current runs and the requirements of its environment are read again, so a plan made before
another setup finished still keeps what that one installed. Every artifact is copied or
downloaded into this run's own stage and checked there, so what is checked is what installs.
The environment is checked, the command it holds included, before current switches to it;
the switch and enabling the configuration are one step to signals, which wait until current,
the default bundle and its credentials agree. Until then a failure or signal leaves current,
the command, configurations, credentials and Avatar data as they were. Only what carries
setup's mark and nothing references is ever removed.
"""

from __future__ import annotations

import errno
import fcntl
import hashlib
import json
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, BinaryIO

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Mapping, Sequence

    from .schemas import Artifact, Plan

RELEASES = "https://github.com/AlphaAvatar/AlphaAvatar/releases/download"
LAUNCHER = """\
#!/bin/sh
# AlphaAvatar's command in a setup environment: its Python, isolated from the caller's settings.
exec "$(dirname -- "$(realpath -- "$0")")/python" -I -c \\
  'import sys; from alphaavatar.host.main import main; sys.exit(main())' "$@"
"""
PLAN_FILE = Path("share", "alphaavatar", "plan.json")  # Written last: the environment is whole.
OWNER = ".alphaavatar-setup"  # In each directory setup makes: only those are ever removed.
SETUP_STAGE = ".setup-"  # envs/.setup-*: a setup's own directory, marked as setup's.
# install.sh's stages in versions/ and their mark: what a killed run left, the next removes.
INSTALL_STAGE, INSTALL_MARK = ".install-", ".alphaavatar-install"
SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


def package_share() -> Path | None:
    """``share/alphaavatar`` of the package this Python belongs to, beside that Python, the
    package's manifest marking it, however the package lies: the Linux base's build tree (its
    smoke check), installed under ``versions/<id>`` or extended by a setup environment (whose
    Python is a virtual environment of the base's), or the macOS Host application's bundle
    (``Contents/Resources/runtime``). None outside one: a source checkout, whose Python is no
    package's."""
    share = Path(sys.base_prefix).resolve().parent / "share" / "alphaavatar"
    return share if (share / "manifest.json").is_file() else None


class SetupError(RuntimeError):
    """An installation that cannot proceed; the message is safe to show."""


class ConfigurationRefused(SetupError):
    """A build's command refused the configuration as written: what it said, and its
    description (``describe_error``'s, with where each setting at fault is written), for the
    configuration's owner to repair; what is installed is not at fault. For an upgrade, what
    to install is unknown until it is repaired."""

    def __init__(self, message: str, described: Mapping[str, Any]) -> None:
        super().__init__(message)
        self.described = dict(described)


def complete(environment: Path, plan: Plan) -> bool:
    """The environment holds the plan, checked: plan.json is written last."""
    try:
        recorded = json.loads((environment / PLAN_FILE).read_text("utf-8"))
    except (OSError, ValueError):
        return False
    return recorded == plan.document()


def marked(path: Path, mark: str = OWNER) -> bool:
    """A directory itself, no link, holding the installer's ``mark``."""
    return path.is_dir() and not path.is_symlink() and (path / mark).is_file()


@dataclass(frozen=True, slots=True)
class Installation:
    """A prefix install.sh made, and a base package of its versions/ with its catalog."""

    prefix: Path
    base: Path  # versions/<base id>

    @property
    def manifest(self) -> dict[str, Any]:
        return json.loads((self.base / "share/alphaavatar/manifest.json").read_text("utf-8"))

    @property
    def catalog(self) -> dict[str, Any]:
        return json.loads((self.base / "share/alphaavatar/catalog.json").read_text("utf-8"))

    @property
    def python(self) -> Path:
        return self.base / "python" / "bin" / "python3"

    @classmethod
    def running(cls) -> Installation:
        """The installation this Python belongs to, by the base package's layout."""
        base = Path(sys.base_prefix).resolve().parent
        if (
            base.parent.name != "versions"
            or not (base / "share/alphaavatar/catalog.json").is_file()
        ):
            raise SetupError(
                "setup installs into an AlphaAvatar package (packaging/linux/install.sh); "
                f"{sys.base_prefix} is not one. In a checkout, `uv sync` installs everything."
            )
        return cls(base.parent.parent, base)

    def environment(self, plan: Plan) -> Path:
        return self.prefix / "envs" / plan.id[:16]

    def runs(self) -> Path:
        """What this Python runs, ``versions/<id>`` or ``envs/<id>``: what current pointed to
        when it started, which a later switch of current leaves running until it starts again."""
        running = Path(sys.prefix).resolve()
        return running if running.parent.name == "envs" else running.parent

    def reached(self, path: Path) -> bool:
        """``path`` is versions/<name> or envs/<name> of this prefix itself: reached through
        no symbolic link, so what it holds is this installation's to judge."""
        try:
            relative = path.relative_to(self.prefix)
        except ValueError:
            return False
        return (
            len(relative.parts) == 2
            and relative.parts[0] in ("versions", "envs")
            and path.resolve() == self.prefix.resolve() / relative
        )

    def reusable(self, plan: Plan) -> bool:
        """The plan's environment is setup's own and holds the plan, checked."""
        environment = self.environment(plan)
        return self.reached(environment) and marked(environment) and complete(environment, plan)

    def current(self) -> Path | None:
        """Where current points, a version or an environment of this prefix; None if absent."""
        link = self.prefix / "current"
        if not link.is_symlink():
            if link.exists():
                raise SetupError(f"{link} is not a link setup or install.sh made; left as it is")
            return None

        target = self.prefix / os.readlink(link)
        if not self.reached(target):
            raise SetupError(f"{link} points outside this installation's versions and envs")
        return target

    def _current_plan(self) -> dict[str, Any]:
        current = self.current()
        try:
            return json.loads((current / PLAN_FILE).read_text("utf-8")) if current else {}
        except (OSError, ValueError):
            return {}

    def installed_requirements(self) -> tuple[str, ...]:
        """What the current setup environment over this base was planned for, if one is current."""
        plan = self._current_plan()
        return (
            tuple(plan.get("requirements", ())) if plan.get("base") == self.manifest["id"] else ()
        )

    def current_base(self) -> str | None:
        """The base package current runs: a version, or the one its environment is over."""
        current = self.current()
        if current is None or current.parent.name == "versions":
            return current.name if current is not None else None
        return self._current_plan().get("base")


def _python_of(path: Path) -> Path:
    """The Python of ``path``, an environment (``envs/<id>``) or a version of an installation."""
    return (
        path / "bin" / "python"
        if path.parent.name == "envs"
        else path / "python" / "bin" / "python3"
    )


def interpreter(*, any_base: bool = False) -> str:
    """The Python a Host runs its commands' children with (Setup's reads, a check, Doctor, an
    installation): in an installation, current's where it runs over the base package this one
    runs, so what an installation added since is read at once, the Host itself running on as
    it began; this one anywhere else. ``any_base``: current's over any base, as the Host starts
    again (an upgrade switched to included)."""
    try:
        installation = Installation.running()
        current = installation.current()
        same = any_base or installation.current_base() == installation.manifest["id"]
    except (SetupError, OSError, ValueError, KeyError):
        return sys.executable
    python = _python_of(current) if current is not None and same else None
    return str(python) if python is not None and python.is_file() else sys.executable


def running_state() -> dict[str, Any] | None:
    """In an installed package, what this Python runs and what current points to now, each as
    ``versions/<id>`` or ``envs/<id>`` of its prefix (current null: none), and whether they
    differ: an installation switched current after this process began, and what it installed is
    used once it starts again (``restart_required``). None outside one."""
    try:
        installation = Installation.running()
        current = installation.current()
    except SetupError:
        return None
    runs = installation.runs()
    prefix = installation.prefix.resolve()
    return {
        "runs": str(runs.relative_to(prefix)) if runs.is_relative_to(prefix) else str(runs),
        "current": str(current.relative_to(installation.prefix)) if current else None,
        "restart_required": current is not None and current.resolve() != runs,
    }


@dataclass(frozen=True, slots=True)
class Sources:
    """Where artifacts come from: each one's URL, and this build's own beside the package.

    A directory location is searched for every artifact first (a download cache or offline
    copy); a URL location serves only this build's own, as the release would.
    """

    location: str | None = None  # --artifacts: a directory, or a URL beside the base package
    release: str | None = None  # The base package's release tag, whose assets hold them

    @property
    def own(self) -> bool:
        """Whether this build's own artifacts can be found: a release's, or where --artifacts
        says; a build that is not a release publishes them nowhere."""
        return self.location is not None or self.release is not None

    @property
    def remote(self) -> bool:
        """Whether the location is a URL rather than a directory."""
        return self.location is not None and "://" in self.location

    def absolute(self) -> Sources:
        """The same sources for a process that runs elsewhere: a directory named from /, as
        this process's working directory reaches it; a URL as it is."""
        if self.location is None or self.remote:
            return self
        return Sources(str(Path(self.location).absolute()), self.release)

    def candidates(self, artifact: Artifact) -> list[str | Path]:
        found: list[str | Path] = []
        remote = self.remote
        if self.location is not None and not remote:
            found.append(Path(self.location) / artifact.file)
        if artifact.url is not None:
            found.append(artifact.url)
        elif remote:
            found.append(f"{self.location.rstrip('/')}/{artifact.file}")
        elif self.release is not None and self.location is None:
            found.append(f"{RELEASES}/{self.release}/{artifact.file}")
        if not found:
            raise SetupError(
                f"{artifact.file} is built with this package but not published; pass "
                "--artifacts with the directory or URL of the build that made it"
            )
        return found


def _ssl_context():
    import ssl

    paths = ssl.get_default_verify_paths()
    system = (paths.cafile and os.path.isfile(paths.cafile)) or (
        paths.capath and os.path.isdir(paths.capath) and any(os.scandir(paths.capath))
    )
    if system:
        return ssl.create_default_context()

    import certifi  # A system without a certificate store: the bundle the base package holds.

    return ssl.create_default_context(cafile=certifi.where())


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def _verified(path: Path, artifact: Artifact) -> bool:
    if not path.is_file() or path.stat().st_size != artifact.size:
        return False
    return sha256(path) == artifact.sha256


def download(url: str, stream: BinaryIO, problems: list[str]) -> bool:
    """``url`` into ``stream``, tried up to three times; False, with why in ``problems``, if it
    never arrived whole. A client error is not tried again."""
    for attempt in range(3):
        if attempt:
            time.sleep(2**attempt)
        stream.seek(0)
        stream.truncate()
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "alphaavatar-setup"})
            with urllib.request.urlopen(request, timeout=60, context=_ssl_context()) as response:
                shutil.copyfileobj(response, stream, 1 << 20)
            return True
        except urllib.error.HTTPError as error:
            problems.append(f"{url}: HTTP {error.code}")
            if error.code < 500:
                return False
        except (OSError, urllib.error.URLError) as error:
            problems.append(f"{url}: {type(error).__name__}")
    return False


def fetch(artifact: Artifact, sources: Sources, stage: Path) -> Path:
    """The artifact, copied or downloaded into this run's stage and verified there; one this
    run got already, as its parts' environment did, is taken as it is."""
    problems: list[str] = []
    target, partial = stage / artifact.file, stage / f"{artifact.file}.part"
    if target.is_file() and _verified(target, artifact):
        return target
    for source in sources.candidates(artifact):
        if isinstance(source, Path):
            # A copy of its own: the file checked is the file installed, whatever the source does.
            try:
                shutil.copyfile(source, partial)
            except OSError as error:
                problems.append(f"{source}: {error.strerror or type(error).__name__}")
                continue
            if _verified(partial, artifact):
                os.replace(partial, target)
                return target

            partial.unlink()
            problems.append(f"{source}: not the planned file (size or SHA-256 differ)")
            continue

        with partial.open("wb") as stream:
            received = download(source, stream, problems)
        if received and _verified(partial, artifact):
            os.replace(partial, target)
            return target

        partial.unlink(missing_ok=True)
        if received:
            problems.append(f"{source}: not the planned file (size or SHA-256 differ)")
    raise SetupError(f"Cannot get {artifact.file}:\n  " + "\n  ".join(dict.fromkeys(problems)))


@contextmanager
def locked(prefix: Path) -> Iterator[int]:
    """The lock install.sh takes too: a regular file of the prefix, opened through no link,
    waiting on no pipe put in its place, never truncated, and never removed, so every run locks
    the same file. Its descriptor is given, for an upgrade to hand over. Once it is held, an
    upgrade an executor left unfinished is recovered by its target's own code first."""
    from alphaavatar.host.tools.upgrade.handover import recover_unfinished

    prefix.mkdir(parents=True, exist_ok=True)
    path = prefix / ".install.lock"
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    try:
        descriptor = os.open(path, flags, 0o644)
    except OSError as error:
        # A link, a pipe no one reads, a directory.
        if error.errno not in (errno.ELOOP, errno.ENXIO, errno.EISDIR):
            raise

        descriptor = -1
    if descriptor < 0 or not stat.S_ISREG(os.fstat(descriptor).st_mode):
        if descriptor >= 0:
            os.close(descriptor)
        raise SetupError(f"{path} is not a lock file setup or install.sh made; left as it is")

    with os.fdopen(descriptor, "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SetupError(f"Another installation into {prefix} is running") from None

        recover_unfinished(prefix, lock.fileno(), os.environ)
        yield lock.fileno()


def switch_current(prefix: Path, target: Path, stage: Path) -> None:
    link = stage / "current"
    link.unlink(missing_ok=True)
    os.symlink(os.path.relpath(target, prefix), link)
    os.replace(link, prefix / "current")


def _create(
    installation: Installation,
    environment: Path,
    wheels: list[Path],
    *,
    keep: bool = False,
    installing: Callable[[int, int, str | None], None] | None = None,
) -> None:
    """The virtual environment over the base Python, each wheel in it, in the plan's order, and
    its command; the directory exists already, marked as setup's. Each wheel is removed once
    installed, unless ``keep``: another environment of this run installs it again.
    ``installing`` hears how many of them are installed as each is, and the one at.

    Two wheels may hold the same file (a module a fork keeps the name of, a script of the same
    name): the later one's is kept, as pip and uv install them. A file anything else put there
    is never written over.
    """
    from installer import install
    from installer.destinations import SchemeDictionaryDestination
    from installer.sources import WheelFile

    written: set[str] = set()

    class Destination(SchemeDictionaryDestination):
        def write_to_fs(self, scheme, path, stream, is_executable):
            target = os.path.join(self.scheme_dict[scheme], path)
            if target in written:
                os.unlink(target)  # An earlier wheel's, in this environment alone.
            record = super().write_to_fs(scheme, path, stream, is_executable)
            written.add(target)
            return record

    venv = ["-m", "venv", "--without-pip", "--system-site-packages", str(environment)]
    subprocess.run([installation.python, "-I", *venv], check=True, cwd="/")

    python = environment / "bin" / "python"
    query = "import json, sysconfig; print(json.dumps(sysconfig.get_paths()))"
    paths = json.loads(
        subprocess.run(
            [python, "-I", "-c", query], check=True, capture_output=True, text=True, cwd="/"
        ).stdout
    )
    scheme = {
        "purelib": paths["purelib"],
        "platlib": paths["platlib"],
        "headers": str(environment / "include" / "site"),
        "scripts": paths["scripts"],
        "data": paths["data"],
    }
    destination = Destination(scheme, interpreter=str(python), script_kind="posix")
    for done, wheel in enumerate(wheels):
        if installing is not None:
            installing(done, len(wheels), wheel.name)
        with WheelFile.open(wheel) as source:
            install(source, destination, additional_metadata={"INSTALLER": b"alphaavatar-setup\n"})
        if not keep:
            wheel.unlink()  # The stage's copy: space goes back as the environment grows.
    if installing is not None:
        installing(len(wheels), len(wheels), None)

    launcher = environment / "bin" / "alphaavatar"
    launcher.write_text(LAUNCHER, encoding="utf-8")
    launcher.chmod(0o755)


@contextmanager
def signals_deferred() -> Iterator[None]:
    """Signals received meanwhile act once the block ends, as they would have; in whichever
    thread one arrives, Python runs its handler here."""
    received: list[int] = []
    handlers = {
        signum: signal.signal(signum, lambda signum, frame: received.append(signum))
        for signum in SIGNALS
    }
    try:
        yield
    finally:
        for signum, handler in handlers.items():
            signal.signal(signum, signal.SIG_DFL if handler is None else handler)
        for signum in dict.fromkeys(received):
            signal.raise_signal(signum)


def remove_marked(stage: Path, mark: str = OWNER) -> None:
    """Remove a marked directory, its mark last: stopped at any point, what is left is still
    marked, a stage the next run removes."""
    for child in stage.iterdir():
        if child.name == mark:
            continue

        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()
    with signals_deferred():  # Unmarked, it is gone at once.
        (stage / mark).unlink(missing_ok=True)
        stage.rmdir()


def remove_stages(directory: Path, prefix: str, mark: str = OWNER) -> None:
    """The stages stopped runs left in ``directory``, each marked: the lock is ours now."""
    for stale in directory.glob(f"{prefix}*"):
        if marked(stale, mark):
            remove_marked(stale, mark)


def discard(path: Path, prefix: str, mark: str = OWNER) -> None:
    """Remove ``path`` whole: moved into a marked stage of its own while signals wait, then
    removed with it; a stop leaves no half of it in place, only a stage the next run removes."""
    with signals_deferred():
        stage = Path(tempfile.mkdtemp(prefix=prefix, dir=path.parent))
        (stage / mark).touch()
        try:
            os.rename(path, stage / "removed")
        except OSError:
            remove_marked(stage, mark)
            raise
    remove_marked(stage, mark)


def megabytes(size: int) -> str:
    return f"{size / 1e6:,.0f} MB"


def _cpu_flags() -> set[str]:
    """This machine's CPU flags, as /proc/cpuinfo lists them; none where it cannot be read."""
    try:
        text = Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="replace")
        return set(next(line for line in text.splitlines() if line.startswith("flags")).split())
    except (OSError, StopIteration):
        return set()


def machine_problems(glibc: str | None, cpu: Sequence[str]) -> list[str]:
    """What this machine lacks for native code needing ``glibc`` and the ``cpu`` flags."""
    problems = []
    found = os.confstr("CS_GNU_LIBC_VERSION") or ""
    have = tuple(map(int, found.split()[-1].split("."))) if found.startswith("glibc") else None
    if glibc is not None and (have is None or have < tuple(map(int, glibc.split(".")))):
        problems.append(f"glibc {glibc} or newer; found {found or 'none'}")

    flags = _cpu_flags()
    if lacking := [flag for flag in cpu if flag not in flags]:
        problems.append(f"a CPU with {', '.join(cpu)}; {', '.join(lacking)} missing")

    return problems


def check_machine(plan: Plan) -> None:
    """This machine runs the native code of what ``plan`` installs: never judged by what a
    later stage might add, which ``plan_whole`` checks once the capabilities are known."""
    if problems := machine_problems(plan.glibc, plan.cpu):
        raise SetupError("This machine lacks what the plan needs: " + "; ".join(problems))


def check_room(installation: Installation, plan: Plan) -> None:
    """The prefix has room for ``plan``, the most a run may install, unless its environment is
    installed: installed packages take about three times their download."""
    free = os.statvfs(installation.prefix)
    room = free.f_bavail * free.f_frsize
    if not installation.reusable(plan) and room < 4 * plan.download_bytes:
        raise SetupError(
            f"{megabytes(room)} free in {installation.prefix}; the plan downloads up to "
            f"{megabytes(plan.download_bytes)} and needs about four times"
        )


def describe_bundle(
    environment: Path, request: dict[str, Any], env: Mapping[str, str]
) -> dict[str, Any]:
    """What the installed packages say of a bundle (``tools.setup.describe``), asked in the
    environment that holds them: its own code reads the bundle's settings."""
    command = [environment / "bin" / "python", "-I", "-m", "alphaavatar.host.tools.setup.describe"]
    run = subprocess.run(
        command, input=json.dumps(request), cwd="/", env=env, capture_output=True, text=True
    )
    try:
        answer = json.loads(run.stdout)
    except ValueError:
        raise SetupError(
            f"The new environment cannot describe the bundle:\n{run.stderr.strip()}"
        ) from None
    if "error" in answer:
        error = answer["error"]
        message = f"The new environment refuses the bundle:\n{error['diagnostic']}"
        if error.get("configuration"):
            raise ConfigurationRefused(message, error)
        raise SetupError(message)
    return answer


def plan_whole(
    catalog: dict[str, Any], installed: Plan, requires: Sequence[Mapping[str, str]]
) -> Plan:
    """The whole plan of a bundle: the parts as ``installed`` and what the runners its settings
    start require (``describe_bundle``'s ``requires``), the packages for the local inference of
    the capabilities on, which this machine must run: refused otherwise, naming each
    requirement it cannot. Model weights are no package: each runner fetches its own."""
    from .plan import plan_install

    needs = {*installed.requirements, *(found["requirement"] for found in requires)}
    whole = plan_install(catalog, needs, base=installed.base)
    if not (problems := machine_problems(whole.glibc, whole.cpu)):
        return whole

    runners: dict[str, list[str]] = {}
    for found in requires:
        runners.setdefault(found["requirement"], []).append(found["method"])
    named = []
    for requirement, methods in sorted(runners.items()):
        own = plan_install(catalog, [requirement], base=installed.base)
        if lacking := machine_problems(own.glibc, own.cpu):
            named.append(f"{requirement} ({', '.join(methods)}): {'; '.join(lacking)}")
    raise SetupError(
        "This machine lacks what the capabilities on need:\n  "
        + "\n  ".join(named or problems)
        + "\nSwitch them off in the bundle's settings, or set up on a machine that runs them"
    )


def holds(installation: Installation, plan: Plan) -> bool:
    """Whether the current environment was planned for all ``plan`` requires."""
    planned = installation.installed_requirements()
    return installation.current() is not None and set(plan.requirements) <= set(planned)


def _fetched(
    plan: Plan,
    sources: Sources,
    stage: Path,
    progress: Callable[[str], None],
    fetching: Callable[[Artifact | None, int, int], None] | None = None,
) -> list[Path]:
    """Each artifact of ``plan`` in ``stage``, checked; ``fetching`` hears the bytes of the plan
    fetched before each (the artifact being fetched), then all of them (None)."""
    files, done = [], 0
    for index, artifact in enumerate(plan.artifacts, 1):
        progress(f"[{index}/{len(plan.artifacts)}] {artifact.file}")
        if fetching is not None:
            fetching(artifact, done, plan.download_bytes)
        files.append(fetch(artifact, sources, stage))
        done += artifact.size
    if fetching is not None:
        fetching(None, done, plan.download_bytes)
    return files


def install_locked(
    installation: Installation,
    plan: Plan,
    sources: Sources,
    *,
    check: Callable[[Path], None],
    enable: Callable[[], None],
    describe: Callable[[Path, Plan], Plan] | None = None,
    replan: Callable[[tuple[str, ...]], Plan] | None = None,
    replacing: str | None = None,
    making: Callable[[Path], None] | None = None,
    progress: Callable[[str], None] = lambda line: None,
    fetching: Callable[[Artifact | None, int, int], None] | None = None,
    installing: Callable[[int, int, str | None], None] | None = None,
) -> Path:
    """``install``, under the lock the caller holds. ``replacing`` is the base an upgrade
    switches from: current may run it rather than the plan's own. ``making`` hears of the
    environment this run makes before it appears, while signals wait; ``fetching``, the bytes
    of each plan's artifacts fetched (``_fetched``)."""
    prefix = installation.prefix
    previous = installation.current()
    if (base := installation.current_base()) not in (None, plan.base, replacing):
        raise SetupError(
            f"{prefix / 'current'} runs AlphaAvatar {base} now, not {plan.base}, which this "
            "setup belongs to; run `alphaavatar setup` again"
        )

    if missing := sorted(set(installation.installed_requirements()) - set(plan.requirements)):
        if replan is None:
            raise SetupError(f"The current environment holds {', '.join(missing)}; plan them")

        plan = replan(installation.installed_requirements())
        progress(
            f"Another setup installed {', '.join(missing)} meanwhile; kept, plan {plan.id[:16]}"
        )

    if (prefix / "envs").is_symlink():  # What is made through it would be elsewhere.
        raise SetupError(f"{prefix / 'envs'} is not this installation's own directory")

    made_envs = not (prefix / "envs").exists()
    (prefix / "envs").mkdir(exist_ok=True)
    remove_stages(prefix / "envs", SETUP_STAGE)

    stage: Path | None = None
    created = enabled = False
    environment = installation.environment(plan)
    try:
        with signals_deferred():  # It appears marked, and this run's to remove.
            stage = Path(tempfile.mkdtemp(prefix=SETUP_STAGE, dir=prefix / "envs"))
            (stage / OWNER).touch()

        if describe is not None and holds(installation, plan):
            # The current environment holds the parts already: they describe the bundle there.
            plan = describe(installation.current(), plan)
            environment = installation.environment(plan)
        elif describe is not None:
            # The parts first, in an environment of this run's stage: what they say of the
            # bundle decides the rest of the plan. Their files stay for the plan's own.
            files = _fetched(plan, sources, stage, progress, fetching)
            progress(f"Installing {len(files)} packages, the parts, to describe the bundle")
            (stage / "parts").mkdir()
            _create(installation, stage / "parts", files, keep=True)
            plan = describe(stage / "parts", plan)
            environment = installation.environment(plan)

        if installation.reusable(plan):
            progress(f"Environment {environment} is already installed; checking it")
        else:
            if environment.exists() or environment.is_symlink():
                # This plan's own directory, left incomplete by a run that is gone, is
                # rebuilt; anything else there, a link included, is not setup's to remove.
                if not marked(environment) or environment == previous:
                    raise SetupError(f"{environment} exists and is not setup's; left as it is")

                discard(environment, SETUP_STAGE)

            files = _fetched(plan, sources, stage, progress, fetching)
            progress(f"Installing {len(files)} packages into {environment}")

            (stage / "env").mkdir()
            (stage / "env" / OWNER).touch()
            with signals_deferred():  # It appears with setup's mark, and as this run's.
                if making is not None:
                    making(environment)
                os.rename(stage / "env", environment)
                created = True
            _create(installation, environment, files, installing=installing)

        progress("Checking the environment before switching to it")
        check(environment)
        if created:
            (environment / PLAN_FILE).parent.mkdir(parents=True, exist_ok=True)
            (environment / PLAN_FILE).write_text(
                json.dumps(plan.document(), indent=1) + "\n", encoding="utf-8"
            )

        # The switch and enabling are one step to signals: they wait until current, the
        # default bundle and its credentials agree.
        with signals_deferred():
            switch_current(prefix, environment, stage)
            enable()
            enabled = True
    finally:
        # Whatever ends the run, the state on disk decides what to undo; signals wait.
        with signals_deferred():
            if not enabled and installation.current() == environment:
                if previous is not None:
                    switch_current(prefix, previous, stage)
                else:
                    (prefix / "current").unlink()
            if created and not enabled and installation.current() != environment:
                with suppress(OSError):
                    discard(environment, SETUP_STAGE)
            if stage is not None:
                with suppress(OSError):
                    remove_marked(stage)
            if made_envs and not enabled and not any((prefix / "envs").iterdir()):
                (prefix / "envs").rmdir()
    return environment


def install(
    installation: Installation,
    plan: Plan,
    sources: Sources,
    *,
    check: Callable[[Path], None],
    enable: Callable[[], None],
    describe: Callable[[Path, Plan], Plan] | None = None,
    replan: Callable[[tuple[str, ...]], Plan] | None = None,
    progress: Callable[[str], None] = lambda line: None,
    fetching: Callable[[Artifact | None, int, int], None] | None = None,
    installing: Callable[[int, int, str | None], None] | None = None,
) -> Path:
    """Install the plan into its environment, check it, switch to it, then enable.

    With ``describe``, the plan is the parts': installed first in an environment of this run,
    which ``describe`` asks of the bundle, given it and the plan as installed there, for the
    whole plan, the parts' and more; that is installed as its own, and the parts' environment
    is removed with the run's stage.

    ``check`` runs the environment's own command before the switch; ``enable`` writes the
    configuration after it. Under the lock, a plan missing what the current environment holds
    is made again by ``replan`` with those requirements, and one for another base refused. If
    ``check`` or ``enable`` fails, or a signal ends the run before the switch, current goes
    back to what it was and the environment this run created is removed.
    """
    with locked(installation.prefix):
        return install_locked(
            installation,
            plan,
            sources,
            check=check,
            enable=enable,
            describe=describe,
            replan=replan,
            progress=progress,
            fetching=fetching,
            installing=installing,
        )


def check_native(environment: Path, env: Mapping[str, str]) -> None:
    """The environment's native code loads (``probe``), as its own Python runs it."""
    probe = [environment / "bin" / "python", "-I", "-m", "alphaavatar.host.tools.setup.probe"]
    result = subprocess.run(probe, cwd="/", env=dict(env), capture_output=True, text=True)
    if result.returncode != 0:
        output = (result.stdout + result.stderr).strip()
        raise SetupError(f"The new environment fails {' '.join(probe[-2:])}:\n{output}")


def check_environment(environment: Path, config: Path | str, env: dict[str, str]) -> int:
    """The environment's native code loads, and its command accepts the configuration, a file
    or a bundle's name; the inference runners it plans, as config check counts them."""
    probe = [environment / "bin" / "python", "-I", "-m", "alphaavatar.host.tools.setup.probe"]
    check = [environment / "bin" / "alphaavatar", "config", "check", str(config), "--json"]
    for name, command in ((" ".join(probe[-2:]), probe), (f"check {config}", check)):
        result = subprocess.run(command, cwd="/", env=env, capture_output=True, text=True)
        if result.returncode != 0:
            output, error = (result.stdout + result.stderr).strip(), None
            with suppress(ValueError, KeyError, TypeError):
                error = json.loads(result.stdout)["error"]
                output = error["diagnostic"]  # As its text shows.
            message = f"The new environment fails {name}:\n{output}"
            if isinstance(error, dict) and error.get("configuration"):
                raise ConfigurationRefused(message, error)
            raise SetupError(message)
    return len(json.loads(result.stdout)["inference"])


def check_upgraded(environment: Path, home: Path, bundle: str, env: dict[str, str]) -> int:
    """An upgrade's ``check_environment``: the environment's native code loads, and everything
    the bundle's settings select is installed, the settings read as the upgrade planned from
    them, each one this version does not have left out (``describe``'s ``left_out``): such a
    setting is the configuration's to repair, not the installation's fault. The inference
    runners those settings plan, as config check counts them."""
    check_native(environment, env)
    request = {"home": str(home), "bundle": bundle, "left_out": True, "installed": True}
    return describe_bundle(environment, request, env)["runners"]
