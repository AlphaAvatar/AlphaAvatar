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
"""packaging/macos/notarize.sh with stand-ins for Apple's commands (no notary credential, no
Mac): a build directory given relative or absolute is found as given; the archive is replaced
only by a new one made and checked first (an application that is not the build its manifest
describes included), so a failure leaves the build as it was."""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "packaging/macos/notarize.sh"
INFO = ROOT / "packaging/macos/bundle_info.py"
TEMPLATE = ROOT / "packaging/macos/Info.plist"
NAME = "AlphaAvatar-0.7.0-test-macos-arm64.zip"
MANIFEST = "alphaavatar-macos-arm64.manifest.json"

# Apple's commands as the script uses them, standing in: ditto (zip and unzip, keeping the
# parent), xcrun notarytool (a submission noted) and stapler (a ticket file in the bundle),
# spctl and codesign (passing), shasum (sha256sum).
DITTO = r"""#!/usr/bin/env python3
import os, sys, zipfile
from pathlib import Path
args = [a for a in sys.argv[1:] if a not in ("-k", "--keepParent", "--sequesterRsrc")]
mode, source, target = args[0], Path(args[1]), Path(args[2])
if mode == "-x":
    with zipfile.ZipFile(source) as archive:
        archive.extractall(target)
elif mode == "-c":
    if os.environ.get("DITTO_FAIL_CREATE") == "1":
        target.write_bytes(b"partial")
        sys.exit(1)
    with zipfile.ZipFile(target, "w") as archive:
        for path in sorted(source.rglob("*")):
            archive.write(path, Path(source.name) / path.relative_to(source))
"""
XCRUN = r"""#!/bin/sh
case "$1 $2" in
  "notarytool submit") echo "$3" >> "$NOTARY_LOG" ;;
  "stapler staple") echo stapled > "$3/Contents/ticket" ;;
  "stapler validate") test -f "$3/Contents/ticket" ;;
  *) exit 2 ;;
esac
"""
PASS = "#!/bin/sh\nexit 0\n"
SHASUM = '#!/bin/sh\nshift 2\nexec sha256sum "$@"\n'


def tool(directory: Path, name: str, text: str) -> None:
    path = directory / name
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


@pytest.fixture
def stand_ins(tmp_path: Path) -> Path:
    tools = tmp_path / "bin"
    tools.mkdir()
    for name, text in (
        ("ditto", DITTO),
        ("xcrun", XCRUN),
        ("spctl", PASS),
        ("codesign", PASS),
        ("shasum", SHASUM),
    ):
        tool(tools, name, text)
    return tools


def build(directory: Path, *, built_as: str = "1765100000") -> bytes:
    """A build directory as build.sh leaves it: the archive (its application's Info.plist written
    from the template, as build number ``built_as``), its manifest and their sums."""
    directory.mkdir(parents=True)
    app = directory.parent / "staging" / "AlphaAvatar.app" / "Contents"
    (app / "Resources").mkdir(parents=True)
    shutil.copy(ROOT / "packaging/macos/Resources/AlphaAvatar.icns", app / "Resources")
    subprocess.run(
        [
            "python3",
            "-I",
            str(INFO),
            "plist",
            str(TEMPLATE),
            str(app / "Info.plist"),
            "--bundle-id",
            "ai.alphaavatar.app.dev",
            "--version",
            "0.7.0",
            "--build",
            built_as,
        ],
        check=True,
    )
    with zipfile.ZipFile(directory / NAME, "w") as archive:
        for path in sorted((directory.parent / "staging").rglob("*")):
            archive.write(path, path.relative_to(directory.parent / "staging"))
    shutil.rmtree(directory.parent / "staging")
    manifest = {
        "id": "0.7.0-test",
        "version": "0.7.0",
        "build_number": "1765100000",
        "commit": "0" * 40,
        "bundle_id": "ai.alphaavatar.app.dev",
    }
    (directory / MANIFEST).write_text(json.dumps(manifest) + "\n")
    sums = subprocess.run(
        ["sha256sum", NAME, MANIFEST], cwd=directory, capture_output=True, text=True, check=True
    )
    (directory / "SHA256SUMS").write_text(sums.stdout)
    return (directory / NAME).read_bytes()


def run(
    arguments: list[str], cwd: Path, tools: Path, **more: str
) -> subprocess.CompletedProcess[str]:
    environment = {
        **os.environ,
        "PATH": f"{tools}:{os.environ['PATH']}",
        "NOTARY_KEY_PATH": str(cwd / "key.p8"),
        "NOTARY_KEY_ID": "SYNTHETICID",
        "NOTARY_ISSUER": "synthetic-issuer",
        "NOTARY_LOG": str(cwd / "notary.log"),
        **more,
    }
    return subprocess.run(
        ["bash", str(SCRIPT), *arguments],
        cwd=cwd,
        env=environment,
        capture_output=True,
        text=True,
        timeout=60,
    )


def stapled(archive: Path) -> bool:
    with zipfile.ZipFile(archive) as opened:
        return "AlphaAvatar.app/Contents/ticket" in opened.namelist()


def sums_match(directory: Path) -> bool:
    checked = subprocess.run(
        ["sha256sum", "-c", "SHA256SUMS"], cwd=directory, capture_output=True, text=True
    )
    return checked.returncode == 0


@pytest.mark.parametrize("relative", [True, False])
def test_the_build_given_relative_or_absolute_is_stapled_and_its_sums_follow(
    tmp_path, stand_ins, relative
):
    built = tmp_path / "dist" / "macos"
    build(built)
    result = run(["dist/macos" if relative else str(built)], tmp_path, stand_ins)
    assert result.returncode == 0, result.stderr
    assert stapled(built / NAME)
    assert sums_match(built)
    assert sorted(path.name for path in built.iterdir()) == sorted([NAME, MANIFEST, "SHA256SUMS"])
    assert (tmp_path / "notary.log").read_text().strip().endswith(NAME)


def test_a_new_archive_that_cannot_be_made_leaves_the_build_as_it_was(tmp_path, stand_ins):
    built = tmp_path / "dist" / "macos"
    before = build(built)
    sums = (built / "SHA256SUMS").read_text()
    result = run(["dist/macos"], tmp_path, stand_ins, DITTO_FAIL_CREATE="1")
    assert result.returncode != 0
    assert (built / NAME).read_bytes() == before
    assert (built / "SHA256SUMS").read_text() == sums
    assert sorted(path.name for path in built.iterdir()) == sorted([NAME, MANIFEST, "SHA256SUMS"])


def test_an_application_that_is_not_the_build_its_manifest_describes_is_refused_and_kept(
    tmp_path, stand_ins
):
    built = tmp_path / "dist" / "macos"
    before = build(built, built_as="1765099999")  # Another build's number than the manifest's
    result = run(["dist/macos"], tmp_path, stand_ins)
    assert result.returncode != 0
    assert "CFBundleVersion" in result.stderr
    assert (built / NAME).read_bytes() == before
    assert sorted(path.name for path in built.iterdir()) == sorted([NAME, MANIFEST, "SHA256SUMS"])


def test_without_notary_credentials_nothing_is_touched(tmp_path, stand_ins):
    built = tmp_path / "dist" / "macos"
    before = build(built)
    result = run(["dist/macos"], tmp_path, stand_ins, NOTARY_KEY_PATH="")
    assert result.returncode == 0 and "not notarized" in result.stdout
    assert (built / NAME).read_bytes() == before
    assert not (tmp_path / "notary.log").exists()
