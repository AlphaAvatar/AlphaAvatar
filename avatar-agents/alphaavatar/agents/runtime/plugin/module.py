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
from enum import Enum
from functools import cache
from logging import Logger
from typing import TYPE_CHECKING, Any

from pydantic import TypeAdapter

from alphaavatar.agents.configs.schemas import CredentialNeed

from .schemas import ServedProvider, ServiceAddress

if TYPE_CHECKING:
    from pydantic import BaseModel

    from alphaavatar.agents.configs.avatar_config import AvatarConfig
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.agents.runtime.inference import InferenceRunner


class AvatarModule(str, Enum):
    """Capability types, each implemented by name: ``voice.stt`` by ``openai_segment``.

    Installed packages declare implementations as entry points in the group
    ``alphaavatar.<type>``, named as configurations select them.
    """

    LOOP = "loop"
    CONTEXT = "context"

    # Provider
    PROVIDER_LLM = "provider.llm"
    PROVIDER_EMBEDDING = "provider.embedding"

    # Voice modules
    VOICE_VAD = "voice.vad"
    VOICE_STT = "voice.stt"
    VOICE_TTS = "voice.tts"

    # Interaction router modules
    ROUTER = "router"

    # Status modules
    STATUS = "status"

    # Character modules
    CHARACTER = "character"

    # Memory modules
    MEMORY = "memory"

    # Persona modules
    PERSONA = "persona"

    # tools
    DEEPRESEARCH = "tools.deepresearch"
    RAG = "tools.rag"
    MCP = "tools.mcp"

    @property
    def group(self) -> str:
        return f"alphaavatar.{self.value}"


@cache
def _adapter(kind: Any) -> TypeAdapter[Any]:
    """What validates a value as ``kind``, made once a process."""
    return TypeAdapter(kind)


def plugin_requirement(name: str, *extras: str) -> str:
    """The distribution that installs plugin ``alphaavatar.plugins.<name>``, as a requirement."""
    return f"alpha-avatar-plugins-{name}" + (f"[{','.join(extras)}]" if extras else "")


class AvatarModulePlugin(ABC):
    """An implementation's process-scoped factory, the class its entry point names; created
    instances own their runtime state."""

    def __init__(
        self, title: str, version: str, package: str, logger: Logger | None = None
    ) -> None:
        if not package:
            raise ValueError("Plugin package cannot be empty")
        self._title = title
        self._version = version
        self._package = package
        self._logger = logger

    @property
    def title(self) -> str:
        return self._title

    @property
    def version(self) -> str:
        return self._version

    @property
    def package(self) -> str:
        return self._package

    @classmethod
    def create(cls, module: AvatarModule, name: str | None, *args: Any, **kwargs: Any) -> Any:
        from .resolution import resolve_plugin

        if name is None:
            return None

        return resolve_plugin(module, name).factory.get_plugin(*args, **kwargs)

    def settings(self) -> dict[str, Any]:
        """The settings of its section it reads itself, by their keys in the section, each with
        the type it reads it as: its own (``init_config``) by their model, a mapping whose
        entries it reads by ``dict[str, <each entry's model>]``, such as MCP's ``servers``.
        Loading validates each (``read``), located under its key, before anything starts; none
        where it reads none."""
        return {}

    def read(self, key: str, value: Any) -> Any:
        """``value``, the setting ``key`` of its section, as it reads it (``settings``)."""
        return _adapter(self.settings()[key]).validate_python(value)

    def inference_runners(self, config: AvatarConfig) -> tuple[type[InferenceRunner], ...]:
        """The runners this implementation uses under ``config``, planned before any starts."""
        return ()

    def credentials(self, section: BaseModel) -> tuple[CredentialNeed, ...]:
        """The credentials it reads under ``section``, the settings selecting it (its own
        ``init_config`` among them): the variables they name, else its own defaults."""
        return ()

    def providers(self, task: ProviderTaskConfig | None = None) -> tuple[ServedProvider, ...]:
        """For a provider backend, the providers a task's ``provider`` may be set to (setup
        offers them): given ``task``, those that can serve it as its settings other than
        ``provider`` have it, whichever it names now. The one it uses is found among them by the
        name it gives (``ServedProvider.find``)."""
        return ()

    def remote_services(self, section: BaseModel) -> tuple[ServiceAddress, ...]:
        """The remote services it connects to as it runs under ``section``, the settings
        selecting it, each by its address: a server its settings name, else its own default
        (none declared by default). Only a reachability check contacts them, never with a
        credential."""
        return ()

    def task_credentials(
        self, task: ProviderTaskConfig, purpose: str
    ) -> tuple[CredentialNeed, ...]:
        """For a provider backend, what one of its tasks reads, for ``purpose``: none where the
        task gives its key (``extra.api_key``) or names a provider that cannot serve it
        (``providers``); else the variable it names (``api_key_env``), else its provider's, with
        the one read in its place. A server of one's own (``base_url``) is the key's service, not
        the provider whose API it speaks."""
        extra = task.extra
        served = ServedProvider.find(self.providers(task), task.provider)
        if served is None or served.credential is None or extra.given().get("api_key"):
            return ()

        variable = str(extra.api_key_env or served.credential)
        source = None if extra.base_url else served.title
        needs = [CredentialNeed(variable, purpose, required=served.required, source=source)]
        if served.fallback is not None and variable == served.credential:
            instead = f"{purpose} where {variable} holds none"
            needs.append(CredentialNeed(served.fallback, instead, required=False, source=source))
        return tuple(needs)

    @abstractmethod
    def get_plugin(self, *args: Any, **kwargs: Any) -> Any:
        """Construct a module instance using explicitly supplied dependencies."""
        raise NotImplementedError
