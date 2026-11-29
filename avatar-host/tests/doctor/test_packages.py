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
"""``packages.alphaavatar``: the packages' release, and the package build the Host runs from."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from alphaavatar.host.tools.doctor import doctor
from alphaavatar.host.tools.doctor.doctor import _packages
from alphaavatar.host.tools.doctor.enums import CheckStatus
from alphaavatar.host.version import __version__


def base(prefix: Path, manifest: dict | str) -> Path:
    """A base package as install.sh unpacks one into ``prefix``: its Python, manifest, catalog."""
    root = prefix / "versions" / "0.6.9-0123456789ab"
    (root / "python").mkdir(parents=True)
    share = root / "share" / "alphaavatar"
    share.mkdir(parents=True)
    (share / "catalog.json").write_text("{}")
    text = manifest if isinstance(manifest, str) else json.dumps(manifest)
    (share / "manifest.json").write_text(text)
    return root / "python"


def test_outside_a_package_build_the_packages_release_alone_is_said():
    check = _packages(None)
    assert check.status is CheckStatus.PASS
    assert check.summary.endswith(f"release {__version__}; Host requirements installed")


@pytest.mark.parametrize(
    ("release", "said"),
    [
        ("v0.6.9", "; build 0.6.9-0123456789ab (v0.6.9);"),
        (None, "; build 0.6.9-0123456789ab;"),  # A build of a commit, not of a release.
    ],
)
def test_a_package_build_is_named_as_its_manifest_names_it(tmp_path, monkeypatch, release, said):
    manifest = {"id": "0.6.9-0123456789ab", "version": "0.6.9", "release": release}
    monkeypatch.setattr(sys, "base_prefix", str(base(tmp_path, manifest)))
    check = _packages(None)
    assert check.status is CheckStatus.PASS
    assert said in check.summary


def test_a_manifest_that_does_not_read_names_no_build(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "base_prefix", str(base(tmp_path, "{not json")))
    check = _packages(None)
    assert check.status is CheckStatus.PASS
    assert "build" not in check.summary


def test_packages_from_several_releases_are_warned_about_beside_the_build(tmp_path, monkeypatch):
    manifest = {"id": "0.6.9-0123456789ab", "version": "0.6.9", "release": None}
    monkeypatch.setattr(sys, "base_prefix", str(base(tmp_path, manifest)))
    found = [
        SimpleNamespace(metadata={"Name": name}, version=version)
        for name, version in (
            ("alpha-avatar-host", "0.6.9"),
            ("alpha-avatar-plugins-memory", "0.6.8"),
        )
    ]
    monkeypatch.setattr(doctor, "metadata", SimpleNamespace(distributions=lambda: found))
    check = _packages(None)
    assert check.status is CheckStatus.WARN
    assert check.summary == "2 AlphaAvatar packages from 2 releases; build 0.6.9-0123456789ab"
    assert check.details == ("0.6.9: alpha-avatar-host", "0.6.8: alpha-avatar-plugins-memory")
