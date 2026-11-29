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
    from alphaavatar.host.configs.application_config import ApplicationConfig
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
