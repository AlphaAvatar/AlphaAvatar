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
"""An Avatar's configuration, loaded as ``alphaavatar start`` loads it: the environment the Host
began with, the configuration it selects, its plugins and capabilities checked, its paths
prepared. Blocking: a caller runs it off the event loop."""

from __future__ import annotations

import contextlib
import os
from typing import TYPE_CHECKING

from ..configuration.files import ENVIRONMENT, files_read
from .schemas import LoadedAvatar

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from alphaavatar.host.configs.schemas import ConfigSource
    from alphaavatar.host.log.runtime import HostLog


class AvatarLoadError(Exception):
    """Why an Avatar did not start before its runtime ran: the stage, the error and the
    configuration chosen by then, if any."""

    def __init__(self, stage: str, error: BaseException, source: ConfigSource | None) -> None:
        super().__init__(f"Cannot {stage}")
        self.stage, self.error, self.source = stage, error, source


def _load(
    target: str | None,
    overrides: Sequence[str],
    logs: HostLog | None,
    environ: Mapping[str, str] | None,
) -> LoadedAvatar:
    stage, source, files = "load environment", None, {}
    try:
        if environ is not None:
            os.environ.clear()
            os.environ.update(environ)
        from alphaavatar.agents.workspace import prepare_workspace
        from alphaavatar.host.configs import (
            check_application_paths,
            check_capabilities,
            load_application,
            select_configuration,
            validate_plugin_settings,
        )
        from alphaavatar.host.configs.credentials.sources import load_environment
        from alphaavatar.host.workspace import prepare_application

        # The .env file, then the credentials setup stored, from one read of the settings.
        settings = load_environment(overrides)
        if logs is not None:
            logs.refresh_secrets()

        stage = "select application configuration"
        source = select_configuration(target, overrides, settings)  # The same read's default.
        stage = "load application configuration"
        # And the credentials it names; each file it reads, as it reads it.
        config = load_application(source, overrides, settings, files=files)
        if logs is not None:
            logs.refresh_secrets()
        stage = "validate plugin settings"
        validate_plugin_settings(config)
        stage = "check the installed capabilities"
        check_capabilities(config)  # Before anything starts: downloads belong to setup.

        stage = "prepare application paths"
        check_application_paths(config)
        prepare_application(config.paths)
        prepare_workspace(config.workspace)
    except Exception as error:
        raise AvatarLoadError(stage, error, source) from error
    return LoadedAvatar(config, source, files_read(config.paths, source, files))


def load_avatar(
    target: str | None,
    overrides: Sequence[str],
    *,
    logs: HostLog | None = None,
    environ: Mapping[str, str] | None = None,
) -> LoadedAvatar:
    """Load an Avatar's configuration as start does, and prepare its paths; ``environ`` first
    replaces the process environment, as the Host began with it, under ``ENVIRONMENT``. Each
    stage that fails says so (``AvatarLoadError``). Blocking: run it off the event loop."""
    with ENVIRONMENT if environ is not None else contextlib.nullcontext():
        return _load(target, overrides, logs, environ)
