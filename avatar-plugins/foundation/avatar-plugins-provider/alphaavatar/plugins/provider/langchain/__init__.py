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

from dataclasses import replace
from typing import TYPE_CHECKING

from alphaavatar.agents.runtime.plugin import AvatarModulePlugin
from alphaavatar.agents.runtime.plugin.schemas import ServedProvider

from ..version import __version__

if TYPE_CHECKING:
    from alphaavatar.agents.avatar.provider.base import LLMBase, WorkerEmbeddingBase
    from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
    from alphaavatar.agents.configs.schemas import CredentialNeed

# A server of one's own with its API can stand in for it. Each with the models offered for
# its chat or embeddings; OpenRouter's are typed, by their vendor's name.
OPENAI_CHAT = ServedProvider(
    "openai",
    "OpenAI",
    "OPENAI_API_KEY",
    server=True,
    models=("gpt-5.6-luna", "gpt-4o", "gpt-4o-mini"),
    address="https://api.openai.com/v1",
)
OPENAI_EMBEDDINGS = replace(
    OPENAI_CHAT, models=("text-embedding-3-small", "text-embedding-3-large")
)
OPENROUTER = ServedProvider(
    "openrouter", "OpenRouter", "OPENROUTER_API_KEY", address="https://openrouter.ai/api/v1"
)
ANTHROPIC = ServedProvider(
    "anthropic",
    "Anthropic",
    "ANTHROPIC_API_KEY",
    aliases=("claude",),
    models=("claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"),
    address="https://api.anthropic.com",
)
# Without a key, Google's chat models take application default credentials.
GOOGLE_CHAT = ServedProvider(
    "google",
    "Google",
    "GOOGLE_API_KEY",
    required=False,
    aliases=("gemini", "google_genai"),
    models=("gemini-2.5-flash", "gemini-2.5-pro"),
    address="https://generativelanguage.googleapis.com",
)
# Its embeddings read GEMINI_API_KEY where GOOGLE_API_KEY holds none, as Google's SDK does.
GOOGLE_EMBEDDINGS = ServedProvider(
    "google",
    "Google",
    "GOOGLE_API_KEY",
    fallback="GEMINI_API_KEY",
    aliases=("gemini", "google_genai"),
    models=("gemini-embedding-001",),
    address="https://generativelanguage.googleapis.com",
)


# The providers each kind of task takes, by name or another name each is given.
CHAT = (OPENAI_CHAT, ANTHROPIC, GOOGLE_CHAT, OPENROUTER)
EMBEDDINGS = (OPENAI_EMBEDDINGS, GOOGLE_EMBEDDINGS)


class LangChainLLMPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__("LangChain LLM", __version__, __name__)

    def providers(self, task: ProviderTaskConfig | None = None) -> tuple[ServedProvider, ...]:
        # Gemini's input adapter, for audio and video, takes a Google model alone.
        if task is not None and task.input_adapter == "langchain_gemini":
            return (GOOGLE_CHAT,)
        return CHAT

    def get_plugin(self, *, config: ProviderTaskConfig) -> LLMBase:
        from .llms import LangChainLLM

        return LangChainLLM(config)


class LangChainEmbeddingPlugin(AvatarModulePlugin):
    def __init__(self) -> None:
        super().__init__("LangChain embedding", __version__, __name__)

    def providers(self, task: ProviderTaskConfig | None = None) -> tuple[ServedProvider, ...]:
        return EMBEDDINGS

    def task_credentials(
        self, task: ProviderTaskConfig, purpose: str
    ) -> tuple[CredentialNeed, ...]:
        """As every backend's, except that Google through Vertex AI, or given its key
        (``google_api_key``), authenticates as its SDK does."""
        from .embeddings.models import _vertex

        google = ServedProvider.find((GOOGLE_EMBEDDINGS,), task.provider) is not None
        given = task.extra.given()
        if google and (given.get("google_api_key") or _vertex(given)):
            return ()
        return super().task_credentials(task, purpose)

    def get_plugin(self, *, config: ProviderTaskConfig) -> WorkerEmbeddingBase:
        from .embeddings import LangChainEmbedding

        return LangChainEmbedding(config)
