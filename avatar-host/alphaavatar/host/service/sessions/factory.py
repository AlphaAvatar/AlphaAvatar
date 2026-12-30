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

from typing import TYPE_CHECKING

from .session_config import SESSION_BACKENDS

if TYPE_CHECKING:
    from collections.abc import Mapping

    from pydantic import BaseModel

    from alphaavatar.agents.configs.schemas import CredentialNeed

    from .base import SessionBackend, SessionPlugin
    from .session_config import SessionConfig

GROUP = f"alphaavatar.{SESSION_BACKENDS}"  # The entry points session backends are declared as.


def session_backends() -> tuple[str, ...]:
    """The session backends the installed packages declare, by name."""
    from importlib.metadata import entry_points

    return tuple(sorted({entry.name for entry in entry_points(group=GROUP)}))


def session_plugin(backend: str) -> SessionPlugin:
    """The session backend ``backend`` names, as the installed package declaring it says;
    ``PluginError`` where none declares it (``missing``) or the one declaring it does not
    load, as an Avatar part's implementation is refused."""
    from importlib.metadata import entry_points

    from alphaavatar.agents.runtime.plugin import PluginError

    for entry in entry_points(group=GROUP, name=backend):
        distribution = entry.dist.name if entry.dist else None
        try:
            return entry.load()()
        except Exception as error:
            raise PluginError(
                f"{SESSION_BACKENDS} {backend!r} from {distribution} does not load: "
                f"{type(error).__name__}: {error}",
                distribution,
            ) from error
    raise PluginError(
        f"Unsupported RTC backend: {backend!r}; no installed package declares it", missing=True
    )


def session_settings(backend: str) -> type[BaseModel]:
    """The schema of the settings (``init_config``) of the session backend ``backend`` names."""
    return session_plugin(backend).settings


def session_credentials(backend: str) -> tuple[CredentialNeed, ...]:
    """What the session backend ``backend`` names reads, whatever its settings."""
    return session_plugin(backend).credentials()


def validate_session_config(config: SessionConfig) -> None:
    session_settings(config.backend).model_validate(config.init_config)


def check_session_credentials(config: SessionConfig, env: Mapping[str, str]) -> None:
    """The selected backend's credentials in ``env``, as start would read them: present and
    well formed. Offline: nothing is contacted, and only their names appear in an error."""
    plugin = session_plugin(config.backend)
    plugin.settings.model_validate(config.init_config)
    plugin.check_credentials(env)


def create_session_backend(config: SessionConfig) -> SessionBackend:
    plugin = session_plugin(config.backend)
    return plugin.create(plugin.settings.model_validate(config.init_config))
