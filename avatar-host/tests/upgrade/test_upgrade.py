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
"""Upgrading between two builds of one version: the current build checks and unpacks the
target, then hands the upgrade over to the target's own executor, which prepares it whole beside
the current installation by its own plan and commands, with the default bundle and credentials
read under the lock the handover keeps held, then switches current once; anything failing or
stopping either process before that leaves the installation as it was, and an executor ended
partway is recovered by its own code."""

from __future__ import annotations

import contextlib
import errno
import fcntl
import functools
import http.server
import json
import os
import platform
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest import mock

import pytest
import yaml
from upgrade_samples import VERSION, build, installed, listing, stopped_rmtree

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs import application_paths
from alphaavatar.host.configs.settings import read_settings
from alphaavatar.host.configs.template import create_bundle
from alphaavatar.host.tools.setup import environment
from alphaavatar.host.tools.setup.environment import SetupError, Sources
from alphaavatar.host.tools.setup.plan import plan_install
from alphaavatar.host.tools.upgrade import executor, handover, upgrade
from alphaavatar.host.tools.upgrade.schemas import Handover, Recovery, Source, Transaction, Upgraded
from alphaavatar.host.tools.upgrade.upgrade import ExecutorEnded, package_file

pytestmark = pytest.mark.skipif(
    (platform.system(), platform.machine()) != ("Linux", "x86_64"),
    reason="the package is the Linux x86_64 one",
)


@pytest.fixture
def builds(tmp_path: Path):
    """Two builds of one version, A set up for a bundle needing alpha, current; B's bundle
    needs beta."""
    prefix, log = tmp_path / "prefix", tmp_path / "commands.log"
    first, second = build(tmp_path / "out", "aaaa"), build(tmp_path / "out", "bbbb")
    installation = installed(prefix, first, ("alpha", "host"))
    paths = application_paths()  # The test's own home: the default bundle is avatar.
    paths.settings_dir.mkdir(parents=True)
    paths.settings_file.write_text("default_bundle: avatar\n")

    def run(source: Source, file: dict[str, str] | None = None, **extra: str) -> Upgraded:
        environ = dict(os.environ, UPGRADE_LOG=str(log), UPGRADE_PREFIX=str(prefix))
        return upgrade.upgrade(
            installation, source, paths=paths, environ=environ | extra, file=file
        )

    return installation, first, second, run, log


def commands(log: Path) -> list[list[str]]:
    return [line.split() for line in log.read_text().splitlines()] if log.exists() else []


def unindented(said: str) -> str:
    """A report's lines with the status's indentation taken off its details."""
    return "\n".join(line.removeprefix("      ") for line in said.splitlines())


def by_target(target: str, previous: str, bundle: str = "avatar") -> list[list[str]]:
    """What the target's code ran, all while current ran the previous build: its executor,
    handed the upgrade, then its own setup's plan of the bundle's parts, its code installed with
    them telling what the capabilities on require, the installation's check, and its
    environment's config check."""
    return [
        ["continue", target, previous],
        [f"plan:{bundle}", target, previous],
        [f"describe:{bundle}", target, previous],
        [f"installed:{bundle}", target, previous],
        [f"check:{bundle}", target, previous],
    ]


def test_the_target_is_prepared_beside_by_its_own_plan_then_current_switches_once(
    builds, capfd: pytest.CaptureFixture
) -> None:
    installation, first, second, run, log = builds
    prefix = installation.prefix
    previous = os.readlink(prefix / "current")
    steps: list[tuple[int, str | None]] = []
    upgraded = upgrade.upgrade(
        installation,
        package_file(second.package),
        paths=application_paths(),
        environ=dict(os.environ, UPGRADE_LOG=str(log), UPGRADE_PREFIX=str(prefix)),
        step=lambda number, name, summary: steps.append((number, summary)),
    )
    assert (upgraded.previous, upgraded.current, upgraded.runners) == (first.id, second.id, 2)
    assert upgraded.bundle == "avatar"
    now = os.readlink(prefix / "current")
    assert now.startswith("envs/") and now != previous and upgraded.path == prefix / now
    assert commands(log) == by_target(second.id, previous)
    # Its plan keeps what the current environment holds: the earlier bundle's alpha.
    plan = json.loads((prefix / now / environment.PLAN_FILE).read_text())
    assert (plan["base"], plan["requirements"]) == (second.id, ["alpha", "beta", "host"])
    imported = subprocess.run(
        [prefix / now / "bin" / "python", "-I", "-c", "import alpha, beta"], capture_output=True
    )
    assert imported.returncode == 0, imported.stderr
    # This run checked the package, step 1; the target's executor said its own steps.
    assert [number for number, summary in steps if summary is not None] == [1]
    said = capfd.readouterr().out
    for line in (
        "02  Plan           Bundle avatar",
        "03  Install        3 packages",
        "04  Validate",
    ):
        assert line in said, said
    # A stays whole beside B; no stage is left, nor the transaction's record.
    assert sorted(path.name for path in (prefix / "versions").iterdir()) == [first.id, second.id]
    assert sorted(path.name for path in (prefix / "envs").iterdir()) == sorted(
        [previous.removeprefix("envs/"), now.removeprefix("envs/")]
    )
    assert os.readlink(prefix / "current") == now
    assert not (prefix / handover.TRANSACTIONS).exists()


def test_a_capability_switched_on_after_setup_has_its_packages_installed_by_the_upgrade(
    tmp_path: Path,
) -> None:
    """Set up with face recognition off, then switched on in the bundle's saved settings: the
    target reads the settings as they are now, as its setup's 03 does, and its environment
    holds the package face recognition requires beside what the current one keeps."""
    from alphaavatar.host.tools.setup.describe import describe

    face = "alpha-avatar-plugins-persona[face]"
    prefix, log, paths = tmp_path / "prefix", tmp_path / "commands.log", application_paths()
    given = {"persona": {"init_config": {"face": {"enabled": False}}}}
    create_bundle(paths, "avatar", avatar_id="avatar", make_default=True, given=given)
    request = {"home": str(paths.root), "bundle": "avatar"}
    off = sorted({found["requirement"] for found in describe(request)["requires"]})
    assert face not in off
    # As setup left it: the parts, and what the runners of the capabilities on required.
    first = build(tmp_path / "out", "aaaa", local=tuple(off))
    installation = installed(prefix, first, ("alpha", "host", *off))
    previous = os.readlink(prefix / "current")

    persona = paths.root / "configs/profiles/avatar/plugins/perception/persona/main.yaml"
    settings = yaml.safe_load(persona.read_text())
    settings["init_config"]["face"]["enabled"] = True
    persona.write_text(yaml.safe_dump(settings))
    on = sorted({found["requirement"] for found in describe(request)["requires"]})
    second = build(tmp_path / "out", "bbbb", local=tuple(on))
    requires = (
        "import json, sys\n"
        "from alphaavatar.host.tools.setup.describe import describe\n"
        "print(json.dumps(describe(json.loads(sys.argv[1]))['requires']))"
    )
    environ = dict(
        os.environ,
        UPGRADE_LOG=str(log),
        UPGRADE_PREFIX=str(prefix),
        UPGRADE_PYTHON=sys.executable,
        UPGRADE_REQUIRES=requires,
    )
    upgraded = upgrade.upgrade(
        installation, package_file(second.package), paths=paths, environ=environ
    )

    assert commands(log) == by_target(second.id, previous)
    plan = json.loads((upgraded.path / environment.PLAN_FILE).read_text())
    assert plan["base"] == second.id
    assert set(plan["requirements"]) == {"alpha", "beta", "host", *on} and face in on
    module = "alpha_avatar_plugins_persona_face"
    imported = subprocess.run(
        [upgraded.path / "bin" / "python", "-I", "-c", f"import {module}"], capture_output=True
    )
    assert imported.returncode == 0, imported.stderr


def test_the_same_build_ends_at_once_and_an_older_version_is_refused(
    builds, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both are told from the file where it is: no copy, no stage made, none removed."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    older = build(tmp_path / "out", "cccc", version="9.9.8")
    # What a killed run left: only a run that makes a stage removes it.
    left = prefix / "versions" / f"{environment.INSTALL_STAGE}left"
    left.mkdir()
    (left / environment.INSTALL_MARK).touch()
    before, made = listing(prefix), []

    def spied(name: str, called):
        def call(*args, **kwargs):
            made.append(name)
            return called(*args, **kwargs)

        return call

    monkeypatch.setattr(tempfile, "mkdtemp", spied("mkdtemp", tempfile.mkdtemp))
    monkeypatch.setattr(shutil, "copyfile", spied("copyfile", shutil.copyfile))
    same = Upgraded(first.id, first.id)
    assert run(package_file(first.package)) == same
    # Told by the file once it matches its SHA-256 only, here as for --check.
    for told in (run, upgrade.inspect):
        with pytest.raises(SetupError, match="does not match its SHA-256"):
            told(package_file(first.package, sha256="0" * 64))
    with pytest.raises(SetupError, match="older than the current 9.9.9; upgrade does not go back"):
        run(package_file(older.package))
    assert made == [] and listing(prefix) == before and commands(log) == []


def test_what_unpacks_is_this_runs_copy_checked_again(
    builds, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file replaced after it was read where it is: the copy made of it fails its SHA-256."""
    installation, first, second, run, log = builds
    before, read = listing(installation.prefix), upgrade._read

    def then_replaced(package: Path, expected: str) -> dict:
        found = read(package, expected)
        package.write_bytes(first.package.read_bytes())
        return found

    monkeypatch.setattr(upgrade, "_read", then_replaced)
    with pytest.raises(SetupError, match="does not match its SHA-256"):
        run(package_file(second.package))
    assert listing(installation.prefix) == before


def test_a_setup_just_before_the_lock_is_what_the_target_plans_and_checks(
    builds, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture
) -> None:
    """A setup of the build current runs makes bundle new the default, storing a credential
    with it, as the upgrade is about to take the lock: the target plans and checks new, with
    that credential, and refusing new leaves A current."""
    installation, first, second, run, log = builds
    prefix, paths = installation.prefix, application_paths()
    stored = {"UPGRADE_SECRET": "before"}
    create_bundle(paths, "old", avatar_id="old", make_default=True, credentials=stored)
    previous, before = os.readlink(prefix / "current"), listing(prefix)
    locked = upgrade.locked

    @contextlib.contextmanager
    def after_a_setup(where: Path):
        # That setup runs whole first, under the same lock: A's own plan, already installed,
        # then new enabled, its credential stored by the same settings replacement.
        plan = plan_install(first.catalog, ("alpha", "host"), base=first.id)
        environment.install(
            installation,
            plan,
            Sources(str(first.directory)),
            check=lambda env: None,
            enable=lambda: create_bundle(
                paths,
                "new",
                avatar_id="new",
                make_default=True,
                credentials={"UPGRADE_SECRET": "after"},
            ),
        )
        with locked(where) as lock:
            yield lock

    monkeypatch.setattr(upgrade, "locked", after_a_setup)
    with pytest.raises(ExecutorEnded) as ended:
        run(package_file(second.package), UPGRADE_REFUSE="new")
    assert ended.value.code == 1 and "refuses the bundle" in capfd.readouterr().err
    assert read_settings(paths)["default_bundle"] == "new"
    assert commands(log) == [
        ["continue", second.id, previous],
        ["plan:new:after", second.id, previous],
        ["describe:new", second.id, previous],
        ["installed:new", second.id, previous],
    ]
    assert os.readlink(prefix / "current") == previous and listing(prefix) == before


@pytest.mark.parametrize(
    ("given", "file", "read"),
    [
        ("", None, "kept"),
        (" \t", " ", "kept"),
        ("mine", "from-file", "mine"),
        ("", "from-file", "from-file"),
    ],
    ids=["empty", "blank", "set", "the-file-before-the-stored"],
)
def test_the_target_reads_a_stored_credential_where_the_environment_holds_none(
    builds, given: str, file: str | None, read: str
) -> None:
    """As start does: the environment's own value wins, and an empty or blank one gives way to
    the .env file's, then to the credential stored with the default bundle, for the target's
    plan and its check."""
    installation, first, second, run, log = builds
    previous = os.readlink(installation.prefix / "current")
    credentials = {"UPGRADE_SECRET": "kept"}
    create_bundle(
        application_paths(),
        "avatar",
        avatar_id="avatar",
        make_default=True,
        credentials=credentials,
    )
    values = {} if file is None else {"UPGRADE_SECRET": file}
    run(package_file(second.package), values, UPGRADE_SECRET=given)
    assert commands(log) == [
        ["continue", second.id, previous],
        [f"plan:avatar:{read}", second.id, previous],
        ["describe:avatar", second.id, previous],
        ["installed:avatar", second.id, previous],
        [f"check:avatar:{read}", second.id, previous],
    ]


def test_the_target_reads_a_default_credential_as_start_does(builds) -> None:
    """One no bundle names and none stored, empty in the environment: the .env file's, as the
    target's code takes its default credentials."""
    installation, first, second, run, log = builds
    previous = os.readlink(installation.prefix / "current")
    create_bundle(application_paths(), "avatar", avatar_id="avatar", make_default=True)
    run(
        package_file(second.package),
        {"UPGRADE_SECRET": "from-file"},
        UPGRADE_SECRET="",
        UPGRADE_FAULT="a default credential",
    )
    assert commands(log) == [
        ["continue", second.id, previous],
        ["plan:avatar:from-file", second.id, previous],
        ["describe:avatar", second.id, previous],
        ["installed:avatar", second.id, previous],
        ["check:avatar:from-file", second.id, previous],
    ]


@pytest.mark.parametrize(
    "failure",
    [
        "checksum",
        "not a package",
        "base does not run",
        "plan refused",
        "description refused",
        "artifact missing",
        "another build's artifact",
        "installation check refused",
        "current does not run it",
        "interrupted",
    ],
)
def test_a_failure_leaves_current_and_removes_only_what_the_run_made(
    builds, tmp_path: Path, capfd: pytest.CaptureFixture, failure: str
) -> None:
    """A failure of the package's, said by this run, or of the target's, said by its executor:
    A stays current and whole, and what the run and the transaction made is gone."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    previous, before = os.readlink(prefix / "current"), listing(prefix)
    source, extra = package_file(second.package), {}
    why = {
        "checksum": "does not match its SHA-256",
        "not a package": "Not an AlphaAvatar package: no manifest",
        "base does not run": f"does not run AlphaAvatar {VERSION}",
        "plan refused": "does not plan bundle avatar:\n  error: ValidationError",
        "description refused": "refuses the bundle:\n  error: ValidationError",
        "artifact missing": "Cannot get beta-1.0-py3-none-any.whl",
        "another build's artifact": "host-1.0-py3-none-any.whl: not the planned file",
        "installation check refused": "refuses the bundle:\n  error: ValidationError",
        "current does not run it": "current/bin/alphaavatar does not run AlphaAvatar",
        "interrupted": "",
    }[failure]
    if failure == "checksum":
        source = package_file(second.package, sha256="0" * 64)
    elif failure == "not a package":
        second.package.write_bytes(b"not a package")
        Path(f"{second.package}.sha256").write_text(
            f"{environment.sha256(second.package)}  {second.package.name}\n"
        )
    elif failure == "base does not run":
        source = package_file(build(tmp_path / "broken", "bbbb", runs=False).package)
    elif failure == "plan refused":
        extra = {"UPGRADE_PLAN": "refuse"}
    elif failure == "description refused":
        extra = {"UPGRADE_DESCRIBE": "refuse"}
    elif failure == "artifact missing":
        (second.directory / "beta-1.0-py3-none-any.whl").unlink()
    elif failure == "another build's artifact":
        source = package_file(second.package, artifacts=str(first.directory))
    elif failure == "installation check refused":
        extra = {"UPGRADE_CHECK": "refuse"}
    else:
        extra = {"UPGRADE_FAULT": failure}  # Met by the target's executor.
    with pytest.raises((SetupError, ExecutorEnded)) as failed:
        run(source, **extra)
    said = capfd.readouterr().err
    if failure == "interrupted":
        assert "Interrupted" in said  # Nothing caught it: its traceback, then the removal.
    elif isinstance(failed.value, ExecutorEnded):
        assert failed.value.code == 1
        assert f"FAIL  Upgrade failed; AlphaAvatar {first.id} stays current\n" in said, said
        assert why in unindented(said), said
    else:
        assert why in str(failed.value)
    if failure in ("plan refused", "description refused", "installation check refused"):
        assert said.rstrip().endswith(executor.FIX)
    # A is current and whole; what the run made is gone, the lock it took aside.
    assert os.readlink(prefix / "current") == previous
    assert listing(prefix) == before


@pytest.mark.parametrize("call", ["rename", "mkdtemp"])
@pytest.mark.parametrize("moved", ["versions", "envs"])
def test_a_signal_as_a_directory_appears_finds_it_this_runs(
    builds, monkeypatch: pytest.MonkeyPatch, moved: str, call: str
) -> None:
    """SIGTERM the moment a directory of the run appears in versions/ or envs/: this run's
    stage made or the target's base renamed into place, or the executor's stage or environment.
    The process stops before the switch and removes it, the executor's last step too; A stays
    current and runs."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    previous, before = os.readlink(prefix / "current"), listing(prefix)
    if moved == "envs":  # The executor's: its process takes the signal.
        with pytest.raises(ExecutorEnded) as ended:
            run(package_file(second.package), UPGRADE_FAULT=f"{call} in envs")
        assert ended.value.code == 128 + signal.SIGTERM
        assert os.readlink(prefix / "current") == previous and listing(prefix) == before
        return

    module = os if call == "rename" else tempfile
    made = getattr(module, call)

    def signalled(*args, **kwargs):
        found = made(*args, **kwargs)
        appeared = args[1] if call == "rename" else found
        if Path(appeared).parent == prefix / moved:
            signal.raise_signal(signal.SIGTERM)
        return found

    def stop(signum: int, frame: object) -> None:
        raise SystemExit(128 + signum)  # As the upgrade command has SIGTERM end it.

    monkeypatch.setattr(module, call, signalled)
    handler = signal.signal(signal.SIGTERM, stop)
    try:
        with pytest.raises(SystemExit):
            run(package_file(second.package))
    finally:
        signal.signal(signal.SIGTERM, handler)
    assert os.readlink(prefix / "current") == previous and listing(prefix) == before
    command = prefix / "current" / "bin" / "alphaavatar"
    ran = subprocess.run([command, "--version"], cwd="/", capture_output=True, text=True)
    assert ran.stdout == f"AlphaAvatar {VERSION}\n", ran.stderr


def test_a_stopped_removal_leaves_marked_stages_the_next_upgrade_removes(
    builds, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ctrl-C while an upgrade removes the stage a stopped run left in versions/, or, in the
    target's executor, the environment and base the transaction made once its check failed:
    what is left is stages still marked, none of B in place, no record; A stays current and
    runs, the settings as they were, and the next upgrade removes the stages and switches."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    previous, settings = os.readlink(prefix / "current"), application_paths().settings_file
    held = settings.read_text()
    left = prefix / "versions" / f"{environment.INSTALL_STAGE}left"
    (left / "tree").mkdir(parents=True)
    (left / "package.tar.gz").write_bytes(b"part of a download")
    (left / environment.INSTALL_MARK).touch()
    with monkeypatch.context() as patched:
        patched.setattr(
            shutil, "rmtree", stopped_rmtree(environment.INSTALL_MARK, environment.OWNER)
        )
        with pytest.raises(KeyboardInterrupt):
            run(package_file(second.package))
        assert environment.marked(left, environment.INSTALL_MARK)
        aside = left.rename(prefix.parent / "aside")  # Out of the next run's way.
        with pytest.raises(KeyboardInterrupt):
            run(
                package_file(second.package),
                UPGRADE_CHECK="refuse",
                UPGRADE_FAULT="stopped removal",
            )
        assert not (prefix / handover.TRANSACTIONS).exists()
    assert os.readlink(prefix / "current") == previous and settings.read_text() == held
    command = prefix / "current" / "bin" / "alphaavatar"
    ran = subprocess.run([command, "--version"], cwd="/", capture_output=True, text=True)
    assert ran.stdout == f"AlphaAvatar {VERSION}\n", ran.stderr
    marks_of = {"versions": environment.INSTALL_MARK, "envs": environment.OWNER}
    stages = [
        (path, mark)
        for directory, mark in marks_of.items()
        for path in (prefix / directory).iterdir()
        if path.name.startswith(".")
    ]
    assert stages and all(environment.marked(path, mark) for path, mark in stages)
    assert sorted(os.listdir(prefix / "versions"))[-1] == first.id  # Stages, then A alone.
    environments = [path.name for path in (prefix / "envs").iterdir() if path.name[0] != "."]
    assert environments == [previous.removeprefix("envs/")]
    aside.rename(left)
    switched = run(package_file(second.package))
    assert switched.current == second.id
    assert not [
        path
        for directory in ("versions", "envs")
        for path in (prefix / directory).iterdir()
        if path.name.startswith(".")
    ]


def test_one_installation_per_prefix(builds) -> None:
    installation, first, second, run, log = builds
    before = listing(installation.prefix)
    with (installation.prefix / ".install.lock").open("a") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        with pytest.raises(SetupError, match="Another installation"):
            run(package_file(second.package))
    assert listing(installation.prefix) == before


def test_a_bare_base_upgrades_to_the_target_base(tmp_path: Path) -> None:
    first, second = build(tmp_path / "out", "aaaa"), build(tmp_path / "out", "bbbb")
    installation = installed(tmp_path / "prefix", first, None)
    upgraded = upgrade.upgrade(
        installation,
        package_file(second.package),
        paths=application_paths(),
        environ=dict(os.environ),
    )
    assert (upgraded.previous, upgraded.current, upgraded.bundle) == (first.id, second.id, None)
    assert os.readlink(installation.prefix / "current") == f"versions/{second.id}"
    assert not (installation.prefix / "envs").exists()
    assert (installation.prefix / "versions" / first.id).is_dir()


@pytest.fixture
def releases(tmp_path: Path, owned_addresses: set[object], monkeypatch: pytest.MonkeyPatch):
    """A release channel on loopback, as GitHub lays one out, the paths it was asked for, and its
    URL, which an executor, in a process of its own, is told as UPGRADE_RELEASES."""
    root, asked = tmp_path / "github", []

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            asked.append(self.path)

    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=str(root))
    )
    owned_addresses.add(("127.0.0.1", server.server_port))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}"

    def loopback(address: tuple[str, int], timeout: object = None, *args: object) -> socket.socket:
        # What urllib connects with: a socket whose connect the owned addresses still judge.
        connection = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if isinstance(timeout, int | float):
            connection.settimeout(timeout)
        connection.connect(address)
        return connection

    monkeypatch.setattr(socket, "create_connection", loopback)
    for module in (upgrade, environment):
        monkeypatch.setattr(module, "RELEASES", f"{url}/download")
    monkeypatch.setattr(upgrade, "LATEST", f"{url}/latest/download")

    def publish(made) -> None:
        """``made`` as release v9.9.9, the latest: its files, and its manifest beside them."""
        for directory in (root / "download" / f"v{VERSION}", root / "latest" / "download"):
            shutil.copytree(made.directory, directory, dirs_exist_ok=True)
            manifest = json.loads(
                subprocess.run(
                    ["tar", "-xzOf", made.package, "--wildcards", "*/manifest.json"],
                    capture_output=True,
                    check=True,
                ).stdout
            )
            (directory / upgrade.MANIFEST).write_text(json.dumps(manifest))

    yield publish, asked, url
    server.shutdown()
    server.server_close()


def test_a_release_is_told_by_its_manifest_before_its_package_downloads(
    builds, releases, tmp_path: Path
) -> None:
    installation, first, second, run, log = builds
    publish, asked, url = releases
    target = build(tmp_path / "release", "dddd", release=True)
    publish(target)
    assert upgrade.inspect(upgrade.release())["id"] == target.id
    assert asked == [f"/latest/download/{upgrade.MANIFEST}"]
    asked.clear()
    assert run(upgrade.release(), UPGRADE_RELEASES=f"{url}/download").current == target.id
    package = f"/download/v{VERSION}/alphaavatar-{VERSION}-linux-x86_64.tar.gz"
    assert asked[:3] == [f"/latest/download/{upgrade.MANIFEST}", f"{package}.sha256", package]
    # The build's own wheels come from its release.
    assert f"/download/v{VERSION}/host-1.0-py3-none-any.whl" in asked
    asked.clear()
    # Run by the target now current: the same release again downloads nothing.
    now = environment.Installation(
        installation.prefix, installation.prefix / "versions" / target.id
    )
    again = upgrade.upgrade(now, upgrade.release(VERSION), paths=application_paths(), environ={})
    assert again == Upgraded(target.id, target.id)
    assert asked == [f"/download/v{VERSION}/{upgrade.MANIFEST}"]
    # The build that ran before refuses to: current is not what runs it.
    with pytest.raises(SetupError, match=f"runs AlphaAvatar {target.id}, not AlphaAvatar"):
        run(upgrade.release())
    with pytest.raises(SetupError, match=r"Release v9\.9\.8 publishes no linux-x86_64 package"):
        upgrade.release("9.9.8")


@pytest.mark.parametrize("declared", [None, handover.HANDOVER + 1], ids=["none", "another"])
def test_a_target_taking_no_handover_of_this_revision_is_refused_before_it_unpacks(
    builds, tmp_path: Path, declared: int | None
) -> None:
    """No fallback: a target that declares no handover runs nothing of the upgrade, and its
    own installer is suggested only when it declares one, of another revision."""
    installation, first, second, run, log = builds
    target = build(tmp_path / "other", "cccc", handover=declared)
    before = listing(installation.prefix)
    with pytest.raises(SetupError) as refused:
        run(package_file(target.package))
    said = str(refused.value)
    if declared is None:
        assert "does not take an upgrade over: it declares no handover" in said
        assert "install.sh" not in said
    else:
        assert f"by revision {declared} of the handover" in said
        assert "install it with its own install.sh" in said
    assert listing(installation.prefix) == before and commands(log) == []


def test_the_lock_stays_held_through_the_handover(builds, tmp_path: Path) -> None:
    """While the target's executor works, its installer's lock stays held: another
    installation into the prefix is refused, then the upgrade switches."""
    installation, first, second, run, log = builds
    prefix, pause, found = installation.prefix, tmp_path / "pause", []

    def another() -> None:
        while not Path(f"{pause}.ready").exists():
            time.sleep(0.02)
        try:
            with environment.locked(prefix):
                found.append("taken")
        except SetupError as error:
            found.append(str(error))
        Path(f"{pause}.go").touch()

    thread = threading.Thread(target=another)
    thread.start()
    try:
        upgraded = run(package_file(second.package), UPGRADE_PAUSE=str(pause))
    finally:
        Path(f"{pause}.go").touch()
        thread.join()
    assert found == [f"Another installation into {prefix} is running"]
    assert upgraded.current == second.id


def unpacked(installation, build) -> Path:
    """``build``'s base unpacked into versions/, as an installer leaves it before handing over."""
    import tarfile

    versions = installation.prefix / "versions"
    with tarfile.open(build.package) as archive:
        archive.extractall(versions / ".unpacking", filter="data")
        top = archive.getnames()[0].split("/")[0]
    (versions / ".unpacking" / top).rename(versions / build.id)
    (versions / ".unpacking").rmdir()
    return versions / build.id


@pytest.mark.parametrize(
    "handed", ["another file", "another run's lock", "another prefix", "current moved", "home"]
)
def test_the_executor_takes_the_upgrade_only_as_it_was_handed_over(
    builds, tmp_path: Path, handed: str
) -> None:
    """Never a way past the lock: the executor refuses a descriptor of another file, the
    lock held by another run, a handover for another prefix or home, and current moved since;
    what was unpacked for it goes, and nothing else changes."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    before = listing(prefix)
    base = unpacked(installation, second)
    target = environment.Installation(prefix, base)
    paths = application_paths()
    with contextlib.ExitStack() as held:
        lock = held.enter_context((prefix / ".install.lock").open("a"))
        fcntl.flock(lock, fcntl.LOCK_EX)
        descriptor = lock.fileno()
        if handed == "another file":
            descriptor = held.enter_context((tmp_path / "other").open("a")).fileno()
        elif handed == "another run's lock":
            fcntl.flock(lock, fcntl.LOCK_UN)
            other = held.enter_context((prefix / ".install.lock").open("a"))
            fcntl.flock(other, fcntl.LOCK_EX)  # Another open file of the lock: another run.
        given = Handover(
            revision=handover.HANDOVER,
            transaction="0" * 32,
            prefix=tmp_path / "elsewhere" if handed == "another prefix" else prefix,
            lock=descriptor,
            source=first.id,
            target=second.id,
            unpacked=True,
            home=tmp_path / "another-home" if handed == "home" else paths.root,
            current="envs/moved" if handed == "current moved" else os.readlink(prefix / "current"),
            artifacts=str(second.directory),
            release=None,
            step=2,
            result=tmp_path / "result.json",
        )
        with pytest.raises(SetupError) as refused:
            try:
                executor.carry_out(target, given, paths=paths, environ=dict(os.environ))
            finally:
                executor.finish(target, given.transaction)
    said = str(refused.value)
    expected = {
        "another file": "The descriptor handed over is not",
        "another run's lock": "Another installation holds",
        "another prefix": "The upgrade was handed over for",
        "current moved": "current points to",
        "home": "for the application home",
    }[handed]
    assert expected in said, said
    if handed in ("current moved", "home"):  # Recorded, then refused: what it owned goes.
        assert listing(prefix) == before
    else:  # Refused before it records anything: the installer's base is not its to remove.
        assert listing(prefix) == sorted([*before, *listing_of(prefix, base)])
    assert commands(log) == []


def listing_of(prefix: Path, path: Path) -> list[str]:
    return [str(path.relative_to(prefix))] + [
        str(found.relative_to(prefix)) for found in path.rglob("*")
    ]


def test_continue_without_a_lock_handed_over_runs_nothing(builds, tmp_path: Path) -> None:
    """The target's own command, started with a handover but no lock among its descriptors,
    refuses it: nothing is recorded, planned or installed."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    base = unpacked(installation, second)
    before = listing(prefix)
    given = Handover(
        revision=handover.HANDOVER,
        transaction="1" * 32,
        prefix=prefix,
        lock=200,  # Not open in the command it starts.
        source=first.id,
        target=second.id,
        unpacked=False,
        home=application_paths().root,
        current=os.readlink(prefix / "current"),
        artifacts=str(second.directory),
        release=None,
        step=2,
        result=tmp_path / "result.json",
    )
    reading, writing = os.pipe()
    with os.fdopen(writing, "w") as stream:
        json.dump(given.document(), stream)
    environ = dict(os.environ, UPGRADE_LOG=str(log), UPGRADE_PREFIX=str(prefix))
    ran = subprocess.run(
        [base / "bin" / "alphaavatar", "upgrade", "--continue", str(reading)],
        pass_fds=(reading,),
        env=environ,
        capture_output=True,
        text=True,
    )
    os.close(reading)
    assert ran.returncode == 1 and "The descriptor handed over is not" in ran.stderr, ran.stderr
    assert commands(log) == [["continue", second.id, os.readlink(prefix / "current")]]
    assert listing(prefix) == before


SOURCE = """\
import sys
from pathlib import Path
from unittest import mock

from alphaavatar.host.cli.app import main
from alphaavatar.host.tools.setup import environment

prefix, base, package = map(Path, sys.argv[1:4])
installation = environment.Installation(prefix, base)
with mock.patch.object(environment.Installation, "running", return_value=installation):
    sys.exit(main(["upgrade", "--file", str(package)]))
"""


@pytest.mark.parametrize(
    ("whom", "signum", "at"),
    [
        ("group", signal.SIGINT, "describe"),
        ("installer", signal.SIGTERM, "describe"),
        ("executor", signal.SIGTERM, "describe"),
        ("executor", signal.SIGKILL, "describe"),
        ("executor", signal.SIGKILL, "check"),
        ("installer", signal.SIGKILL, "describe"),
        ("both", signal.SIGKILL, "describe"),
        ("both", signal.SIGKILL, "check"),
    ],
    ids=[
        "ctrl-c",
        "installer-term",
        "executor-term",
        "executor-kill",
        "executor-kill-made",
        "installer-kill",
        "both",
        "both-made",
    ],
)
def test_a_stop_of_either_process_ends_as_the_executor_or_its_own_recovery_leaves_it(
    builds, tmp_path: Path, whom: str, signum: int, at: str
) -> None:
    """`alphaavatar upgrade` in a process of its own, as a terminal runs it, stopped while the
    target's executor describes the bundle. A Ctrl-C reaches both: the executor takes it once
    and rolls back. A signal to the installer alone it passes on; one to the executor alone it
    sees end the executor, which rolls back, or, killed, its transaction is recovered by the
    target's own code. The installer killed alone, the executor finishes and switches, the lock
    its own. Both killed, the next to take the lock recovers it. Stopped while the environment
    is checked, the environment the transaction made goes too."""
    installation, first, second, run, log = builds
    prefix, pause = installation.prefix, tmp_path / "pause"
    previous, before = os.readlink(prefix / "current"), listing(prefix)
    environ = dict(
        os.environ,
        UPGRADE_LOG=str(log),
        UPGRADE_PREFIX=str(prefix),
        UPGRADE_PAUSE=str(pause),
        UPGRADE_PAUSE_AT=at,
    )
    command = [sys.executable, "-c", SOURCE, prefix, installation.base, second.package]
    upgrading = subprocess.Popen(
        command,
        env=environ,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,  # Its own process group, as a terminal's job is.
    )
    ready = Path(f"{pause}.ready")
    while not ready.is_file() or not ready.read_text():
        assert upgrading.poll() is None, upgrading.communicate()
        time.sleep(0.02)
    executing = int(ready.read_text())

    if whom == "group":
        os.killpg(upgrading.pid, signum)
    elif whom == "installer":
        os.kill(upgrading.pid, signum)
    elif whom == "executor":
        os.kill(executing, signum)
    else:
        os.kill(upgrading.pid, signum)
        os.kill(executing, signum)
    if whom != "group":
        Path(f"{pause}.go").touch()  # The description goes on where its executor still runs.
    out, err = upgrading.communicate(timeout=60)
    while Path(f"/proc/{executing}").exists() and "zombie" not in _state(executing):
        time.sleep(0.02)
    Path(f"{pause}.go").touch()

    record = list((prefix / handover.TRANSACTIONS).glob("*.json"))
    if whom == "installer" and signum == signal.SIGKILL:
        # The executor finished alone: B switched to, its base kept, the record gone.
        now = os.readlink(prefix / "current")
        assert now.startswith("envs/") and now != previous
        assert (prefix / "versions" / second.id).is_dir() and not record
        with environment.locked(prefix):
            pass  # Free again.
        return

    if whom == "both":
        assert record and (prefix / "versions" / second.id).is_dir()
        told = {"UPGRADE_LOG": str(log), "UPGRADE_PREFIX": str(prefix)}
        with mock.patch.dict(os.environ, told), environment.locked(prefix):
            pass  # Whoever takes it next recovers it, by B's code.
        assert commands(log)[-1] == ["recover", second.id, previous]
    elif signum == signal.SIGKILL:
        assert upgrading.returncode == 1
        assert f"executor was ended by signal {signal.SIGKILL}" in err, err
        assert commands(log)[-1] == ["recover", second.id, previous]
    else:
        assert upgrading.returncode == 128 + signum, err
        stopped = "Interrupted" if signum == signal.SIGINT else "Stopped"
        assert f"WARN  {stopped}; AlphaAvatar {first.id} stays current" in err, err
    # A stays current; B's base and the record are gone; what a killed run left is a marked
    # stage at most, the recovery having removed the executor's.
    assert os.readlink(prefix / "current") == previous
    assert not (prefix / handover.TRANSACTIONS).exists()
    marks = {"versions": environment.INSTALL_MARK, "envs": environment.OWNER}
    for directory, mark in marks.items():
        for path in (prefix / directory).iterdir():
            if path.name.startswith("."):
                assert environment.marked(path, mark), path
    assert [name for name in os.listdir(prefix / "versions") if name[0] != "."] == [first.id]
    left = sorted(set(listing(prefix)) - set(before))
    assert all(path.split("/")[1].startswith(".") for path in left), left
    if whom in ("executor", "both") and signum == signal.SIGKILL:
        assert not [path for path in left if path.startswith("envs/")], left
    # Said for the Host to tell: by the executor itself, or by the recovery that finished it,
    # which cannot say its bundles were checked.
    ended = handover.read_outcome(prefix)
    assert (ended["state"], ended["target"], ended["current"]) == ("stopped", second.id, first.id)
    recovered = whom == "both" or signum == signal.SIGKILL
    assert ended["checked"] is not recovered and ended["failure"]


def _state(pid: int) -> str:
    try:
        return Path(f"/proc/{pid}/status").read_text().split("State:")[1].split("\n")[0]
    except (OSError, IndexError):
        return "zombie"


def _ended(pid: int) -> None:
    deadline = time.monotonic() + 60
    while _state(pid) != "zombie":
        assert time.monotonic() < deadline, f"{pid} runs on"
        time.sleep(0.02)


@pytest.mark.parametrize("whom", ["executor", "both"])
def test_what_the_executor_started_has_ended_before_its_transaction_is_recovered(
    builds, tmp_path: Path, whom: str
) -> None:
    """The transaction's environment is in place, and the process the executor started to
    create it has written nothing yet, when the executor is killed, alone or with its
    installer. The recovery, the installer's or the next to take the lock, ends that process
    before it removes anything: once it is done, nothing of the transaction runs on, nothing
    comes back where it removed, no record stays, the lock is free, and the same target
    upgrades again."""
    installation, first, second, run, log = builds
    prefix, pause = installation.prefix, tmp_path / "pause"
    previous, before = os.readlink(prefix / "current"), listing(prefix)
    environ = dict(
        os.environ,
        UPGRADE_LOG=str(log),
        UPGRADE_PREFIX=str(prefix),
        UPGRADE_PAUSE=str(pause),
        UPGRADE_PAUSE_AT="create",
    )
    command = [sys.executable, "-c", SOURCE, prefix, installation.base, second.package]
    upgrading = subprocess.Popen(
        command, env=environ, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    ready = Path(f"{pause}.ready")
    while not ready.is_file() or len(ready.read_text().split()) < 2:
        assert upgrading.poll() is None, upgrading.communicate()
        time.sleep(0.02)
    executing, creating = map(int, ready.read_text().split())
    made = [path for path in (prefix / "envs").iterdir() if path.name[0] != "."]
    assert len(made) == 2 and environment.marked(max(made, key=lambda path: path.stat().st_mtime))

    if whom == "both":
        os.kill(upgrading.pid, signal.SIGKILL)
    os.kill(executing, signal.SIGKILL)
    upgrading.wait(timeout=60)  # Its output, inherited, is held open by whatever runs on.
    if whom == "both":
        _ended(executing)
        assert (prefix / handover.TRANSACTIONS).is_dir()
        told = {"UPGRADE_LOG": str(log), "UPGRADE_PREFIX": str(prefix)}
        with mock.patch.dict(os.environ, told), environment.locked(prefix):
            pass  # The next to take the lock recovers it.
    try:
        assert _state(creating) == "zombie"  # Ended by the recovery, before it removed anything.
    finally:
        Path(f"{pause}.go").touch()  # Let go: what runs on writes now.
    _ended(creating)
    out, err = upgrading.communicate(timeout=60)
    if whom == "both":
        assert upgrading.returncode == -signal.SIGKILL
    else:
        assert upgrading.returncode == 1, err
        assert f"ended by signal {signal.SIGKILL}; what it left is recovered" in err, err
    assert commands(log)[-1] == ["recover", second.id, previous]
    assert os.readlink(prefix / "current") == previous
    assert not (prefix / handover.TRANSACTIONS).exists()
    left = sorted(set(listing(prefix)) - set(before))
    assert all(path.split("/")[1].startswith(".") for path in left), left
    with environment.locked(prefix):
        pass  # Free.

    upgraded = run(package_file(second.package))
    assert upgraded.current == second.id
    assert (prefix / os.readlink(prefix / "current") / "bin/alphaavatar").is_file()


@pytest.mark.parametrize("named", ["relative", "absolute", "url"])
def test_the_artifacts_named_are_the_executors_wherever_it_runs(
    builds, releases, tmp_path: Path, named: str
) -> None:
    """--artifacts as `upgrade` was given it: a directory named from where it runs, or a URL;
    the executor, which runs from /, gets the same wheels."""
    installation, first, second, run, log = builds
    publish, asked, url = releases
    wheels = tmp_path / "ci"
    shutil.copytree(second.directory, wheels)
    for path in second.directory.glob("*.whl"):
        path.unlink()  # Nowhere else: not beside the package.
    location = {
        "relative": os.path.relpath(wheels, tmp_path),
        "absolute": str(wheels),
        "url": f"{url}/ci",
    }[named]
    if named == "url":
        shutil.copytree(wheels, tmp_path / "github" / "ci")
    with contextlib.chdir(tmp_path):
        upgraded = run(package_file(second.package, artifacts=location))
    assert upgraded.current == second.id
    if named == "url":
        assert "/ci/host-1.0-py3-none-any.whl" in asked


def test_a_handover_naming_a_relative_directory_is_refused(tmp_path: Path) -> None:
    """The executor runs from /: a directory named from elsewhere is not the one meant."""
    given = Handover(
        revision=handover.HANDOVER,
        transaction="3" * 32,
        prefix=tmp_path,
        lock=9,
        source="a",
        target="b",
        unpacked=False,
        home=tmp_path,
        current=None,
        artifacts="ci",
        release=None,
        step=2,
        result=tmp_path / "result.json",
    ).document()
    with pytest.raises(SetupError, match="artifacts ci is not absolute"):
        Handover.read(given)
    for artifacts in (str(tmp_path / "ci"), "http://127.0.0.1/ci"):
        assert Handover.read(given | {"artifacts": artifacts}).artifacts == artifacts


@pytest.mark.parametrize(
    "ending",
    [
        "preparing",
        "starting",
        "killed before its record",
        "killed after its record",
        "killed after its record, its recovery failing",
    ],
)
def test_the_base_unpacked_for_the_target_is_the_installers_until_a_record_holds_it(
    builds, ending: str
) -> None:
    """The handover not made, the executor not started, or ended before it recorded the
    transaction: `upgrade` removes the base it unpacked. Recorded, the transaction's recovery
    removes it, and a recovery that fails leaves it to the record, for the next to recover.
    Either way the same target upgrades again, its base kept once current is over it."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    previous, before = os.readlink(prefix / "current"), listing(prefix)
    base = prefix / "versions" / second.id
    with contextlib.ExitStack() as patched:
        extra = {}
        if ending == "preparing":  # The pipe for the document.
            failing = OSError(errno.EMFILE, "Too many open files")
            patched.enter_context(mock.patch.object(handover, "_document", side_effect=failing))
        elif ending == "starting":
            again = BlockingIOError(errno.EAGAIN, "Resource temporarily unavailable")
            started = mock.Mock(Popen=mock.Mock(side_effect=again))
            patched.enter_context(mock.patch.object(handover, "subprocess", started))
        else:
            extra = {"UPGRADE_FAULT": ending}
        with pytest.raises((OSError, SetupError)) as failed:
            run(package_file(second.package), **extra)
    said = str(failed.value)
    expected = {
        "preparing": "does not start: Too many open files",
        "starting": "does not start: Resource temporarily unavailable",
        "killed before its record": f"signal {signal.SIGKILL}; it had taken nothing over",
        "killed after its record": f"signal {signal.SIGKILL}; what it left is recovered",
        "killed after its record, its recovery failing": "was left unfinished and its recovery",
    }[ending]
    assert expected in said, said
    assert os.readlink(prefix / "current") == previous
    if ending.endswith("failing"):
        # Held by the record: the next to take the lock recovers it.
        assert base.is_dir() and list((prefix / handover.TRANSACTIONS).glob("*.json"))
        with environment.locked(prefix):
            pass
    assert listing(prefix) == before

    assert run(package_file(second.package)).current == second.id
    assert base.is_dir() and not (prefix / handover.TRANSACTIONS).exists()


@pytest.mark.parametrize("started", [True, False], ids=["started", "never-started"])
def test_a_signal_as_the_executor_starts_goes_on_to_it_and_nothing_goes_before_it_ends(
    builds, started: bool
) -> None:
    """A Ctrl-C comes as the executor is being started. Started, it goes on to the executor,
    which ends as it does, and only then does `upgrade` decide what of the base it unpacked
    goes; never started, it acts on `upgrade` itself. Either way the installation is as it was
    and nothing of the upgrade runs on."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    before, made = listing(prefix), []

    def interrupted(*args, **kwargs) -> subprocess.Popen:
        if not started:
            signal.raise_signal(signal.SIGINT)
            raise BlockingIOError(errno.EAGAIN, "Resource temporarily unavailable")
        made.append(subprocess.Popen(*args, **kwargs))
        signal.raise_signal(signal.SIGINT)
        return made[-1]

    popen = mock.Mock(Popen=interrupted)
    with mock.patch.object(handover, "subprocess", popen):
        with pytest.raises((ExecutorEnded, SetupError, KeyboardInterrupt)) as stopped:
            run(package_file(second.package))
    if started:
        assert made and made[0].poll() is not None  # It ended before `upgrade` did.
        assert not isinstance(stopped.value, KeyboardInterrupt)
    else:
        assert isinstance(stopped.value, KeyboardInterrupt)
    assert listing(prefix) == before


def test_a_process_of_the_transaction_that_does_not_end_leaves_it_to_the_record(builds) -> None:
    """The recovery waits for the transaction's processes, killed, to be gone; one that is not
    stops it before anything is removed: the record and what it holds stay."""
    installation, first, second, run, log = builds
    prefix = installation.prefix
    base = unpacked(installation, second)
    previous = os.readlink(prefix / "current")
    record = Transaction(
        handover.HANDOVER, "4" * 32, first.id, second.id, previous, [f"versions/{second.id}"]
    )
    handover.write_transaction(prefix, record)
    before = listing(prefix)
    target = environment.Installation(prefix, base)
    with (prefix / ".install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        recovery = Recovery(handover.HANDOVER, record.id, prefix, lock.fileno())
        with (
            mock.patch.object(handover, "_killed", return_value=True),
            mock.patch.object(handover, "_ENDING", 0.1),
            pytest.raises(SetupError, match="Processes of the upgrade do not end"),
        ):
            executor.recover(target, recovery, os.environ)
    assert listing(prefix) == before
