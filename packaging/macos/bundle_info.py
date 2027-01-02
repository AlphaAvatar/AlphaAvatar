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
"""The macOS application's build information, as build.sh writes it and notarize.sh checks it
(standard library only: build.sh runs it with the bundle's Python, notarize.sh with the Mac's).

  bundle_info.py plist TEMPLATE OUT --bundle-id ID --version X.Y.Z --build N
  bundle_info.py check APP MANIFEST [--archive NAME]

``plist`` writes the application's Info.plist from its template and checks what it wrote: the
version (CFBundleShortVersionString) is the release's three numbers; the build number
(CFBundleVersion) is one to three period-separated integers, as Apple requires, which each
distributed build raises (build.sh: the commit's time, unless given). The commit is not in it:
the manifest keeps it. ``check`` says whether a built application is the build its manifest
describes: the same build number, version and identifier (and, given its archive's name, that
the name is the manifest's build ID's).
"""

from __future__ import annotations

import argparse
import json
import plistlib
import re
import sys
from pathlib import Path

VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
BUILD = re.compile(r"[0-9]+(\.[0-9]+){0,2}")
BUILD_LENGTH = 18  # Apple's limit for CFBundleVersion


class BuildInfoError(Exception):
    pass


def checked(info: dict, bundle_id: str, version: str, build: str) -> None:
    """The keys Apple reads, as this build has them."""
    if not VERSION.fullmatch(version):
        raise BuildInfoError(f"version {version!r} is not three numbers (X.Y.Z)")
    if not BUILD.fullmatch(build) or len(build) > BUILD_LENGTH:
        raise BuildInfoError(
            f"build number {build!r} is not one to three period-separated integers"
            f" of at most {BUILD_LENGTH} characters"
        )
    expected = {
        "CFBundleIdentifier": bundle_id,
        "CFBundleShortVersionString": version,
        "CFBundleVersion": build,
    }
    for key, value in expected.items():
        if info.get(key) != value:
            raise BuildInfoError(f"{key} is {info.get(key)!r}, not {value!r}")


def write_plist(template: Path, out: Path, *, bundle_id: str, version: str, build: str) -> None:
    text = template.read_text(encoding="utf-8")
    for placeholder, value in (
        ("@BUNDLE_ID@", bundle_id),
        ("@VERSION@", version),
        ("@BUILD@", build),
    ):
        text = text.replace(placeholder, value)
    info = plistlib.loads(text.encode("utf-8"))
    checked(info, bundle_id, version, build)
    out.write_text(text, encoding="utf-8")


def icon_checked(app: Path, info: dict) -> None:
    """The icon the Info.plist names is in the bundle's resources, a classic icon file."""
    named = info.get("CFBundleIconFile")
    if not isinstance(named, str) or not named:
        raise BuildInfoError("CFBundleIconFile names no icon")
    path = app / "Contents" / "Resources" / (named if named.endswith(".icns") else f"{named}.icns")
    if not path.is_file() or path.read_bytes()[:4] != b"icns":
        raise BuildInfoError(f"CFBundleIconFile names {named!r}, not an icon file in the bundle")


def check_app(app: Path, manifest: Path, archive: str | None = None) -> None:
    described = json.loads(manifest.read_text(encoding="utf-8"))
    with (app / "Contents" / "Info.plist").open("rb") as file:
        info = plistlib.load(file)
    checked(info, described["bundle_id"], described["version"], described["build_number"])
    icon_checked(app, info)
    named = f"AlphaAvatar-{described['id']}-macos-arm64.zip"
    if archive is not None and archive != named:
        raise BuildInfoError(f"the archive is {archive!r}, not {named!r}")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="bundle_info.py")
    commands = parser.add_subparsers(dest="command", required=True)
    plist = commands.add_parser("plist")
    plist.add_argument("template", type=Path)
    plist.add_argument("out", type=Path)
    plist.add_argument("--bundle-id", required=True)
    plist.add_argument("--version", required=True)
    plist.add_argument("--build", required=True)
    check = commands.add_parser("check")
    check.add_argument("app", type=Path)
    check.add_argument("manifest", type=Path)
    check.add_argument("--archive")
    args = parser.parse_args(argv)
    try:
        if args.command == "plist":
            write_plist(
                args.template,
                args.out,
                bundle_id=args.bundle_id,
                version=args.version,
                build=args.build,
            )
        else:
            check_app(args.app, args.manifest, args.archive)
    except (BuildInfoError, KeyError, ValueError, OSError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
