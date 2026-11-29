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

if TYPE_CHECKING:
    from collections.abc import Mapping

    from .base import SessionBackend
    from .session_config import SessionConfig


def validate_session_config(config: SessionConfig) -> None:
    if config.backend != "livekit":
        raise ValueError(f"Unsupported RTC backend: {config.backend!r}")

    from .livekit.livekit_config import LiveKitConfig

    LiveKitConfig.model_validate(config.init_config)


def check_session_credentials(config: SessionConfig, env: Mapping[str, str]) -> None:
    """The selected backend's credentials in ``env``, as start would read them: present and
    well formed. Offline: nothing is contacted, and only their names appear in an error."""
    validate_session_config(config)
    from .livekit.livekit_config import LiveKitCredentials

    LiveKitCredentials.from_env(env)


def create_session_backend(config: SessionConfig) -> SessionBackend:
    validate_session_config(config)
    from .livekit.backend import LiveKitBackend
    from .livekit.livekit_config import LiveKitConfig

    return LiveKitBackend(LiveKitConfig.model_validate(config.init_config))
