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
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import subprocess
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# What every test reads: the workspace, its lock and Python, the shared conftest and samples,
# the test scripts and the workflow running them. A change of one runs every package's tests.
SHARED = (
    "pyproject.toml",
    "uv.lock",
    ".python-version",
    "conftest.py",
    "tests/*",
    "scripts/quality/*",
    ".github/workflows/quality.yml",
)
# What no test reads: the agents' records, the Roadmap and the release notes.
UNREAD = ("docs/agent-logs/*", "docs/ROADMAP/*", "docs/releases/*")
# The App, checked by its own job, and the Host's contract its generated protocol comes from.
APP = ("avatar-app/*", "avatar-host/alphaavatar/host/service/management/api/contract.json")


@dataclass
class Member:
    """A package of the workspace: its directory and what decides whose change its tests need:
    the members its code depends on (``depends``: declared, optional ones too), those its tests
    import (``imports``), the entry-point namespaces it serves, whether its own code loads entry
    points (``loads``, so its tests run the plugins installed), and the commands it provides. A
    plugin serves entry points another member loads (``plugin``)."""

    path: str
    depends: set[str] = field(default_factory=set)
    imports: set[str] = field(default_factory=set)
    serves: set[str] = field(default_factory=set)
    loads: bool = False
    commands: set[str] = field(default_factory=set)

    @property
    def plugin(self) -> bool:
        return bool(self.serves) and not self.loads


def _matches(path: str, patterns: tuple[str, ...]) -> bool:
    return any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns)


def _modules(directory: Path) -> set[str]:
    """The packages a member's directory provides: each first directory holding
    ``__init__.py`` below a namespace one (``alphaavatar.plugins.memory``)."""
    found = set()
    for init in directory.glob("alphaavatar/**/__init__.py"):
        package = init.parent
        if not (package.parent / "__init__.py").is_file():
            found.add(".".join(package.relative_to(directory).parts))
    return found


def _source(directory: Path, below: str) -> str:
    return "\n".join(
        p.read_text(errors="replace") for p in sorted(directory.glob(f"{below}/**/*.py"))
    )


def members(root: Path) -> dict[str, Member]:
    """The workspace's members by distribution name, as their pyproject files declare them and
    as their code and tests read the others."""
    workspace = tomllib.loads((root / "pyproject.toml").read_text())["tool"]["uv"]["workspace"]
    found: dict[str, tuple[Member, set[str], set[str]]] = {}
    for pattern in workspace["members"]:
        for directory in sorted(root.glob(pattern)):
            if not (directory / "pyproject.toml").is_file():
                continue
            project = tomllib.loads((directory / "pyproject.toml").read_text())["project"]
            member = Member(
                directory.relative_to(root).as_posix(),
                serves={group.split(".")[0] for group in project.get("entry-points", {})},
                loads="entry_points(" in _source(directory, "alphaavatar"),
                commands=set(project.get("scripts", {})),
            )
            declared = [*project.get("dependencies", [])]
            declared += [
                item
                for items in project.get("optional-dependencies", {}).values()
                for item in items
            ]
            names = {re.split(r"[\s<>=!~\[;]", item)[0] for item in declared}
            imported = set(re.findall(r"alphaavatar(?:\.\w+)+", _source(directory, "tests")))
            found[project["name"]] = (member, names, imported)

    provided = {name: _modules(root / member.path) for name, (member, _, _) in found.items()}
    for name, (member, names, imported) in found.items():
        tested = {
            other
            for other, modules in provided.items()
            if any(i == m or i.startswith(m + ".") for i in imported for m in modules)
        }
        member.depends, member.imports = (names & set(found)) - {name}, tested - {name}
    return {name: member for name, (member, _, _) in found.items()}


def _composers(workspace: dict[str, Member]) -> set[str]:
    """The members whose command runs plugins: one named as a namespace entry points serve
    (``alphaavatar`` loads every ``alphaavatar.*`` plugin installed beside it)."""
    namespaces = {namespace for member in workspace.values() for namespace in member.serves}
    return {name for name, member in workspace.items() if member.commands & namespaces}


def _users(workspace: dict[str, Member], name: str) -> set[str]:
    """``name`` and every member whose code depends on it, through others too."""
    found, pending = set(), [name]
    while pending:
        if (current := pending.pop()) not in found:
            found.add(current)
            pending += [other for other, m in workspace.items() if current in m.depends]
    return found


def _affected(workspace: dict[str, Member], changed: set[str]) -> set[str]:
    """The members whose tests ``changed`` reaches: those whose code it reaches (``_users``),
    those whose tests import such a member, and, where it reaches a plugin, every member whose
    code loads entry points, as its tests run the plugins installed. A test's import reaches
    no further than its own member's tests."""
    reached = set().union(*(_users(workspace, name) for name in changed))
    plugin = any(workspace[name].plugin for name in reached)
    return reached | {
        other
        for other, member in workspace.items()
        if member.imports & reached or (plugin and member.loads)
    }


def scope(root: Path, paths: list[str] | None) -> tuple[list[str] | None, bool]:
    """The test directories the changed ``paths`` need (None: every one; empty: none) and
    whether the App's job is needed. A path in a member is that member's, and its dependents';
    one read by every test, or not known (``paths`` None), every member's; one outside them is
    the members' running the plugins (``_composers``: the Host's, whose tests check the
    workflows, packaging, scripts, examples and documented commands), unless no test reads it
    or it is the App's."""
    if paths is None:
        return None, True
    workspace = members(root)
    if any(_matches(path, SHARED) for path in paths):
        return None, True

    changed: set[str] = set()
    for path in paths:
        owner = next((n for n, m in workspace.items() if path.startswith(m.path + "/")), None)
        if owner is not None:
            changed.add(owner)
        elif not _matches(path, UNREAD + APP):
            changed |= _composers(workspace)
    tests = [
        f"{workspace[name].path}/tests"
        for name in sorted(_affected(workspace, changed), key=lambda n: workspace[n].path)
        if (root / workspace[name].path / "tests").is_dir()
    ]
    return tests, any(_matches(path, APP) for path in paths)


def base_of(event: str, payload: dict) -> str:
    """What a run's head is compared with: a branch push's tip before it; a pull request's base,
    its head being the merge GitHub made of it. None for any other run, so that every test runs:
    a tag pushed (a release), a run by hand or from another workflow."""
    if event == "push" and str(payload.get("ref", "")).startswith("refs/heads/"):
        return payload.get("before") or ""
    if event == "pull_request":
        return (payload.get("pull_request") or {}).get("base", {}).get("sha") or ""
    return ""


def changed_paths(root: Path, base: str, head: str) -> list[str] | None:
    """What ``head`` brought over ``base``: the paths that differ between them, both sides of a
    rename, where ``base`` is an ancestor of ``head``. None, so that every test runs, where that
    cannot be told: no base (a new branch, a run of no push), one this checkout does not hold, or
    one ``head`` does not descend from (a push that rolled history back or rewrote it)."""
    if not base or set(base) == {"0"}:
        return None

    def git(*arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", *arguments], cwd=root, capture_output=True, text=True, check=False
        )

    if git("merge-base", "--is-ancestor", base, head).returncode != 0:  # Not one, or not held
        return None
    run = git("diff", "--name-only", "--no-renames", "-z", base, head)
    return [path for path in run.stdout.split("\0") if path] if run.returncode == 0 else None


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Which packages' tests, and whether the App's checks, what changed needs: "
        "written as GitHub outputs (tests: every, none or the directories; app: true or false)."
    )
    parser.add_argument("event", help="The run's event, as GitHub names it")
    parser.add_argument("payload", help="The file GitHub writes the event's payload to")
    parser.add_argument("head", help="The commit checked: a push's head, a pull request's merge")
    arguments = parser.parse_args()

    payload = json.loads(Path(arguments.payload).read_text(encoding="utf-8"))
    base = base_of(arguments.event, payload)
    paths = changed_paths(ROOT, base, arguments.head)
    tests, app = scope(ROOT, paths)
    selected = "every" if tests is None else " ".join(tests) or "none"
    lines = [f"tests={selected}", f"app={'true' if app else 'false'}"]
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as stream:
            stream.write("\n".join(lines) + "\n")
    changed = "not known" if paths is None else f"{len(paths)} paths"
    print(
        f"Base: {base or 'none'}\nChanged: {changed}\nTests: {selected}\nApp: {'yes' if app else 'no'}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
