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

from ..base import SessionPlugin

if TYPE_CHECKING:
    from collections.abc import Mapping

    from alphaavatar.agents.configs.schemas import CredentialNeed
    from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress
    from alphaavatar.host.configs.credentials.sign_in import SignInProvider

    from .backend import LiveKitBackend
    from .livekit_config import LiveKitConfig


class LiveKitSessionPlugin(SessionPlugin):
    """Sessions through LiveKit rooms; its client library is its package's ``livekit`` extra,
    imported only by the backend it makes."""

    @property
    def settings(self) -> type[LiveKitConfig]:
        from .livekit_config import LiveKitConfig

        return LiveKitConfig

    def credentials(self) -> tuple[CredentialNeed, ...]:
        from .livekit_config import livekit_credentials

        return livekit_credentials()

    def check_credentials(self, env: Mapping[str, str]) -> None:
        from .livekit_config import LiveKitCredentials

        LiveKitCredentials.from_env(env)

    def create(self, settings: LiveKitConfig) -> LiveKitBackend:
        from .backend import LiveKitBackend

        return LiveKitBackend(settings)

    def sign_ins(self) -> tuple[SignInProvider, ...]:
        from .cloud import LiveKitCloud

        return (LiveKitCloud(),)

    def remote_services(self, env: Mapping[str, str]) -> tuple[ServiceAddress, ...]:
        """Its server, as ``LIVEKIT_URL`` names it: a credential itself, never shown."""
        from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress

        from .livekit_config import LiveKitCredentials

        try:
            url = LiveKitCredentials.from_env(env).url
        except ValueError:
            return ()  # Its credentials' check says what is missing
        return (ServiceAddress("LiveKit", url, secret=True),)
