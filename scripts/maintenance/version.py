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
"""AlphaAvatar's release version: ``VERSION`` at the repository root, and its copies.

``VERSION`` holds the one version a ``vX.Y.Z`` tag releases, the Linux package is built as and
every AlphaAvatar package carries. Each workspace member holds a copy, as ``__version__`` in
its version file (its pyproject's ``[tool.hatch.version] path``): inside the package, so that
its sdist builds alone. The App holds one too, as the top-level ``"version"`` of
``avatar-app/package.json``, which its Expo configuration and its native modules' podspecs read
(``package['version']``, never a version of their own). Nothing else holds the version.

    python scripts/maintenance/version.py check [--tag vX.Y.Z]
        every copy is VERSION's (and the tag names it); exit 1 naming each one that is not
    python scripts/maintenance/version.py sync    write VERSION's into every copy
    python scripts/maintenance/version.py set X.Y.Z    write VERSION, then every copy

The standard library only: CI and packaging/linux/build.sh run it before installing anything.
"""

from __future__ import annotations

import argparse
import ast
import io
import json
import re
import sys
import tokenize
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # scripts/maintenance/ in the repository root
# A release's version: what upgrade, install.sh and the release tag take, numbers without
# leading zeros, so that one tag names it.
RELEASE = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
ASSIGNMENT = re.compile(r'^__version__ = "[^"\n]*"$', re.MULTILINE)
# hatchling's default [tool.hatch.version] pattern, as it is: a package's version is its first
# match in the version file.
HATCH = re.compile(r'(?i)^(__version__|VERSION) *= *([\'"])v?(?P<version>.+?)\2', re.MULTILINE)
# The App's copy: the top-level "version" of its package.json.
APP = Path("avatar-app") / "package.json"
# Its native modules' podspecs, at each module's root (its expo-module.config.json names it), which
# read the App's package.json rather than hold a version.
PODSPECS = "avatar-app/modules/*/*.podspec"
PODSPEC_READS = re.compile(
    r"^package = JSON\.parse\(File\.read\(File\.join\(__dir__, '\.\.', '\.\.', "
    r"'package\.json'\)\)\)$",
    re.MULTILINE,
)
PODSPEC_VERSION = re.compile(r"^\s*s\.version\s*=\s*(?P<value>.+?)\s*$", re.MULTILINE)
JSON_SPACE = re.compile(r"[ \t\n\r]*")  # JSON's whitespace, as json.loads skips it


class VersionError(Exception):
    """A version that cannot be read or written; its message says which and why."""


def _members(root: Path) -> list[Path]:
    """The workspace members, as uv's workspace lists them in the root pyproject."""
    with (root / "pyproject.toml").open("rb") as stream:
        workspace = tomllib.load(stream)["tool"]["uv"]["workspace"]
    included = {path for pattern in workspace["members"] for path in root.glob(pattern)}
    excluded = {path for pattern in workspace.get("exclude", []) for path in root.glob(pattern)}
    return sorted(included - excluded)


def _assignments(text: str) -> list[ast.Assign]:
    """The statements of the module ``text`` assigning ``__version__`` at its top level."""
    return [
        node
        for node in ast.parse(text).body
        if isinstance(node, ast.Assign)
        and any(
            isinstance(target, ast.Name) and target.id == "__version__" for target in node.targets
        )
    ]


def _named(text: str) -> int:
    """How often the module ``text``'s code names ``__version__``: once only where one statement
    alone binds it, however any other would (annotated, augmented, unpacked, imported, in a
    block) or read it."""
    tokens = tokenize.generate_tokens(io.StringIO(text).readline)
    return sum(token.type == tokenize.NAME and token.string == "__version__" for token in tokens)


def _copy(root: Path, member: Path, version: str) -> tuple[Path, str, str, str]:
    """The member's version file (as hatch reads its version from it), its text, the version it
    holds and its text holding ``version`` instead; a VersionError where sync could not write it.
    It can where the file has one ``__version__ = "…"`` line, and that line is the one statement
    naming ``__version__`` and the line hatchling reads the package's version from: what runs and
    what the package says are then that line's, and written, ``version``."""
    try:
        with (member / "pyproject.toml").open("rb") as stream:
            path = member / tomllib.load(stream)["tool"]["hatch"]["version"]["path"]
        text = path.read_text(encoding="utf-8")
        # Parsed before tokenized: a syntax error is then a SyntaxError, not tokenize's own.
        assignments, named = _assignments(text), _named(text)
        held = [ast.literal_eval(node.value) for node in assignments]
    except (OSError, KeyError, SyntaxError, ValueError) as error:
        name = type(error).__name__
        raise VersionError(f"{member.relative_to(root)}: version unreadable ({name})") from error

    label = path.relative_to(root)
    if not named:
        raise VersionError(f"{label}: __version__ missing")
    lines, read = list(ASSIGNMENT.finditer(text)), HATCH.search(text)
    if not (
        named == len(assignments) == len(lines) == 1
        and assignments[0].lineno == text.count("\n", 0, lines[0].start()) + 1
        and read is not None
        and read.start() == lines[0].start()
    ):
        raise VersionError(
            f'{label}: not one `__version__ = "…"` line alone setting __version__ and the '
            "package's version, the form sync writes"
        )
    return path, text, held[0], ASSIGNMENT.sub(f'__version__ = "{version}"', text)


def _root_members(text: str) -> list[tuple[str, int, int, object]]:
    """Each member of the JSON object ``text`` is: its key, where its value's text starts and
    ends, and the value. Only the root object's members, wherever lines break; ``text`` is
    JSON that ``json.loads`` has read as an object."""
    decoder, members = json.JSONDecoder(), []
    at = JSON_SPACE.match(text, 0).end() + 1  # past the root's "{"
    at = JSON_SPACE.match(text, at).end()
    while text[at] != "}":
        key, at = decoder.raw_decode(text, at)
        at = JSON_SPACE.match(text, at).end() + 1  # past ":"
        start = JSON_SPACE.match(text, at).end()
        value, at = decoder.raw_decode(text, start)
        members.append((key, start, at, value))
        at = JSON_SPACE.match(text, at).end()
        if text[at] == ",":
            at = JSON_SPACE.match(text, at + 1).end()
    return members


def _app_copy(root: Path, version: str) -> tuple[Path, str, str, str] | None:
    """The App's package.json, its text, the version it holds and its text holding ``version``
    instead; None where the repository has no App. A VersionError where sync could not write
    it: it can where the root object has one ``"version"`` member, a string. That member's value
    is found by the JSON's own structure, not by its layout, and is the only text replaced."""
    path, label = root / APP, APP.as_posix()
    if not path.exists():
        return None
    try:
        text = path.read_text(encoding="utf-8")
        data = json.loads(text)
    except (OSError, ValueError) as error:
        raise VersionError(f"{label}: version unreadable ({type(error).__name__})") from error

    found = (
        [member for member in _root_members(text) if member[0] == "version"]
        if isinstance(data, dict)
        else []
    )
    if len(found) != 1 or not isinstance(found[0][3], str):
        raise VersionError(f'{label}: not one top-level "version" string, the form sync writes')
    _, start, end, held = found[0]
    written = text[:start] + json.dumps(version) + text[end:]
    if json.loads(written) != data | {"version": version}:
        raise VersionError(f"{label}: changing its version would change more than the version")
    return path, text, held, written


def _podspec_problems(root: Path) -> list[str]:
    """Where a podspec of the App's native modules holds a version, or reads another file's,
    rather than the App's package.json."""
    found = []
    for path in sorted(root.glob(PODSPECS)):
        label = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8")
        versions = [match["value"] for match in PODSPEC_VERSION.finditer(text)]
        if versions != ["package['version']"] or not PODSPEC_READS.search(text):
            found.append(f"{label}: s.version is not package['version'], the App's package.json")
    return found


def release(root: Path = ROOT) -> str:
    """VERSION's version: one line, a release's ``X.Y.Z``."""
    text = (root / "VERSION").read_bytes().decode("utf-8")  # As a shell reads it: \r and all
    version = text.removesuffix("\n")
    if text != f"{version}\n" or not RELEASE.fullmatch(version):
        raise VersionError(f"VERSION: expected one line X.Y.Z, found {text!r}")
    return version


def problems(root: Path = ROOT, tag: str | None = None) -> list[str]:
    """Where a copy, or the tag, is not VERSION's version; none where all agree."""
    try:
        version = release(root)
    except (OSError, VersionError) as error:
        return [str(error)]
    found = []
    if tag is not None and tag != f"v{version}":
        found.append(f"tag {tag}: VERSION is {version}, released by v{version}")
    for member in _members(root):
        try:
            path, _, held, _ = _copy(root, member, version)
        except VersionError as error:
            found.append(str(error))
            continue
        if held != version:
            found.append(f"{path.relative_to(root)}: __version__ {held!r}, not {version!r}")
    try:
        app = _app_copy(root, version)
    except VersionError as error:
        found.append(str(error))
    else:
        if app is not None and app[2] != version:
            found.append(f"{APP.as_posix()}: version {app[2]!r}, not {version!r}")
    return found + _podspec_problems(root)


def _plan(root: Path, version: str) -> list[tuple[Path, str, str]]:
    """Each copy ``version`` changes: its file, the version it holds and its new text. Every copy
    is checked first, so that one sync cannot write leaves every file as it was."""
    plan = []
    for member in _members(root):
        path, text, held, written = _copy(root, member, version)
        if written != text:
            plan.append((path, held, written))
    app = _app_copy(root, version)
    if app is not None and app[3] != app[1]:
        plan.append((app[0], app[2], app[3]))
    return plan


def _write(root: Path, version: str, plan: list[tuple[Path, str, str]]) -> list[str]:
    """Write a plan's copies; what changed, one line each."""
    for path, _, written in plan:
        path.write_text(written, encoding="utf-8")
    return [f"{path.relative_to(root)}: {held} -> {version}" for path, held, _ in plan]


def sync(root: Path = ROOT) -> list[str]:
    """Write VERSION's version into every copy; what changed, one line each."""
    version = release(root)
    return _write(root, version, _plan(root, version))


def set_release(version: str, root: Path = ROOT) -> list[str]:
    """Make ``version`` the release version: VERSION, then every copy."""
    if not RELEASE.fullmatch(version):
        raise VersionError(f"{version!r} is not a release's X.Y.Z")
    plan = _plan(root, version)
    (root / "VERSION").write_text(f"{version}\n", encoding="utf-8")
    return ["VERSION", *_write(root, version, plan)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AlphaAvatar's release version and its copies.")
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="every copy is VERSION's; exit 1 naming each not")
    check.add_argument("--tag", help="the vX.Y.Z tag being released, which must name VERSION")
    commands.add_parser("sync", help="write VERSION's version into every copy")
    chosen = commands.add_parser("set", help="write VERSION, then every copy")
    chosen.add_argument("version", metavar="X.Y.Z")
    args = parser.parse_args(argv)

    if args.command == "check":
        found = problems(ROOT, args.tag)
        for problem in found:
            print(problem, file=sys.stderr)
        if found:
            return 1
        tag = f", tag {args.tag}" if args.tag else ""
        count = len(_members(ROOT))
        copies = (
            f", {count} packages and the App" if (ROOT / APP).exists() else f" and {count} packages"
        )
        print(f"Version {release(ROOT)}: VERSION{copies} agree{tag}.")
        return 0
    try:
        changed = sync(ROOT) if args.command == "sync" else set_release(args.version, ROOT)
    except (OSError, VersionError) as error:
        print(error, file=sys.stderr)
        return 1
    print(
        "\n".join(f"wrote {line}" for line in changed)
        or f"Version {release(ROOT)}: no copy changed."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
