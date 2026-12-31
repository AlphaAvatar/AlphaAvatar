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

import os
from pathlib import Path
from typing import TYPE_CHECKING

from alphaavatar.host.workspace import platform_application_root, resolve_application_paths

from ..files.names import bundle_path, check_inside
from ..files.reading import ConfigReferenceError, read_overrides
from ..schemas import ConfigSource
from ..settings import read_settings

if TYPE_CHECKING:
    from collections.abc import Sequence

    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from ..schemas import Settings


def application_paths(overrides: Sequence[str] = ()) -> ApplicationPaths:
    """The home holding bundles and settings, chosen as for loading; settings never choose it."""
    from omegaconf import OmegaConf
    from omegaconf.errors import OmegaConfBaseException

    changes = read_overrides(overrides)
    try:
        home = OmegaConf.select(changes, "application.home")
    except OmegaConfBaseException:
        raise ValueError("Invalid YAML, configuration override, or interpolation") from None

    return resolve_application_paths(
        os.environ, default_root=platform_application_root(os.environ, Path.home()), home=home
    )


def is_file_argument(target: str) -> bool:
    return any(separator in target for separator in {"/", os.sep, os.altsep} - {None}) or bool(
        Path(target).suffix
    )


def select_bundle(
    paths: ApplicationPaths, target: str | None, settings: Settings | None = None
) -> ConfigSource:
    """The bundle ``target`` names in the home ``paths``, or its default bundle with none, taken
    from ``settings``, the read the credentials were loaded from, else from the settings as they
    are now. Refused when it is not there, or its real file is outside the home's bundles."""
    default = target is None
    if default:
        values = read_settings(paths) if settings is None else settings.checked()
        target = values.get("default_bundle")
        if target is None:
            raise ConfigReferenceError(
                f"No configuration given and no default bundle in {paths.settings_file}; "
                "pass a bundle name or a file, or create a bundle with "
                "`alphaavatar config init <name> --avatar-id <id>`"
            )

    path, label = bundle_path(paths, target), f"{'Default b' if default else 'B'}undle {target!r}"
    if not path.is_file():
        raise ConfigReferenceError(f"{label} does not exist: {path}")

    check_inside(paths, path, paths.configs.bundles_dir, label)
    return ConfigSource(path, target, default=default, home=paths.root)


def select_configuration(
    target: str | None, overrides: Sequence[str] = (), settings: Settings | None = None
) -> ConfigSource:
    """A path-like argument is a file, any other is a bundle name, none is the default bundle,
    each bundle in the home the overrides choose (``select_bundle``).

    The spelling alone decides: a missing bundle never falls back to a file, nor the reverse.
    ``settings`` is the read the credentials were loaded from: the default comes from the
    same one, whatever a setup commits meanwhile.
    """
    if target is not None and is_file_argument(target):
        return ConfigSource(Path(target).expanduser().absolute())
    return select_bundle(application_paths(overrides), target, settings)
