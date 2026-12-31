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
"""doctor: config check's selection rules, exit codes, one report, the session's gate.

How complete this machine's installation is belongs to the machine: package checks are only
asserted where a test removes a package itself. None of these configurations allows external
services, so no diagnostic session runs; ``tests/doctor`` covers the session.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
from importlib import metadata
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import doctor_doubles as doubles
import pytest
from config_samples import CONFIG, LOOP, SECRETS, files, write

import alphaavatar.host.tools.doctor as host_doctor

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.agents.runtime.plugin import AvatarModule
from alphaavatar.core.log.records import clean
from alphaavatar.host.cli import render
from alphaavatar.host.cli.app import main
from alphaavatar.host.cli.commands.doctor import GROUPS
from alphaavatar.host.tools.doctor import CHECKS
from alphaavatar.host.tools.doctor.enums import CheckStatus
from alphaavatar.host.tools.doctor.schemas import Check, Report
from alphaavatar.host.tools.setup.environment import Installation

IDS = [spec.id for spec in CHECKS]
SESSION = ("session.start", "models.runners", "session.scenarios", "session.cleanup")
UNVERIFIED = ("models.runners", "services.external", "devices.media")
PATHS = ("paths.home", "paths.cache", "paths.workspace")


@pytest.fixture
def disk() -> SimpleNamespace:
    """Free space is an input of the machine; tests choose it."""
    space = SimpleNamespace(free=64 << 30)
    with mock.patch.object(shutil, "disk_usage", lambda path: space):
        yield space


def doctor(capsys: pytest.CaptureFixture, *argv: str) -> tuple[int, dict[str, dict], str]:
    """One run's text, checked against the very report it shows; --json prints the same."""
    reports: list[Report] = []
    real = host_doctor.Diagnosis.report

    def shown(diagnosis: host_doctor.Diagnosis, skipped: str | None = None) -> Report:
        reports.append(real(diagnosis, skipped))
        return reports[-1]

    # Nothing starts here, so the report comes without an event loop or a local socket; no
    # terminal to ask in, as in CI. Wide enough that nothing wraps: where a narrow terminal
    # wraps is the renderer's own test.
    with (
        mock.patch.object(host_doctor.Diagnosis, "report", shown),
        mock.patch.dict(os.environ, {"COLUMNS": "1000"}),
        mock.patch("sys.stdin.isatty", return_value=False),
    ):
        code = main(["doctor", *argv])
        text = capsys.readouterr().out
        raw = json.dumps(reports[0].to_dict())
        report = json.loads(raw)
        assert main(["doctor", *argv, "--json"]) == code
    assert json.loads(capsys.readouterr().out) == report
    assert [check["id"] for check in report["checks"]] == IDS
    assert code == (1 if report["status"] == "FAIL" else 0)
    lines = text.splitlines()
    status = "OK" if report["status"] == "PASS" else report["status"]
    assert lines[1:3] == ["AlphaAvatar / Doctor", lines[2]]
    assert lines[2].startswith(status.ljust(6)) and f"{report['counts']['PASS']} passed" in lines[2]
    # The checks by group: a group with nothing but passes is its row; any other check is a
    # row under its group, with its details and next step; a group that ran nothing is under
    # Not verified, with the reason of its first check.
    checks = {check["id"]: check for check in report["checks"]}
    scenarios = checks["session.scenarios"]["scenarios"]
    column = render.Report.column([*GROUPS, *(result["name"] for result in scenarios)])
    for title, ids in GROUPS.items():
        group = [checks[check] for check in ids]
        if all(check["status"] == "SKIP" for check in group):
            assert lines.index(f"  SKIP  {title}") > lines.index("Not verified")
            cause = group[0]
            assert f"        {cause['summary']}" in lines
            assert all(f"        {detail}" in lines for detail in cause["details"])
            continue

        statuses = {check["status"] for check in group}
        worst = next(s for s in ("FAIL", "WARN", "PASS") if s in statuses)
        assert any(line.startswith(f"  {worst.ljust(6)}{title.ljust(column)}") for line in lines)
        width = render.Report.column(ids)
        for check in group:
            row = f"        {check['status'].ljust(6)}{check['id'].ljust(width)}{check['summary']}"
            assert (row in lines) == (check["status"] != "PASS")
            if check["status"] != "PASS":
                assert all(f"              {detail}" in lines for detail in check["details"])
    # Scenarios once the session ran; what did not run says why under Not verified.
    if checks["session.scenarios"]["status"] != "SKIP":
        for result in scenarios:
            assert any(line.startswith(f"  {result['name'].ljust(column)}") for line in lines)
    # The same diagnosis in full, as a command to copy: through the same boundary.
    # The diagnosis run again as JSON: the target only, never the overrides' values.
    target = [arg for arg in argv if "=" not in arg][:1]
    command = clean(shlex.join(["alphaavatar", "doctor", *target, "--rounds", "5", "--json"]))
    overridden = any("=" in arg for arg in argv)
    end = lines.index("Run again as JSON")
    assert lines[end + 1 : end + 2] == [f"  {command}"] and lines[-1] == ""
    assert (
        "  With the same KEY=VALUE overrides, which are not repeated here." in lines
    ) == overridden
    return code, {check["id"]: check for check in report["checks"]}, text + raw


def test_without_a_configuration_doctor_says_how_to_create_one_and_checks_the_rest(
    tmp_path: Path, home: Path, sandbox: list[str], disk: object, capsys: pytest.CaptureFixture
) -> None:
    before = files(tmp_path)
    _, checks, _ = doctor(capsys)
    # A missing configuration warns; everything that needs none is still checked.
    statuses = {check: report["status"] for check, report in checks.items()}
    assert statuses.pop("packages.alphaavatar") != "SKIP"
    assert statuses == {
        "system.platform": "PASS",
        "python.version": "PASS",
        "config.load": "WARN",
        "config.runners": "SKIP",
        "packages.capabilities": "SKIP",
        "paths.home": "PASS",
        "paths.cache": "PASS",
        "paths.workspace": "SKIP",
        "session.start": "SKIP",
        "models.runners": "SKIP",
        "services.external": "SKIP",
        "session.scenarios": "SKIP",
        "session.cleanup": "SKIP",
        "devices.media": "SKIP",
    }
    # What the samples cannot reach, named: a shared screen is no camera.
    assert any(
        line.startswith("camera input: not sent;") and "face recognition" in line
        for line in checks["devices.media"]["details"]
    )
    assert "`alphaavatar config init <name> --avatar-id <id>`" in checks["config.load"]["action"]
    assert (
        checks["paths.home"]["summary"] == f"{home}  (not created yet; created when first needed)"
    )
    # Read-only and offline: no file or directory, no client, no local socket.
    assert (files(tmp_path), sandbox) == (before, [])
    # Warnings and unverified checks never fail a report; one failed check does.
    warned = (Check("a", CheckStatus.WARN, "a"), Check("b", CheckStatus.SKIP, "b"))
    failed = (Check("a", CheckStatus.PASS, "a"), Check("b", CheckStatus.FAIL, "b"))
    assert (Report(warned).exit_code, Report(failed).exit_code) == (0, 1)

    # Listing runs nothing, so even unreadable settings cannot stop it.
    (home / "settings").mkdir(parents=True)
    (home / "settings" / "settings.yaml").write_text("default_bundle: [\n")
    assert main(["doctor", "--list", "--json"]) == 0
    specs = json.loads(capsys.readouterr().out)["checks"]
    assert [spec["id"] for spec in specs] == IDS
    assert tuple(spec["id"] for spec in specs if spec["in_session"]) == SESSION
    with mock.patch.dict(os.environ, {"COLUMNS": "1000"}):
        assert main(["doctor", "--list"]) == 0
    listed = capsys.readouterr().out.splitlines()
    assert [line for line in listed if line in GROUPS] == list(GROUPS)
    column = render.Report.column(IDS)
    for spec in specs:
        needs = "the session" if spec["in_session"] else "a configuration"
        needs = f" · needs {needs}" if spec["needs_configuration"] else ""
        reaches = f" · may reach {' and '.join(spec['reaches'])}" if spec["reaches"] else ""
        assert f"  {spec['id'].ljust(column)}{spec['title']}{needs}{reaches}" in listed
    # What may download model files or call services: the runtime diagnosis alone, which a
    # person or the configuration authorizes; no static check reaches anything.
    reach = {spec["id"]: tuple(spec["reaches"]) for spec in specs if spec["reaches"]}
    assert reach == {
        "session.start": ("external services",),
        "models.runners": ("model downloads", "external services"),
        "services.external": ("external services",),
        "session.scenarios": ("external services",),
    }
    # One entry point: the session is chosen by the configuration, never by a flag.
    for argv in (["alpha"], ["--runtime"], ["--live"]):
        with pytest.raises(SystemExit) as invalid:
            main(["doctor", "--list", *argv])
        assert invalid.value.code == 2


def test_doctor_selects_and_loads_configurations_as_config_check_does(
    tmp_path: Path,
    home: Path,
    sandbox: list[str],
    credentials: object,
    disk: object,
    capsys: pytest.CaptureFixture,
) -> None:
    assert main(["config", "init", "alpha", "--avatar-id", "alpha"]) == 0
    # With voice, as Doctor's spoken scenario needs: what blocks it is authorization.
    voice = {
        "vad": {"plugin": "silero"},
        "stt": {"plugin": "openai_segment", "init_config": {"model": "m"}},
        "tts": {"plugin": "openai", "init_config": {"model": "m", "speaker": "ash"}},
    }
    single = write(tmp_path / "single.json", CONFIG | {"avatar": {"id": "single"}, "voice": voice})
    capsys.readouterr()
    before = files(tmp_path)
    # The default bundle, a named one, an override alone (default bundle) and a file.
    for argv in (
        [],
        ["alpha"],
        ["avatar.id=renamed"],
        [str(single), "voice.tts.init_config.speed=1.3"],
    ):
        assert main(["config", "check", *argv, "--json"]) == 0
        summary = json.loads(capsys.readouterr().out)
        _, checks, _ = doctor(capsys, *argv)
        source = summary["config"]
        origin = f"bundle {source['bundle']}" if source["bundle"] else f"file {source['file']}"
        origin += " (default)" if source["default"] else ""
        assert checks["config.load"]["summary"] == f"{origin} loaded and validated"
        assert checks["config.load"]["details"] == [f"avatar {summary['avatar_id']}"]
        assert checks["paths.workspace"]["summary"].startswith(f"{summary['workspace']}  (")
        # Without authorization nothing external is reached, and nothing is shown as passing.
        assert [checks[check]["status"] for check in (*UNVERIFIED, *SESSION)] == ["SKIP"] * 7
        assert "host.doctor.external_services=true`" in checks["session.start"]["action"]
        # Not authorized: nothing started, not even a runner.
        assert checks["models.runners"]["summary"] == (
            "Not started: the diagnosis did not start; see session.start"
        )
    # The file's remote vector store and MCP are named by their parts, though not contacted;
    # the store also holds real Avatar data, which Doctor never writes, authorized or not.
    services = {s["name"]: s for s in checks["services.external"]["services"]}
    # Named in running text: a title's first letter lowered, unless it capitalizes more.
    named = {"vector store server (memory)", "speech recognition (openai_segment)"}
    assert named | {"MCP (default)", "DeepResearch (default)"} <= set(services)
    assert {(s["authorized"], s["reached"], s["passed"]) for s in services.values()} == {
        (False, False, None)
    }
    assert "not isolable: memory's store on a server" in checks["session.start"]["details"]

    # Refusals match config check's, including a built-in plugin's own schema, with exit 1.
    no_model = {"plugin": "realtime", "init_config": {"model": None}}  # Left out: the default.
    no_model = write(tmp_path / "no-model.json", CONFIG | {"loop": no_model})
    before = files(tmp_path)
    for argv in (["nope"], ["alpha", "persona.init_config.unknown=1"], [str(no_model)]):
        assert main(["config", "check", *argv]) == 2
        refused = capsys.readouterr().err
        code, checks, _ = doctor(capsys, *argv)
        assert code == 1 and checks["config.load"]["status"] == "FAIL"
        assert all(line in refused for line in checks["config.load"]["details"])
        assert checks["config.load"]["action"]
        assert checks["packages.capabilities"]["status"] == "SKIP"
    assert "fields: loop.init_config.model" in checks["config.load"]["details"]
    assert (files(tmp_path), sandbox) == (before, [])

    # Unreadable settings do not stop a named bundle; the home check says what to fix.
    settings = home / "settings" / "settings.yaml"
    settings.write_text("default_bundle: [\n")
    _, checks, _ = doctor(capsys, "alpha")
    assert checks["config.load"]["status"] == "PASS"
    assert checks["paths.home"]["status"] == "WARN"
    assert checks["paths.home"]["action"].startswith(f"Fix or remove {settings};")


def test_provider_backends_follow_defaults_and_skip_what_start_does_not_create(
    tmp_path: Path,
    credentials: object,
    disk: object,
    capsys: pytest.CaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    doubles.resolvable(
        monkeypatch, (AvatarModule.MEMORY, "custom"), (AvatarModule.PERSONA, "custom")
    )
    without_mcp = CONFIG["tools"] | {"mcp": {"plugin": None}}

    def providers(model: dict, **sections: object) -> tuple[list[str], dict[str, dict]]:
        loop = {"plugin": "realtime", "init_config": {"model": model}}
        # No runner either, so nothing starts: this is about what the static check derives.
        router = {"init_config": {"turn_taking": {"enabled": False}}}
        value = CONFIG | {"loop": loop, "tools": without_mcp, "router": router} | sections
        _, checks, _ = doctor(capsys, str(write(tmp_path / "avatar.json", value)))
        found = [service["name"] for service in checks["services.external"]["services"]]
        return [name for name in found if name.startswith("model providers")], checks

    # Memory and persona from another plugin: their settings name no task; their stores embed
    # with the default backend, as every vector store does.
    others = {"memory": {"plugin": "custom"}, "persona": {"plugin": "custom"}}
    # A task naming only its model takes the schema's defaults, as if they were written out.
    implicit, _ = providers({"model": "m"}, **others)
    explicit, _ = providers({"model": "m", "backend": "langchain", "provider": "openai"}, **others)
    assert implicit == explicit == ["model providers (langchain)"]
    # The store embeddings alone: the loop names another backend; they use the default.
    assert providers({"model": "m", "backend": "openai"})[0] == [
        "model providers (langchain, openai)"
    ]
    # Switched-off processors and disabled tools are not created: their leftovers need nothing.
    leftover = {"tasks": {"leftover": {"model": "m", "backend": "nowhere"}}}
    off = {"enabled": False, "provider": {"gateway": leftover}}
    memory = CONFIG["memory"] | {"init_config": {"tool": off}}
    persona = {"init_config": {"profiler": off}}
    rag = {"plugin": None, "init_config": {"summary": {"model": "m", "backend": "nowhere"}}}
    found, checks = providers(
        LOOP["init_config"]["model"],
        memory=memory,
        persona=persona,
        tools=without_mcp | {"rag": rag},
    )
    assert found == ["model providers (langchain)"]
    assert not any("nowhere" in line for line in checks["packages.capabilities"]["details"])


def test_missing_packages_unusable_paths_and_env_files_fail_with_a_next_step(
    tmp_path: Path,
    home: Path,
    credentials: object,
    disk: SimpleNamespace,
    capsys: pytest.CaptureFixture,
) -> None:
    assert main(["config", "init", "alpha", "--avatar-id", "alpha"]) == 0
    capsys.readouterr()
    real = metadata.distribution

    def uninstalled(name: str) -> metadata.Distribution:
        # The RTC extra, and the default provider backend the template's tasks rely on.
        if name.lower() in ("livekit", "langchain-openai"):
            raise metadata.PackageNotFoundError(name)
        return real(name)

    with mock.patch.object(metadata, "distribution", uninstalled):
        code, checks, _ = doctor(capsys)
    capabilities = checks["packages.capabilities"]
    assert code == 1 and capabilities["status"] == "FAIL"
    # Each problem is named with the setting that selects it.
    provider = "memory.init_config.conversation.provider.gateway.tasks.memory.conversation_delta"
    assert {
        "host.rtc.backend: livekit is not installed",
        f"{provider}.backend: langchain-openai is not installed",
    } <= set(capabilities["details"])
    # Other packages missing on this machine may be named too.
    assert "'alpha-avatar-host[livekit]'" in capabilities["action"]
    assert "'alpha-avatar-plugins-provider[langchain]'" in capabilities["action"]
    assert capabilities["action"].startswith("Install into this Python environment: ")
    # An installed package gets them from setup for the bundle checked, which installs what
    # it chose.
    with (
        mock.patch.object(metadata, "distribution", uninstalled),
        mock.patch.object(Installation, "running", return_value=object()),
    ):
        _, checks, _ = doctor(capsys)
        filed = write(tmp_path / "avatar.json", {"avatar": {"id": "filed"}, "loop": LOOP})
        _, from_file, _ = doctor(capsys, str(filed))
    action = checks["packages.capabilities"]["action"]
    assert action.startswith("Run `alphaavatar setup alpha`; it installs ")
    assert "'alpha-avatar-host[livekit]'" in action
    # A file is no bundle setup takes: no command it cannot run.
    action = from_file["packages.capabilities"]["action"]
    assert action.startswith("Setup installs ") and action.endswith(
        " for a bundle, not a file: use a bundle"
    )
    assert "`alphaavatar setup" not in action

    # Low free space warns.
    disk.free = 1 << 20
    _, checks, _ = doctor(capsys)
    assert [checks[check]["status"] for check in PATHS] == ["WARN"] * 3
    assert all(checks[check]["action"] for check in PATHS)

    # A home behind a link without a target cannot be created: it fails, not passes.
    disk.free = 64 << 30
    shutil.move(home, tmp_path / "moved")
    home.symlink_to(tmp_path / "missing")
    code, checks, _ = doctor(capsys)
    assert code == 1
    assert [checks[check]["status"] for check in ("paths.home", "paths.cache")] == ["FAIL"] * 2
    assert checks["paths.home"]["summary"] == f"{home} is a symbolic link that does not resolve"
    assert checks["paths.cache"]["action"]

    # An unreadable .env is reported in the same machine-readable report.
    env_file = tmp_path / "broken.env"
    env_file.write_bytes(b"OPENAI_API_KEY=\xff\xfe\n")
    with mock.patch.dict(os.environ, {"ENV_FILE": str(env_file)}):
        code, checks, output = doctor(capsys)
    assert code == 1
    load = checks["config.load"]
    assert (load["status"], load["summary"]) == ("FAIL", "The environment file could not be read")
    assert load["details"][0] == "error: UnicodeDecodeError"
    assert load["action"].startswith("Fix the file ENV_FILE names")
    assert [checks[check]["status"] for check in PATHS] == ["SKIP"] * 3
    assert "Traceback" not in output


def test_doctor_reports_pass_the_configuration_output_boundary(
    tmp_path: Path, credentials: object, disk: object, capsys: pytest.CaptureFixture
) -> None:
    # A credential reused as the Avatar ID, and terminal escapes in the home and file paths.
    home = tmp_path / "home\x1b[2Jdir"
    value = CONFIG | {"application": {"home": str(home)}, "avatar": {"id": SECRETS["vdb"]}}
    config = write(tmp_path / "avatar\x1b[31m.json", value)
    _, checks, output = doctor(capsys, str(config))
    assert checks["config.load"]["details"] == ["avatar [redacted]"]
    # What was diagnosed, as config check summarizes it, through the same boundary.
    report = json.loads(output[output.index('{"status"') :])
    assert report["configuration"]["avatar_id"] == "[redacted]"
    assert report["configuration"]["plugins"]["tools.mcp"] == {
        "plugin": "default",
        "vdb": "lancedb",
    }
    assert checks["paths.home"]["details"][0].startswith("chosen by the configuration file;")
    assert "[redacted]" in checks["paths.workspace"]["summary"]
    assert [name for name, secret in SECRETS.items() if secret in output] == []
    assert "\x1b" not in output and "\\u001b" not in output
