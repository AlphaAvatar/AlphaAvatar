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
"""``scripts/maintenance/version.py``: VERSION, and each package's copy of it."""

from __future__ import annotations

import importlib.util
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "maintenance" / "version.py"
spec = importlib.util.spec_from_file_location("release_version", SCRIPT)
version = importlib.util.module_from_spec(spec)
spec.loader.exec_module(version)

# A member's version file: a copy of VERSION's, among lines the tool leaves as they are.
COPY = '# A header.\n__version__ = "{}"\nDISTRIBUTION = "alpha-avatar-{}"\n'


# The App's package.json as npm and pnpm write it: its version among keys the tool leaves alone.
APP = '{{\n  "name": "alphaavatar-app",\n  "version": "{}",\n  "dependencies": {{\n    "zod": "~4.6.7"\n  }}\n}}\n'


def workspace(
    root: Path, release: str = "0.6.9", copies: dict[str, str] | None = None, app: str | None = None
) -> Path:
    """A workspace as the repository lays one out: VERSION, members under two patterns, and
    the App's package.json when ``app`` gives its text."""
    copies = copies or {"core": release, "plugins/memory": release}
    members = '["core", "plugins/*"]'
    (root / "pyproject.toml").write_text(f"[tool.uv.workspace]\nmembers = {members}\n")
    (root / "VERSION").write_text(f"{release}\n")
    for member, held in copies.items():
        name = member.rsplit("/", 1)[-1]
        package = root / member / "alphaavatar" / name
        package.mkdir(parents=True)
        (package / "version.py").write_text(COPY.format(held, name))
        hatch = f'[tool.hatch.version]\npath = "alphaavatar/{name}/version.py"\n'
        (root / member / "pyproject.toml").write_text(hatch)
    if app is not None:
        (root / "avatar-app").mkdir()
        (root / "avatar-app" / "package.json").write_text(app)
    return root


def test_the_repository_holds_one_release_version():
    assert version.problems(ROOT) == []
    assert version.release(ROOT) == (ROOT / "VERSION").read_text().strip()
    # The App's copy is one of them.
    assert version._app_copy(ROOT, version.release(ROOT))[2] == version.release(ROOT)


def test_a_copy_that_differs_fails_the_check_by_name_and_sync_writes_its_line_alone(tmp_path):
    root = workspace(tmp_path, copies={"core": "0.6.9", "plugins/memory": "0.6.8"})
    assert version.problems(root) == [
        "plugins/memory/alphaavatar/memory/version.py: __version__ '0.6.8', not '0.6.9'"
    ]

    assert version.sync(root) == ["plugins/memory/alphaavatar/memory/version.py: 0.6.8 -> 0.6.9"]
    written = root / "plugins/memory/alphaavatar/memory/version.py"
    assert written.read_text() == COPY.format("0.6.9", "memory")
    assert version.problems(root) == []
    assert version.sync(root) == []


def test_set_writes_the_version_file_and_every_copy(tmp_path):
    root = workspace(tmp_path)
    assert version.set_release("0.7.0", root) == [
        "VERSION",
        "core/alphaavatar/core/version.py: 0.6.9 -> 0.7.0",
        "plugins/memory/alphaavatar/memory/version.py: 0.6.9 -> 0.7.0",
    ]
    assert (root / "VERSION").read_text() == "0.7.0\n"
    assert version.problems(root) == []


@pytest.mark.parametrize("given", ["0.7", "v0.7.0", "0.07.0", "0.7.0rc1", "0.7.0 ", ""])
def test_only_a_release_x_y_z_is_set_or_read(tmp_path, given):
    root = workspace(tmp_path)
    with pytest.raises(version.VersionError):
        version.set_release(given, root)
    assert (root / "VERSION").read_text() == "0.6.9\n"

    (root / "VERSION").write_text(f"{given}\n")
    assert version.problems(root) == [
        f"VERSION: expected one line X.Y.Z, found {given + chr(10)!r}"
    ]


@pytest.mark.parametrize("text", ["0.6.9", "0.6.9\n\n", "0.6.9\r\n"])
def test_the_version_file_is_one_line(tmp_path, text):
    root = workspace(tmp_path)
    (root / "VERSION").write_text(text, newline="")
    assert version.problems(root) == [f"VERSION: expected one line X.Y.Z, found {text!r}"]


def test_a_tag_releases_the_version_file_s_version_alone(tmp_path):
    root = workspace(tmp_path)
    assert version.problems(root, "v0.6.9") == []
    assert version.problems(root, "v0.7.0") == ["tag v0.7.0: VERSION is 0.6.9, released by v0.6.9"]
    assert version.problems(root, "0.6.9") == ["tag 0.6.9: VERSION is 0.6.9, released by v0.6.9"]


# Version files sync cannot write, and what says so. Each holds 0.6.8, which sync and set rewrite.
NOT_ONE_LINE = "not one `__version__ = "
UNWRITABLE = {
    "single quotes": ("__version__ = '0.6.8'\n", NOT_ONE_LINE),
    "two assignments": ("__version__ = \"0.6.8\"\n__version__ = '0.6.8'\n", NOT_ONE_LINE),
    # The version the package then runs as is not what its metadata says.
    "annotated too": ('__version__ = "0.6.8"\n__version__: str = "0.6.8"\n', NOT_ONE_LINE),
    "augmented too": ('__version__ = "0.6.8"\n__version__ += ".post1"\n', NOT_ONE_LINE),
    # hatchling reads the package's version from the first of these lines.
    "another version line first": ('VERSION = "0.6.8"\n__version__ = "0.6.8"\n', NOT_ONE_LINE),
    # A string's line like it, before the assignment (which hatchling then reads) or after.
    "an example before it": (
        '"""Version assignment example:\n__version__ = "0.6.8"\n"""\n__version__ = "0.6.8"\n',
        NOT_ONE_LINE,
    ),
    "an example after it": (
        '__version__ = "0.6.8"\n"""Version assignment example:\n__version__ = "0.6.8"\n"""\n',
        NOT_ONE_LINE,
    ),
    "its line in a string alone": (
        "'''\n__version__ = \"0.6.8\"\n'''\n__version__ = (\"0.6.8\")\n",
        NOT_ONE_LINE,
    ),
    "a syntax error": ('__version__ = "0.6.8"\ndef (\n', r"version unreadable \(SyntaxError\)"),
    "no version": ('VERSION = "0.6.8"\n', "__version__ missing"),
}


@pytest.mark.parametrize(("text", "said"), UNWRITABLE.values(), ids=UNWRITABLE)
def test_nothing_is_written_unless_every_copy_can_be(tmp_path, text, said):
    # The last member's: sync and set would otherwise have written VERSION and core's first.
    root = workspace(tmp_path, copies={"core": "0.6.8", "plugins/memory": "0.6.8"})
    (root / "plugins/memory/alphaavatar/memory/version.py").write_text(text)
    files = {path: path.read_bytes() for path in root.rglob("*") if path.is_file()}

    for change in (lambda: version.sync(root), lambda: version.set_release("0.7.0", root)):
        with pytest.raises(version.VersionError, match=said):
            change()
        assert {path: path.read_bytes() for path in root.rglob("*") if path.is_file()} == files

    # The check says so too, before a release has to sync.
    core, memory = version.problems(root)
    assert core == "core/alphaavatar/core/version.py: __version__ '0.6.8', not '0.6.9'"
    assert re.search(said, memory) and memory.startswith("plugins/memory")


# Copies whose __version__ is VERSION's, in a form the check names all the same.
HOLDING = {
    "single quotes": "__version__ = '0.6.9'\n",  # set could not write it
    # The package's version is the example's, 0.6.8, though it runs as 0.6.9.
    "an example before it": (
        '"""Version assignment example:\n__version__ = "0.6.8"\n"""\n__version__ = "0.6.9"\n'
    ),
    "its line in a string alone": (
        '"""Version assignment example:\n__version__ = "0.6.8"\n"""\n__version__ = ("0.6.9")\n'
    ),
}


@pytest.mark.parametrize("text", HOLDING.values(), ids=HOLDING)
def test_the_check_names_a_copy_in_another_form_though_it_runs_as_version(tmp_path, text):
    root = workspace(tmp_path)
    (root / "core/alphaavatar/core/version.py").write_text(text)
    [found] = version.problems(root)
    assert found.startswith(f"core/alphaavatar/core/version.py: {NOT_ONE_LINE}")


def test_the_command_exits_1_naming_what_differs():
    run = [sys.executable, "-I", str(SCRIPT), "check"]
    done = subprocess.run(run, capture_output=True, text=True, check=False)
    assert done.returncode == 0
    release, count = version.release(ROOT), len(version._members(ROOT))
    assert done.stdout == f"Version {release}: VERSION, {count} packages and the App agree.\n"

    done = subprocess.run([*run, "--tag", "v0.0.1"], capture_output=True, text=True, check=False)
    assert done.returncode == 1
    assert done.stderr == f"tag v0.0.1: VERSION is {release}, released by v{release}\n"


def test_the_app_copy_is_checked_and_sync_writes_its_version_line_alone(tmp_path):
    root = workspace(tmp_path, app=APP.format("0.6.8"))
    assert version.problems(root) == ["avatar-app/package.json: version '0.6.8', not '0.6.9'"]

    assert version.sync(root) == ["avatar-app/package.json: 0.6.8 -> 0.6.9"]
    assert (root / "avatar-app" / "package.json").read_text() == APP.format("0.6.9")
    assert version.problems(root) == []

    assert version.set_release("0.7.0", root)[-1] == "avatar-app/package.json: 0.6.9 -> 0.7.0"
    assert (root / "avatar-app" / "package.json").read_text() == APP.format("0.7.0")


# App package.json files sync cannot write, and what says so. Each holds 0.6.8 or none.
APP_UNWRITABLE = {
    "not JSON": ('{"version": "0.6.8",\n', r"version unreadable \(JSONDecodeError\)"),
    "not an object": ('["0.6.8"]\n', "not one top-level"),
    "no version": ('{\n  "name": "alphaavatar-app"\n}\n', "not one top-level"),
    "a number": ('{\n  "version": 6,\n  "name": "x"\n}\n', "not one top-level"),
    "a nested version alone": (
        '{\n  "name": "x",\n  "engines": {\n  "version": "0.6.8"\n  }\n}\n',
        "not one top-level",
    ),
    "two top-level versions": (
        '{\n  "version": "0.6.8",\n  "version": "0.6.8"\n}\n',
        "not one top-level",
    ),
}


@pytest.mark.parametrize(("text", "said"), APP_UNWRITABLE.values(), ids=APP_UNWRITABLE)
def test_nothing_is_written_unless_the_app_copy_can_be_too(tmp_path, text, said):
    # The packages' copies differ as well: sync and set would otherwise have written them first.
    root = workspace(tmp_path, copies={"core": "0.6.8", "plugins/memory": "0.6.8"}, app=text)
    files = {path: path.read_bytes() for path in root.rglob("*") if path.is_file()}

    for change in (lambda: version.sync(root), lambda: version.set_release("0.7.0", root)):
        with pytest.raises(version.VersionError, match=said):
            change()
        assert {path: path.read_bytes() for path in root.rglob("*") if path.is_file()} == files

    assert re.search(said, version.problems(root)[-1])


def test_a_workspace_without_the_app_has_no_app_copy(tmp_path):
    root = workspace(tmp_path)
    assert version._app_copy(root, "0.6.9") is None
    assert version.problems(root) == []


# Layouts sync writes all the same: the top-level member is found by the JSON's structure, and
# its value is the only text changed. Each pair holds 0.6.8, then 0.6.9.
NESTED_AT_THE_TOP_INDENT = (
    '{{\n  "name": "x", "version": "{}",\n  "engines": {{\n  "version": "{}"\n  }}\n}}\n'
)
APP_WRITABLE = {
    "on one line": ('{"name": "x", "version": "0.6.8"}\n', '{"name": "x", "version": "0.6.9"}\n'),
    "a nested version first": (
        '{\n  "engines": {"version": "0.6.8"},\n  "version": "0.6.8"\n}\n',
        '{\n  "engines": {"version": "0.6.8"},\n  "version": "0.6.9"\n}\n',
    ),
    "a nested version at the top level's indentation": (
        NESTED_AT_THE_TOP_INDENT.format("0.6.8", "0.6.8"),
        NESTED_AT_THE_TOP_INDENT.format("0.6.9", "0.6.8"),
    ),
    "an escaped value": ('{\n  "version": "0.6\\u002e8"\n}\n', '{\n  "version": "0.6.9"\n}\n'),
}


@pytest.mark.parametrize(("held", "written"), APP_WRITABLE.values(), ids=APP_WRITABLE)
def test_the_app_copy_is_found_by_the_json_structure_not_its_layout(tmp_path, held, written):
    root = workspace(tmp_path, app=held)
    assert version.problems(root) == ["avatar-app/package.json: version '0.6.8', not '0.6.9'"]

    assert version.sync(root) == ["avatar-app/package.json: 0.6.8 -> 0.6.9"]
    assert (root / "avatar-app" / "package.json").read_text() == written
    assert version.problems(root) == []


def test_a_nested_version_equal_to_the_release_does_not_stand_for_the_top_level_one(tmp_path):
    # Review of f20e8dc: the check passed and sync wrote nothing, as the nested member matched;
    # only set failed. The top-level member is the copy, wherever its line is.
    root = workspace(tmp_path, app=NESTED_AT_THE_TOP_INDENT.format("0.6.9", "0.6.9"))
    assert version.problems(root) == []
    assert version.sync(root) == []

    assert version.set_release("0.7.0", root)[-1] == "avatar-app/package.json: 0.6.9 -> 0.7.0"
    written = (root / "avatar-app" / "package.json").read_text()
    assert written == NESTED_AT_THE_TOP_INDENT.format("0.7.0", "0.6.9")
    assert version.problems(root) == []

    # And a top-level version that differs is named, though a nested one matches.
    (root / "avatar-app" / "package.json").write_text(
        NESTED_AT_THE_TOP_INDENT.format("0.6.9", "0.7.0")
    )
    assert version.problems(root) == ["avatar-app/package.json: version '0.6.9', not '0.7.0'"]


PODSPEC = """require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', '..', '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'Transport'
  s.version        = {version}
end
"""


@pytest.mark.parametrize(
    ("held", "said"),
    [
        ("package['version']", None),
        ("'1.0.0'", "s.version is not package['version']"),
        ("'0.6.9'", "s.version is not package['version']"),  # The release, but held: it would drift
    ],
)
def test_a_native_module_s_podspec_reads_the_app_s_version_never_holds_one(tmp_path, held, said):
    root = workspace(tmp_path, app=APP.format("0.6.9"))
    module = root / "avatar-app" / "modules" / "transport" / "ios"
    module.mkdir(parents=True)
    (module / "Transport.podspec").write_text(PODSPEC.format(version=held))
    found = version.problems(root)
    assert found == (
        []
        if said is None
        else [f"avatar-app/modules/transport/ios/Transport.podspec: {said}, the App's package.json"]
    )

    # Reading another file's version is not the App's either.
    (module / "Transport.podspec").write_text(
        PODSPEC.format(version="package['version']").replace("'package.json'", "'other.json'")
    )
    assert len(version.problems(root)) == 1


def test_the_repository_s_podspecs_read_the_app_s_version():
    assert list(ROOT.glob(version.PODSPECS))
    assert version._podspec_problems(ROOT) == []
