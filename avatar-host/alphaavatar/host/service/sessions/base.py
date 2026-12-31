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

from abc import ABC, abstractmethod
from typing import TYPE_CHECKING

from alphaavatar.core.lifecycle import LifecycleComponent

if TYPE_CHECKING:
    from collections.abc import Mapping

    from pydantic import BaseModel

    from alphaavatar.agents.configs.schemas import CredentialNeed
    from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress
    from alphaavatar.host.configs.application_config import ApplicationConfig
    from alphaavatar.host.configs.credentials.sign_in import SignInProvider
    from alphaavatar.host.service.execution.execution import HostExecution
    from alphaavatar.host.service.execution.manager import ExecutionManager

    from .attachment import SessionAttachment
    from .schemas import SessionContext, SessionEnd, SessionRequest


class SessionConnection(LifecycleComponent):
    """One execution's transport connection: its participant context and how it ended."""

    @property
    @abstractmethod
    def context(self) -> SessionContext: ...

    @abstractmethod
    async def wait_ended(self) -> SessionEnd: ...


class SessionBackend(ABC):
    """A transport's admission of sessions, and the connection and adapters of each one."""

    @property
    @abstractmethod
    def ready(self) -> bool: ...

    @abstractmethod
    def connection(self, request: SessionRequest) -> SessionConnection: ...

    @abstractmethod
    async def attachment(
        self, *, connection: SessionConnection, execution: HostExecution, config: ApplicationConfig
    ) -> SessionAttachment: ...

    @abstractmethod
    async def serve(self, manager: ExecutionManager, *, agent_name: str) -> None: ...

    @abstractmethod
    async def stop_accepting(self) -> None: ...

    @abstractmethod
    async def aclose(self) -> None: ...


class SessionPlugin(ABC):
    """A session backend an installed package declares, by name, as an entry point of the
    session backends' capability type (``SESSION_BACKENDS``): the schema of its settings
    (``host.rtc.init_config``), what it reads whatever they are, the backend it makes, and how
    signing in can fill what it reads. Declaring and loading it imports no client library."""

    @property
    @abstractmethod
    def settings(self) -> type[BaseModel]: ...

    @abstractmethod
    def credentials(self) -> tuple[CredentialNeed, ...]: ...

    @abstractmethod
    def check_credentials(self, env: Mapping[str, str]) -> None:
        """Its credentials in ``env``, as start reads them: present and well formed. Offline:
        nothing is contacted, and an error names them, never their values."""

    @abstractmethod
    def create(self, settings: BaseModel) -> SessionBackend: ...

    def sign_ins(self) -> tuple[SignInProvider, ...]:
        """The ways its credentials can be filled by signing in to their service instead of
        typing them (none by default); importing nothing until a sign-in asks."""
        return ()

    def remote_services(self, env: Mapping[str, str]) -> tuple[ServiceAddress, ...]:
        """The remote services its sessions connect to, each by its address, as its credentials in ``env`` name them
        (none declared by default): only a reachability check contacts them, with no
        credential; one its credentials do not give is none."""
        return ()
