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
its sdist builds alone. Nothing else holds the version.

    python scripts/maintenance/version.py check [--tag vX.Y.Z]
        every copy is VERSION's (and the tag names it); exit 1 naming each one that is not
    python scripts/maintenance/version.py sync    write VERSION's into every copy
    python scripts/maintenance/version.py set X.Y.Z    write VERSION, then every copy

The standard library only: CI and packaging/linux/build.sh run it before installing anything.
"""

from __future__ import annotations

import argparse
import ast
import re
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # scripts/maintenance/ in the repository root
# A release's version: what upgrade, install.sh and the release tag take, numbers without
# leading zeros, so that one tag names it.
RELEASE = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
ASSIGNMENT = re.compile(r'^__version__ = "[^"\n]*"$', re.MULTILINE)


class VersionError(Exception):
    """A version that cannot be read or written; its message says which and why."""


def _members(root: Path) -> list[Path]:
    """The workspace members, as uv's workspace lists them in the root pyproject."""
    with (root / "pyproject.toml").open("rb") as stream:
        workspace = tomllib.load(stream)["tool"]["uv"]["workspace"]
    included = {path for pattern in workspace["members"] for path in root.glob(pattern)}
    excluded = {path for pattern in workspace.get("exclude", []) for path in root.glob(pattern)}
    return sorted(included - excluded)


def _copy(member: Path) -> Path:
    """The member's version file, as hatch reads its version from it."""
    with (member / "pyproject.toml").open("rb") as stream:
        return member / tomllib.load(stream)["tool"]["hatch"]["version"]["path"]


def _held(path: Path) -> list[object]:
    """Each value the file assigns to ``__version__``."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    return [
        ast.literal_eval(node.value)
        for node in tree.body
        if isinstance(node, ast.Assign)
        and any(
            isinstance(target, ast.Name) and target.id == "__version__" for target in node.targets
        )
    ]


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
            path = _copy(member)
            held = _held(path)
        except (OSError, KeyError, SyntaxError, ValueError) as error:
            found.append(f"{member.relative_to(root)}: version unreadable ({type(error).__name__})")
            continue
        label = path.relative_to(root)
        if held != [version]:
            found.append(
                f"{label}: __version__ {', '.join(map(repr, held)) or 'missing'}, not {version!r}"
            )
    return found


def _copies(root: Path) -> list[tuple[Path, str]]:
    """Each version file and its text, once every one holds the one line sync writes: nothing
    is written unless every copy can be."""
    copies = []
    for member in _members(root):
        path = _copy(member)
        text = path.read_text(encoding="utf-8")
        if len(ASSIGNMENT.findall(text)) != 1:
            raise VersionError(
                f'{path.relative_to(root)}: no single `__version__ = "…"` line to write'
            )
        copies.append((path, text))
    return copies


def sync(root: Path = ROOT) -> list[str]:
    """Write VERSION's version into every copy; what changed, one line each."""
    version = release(root)
    changed = []
    for path, text in _copies(root):
        written = ASSIGNMENT.sub(f'__version__ = "{version}"', text)
        if written != text:
            before = ", ".join(map(str, _held(path)))
            path.write_text(written, encoding="utf-8")
            changed.append(f"{path.relative_to(root)}: {before} -> {version}")
    return changed


def set_release(version: str, root: Path = ROOT) -> list[str]:
    """Make ``version`` the release version: VERSION, then every copy."""
    if not RELEASE.fullmatch(version):
        raise VersionError(f"{version!r} is not a release's X.Y.Z")
    _copies(root)
    (root / "VERSION").write_text(f"{version}\n", encoding="utf-8")
    return ["VERSION", *sync(root)]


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
        print(f"Version {release(ROOT)}: VERSION and {len(_members(ROOT))} packages agree{tag}.")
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
