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
"""packaging/macos/bundle_info.py (review of c9637225, item 5): the application's Info.plist as
build.sh writes it from its template, its build number (CFBundleVersion) one to three
period-separated integers as Apple requires, never the commit; and a built application checked
against its manifest, as build.sh and notarize.sh check it."""

from __future__ import annotations

import json
import plistlib
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
INFO = ROOT / "packaging/macos/bundle_info.py"
TEMPLATE = ROOT / "packaging/macos/Info.plist"
BUNDLE_ID = "ai.alphaavatar.app.dev"


def info(*arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["python3", "-I", str(INFO), *arguments], capture_output=True, text=True, timeout=30
    )


def written(out: Path, version: str, build: str) -> subprocess.CompletedProcess[str]:
    return info(
        "plist",
        str(TEMPLATE),
        str(out),
        "--bundle-id",
        BUNDLE_ID,
        "--version",
        version,
        "--build",
        build,
    )


def commit_time() -> str:
    """build.sh's default build number: the commit's time."""
    return subprocess.run(
        ["git", "log", "-1", "--format=%ct"], cwd=ROOT, capture_output=True, text=True, check=True
    ).stdout.strip()


@pytest.mark.parametrize("build", ["1765100000", "2026.12.8", "7", None])
def test_the_template_is_written_with_a_numeric_build_number_and_the_release_version(
    tmp_path, build
):
    build = build or commit_time()
    out = tmp_path / "Info.plist"
    result = written(out, "0.7.0", build)
    assert result.returncode == 0, result.stderr
    with out.open("rb") as file:
        plist = plistlib.load(file)
    assert plist["CFBundleVersion"] == build
    assert plist["CFBundleShortVersionString"] == "0.7.0"
    assert plist["CFBundleIdentifier"] == BUNDLE_ID
    assert "@" not in out.read_text()


@pytest.mark.parametrize(
    "build",
    [
        "0.7.0-c9637225f561",  # The build ID (version and commit) it once was
        "1.2.3.4",
        "12ab",
        "",
        "1" * 19,
        "-1",
    ],
)
def test_a_build_number_apple_refuses_is_refused_and_nothing_written(tmp_path, build):
    out = tmp_path / "Info.plist"
    result = written(out, "0.7.0", build)
    assert result.returncode != 0
    assert "build number" in result.stderr
    assert not out.exists()


def test_a_version_not_three_numbers_is_refused(tmp_path):
    result = written(tmp_path / "Info.plist", "0.7.0-dev", "1765100000")
    assert result.returncode != 0 and "version" in result.stderr


def app_and_manifest(tmp_path: Path, icon: bool = True, **manifest: str) -> tuple[Path, Path]:
    app = tmp_path / "AlphaAvatar.app"
    (app / "Contents" / "Resources").mkdir(parents=True)
    assert written(app / "Contents" / "Info.plist", "0.7.0", "1765100000").returncode == 0
    if icon:
        shutil.copy(ROOT / "packaging/macos/Resources/AlphaAvatar.icns", app / "Contents/Resources")
    described = {
        "id": "0.7.0-abcdef012345",
        "version": "0.7.0",
        "build_number": "1765100000",
        "bundle_id": BUNDLE_ID,
    }
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps({**described, **manifest}))
    return app, path


def test_an_application_that_is_its_manifest_s_build_passes(tmp_path):
    app, manifest = app_and_manifest(tmp_path)
    result = info(
        "check",
        str(app),
        str(manifest),
        "--archive",
        "AlphaAvatar-0.7.0-abcdef012345-macos-arm64.zip",
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("described", "said"),
    [
        ({"build_number": "1765100001"}, "CFBundleVersion"),
        ({"version": "0.7.1"}, "CFBundleShortVersionString"),
        ({"bundle_id": "ai.alphaavatar.app"}, "CFBundleIdentifier"),
    ],
)
def test_an_application_that_is_another_build_is_refused(tmp_path, described, said):
    app, manifest = app_and_manifest(tmp_path, **described)
    result = info("check", str(app), str(manifest))
    assert result.returncode != 0 and said in result.stderr


def test_an_application_without_the_icon_its_info_plist_names_is_refused(tmp_path):
    app, manifest = app_and_manifest(tmp_path, icon=False)
    result = info("check", str(app), str(manifest))
    assert result.returncode != 0 and "CFBundleIconFile" in result.stderr
    (app / "Contents/Resources/AlphaAvatar.icns").write_bytes(b"\x89PNG not an icon file")
    result = info("check", str(app), str(manifest))
    assert result.returncode != 0 and "CFBundleIconFile" in result.stderr


def test_an_archive_named_for_another_build_is_refused(tmp_path):
    app, manifest = app_and_manifest(tmp_path)
    result = info(
        "check",
        str(app),
        str(manifest),
        "--archive",
        "AlphaAvatar-0.7.0-ffffffffffff-macos-arm64.zip",
    )
    assert result.returncode != 0 and "archive" in result.stderr
