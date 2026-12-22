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
"""What a release's setup catalog offers, as packaging/linux/catalog.py builds it: the
requirements of pyproject's setup-catalog group, and the implementations their distributions
declare, read here from the installed entry points instead of the wheels."""

from __future__ import annotations

import tomllib
from importlib import metadata
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

ROOT = Path(__file__).resolve().parents[3]


def catalog_keys() -> list[str]:
    """Each requirement setup may install: a distribution alone, or with one of its extras."""
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    keys = set()
    for text in pyproject["dependency-groups"]["setup-catalog"]:
        requirement = Requirement(text)
        name = canonicalize_name(requirement.name)
        keys |= {name, *(f"{name}[{canonicalize_name(extra)}]" for extra in requirement.extras)}
    return sorted(keys)


def _declared() -> dict[str, list[metadata.EntryPoint]]:
    """Each implementation installed, by capability type: every ``alphaavatar.<type>`` entry
    point, as the catalog reads them from its wheels."""
    found: dict[str, list[metadata.EntryPoint]] = {}
    for entry in metadata.entry_points():
        if entry.group.startswith("alphaavatar."):
            found.setdefault(entry.group.removeprefix("alphaavatar."), []).append(entry)
    return found


def catalog_plugins(keys: list[str]) -> dict[str, dict[str, str]]:
    """By capability type and name, the requirement installing each implementation the
    catalog's distributions declare: the one with the extra named after it, if any."""
    found: dict[str, dict[str, str]] = {}
    for kind, entries in _declared().items():
        for entry in entries:
            name = canonicalize_name(entry.dist.name)
            if name in keys:
                extra = f"{name}[{canonicalize_name(entry.name)}]"
                found.setdefault(kind, {})[entry.name] = extra if extra in keys else name
    return found


def catalog_modules() -> dict[str, dict[str, str]]:
    """The module each implementation's entry point names, by capability type and name."""
    return {
        kind: {entry.name: entry.module for entry in entries}
        for kind, entries in _declared().items()
    }
