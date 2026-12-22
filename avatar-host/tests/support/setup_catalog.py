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


def catalog_plugins(keys: list[str]) -> dict[str, dict[str, str]]:
    """By capability type and name, the requirement installing each implementation the
    catalog's distributions declare: the one with the extra named after it, if any."""
    from alphaavatar.agents.runtime.plugin import AvatarModule

    found: dict[str, dict[str, str]] = {}
    for module in AvatarModule:
        for entry in metadata.entry_points(group=module.group):
            name = canonicalize_name(entry.dist.name)
            if name in keys:
                extra = f"{name}[{canonicalize_name(entry.name)}]"
                found.setdefault(module.value, {})[entry.name] = extra if extra in keys else name
    return found


def catalog_modules() -> dict[str, dict[str, str]]:
    """The module each implementation's entry point names, by capability type and name."""
    from alphaavatar.agents.runtime.plugin import AvatarModule

    return {
        module.value: {entry.name: entry.module for entry in found}
        for module in AvatarModule
        if (found := metadata.entry_points(group=module.group))
    }
