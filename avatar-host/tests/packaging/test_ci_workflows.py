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
"""Which checks a change starts, and which runners and steps a release needs.

A push's path filters are read from the workflows and matched as GitHub matches them (`*`
within a directory, `**` across them, `!` taking a path out again); they use nothing else. The
Apple checks run on what their builds hold or are checked against, by dependency: the Host
modules among them are measured, as a running Host loads them for the requests the macOS
application and the iOS check make, and must all be listed. Daily checks run on GitHub-hosted
runners; only a release reaches the release Mac, and only after Quality; nothing is public
until both packages have passed. The iOS release is started by hand, apart from all of it."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import textwrap
from functools import cache
from importlib.util import find_spec, module_from_spec, spec_from_file_location
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]
WORKFLOWS = ROOT / ".github" / "workflows"
BRANCH = "dev/v0.7.0"
APPLE = ("macos-native", "macos-bundle", "ios-app")
# The Host as the macOS application starts it (Service.swift: `host start`) and as the iOS check
# does (a network entry on loopback); the requests the application (HostAPI.swift) and the check
# make; then `host locate` and `host stop`, as both run them. Every import goes to stderr.
MEASURE = textwrap.dedent(
    """
    import subprocess, sys, time
    from alphaavatar.host.configs import application_paths
    from alphaavatar.host.service.management.client import HostClient

    host = [sys.executable, "-X", "importtime", "-m", "alphaavatar.host.main", "host"]
    requests = [
        ("GET", "/hello"), ("GET", "/api/host/identity"), ("GET", "/api/host/status"),
        ("GET", "/api/avatar"), ("GET", "/api/configs"), ("GET", "/api/operations"),
        ("GET", "/api/pairing"), ("POST", "/api/pairing/codes"), ("GET", "/api/devices"),
        ("GET", "/api/remote/setting"), ("GET", "/api/remote/status"),
    ]
    for entry in ([], ["--bind", "127.0.0.1", "--port", "0", "--local-port", "0"]):
        started = subprocess.Popen([*host, "start", *entry], stdout=subprocess.DEVNULL)
        for _ in range(300):
            client = HostClient.for_home(application_paths())
            if client is not None:
                break
            time.sleep(0.1)
        else:
            sys.exit("The Host did not start")
        for method, path in requests:
            body = {"url": "https://192.0.2.10:8092"} if method == "POST" else None
            status, _ = client.call(method, path, body) if body else client.call(method, path)
            assert status < 500, (method, path, status)
        subprocess.run([*host, "locate"], stdout=subprocess.DEVNULL, check=True)
        subprocess.run([*host, "stop"], stdout=subprocess.DEVNULL, check=True)
        started.wait(timeout=60)
    """
)


@cache
def _workflow(name: str) -> dict:
    return yaml.safe_load((WORKFLOWS / f"{name}.yml").read_text(encoding="utf-8"))


def _on(name: str) -> dict:
    found = _workflow(name)
    return found.get("on", found.get(True))  # YAML 1.1 reads a bare `on` as true.


def _matches(pattern: str, path: str) -> bool:
    """A path filter as GitHub reads one: `**` any characters, `*` any but `/`."""
    assert not set(pattern) & set("?+[]"), f"{pattern}: a filter character not matched here"
    parts = (
        ".*" if part == "**" else re.escape(part).replace(r"\*", "[^/]*")
        for part in re.split(r"(\*\*)", pattern)
    )
    return re.fullmatch("".join(parts), path) is not None


def _pushed(name: str, files: list[str]) -> bool:
    """Whether a push of ``files`` to the branch starts the workflow: a later `!` filter takes
    a path out again."""
    push = _on(name).get("push")
    if push is None or not any(_matches(branch, BRANCH) for branch in push.get("branches", [])):
        return False
    if "paths" not in push:
        return True

    for path in files:
        taken = False
        for pattern in push["paths"]:
            if pattern.startswith("!"):
                taken = taken and not _matches(pattern[1:], path)
            else:
                taken = taken or _matches(pattern, path)
        if taken:
            return True
    return False


@pytest.mark.parametrize(
    ("path", "started"),
    [
        # The Host's own work, its tests, the plugins and the documentation: Ubuntu's alone.
        ("avatar-host/alphaavatar/host/tools/upgrade/upgrade.py", ()),
        ("avatar-host/alphaavatar/host/tools/setup/plan.py", ()),
        ("avatar-host/alphaavatar/host/tools/cleanup/cleanup.py", ()),
        ("avatar-host/alphaavatar/host/cli/commands/upgrade.py", ()),
        ("avatar-host/tests/upgrade/test_upgrade.py", ()),
        (
            "avatar-plugins/perception/avatar-plugins-memory/alphaavatar/plugins/memory/runtime.py",
            (),
        ),
        ("avatar-agents/alphaavatar/agents/avatar/engine.py", ()),
        ("avatar-app/src/screens/hosts/add/index.tsx", ()),
        ("packaging/linux/install.sh", ()),
        ("docs/cli/upgrade.md", ()),
        # What the builds hold or are checked against.
        (
            "packaging/macos/AlphaAvatar/Sources/HostCore/Service.swift",
            ("macos-native", "macos-bundle"),
        ),
        ("avatar-app/modules/alphaavatar-transport/apple/Transport.swift", APPLE),
        ("avatar-app/modules/alphaavatar-transport/ios/Module.swift", ("ios-app",)),
        ("packaging/macos/build.sh", ("macos-bundle",)),
        ("packaging/linux/base.txt", ("macos-bundle",)),
        ("avatar-app/src/platform/desktop/app-window.ts", ("macos-bundle", "ios-app")),
        ("avatar-app/src/protocol/generated.ts", ("macos-bundle", "ios-app")),
        ("avatar-app/app.config.ts", ("macos-bundle", "ios-app")),
        ("avatar-app/pnpm-lock.yaml", ("macos-bundle", "ios-app")),
        ("uv.lock", ("macos-bundle", "ios-app")),
        (
            "avatar-host/alphaavatar/host/service/management/api/contract.py",
            ("macos-bundle", "ios-app"),
        ),
        ("avatar-host/alphaavatar/host/cli/commands/host.py", ("macos-bundle", "ios-app")),
    ],
)
def test_a_change_starts_the_apple_checks_that_depend_on_it(path: str, started: tuple) -> None:
    assert {name for name in APPLE if _pushed(name, [path])} == set(started)


def _loaded(home: Path) -> set[Path]:
    """The repository's files a running Host loads, for what the Apple checks ask of it."""
    environ = dict(os.environ, HOME=str(home), PYTHONDONTWRITEBYTECODE="1")
    run = subprocess.run(
        [sys.executable, "-c", MEASURE], env=environ, capture_output=True, text=True, timeout=180
    )
    assert run.returncode == 0, run.stderr[-3000:]
    names = set(re.findall(r"\|\s+(alphaavatar(?:\.\w+)+)\s*$", run.stderr, re.MULTILINE))
    names.add("alphaavatar.host.main")  # Run as __main__, never imported by that name.
    files = {Path(spec.origin) for name in names if (spec := find_spec(name)) and spec.origin}
    return {path.relative_to(ROOT) for path in files if path.is_relative_to(ROOT)}


def test_the_host_modules_a_running_host_loads_start_both_apple_bundle_checks(
    tmp_path: Path,
) -> None:
    loaded = _loaded(tmp_path)
    assert Path("avatar-host/alphaavatar/host/service/management/api/contract.py") in loaded
    for name in ("macos-bundle", "ios-app"):
        missed = sorted(str(path) for path in loaded if not _pushed(name, [str(path)]))
        assert not missed, f"{name}.yml does not run on {missed}"


def _jobs() -> dict[str, dict]:
    return {
        f"{path.stem}.{job}": spec
        for path in WORKFLOWS.glob("*.yml")
        for job, spec in _workflow(path.stem)["jobs"].items()
    }


def test_only_a_release_reaches_the_release_mac_and_only_after_quality() -> None:
    mac = {job for job, spec in _jobs().items() if "self-hosted" in str(spec.get("runs-on"))}
    assert mac == {"macos-release.build"}
    # Called by the release alone, which a version tag starts: no push, pull request or daily
    # check waits for the release Mac.
    assert set(_on("macos-release")) == {"workflow_call"}
    callers = {job for job, spec in _jobs().items() if "macos-release.yml" in str(spec.get("uses"))}
    assert callers == {"release.macos_package"}
    release = _workflow("release")["jobs"]
    assert set(_on("release")) == {"push"} and _on("release")["push"] == {"tags": ["v*"]}
    assert release["macos_package"]["needs"] == "checks"
    assert release["checks"]["uses"] == "./.github/workflows/quality.yml"


def test_the_release_is_public_only_once_both_packages_passed() -> None:
    publish = _workflow("release")["jobs"]["github_release"]
    assert {"linux_package", "macos_package"} <= set(publish["needs"])
    script = next(step["run"] for step in publish["steps"] if "run" in step)
    verified = script.index('[[ "$MACOS_VERIFIED" == true ]]')
    assert verified < script.index("gh release create") < script.index("--draft=false")
    assert (
        publish["steps"][-1]["env"]["MACOS_VERIFIED"]
        == "${{ needs.macos_package.outputs.verified }}"
    )
    # The macOS build's `verified`, set by its last step, once everything before it passed.
    build = _workflow("macos-release")["jobs"]["build"]
    assert build["steps"][-2]["id"] == "verified" and "if" not in build["steps"][-2]


def test_the_ios_release_is_started_by_hand_and_nothing_else_waits_for_it() -> None:
    assert set(_on("ios-release")) == {"workflow_dispatch"}
    jobs = _jobs()
    assert not [job for job, spec in jobs.items() if "ios-release" in str(spec.get("uses"))]
    release = [spec for job, spec in jobs.items() if job.startswith("release.")]
    assert not [spec for spec in release if "ios" in str(spec.get("uses"))]
    testflight = _workflow("ios-release")["jobs"]["testflight"]
    assert testflight["if"] == "inputs.upload == 'testflight'"
    assert testflight["environment"] == "testflight"


def test_daily_apple_checks_sign_and_notarize_nothing() -> None:
    for name in APPLE:
        text = (WORKFLOWS / f"{name}.yml").read_text()
        assert not [word for word in ("secrets.", "notarize.sh", "--identity") if word in text], (
            name
        )


def _workspace(root: Path) -> None:
    """A workspace as this one is made: a base, a package on it whose code loads entry points,
    a Host on both providing the ``alphaavatar`` command, two plugins on the second; the second
    plugin's tests import the first, and the second package's tests import the second plugin."""
    (root / "pyproject.toml").write_text(
        '[tool.uv.workspace]\nmembers = ["core", "agents", "host", "plugins/*"]\n'
    )
    packages = {
        "core": ([], {}, {}, ""),
        "agents": (["core>=0.1"], {}, {}, "entry_points("),
        "host": (
            ["agents", "core"],
            {"alphaavatar": "m:main"},
            {"alphaavatar.host.rtc": {}},
            "entry_points(",
        ),
        "plugins/a": (["agents"], {}, {"alphaavatar.a": {"default": "m:A"}}, ""),
        "plugins/b": (["agents"], {}, {"alphaavatar.b": {"default": "m:B"}}, ""),
    }
    for path, (depends, scripts, entry_points, code) in packages.items():
        name = path.rpartition("/")[2]
        directory = root / path
        package = directory / "alphaavatar" / ("plugins/" + name if "plugins" in path else name)
        package.mkdir(parents=True)
        (package / "__init__.py").write_text(code)
        (directory / "tests").mkdir()
        imports = {"b": "alphaavatar.plugins.a", "agents": "alphaavatar.plugins.b"}
        (directory / "tests" / f"test_{name}.py").write_text(
            f"import {imports[name]}\n" if name in imports else ""
        )
        project = {"name": name, "dependencies": depends, "scripts": scripts}
        groups = "".join(f'[project.entry-points."{g}"]\ndefault = "m:X"\n' for g in entry_points)
        (directory / "pyproject.toml").write_text(
            f"[project]\nname = {json.dumps(project['name'])}\n"
            f"dependencies = {json.dumps(depends)}\n"
            + (
                "[project.scripts]\n" + "".join(f'{k} = "{v}"\n' for k, v in scripts.items())
                if scripts
                else ""
            )
            + groups
        )


# What a change touches, and whose tests it needs (None: every package's), and the App's checks.
SCOPES = {
    "the base": (
        ["core/alphaavatar/core/x.py"],
        ["agents", "core", "host", "plugins/a", "plugins/b"],
        False,
    ),
    "a package others depend on": (
        ["agents/x.py"],
        ["agents", "host", "plugins/a", "plugins/b"],
        False,
    ),
    "the Host": (["host/alphaavatar/host/x.py"], ["host"], False),
    "a plugin another's tests import": (
        ["plugins/a/x.py"],
        ["agents", "host", "plugins/a", "plugins/b"],
        False,
    ),
    "a plugin": (["plugins/b/x.py"], ["agents", "host", "plugins/b"], False),
    "a document a test reads": (["docs/DEPLOY.md"], ["host"], False),
    "records no test reads": (["docs/agent-logs/x.md", "docs/ROADMAP/README.md"], [], False),
    "the App": (["avatar-app/src/x.ts"], [], True),
    "what every test reads": (["uv.lock"], None, True),
    "not known": (None, None, True),
}


@pytest.mark.parametrize("case", list(SCOPES))
def test_a_change_runs_the_tests_of_each_package_it_reaches_and_no_others(
    tmp_path: Path, case: str
) -> None:
    """A package's tests run when it changes or what its code or tests use does: its declared
    dependencies, the packages its tests import, and, for one whose code loads entry points, the
    plugins; a file outside the packages is the Host's, its tests reading the workflows, scripts
    and documented commands, unless no test reads it or it is the App's."""
    spec = spec_from_file_location("test_scope", ROOT / "scripts/quality/test_scope.py")
    scope = module_from_spec(spec)
    sys.modules[spec.name] = scope  # Its dataclass's module is looked up as it is made.
    spec.loader.exec_module(scope)
    _workspace(tmp_path)

    changed, tests, app = SCOPES[case]
    selected, checked = scope.scope(tmp_path, changed)
    assert selected == (None if tests is None else [f"{path}/tests" for path in tests])
    assert checked is app


# Git with no configuration of this machine's, committing as nobody in particular.
GIT = {
    "GIT_AUTHOR_NAME": "check",
    "GIT_AUTHOR_EMAIL": "check@example.invalid",
    "GIT_COMMITTER_NAME": "check",
    "GIT_COMMITTER_EMAIL": "check@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
}


def _git(root: Path, *arguments: str) -> str:
    done = subprocess.run(
        ["git", *arguments],
        cwd=root,
        capture_output=True,
        text=True,
        check=True,
        env=os.environ | GIT,
    )
    return done.stdout.strip()


def _commit(root: Path, changes: dict[str, str], message: str) -> str:
    for path, text in changes.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text)
    _git(root, "add", "-A")
    _git(root, "commit", "-qm", message)
    return _git(root, "rev-parse", "HEAD")


@pytest.fixture(scope="module")
def changes(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, dict[str, str]]:
    """A repository of a workspace as this one is made, holding this selection script as a
    checkout does. On main: A, the workspace; B, a plugin's and the App's files; R, B's plugin
    file moved into the Host. On A: L, the records alone; C beside B, the Host's file; Q, a
    plugin's file of a name git quotes. M: B merged into L, as GitHub merges a pull request."""
    root = tmp_path_factory.mktemp("history")
    _workspace(root)
    (root / "scripts/quality").mkdir(parents=True)
    (root / "scripts/quality/test_scope.py").write_bytes(
        (ROOT / "scripts/quality/test_scope.py").read_bytes()
    )
    _git(root, "init", "-q", "-b", "main")
    a = _commit(root, {}, "A")
    b = _commit(root, {"plugins/a/x.py": "changed\n", "avatar-app/src/x.ts": "changed\n"}, "B")
    (root / "plugins/a/x.py").unlink()
    r = _commit(root, {"host/alphaavatar/host/x.py": "changed\n"}, "R")
    _git(root, "checkout", "-q", "-b", "quoted", a)
    q = _commit(root, {"plugins/a/说明 x.py": "changed\n"}, "Q")
    _git(root, "checkout", "-q", "-b", "rewrite", a)
    c = _commit(root, {"host/alphaavatar/host/x.py": "changed\n"}, "C")
    _git(root, "checkout", "-q", "-b", "records", a)
    records = {"docs/agent-logs/x.md": "a record\n", "docs/ROADMAP/README.md": "a plan\n"}
    tip = _commit(root, records, "L")
    _git(root, "merge", "-q", "--no-ff", "-m", "M", b)
    merge = _git(root, "rev-parse", "HEAD")
    return root, {"A": a, "B": b, "R": r, "Q": q, "C": c, "L": tip, "M": merge}


def _runs(condition: str, outputs: dict[str, str]) -> bool:
    """A job's ``if:`` over the scope job's outputs, as GitHub evaluates the comparison it is."""
    found = re.fullmatch(r"needs\.scope\.outputs\.(\w+) (==|!=) '([^']*)'", condition.strip())
    assert found, condition
    key, compared, literal = found.groups()
    return (outputs[key] == literal) is (compared == "==")


def _scope_step(root: Path, tmp_path: Path, event: str, payload: dict, head: str):
    """The scope job's step run as GitHub runs it: its shell (``bash`` is with pipefail), its
    event's name and payload, its outputs' and summary's files; ``python3`` this Python."""
    step = next(s for s in _workflow("quality")["jobs"]["scope"]["steps"] if s.get("id") == "scope")
    shell = ["bash", "--noprofile", "--norc", "-eo", "pipefail"]
    if step.get("shell") != "bash":  # None given runs with -e alone.
        shell = ["bash", "-e"]
    tools = tmp_path / "tools"
    tools.mkdir(exist_ok=True)
    (tools / "python3").symlink_to(sys.executable)
    (tmp_path / "event.json").write_text(json.dumps(payload))
    environ = os.environ | {
        "PATH": f"{tools}:{os.environ['PATH']}",
        "GITHUB_EVENT_NAME": event,
        "GITHUB_EVENT_PATH": str(tmp_path / "event.json"),
        "GITHUB_SHA": head,
        "GITHUB_OUTPUT": str(tmp_path / "output"),
        "GITHUB_STEP_SUMMARY": str(tmp_path / "summary"),
    }
    command = [*shell, "-c", step["run"]]
    return subprocess.run(command, cwd=root, env=environ, capture_output=True, text=True)


def _test_step(root: Path, tmp_path: Path, tests: str) -> list[str]:
    """The test directories Quality's test step gives pytest for the scope's ``tests``: its own
    script run as GitHub runs it, ``uv`` a stand-in writing down what it was given."""
    install = _workflow("quality")["jobs"]["install"]
    step = next(s for s in install["steps"] if s.get("name") == "Run deterministic offline tests")
    assert step["env"]["TESTS"] == "${{ needs.scope.outputs.tests }}"
    tools, given = tmp_path / "tools", tmp_path / "given.txt"
    tools.mkdir(exist_ok=True)
    (tools / "uv").write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" > {given}\n')
    (tools / "uv").chmod(0o755)
    environ = {
        "PATH": f"{tools}:{os.environ['PATH']}",
        "TESTS": tests,
        "RUNNER_TEMP": str(tmp_path),
    }
    done = subprocess.run(["bash", "-e", "-c", step["run"]], cwd=root, env=environ, check=False)
    assert done.returncode == 0
    return [word for word in given.read_text().split() if word.endswith("/tests")]


def _resolved(payload: object, commits: dict[str, str]) -> object:
    """A payload whose commits are given by name, given by their hashes."""
    if isinstance(payload, dict):
        return {key: _resolved(value, commits) for key, value in payload.items()}
    return commits.get(payload, payload) if isinstance(payload, str) else payload


def _push(before: str, ref: str = "refs/heads/main") -> tuple[str, dict]:
    return "push", {"ref": ref, "before": before}


def _pull_request(base: str) -> tuple[str, dict]:
    return "pull_request", {"pull_request": {"base": {"sha": base}}}


PLUGIN_A = ["agents", "host", "plugins/a", "plugins/b"]
# The run's event and payload (commits by name above), its head, the tests chosen (None: every
# one) and the App's checks.
HISTORIES = {
    "a push": (_push("A"), "B", PLUGIN_A, True),
    "a pull request, its merge over its base": (_pull_request("L"), "M", PLUGIN_A, True),
    "the records alone": (_push("A"), "L", [], False),
    "a file moved out of a package": (_push("B"), "R", PLUGIN_A, False),
    "a name git quotes": (_push("A"), "Q", PLUGIN_A, False),
    "rolled back to an ancestor": (_push("B"), "A", None, True),
    "rewritten beside what was pushed": (_push("B"), "C", None, True),
    "a pull request whose base is not under its merge": (_pull_request("C"), "M", None, True),
    "a base the checkout does not hold": (_push("1" * 40), "B", None, True),
    "a new branch": (_push("0" * 40), "B", None, True),
    "a tag pushed, as a release is": (_push("A", "refs/tags/v1"), "B", None, True),
    "a run by hand": (("workflow_dispatch", {}), "B", None, True),
}


@pytest.mark.parametrize("case", list(HISTORIES))
def test_what_a_push_or_a_pull_request_brought_decides_the_jobs_and_what_is_unknown_runs_all(
    changes: tuple[Path, dict[str, str]], tmp_path: Path, case: str
) -> None:
    """A branch push is compared with its tip before it, a pull request's merge with its base,
    where that is an ancestor of the head: what was brought, a move's both sides. History rolled
    back or rewritten, a base not held or none, a tag or a run of no push, runs every test and
    the App's checks, never nothing. What the scope step writes for GitHub decides the jobs, as
    the workflow's conditions read it, and the test step runs what was chosen."""
    root, commits = changes
    (event, payload), head, tests, app = HISTORIES[case]
    run = _scope_step(root, tmp_path, event, _resolved(payload, commits), commits[head])
    assert run.returncode == 0, run.stderr
    written = dict(line.split("=", 1) for line in (tmp_path / "output").read_text().splitlines())
    chosen = None if tests is None else [f"{path}/tests" for path in tests]
    expected = "every" if chosen is None else " ".join(chosen) or "none"
    assert written == {"tests": expected, "app": "true" if app else "false"}, run.stdout
    assert run.stdout in (tmp_path / "summary").read_text()

    jobs = _workflow("quality")["jobs"]
    assert _runs(jobs["app"]["if"], written) is app
    assert _runs(jobs["install"]["if"], written) is (chosen != [])
    if chosen != []:
        assert _test_step(root, tmp_path, written["tests"]) == (chosen or [])


def test_the_scope_step_fails_when_its_script_does(
    changes: tuple[Path, dict[str, str]], tmp_path: Path
) -> None:
    """A selection that cannot be made fails its step, never leaving the jobs it decides to read
    outputs it did not write."""
    root, commits = changes
    broken = tmp_path / "repo"
    _git(root, "worktree", "add", "-q", "--detach", str(broken), commits["B"])
    (broken / "scripts/quality/test_scope.py").write_text("raise SystemExit(1)\n")
    event, payload = _push(commits["A"])
    run = _scope_step(broken, tmp_path, event, payload, commits["B"])
    assert run.returncode != 0
    assert not (tmp_path / "output").exists()


def test_a_run_cut_short_shows_how_far_it_got_and_the_test_it_was_in(tmp_path: Path) -> None:
    spec = spec_from_file_location("test_progress", ROOT / "scripts/quality/test_progress.py")
    progress = module_from_spec(spec)
    spec.loader.exec_module(progress)
    written = tmp_path / "progress.log"
    target = (
        f"{Path(__file__).relative_to(ROOT)}::test_daily_apple_checks_sign_and_notarize_nothing"
    )
    run = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "no:cacheprovider",
            "-q",
            target,
            f"--basetemp={tmp_path / 'run'}",
        ],
        cwd=ROOT,
        env=dict(os.environ, ALPHAAVATAR_TEST_PROGRESS=str(written), PYTHONDONTWRITEBYTECODE="1"),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert run.returncode == 0, run.stdout[-3000:]
    whole = written.read_text()
    said = progress.summary(written)
    assert said.startswith("Ended tests: 1;") and "did not end" not in said, said
    # As a run a step's limit ends leaves it: the test begun, its end never written.
    written.write_text(
        "".join(
            line for line in whole.splitlines(True) if "\tstart\t" in line or "\tbegan " in line
        )
    )
    said = progress.summary(written)
    assert "The session did not end: it was stopped" in said
    assert f"Begun, not ended: {target} (began at " in said, said


def _needs(workflow: str) -> dict[str, set[str]]:
    """Each job and every job it waits for, however indirectly."""
    jobs = _workflow(workflow)["jobs"]
    direct = {
        job: {spec["needs"]} if isinstance(spec.get("needs"), str) else set(spec.get("needs", []))
        for job, spec in jobs.items()
    }
    found = {}
    for job in jobs:
        seen, todo = set(), list(direct[job])
        while todo:
            if (need := todo.pop()) not in seen:
                seen.add(need)
                todo.extend(direct[need])
        found[job] = seen
    return found


@pytest.fixture
def history(tmp_path: Path):
    """A clone's history: main's commit, and one on a branch main does not hold; each carries a
    VERSION and the App's version."""
    git = ["git", "-C", str(tmp_path), "-c", "user.name=t", "-c", "user.email=t@example.invalid"]

    def commit(message: str) -> str:
        (tmp_path / "VERSION").write_text("0.7.0\n")
        (tmp_path / "avatar-app").mkdir(exist_ok=True)
        (tmp_path / "avatar-app/package.json").write_text('{"version": "0.7.0"}')
        subprocess.run([*git, "add", "-A"], check=True)
        subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", message], check=True)
        return subprocess.run(
            [*git, "rev-parse", "HEAD"], capture_output=True, text=True
        ).stdout.strip()

    subprocess.run(["git", "init", "-q", "-b", "main", str(tmp_path)], check=True)
    on_main = commit("on main")
    subprocess.run([*git, "update-ref", "refs/remotes/origin/main", on_main], check=True)
    subprocess.run([*git, "switch", "-q", "-c", "side"], check=True)
    return tmp_path, on_main, commit("on a side branch")


def _run(script: str, directory: Path, **environ: str) -> subprocess.CompletedProcess:
    summary = directory / "summary.txt"
    return subprocess.run(
        ["bash", "-c", script],
        cwd=directory,
        env=dict(os.environ, GITHUB_STEP_SUMMARY=str(summary), **environ),
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize("on_main", [True, False], ids=["on-main", "off-main"])
def test_a_release_tag_off_main_builds_nothing(history, on_main: bool) -> None:
    directory, main, side = history
    jobs = _workflow("release")["jobs"]
    script = jobs["main"]["steps"][-1]["run"]
    ran = _run(script, directory, GITHUB_SHA=main if on_main else side, GITHUB_REF_NAME="v0.7.0")
    assert (ran.returncode == 0) is on_main, ran.stderr
    # Every other job of the release waits for it.
    assert all("main" in needs for job, needs in _needs("release").items() if job != "main")


@pytest.mark.parametrize(
    ("ref", "on_main", "passes"),
    [
        ("refs/heads/main", True, True),
        ("refs/heads/main", False, False),
        ("refs/heads/dev/v0.7.0", True, False),
    ],
    ids=["main", "commit-off-main", "run-off-main"],
)
def test_the_ios_release_is_run_from_main_for_a_commit_on_main(
    history, ref: str, on_main: bool, passes: bool
) -> None:
    directory, main, side = history
    inputs = _workflow("ios-release")["jobs"]["inputs"]
    script = inputs["steps"][-1]["run"]
    ran = _run(
        script,
        directory,
        GITHUB_REF=ref,
        COMMIT=main if on_main else side,
        VERSION="0.7.0",
        BUILD_NUMBER="12",
    )
    assert (ran.returncode == 0) is passes, ran.stderr
    assert all("inputs" in needs for job, needs in _needs("ios-release").items() if job != "inputs")


MACOS_MANIFEST = "alphaavatar-macos-arm64.manifest.json"
# gh as the earlier-release query uses it: each `api` call answers as STAND_IN_ANSWERS says in
# turn (fail: GitHub's error; read: STAND_IN_RELEASES' pages, one array of them with --slurp as
# GitHub gives them, else one after another), `release download` writes the build; sleep, noted.
GH = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
with open(os.environ["STAND_IN_LOG"], "a") as log:
    log.write(" ".join(sys.argv[1:]) + "\\n")
if sys.argv[1] == "api":
    answers = Path(os.environ["STAND_IN_ANSWERS"])
    answer, *left = answers.read_text().split()
    answers.write_text(" ".join(left))
    if answer == "fail":
        sys.exit("HTTP 502: Bad Gateway (https://api.github.com/repos/AlphaAvatar/AlphaAvatar/releases)")
    pages = json.loads(Path(os.environ["STAND_IN_RELEASES"]).read_text())
    print(json.dumps(pages) if "--slurp" in sys.argv else "".join(map(json.dumps, pages)))
elif sys.argv[1:3] == ["release", "download"]:
    directory = Path(sys.argv[sys.argv.index("--dir") + 1])
    directory.mkdir(exist_ok=True)
    (directory / "{MACOS_MANIFEST}").write_text("{{}}")
"""
SLEEP = '#!/bin/sh\necho "sleep $*" >> "$STAND_IN_LOG"\n'


def _released(name: str, *assets: str, draft: bool = False) -> dict:
    return {"tag_name": name, "draft": draft, "assets": [{"name": asset} for asset in assets]}


@pytest.fixture
def tagged(tmp_path: Path) -> Path:
    """A clone holding v0.6.8, v0.6.9, v0.6.10 and v0.7.0, the release being made."""
    git = ["git", "-C", str(tmp_path), "-c", "user.name=t", "-c", "user.email=t@example.invalid"]
    subprocess.run(["git", "init", "-q", "-b", "main", str(tmp_path)], check=True)
    for tag in ("v0.6.8", "v0.6.9", "v0.6.10", "v0.7.0"):
        subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", tag], check=True)
        subprocess.run([*git, "tag", tag], check=True)
    (tmp_path / "runner").mkdir()
    tools = tmp_path / "bin"
    tools.mkdir()
    for name, text in (("gh", GH), ("sleep", SLEEP)):
        (tools / name).write_text(text)
        (tools / name).chmod(0o755)
    return tmp_path


@pytest.mark.parametrize(
    ("answers", "carried", "found"),
    [("fail fail fail", True, None), ("fail read", True, "v0.6.8"), ("read", False, "")],
    ids=["unreadable", "read-when-tried-again", "read-none-carries-one"],
)
def test_the_upgrade_is_skipped_only_when_the_releases_read_show_none_carries_a_macos_build(
    tagged: Path, answers: str, carried: bool, found: str | None
) -> None:
    mac = (MACOS_MANIFEST, "AlphaAvatar-0.6.8-macos-arm64.zip") if carried else ()
    pages = [
        # This release's own draft, from an earlier attempt; an earlier one's never published;
        # the latest published one, Linux's alone; then an older one, two pages on.
        [
            _released("v0.7.0", MACOS_MANIFEST, draft=True),
            _released("v0.6.10", MACOS_MANIFEST, draft=True),
            _released("v0.6.9", "alphaavatar-linux-x86_64.manifest.json"),
        ],
        [_released("v0.6.8", "alphaavatar-linux-x86_64.manifest.json", *mac)],
    ]
    (tagged / "releases.json").write_text(json.dumps(pages))
    (tagged / "answers").write_text(answers)
    step = next(s for s in _workflow("macos-release")["jobs"]["previous"]["steps"] if "id" in s)
    ran = _run(
        step["run"],
        tagged,
        PATH=f"{tagged / 'bin'}:{os.environ['PATH']}",
        RELEASE="v0.7.0",
        GITHUB_REPOSITORY="AlphaAvatar/AlphaAvatar",
        GITHUB_OUTPUT=str(tagged / "output"),
        RUNNER_TEMP=str(tagged / "runner"),
        STAND_IN_LOG=str(tagged / "gh.log"),
        STAND_IN_ANSWERS=str(tagged / "answers"),
        STAND_IN_RELEASES=str(tagged / "releases.json"),
    )
    calls = (tagged / "gh.log").read_text().splitlines()
    output = (tagged / "output").read_text() if (tagged / "output").exists() else ""
    if found is None:
        # Not known: the job fails after three tries, and says nothing was found.
        assert ran.returncode != 0
        assert "could not be read" in ran.stdout + ran.stderr
        assert [call.split()[0] for call in calls] == ["api", "sleep", "api", "sleep", "api"]
        assert "found=" not in output
        return
    assert ran.returncode == 0, ran.stderr
    assert f"found={'true' if found else 'false'}\ntag={found}\n" in output
    downloads = [call for call in calls if call.startswith("release download")]
    assert len(downloads) == bool(found)
    assert all(call.startswith(f"release download {found} ") for call in downloads)
    summary = (tagged / "summary.txt").read_text()
    assert (found in summary) if found else ("No earlier release carries a macOS build" in summary)


@pytest.mark.parametrize(("found", "passes"), [("false", True), ("", False)])
def test_the_upgrade_check_passes_without_an_earlier_build_only_when_none_was_found(
    tmp_path: Path, found: str, passes: bool
) -> None:
    build = _workflow("macos-release")["jobs"]["build"]
    step = next(s for s in build["steps"] if s.get("name", "").startswith("The upgrade from"))
    ran = _run(step["run"], tmp_path, FOUND=found, PREVIOUS="")
    assert (ran.returncode == 0) is passes, ran.stderr
