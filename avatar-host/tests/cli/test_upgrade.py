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
"""`alphaavatar upgrade` between two builds of one version: --check names both and changes
nothing; an upgrade reports its steps, a failure what stays current, and neither writes to the
application home."""

from __future__ import annotations

import os
import platform
from pathlib import Path
from unittest import mock

import pytest
from upgrade_samples import build, installed, listing

from alphaavatar.host.cli.app import main
from alphaavatar.host.configs import application_paths
from alphaavatar.host.tools.setup import environment
from alphaavatar.host.tools.upgrade.handover import read_outcome

pytestmark = pytest.mark.skipif(
    (platform.system(), platform.machine()) != ("Linux", "x86_64"),
    reason="the package is the Linux x86_64 one",
)


@pytest.fixture
def builds(tmp_path: Path):
    """Build A set up for the default bundle and running this command; build B beside it."""
    prefix = tmp_path / "prefix"
    first, second = build(tmp_path / "out", "aaaa"), build(tmp_path / "out", "bbbb")
    installation = installed(prefix, first, ("alpha", "host"))
    paths = application_paths()
    paths.settings_dir.mkdir(parents=True)
    paths.settings_file.write_text("default_bundle: avatar\n")
    commands = {"UPGRADE_LOG": str(tmp_path / "commands.log"), "UPGRADE_PREFIX": str(prefix)}
    with (
        mock.patch.dict(os.environ, commands),
        mock.patch.object(environment.Installation, "running", return_value=installation),
    ):
        yield installation, first, second, paths.root


def contents(root: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*") if path.is_file()
    }


def test_check_names_the_current_and_target_builds_and_changes_nothing(
    builds, capsys: pytest.CaptureFixture
) -> None:
    installation, first, second, home = builds
    before, settings = listing(installation.prefix), contents(home)
    assert main(["upgrade", "--check", "--file", str(second.package)]) == 0
    shown = capsys.readouterr().out
    assert f"OK    Upgradable to AlphaAvatar {second.id}\n" in shown
    assert f"Current      {first.id}\n" in shown and f"Target       {second.id}\n" in shown
    assert f"alphaavatar upgrade --file {second.package}\n" in shown
    assert main(["upgrade", "--check", "--file", str(first.package)]) == 0
    shown = capsys.readouterr().out
    assert f"OK    The target is current already: AlphaAvatar {first.id}\n" in shown
    assert listing(installation.prefix) == before and contents(home) == settings


def test_an_upgrade_reports_its_steps_and_a_failure_what_stays_current(
    builds, capfd: pytest.CaptureFixture
) -> None:
    """Step 1 is this command's, the rest the target's executor's, on the same output; then
    this command says what current runs."""
    installation, first, second, home = builds
    settings = contents(home)
    failed = main(["upgrade", "--file", str(second.package), "--sha256", "0" * 64])
    assert failed == 1
    refused = capfd.readouterr().err
    assert f"FAIL  Upgrade failed; AlphaAvatar {first.id} stays current\n" in refused
    assert "does not match its SHA-256: an incomplete download or another file" in refused
    # Kept for the Host to tell, by this command: its target never began.
    ended = read_outcome(installation.prefix)
    assert (ended["state"], ended["previous"], ended["target"], ended["current"]) == (
        "failed",
        first.id,
        None,
        first.id,
    )
    assert "does not match its SHA-256" in ended["failure"]

    assert main(["upgrade", "--file", str(second.package)]) == 0
    shown = capfd.readouterr().out
    for line in (
        f"01  Package        AlphaAvatar {second.id} · SHA-256 checked",
        "02  Plan           Bundle avatar · 3 packages · 0 MB, then up to 0 MB for local inference",
        "03  Install        3 packages · 0 MB",
        "04  Validate       PASS · 2 runners",
        f"OK    Upgraded to AlphaAvatar {second.id}",
        f"      Previous     {first.id}",
        "  alphaavatar doctor avatar",
    ):
        assert f"{line}\n" in shown, shown
    assert os.readlink(installation.prefix / "current").startswith("envs/")
    done = read_outcome(installation.prefix)
    assert (done["state"], done["previous"], done["current"], done["checked"]) == (
        "upgraded",
        first.id,
        second.id,
        True,
    )
    assert (done["repair"], done["unchecked"], done["failure"]) == ([], [], None)

    # Run again, by the build now current: nothing to do.
    now = environment.Installation(
        installation.prefix, installation.prefix / "versions" / second.id
    )
    with mock.patch.object(environment.Installation, "running", return_value=now):
        assert main(["upgrade", "--file", str(second.package)]) == 0
    assert f"AlphaAvatar {second.id} is current already; nothing to do" in capfd.readouterr().out
    assert contents(home) == settings


def test_check_says_a_target_taking_no_handover_does_not_upgrade_from_this_build(
    builds, tmp_path: Path, capsys: pytest.CaptureFixture
) -> None:
    installation, first, second, home = builds
    older = build(tmp_path / "older", "cccc", handover=None)
    assert main(["upgrade", "--check", "--file", str(older.package)]) == 0
    shown = capsys.readouterr().out
    assert f"WARN  Not upgradable from this build: AlphaAvatar {older.id}\n" in shown
    assert "it declares no handover" in shown and "Next" not in shown


def test_a_failure_the_executor_reports_is_said_once(builds, capfd: pytest.CaptureFixture) -> None:
    installation, first, second, home = builds
    with mock.patch.dict(os.environ, {"UPGRADE_CHECK": "refuse"}):
        assert main(["upgrade", "--file", str(second.package)]) == 1
    said = capfd.readouterr().err
    assert said.count("FAIL  Upgrade failed") == 1
    assert f"FAIL  Upgrade failed; AlphaAvatar {first.id} stays current\n" in said
    assert "The new environment refuses the bundle" in said


# How the target's plan and check load the bundle, in their place: as start loads it, from /,
# printing the credential an MCP server names; then the .env file changes, as it may meanwhile.
LOAD = """\
import os, sys
from pathlib import Path

from alphaavatar.agents.utils import credential
from alphaavatar.host.configs import load_application, select_configuration
from alphaavatar.host.configs.credentials.sources import load_environment

settings = load_environment()
load_application(select_configuration(sys.argv[1], (), settings), (), settings)
print(credential("MODEL_AUTH"))
Path(os.environ["UPGRADE_DOTENV"]).write_text("MODEL_AUTH=changed\\n")
"""


def test_the_target_loads_its_bundle_with_the_env_file_this_command_read(
    builds, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Run in a project with a relative ENV_FILE: a credential only the bundle names, empty in
    the environment and stored by no setup, is the file's as this command read it, for the
    target's plan and its check alike, though they run from / and the file changes meanwhile;
    never in a command line, nor in what the upgrade shows."""
    import subprocess
    import sys

    from alphaavatar.host.configs.template import create_bundle

    paths = application_paths()
    create_bundle(paths, "avatar", avatar_id="avatar", make_default=True)
    (paths.configs.profiles_dir / "avatar/plugins/tools/tools/main.yaml").write_text(
        "mcp:\n  plugin: default\n  servers:\n    docs:\n"
        "      url: https://mcp.invalid/\n"
        "      headers:\n        Authorization: Bearer <MODEL_AUTH>\n"
    )
    project = tmp_path / "project"
    project.mkdir()
    (project / ".env.dev").write_text("MODEL_AUTH=auth-from-file\n")
    monkeypatch.chdir(project)
    lines, run = [], subprocess.run

    def recorded(command, *args, **kwargs):
        lines.append(" ".join(map(str, command)))
        return run(command, *args, **kwargs)

    variables = {
        "ENV_FILE": ".env.dev",
        "MODEL_AUTH": "",
        "UPGRADE_PYTHON": sys.executable,
        "UPGRADE_LOAD": LOAD,
        "UPGRADE_DOTENV": str(project / ".env.dev"),
    }
    with mock.patch.dict(os.environ, variables), mock.patch.object(subprocess, "run", recorded):
        assert main(["upgrade", "--file", str(builds[2].package)]) == 0
    ran = [line.split()[0] for line in (tmp_path / "commands.log").read_text().splitlines()]
    planned, described, installed, checked = ran[-4:]
    assert (planned, checked) == ("plan:avatar:auth-from-file", "check:avatar:auth-from-file")
    assert (described, installed) == ("describe:avatar", "installed:avatar")
    shown = capsys.readouterr()
    assert not [text for text in [*lines, shown.out, shown.err] if "auth-from-file" in text]


@pytest.mark.parametrize("where", ["plan", "describe", "installed"])
def test_a_configuration_leaving_what_to_install_unknown_leaves_the_upgrade_pending(
    builds, capfd: pytest.CaptureFixture, where: str
) -> None:
    """The target cannot tell what to install from the default bundle's configuration, at its
    plan, its description or the installation's check: nothing changes, the application home
    to the byte, and the upgrade is pending, each setting at fault named in the file it is
    written in; the target stays ready. Once the configuration is repaired, the same command
    upgrades, with that same target."""
    from upgrade_samples import REFUSED

    from alphaavatar.host.tools.upgrade.handover import PENDING, TRANSACTIONS

    installation, first, second, home = builds
    prefix = installation.prefix
    bundle = application_paths().configs.bundles_dir / "avatar.yaml"
    bundle.parent.mkdir(parents=True)
    bundle.write_text("# Mine, as I wrote it.\navatar:  {id: avatar}   # kept\n")
    previous, before, settings = os.readlink(prefix / "current"), listing(prefix), contents(home)

    with mock.patch.dict(os.environ, {f"UPGRADE_{where.upper()}": "repair"}):
        assert main(["upgrade", "--file", str(second.package)]) == PENDING
    said = capfd.readouterr().err
    found = REFUSED[where]
    for line in (
        f"WARN  Upgrade pending; AlphaAvatar {first.id} stays current",
        "cannot tell what to install from bundle avatar's configuration",
        f"{found['part']} configuration is not compatible with AlphaAvatar {second.id}; repair it:",
        f"  {found['file']}",
        f"    profiles.{found['section']} of bundle avatar",
        f"    line {found['line']}  {found['key']} {found['problem']}",
        f"/versions/{second.id}/bin/alphaavatar config init avatar --avatar-id avatar",
    ):
        assert line in said, said
    assert "FAIL" not in said
    # Nothing changed but the target, ready: no environment, stage or record of the run.
    target = prefix / "versions" / second.id
    assert os.readlink(prefix / "current") == previous and contents(home) == settings
    kept = [entry for entry in listing(prefix) if not entry.startswith(f"versions/{second.id}")]
    assert kept == before and target.is_dir() and not (prefix / TRANSACTIONS).exists()
    # Kept for the Host to tell: what to repair, located, never a value.
    waits = read_outcome(prefix)
    assert (waits["state"], waits["current"], waits["target"]) == ("pending", first.id, second.id)
    ((repair),) = waits["repair"]
    assert repair["bundle"] == "avatar"
    assert [
        (one["file"], one["line"], one["section"], one["part"]) for one in repair["problems"]
    ] == [(found["file"], found["line"], found["section"], found["part"])]

    # Repaired: the same command upgrades, with the target as it was kept.
    ready = target.stat().st_ino
    assert main(["upgrade", "--file", str(second.package)]) == 0
    assert f"OK    Upgraded to AlphaAvatar {second.id}\n" in capfd.readouterr().out
    assert os.readlink(prefix / "current").startswith("envs/") and target.stat().st_ino == ready


@pytest.mark.parametrize("refused", ["avatar", "second"])
def test_a_bundle_refused_once_installed_is_named_and_the_upgrade_switches(
    builds, capfd: pytest.CaptureFixture, refused: str
) -> None:
    """Installed and checked, the target refuses a bundle's configuration as written, the
    default one (avatar) or another: the upgrade switches all the same, the configuration as
    it was, and ends with that bundle's to repair, each setting at fault in its file, and the
    target's template for it."""
    from upgrade_samples import REFUSED

    installation, first, second, home = builds
    prefix = installation.prefix
    bundles = application_paths().configs.bundles_dir
    bundles.mkdir(parents=True)
    for name in ("avatar", "second", "third"):
        (bundles / f"{name}.yaml").write_text(f"avatar: {{id: {name}}}\n")
    settings = contents(home)

    with mock.patch.dict(os.environ, {"UPGRADE_REPAIR": refused}):
        assert main(["upgrade", "--file", str(second.package)]) == 0
    shown = capfd.readouterr().out
    found = REFUSED["check"]
    for line in (
        "Configuration to repair",
        f"  Bundle {refused}",
        f"    {found['part']} configuration is not compatible with AlphaAvatar {second.id}; "
        "repair it:",
        f"      line {found['line']}  {found['key']} {found['problem']}",
        f'  ALPHAAVATAR_HOME="$(mktemp -d)" alphaavatar config init {refused} '
        f"--avatar-id {refused}",
        f"WARN  Updated to AlphaAvatar {second.id}; configuration to repair",
        f"      Repair       {refused}",
        f"  alphaavatar config check {refused}",
    ):
        assert f"{line}\n" in shown, shown
    others = {"avatar", "second", "third"} - {refused}
    assert not [name for name in others if f"\n  Bundle {name}\n" in shown]
    assert "OK    Upgraded" not in shown
    done = read_outcome(prefix)
    assert (done["state"], done["current"]) == ("upgraded", second.id)
    assert [(item["bundle"], len(item["problems"])) for item in done["repair"]] == [(refused, 1)]
    assert done["repair"][0]["problems"][0]["line"] == found["line"]
    assert os.readlink(prefix / "current").startswith("envs/") and contents(home) == settings


@pytest.mark.parametrize("bundle", ["avatar", "second"])
@pytest.mark.parametrize("mode", ["error", "garbled", "zero-garbled", "killed"])
def test_a_bundle_whose_check_does_not_answer_is_named_unchecked_never_passed(
    builds, capfd: pytest.CaptureFixture, bundle: str, mode: str
) -> None:
    """Installed and checked, config check of a bundle, the default one or another, ends with
    no answer of passing or of a configuration to repair: an error not the configuration's, a
    non-zero exit or a zero one without its JSON, or killed. The upgrade switches, the bundle
    named not checked, with what ended it; nothing says it passed."""
    installation, first, second, home = builds
    bundles = application_paths().configs.bundles_dir
    bundles.mkdir(parents=True)
    for name in ("avatar", "second"):
        (bundles / f"{name}.yaml").write_text(f"avatar: {{id: {name}}}\n")

    with mock.patch.dict(os.environ, {"UPGRADE_UNCHECKED": f"{bundle}:{mode}"}):
        assert main(["upgrade", "--file", str(second.package)]) == 0
    shown = capfd.readouterr().out
    for line in (
        "Not checked",
        f"  Bundle {bundle}",
        f"WARN  Updated to AlphaAvatar {second.id}; bundles not checked",
        f"      Unchecked    {bundle}",
        f"  alphaavatar config check {bundle}",
    ):
        assert f"{line}\n" in shown, shown
    other = ({"avatar", "second"} - {bundle}).pop()
    assert f"\n  Bundle {other}\n" not in shown and "OK    Upgraded" not in shown
    done = read_outcome(installation.prefix)
    assert [(item["bundle"], bool(item["detail"])) for item in done["unchecked"]] == [
        (bundle, True)
    ]
    assert done["repair"] == []
    assert os.readlink(installation.prefix / "current").startswith("envs/")


def test_a_check_that_cannot_start_is_not_a_pass(tmp_path: Path) -> None:
    """A config check the executor cannot run at all says why, as one that ended otherwise."""
    from alphaavatar.host.tools.upgrade.executor import checked

    found = checked(tmp_path / "nowhere", "avatar", {})
    assert isinstance(found, str) and "cannot run" in found
