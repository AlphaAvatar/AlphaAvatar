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

import re
from typing import TYPE_CHECKING

from .reading import ConfigReferenceError

if TYPE_CHECKING:
    from pathlib import Path

    from alphaavatar.host.workspace import ApplicationPaths


NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


PROFILE = re.compile(rf"{NAME.pattern}(?:/{NAME.pattern})*")


NAMING = "1-64 lowercase letters, digits, '-' or '_', starting with a letter or digit"


def check_bundle_name(name: str) -> str:
    """A bundle's name: one of a fixed alphabet (``NAMING``), never a path. A bundle is stored
    as ``configs/bundles/<name>.yaml`` in the application home; explicit configuration files
    keep their own path rules."""
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise ConfigReferenceError(f"Bundle names use {NAMING}")
    return name


def bundle_path(paths: ApplicationPaths, name: str) -> Path:
    return paths.configs.bundles_dir / f"{check_bundle_name(name)}.yaml"


def profile_path(paths: ApplicationPaths, name: str) -> Path:
    *directories, leaf = name.split("/")
    return paths.configs.profiles_dir.joinpath(*directories, f"{leaf}.yaml")


def check_inside(paths: ApplicationPaths, path: Path, directory: Path, label: str) -> None:
    """A named file's real location stays in its directory, itself in the real home.

    Resolving both sides keeps a home reached through an alias valid.
    """
    real, boundary = path.resolve(), directory.resolve()
    if not (real.is_relative_to(boundary) and boundary.is_relative_to(paths.root.resolve())):
        raise ConfigReferenceError(f"{label}: {path} resolves outside {directory} to {real}")
