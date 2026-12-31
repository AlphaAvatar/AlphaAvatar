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

from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
from alphaavatar.agents.runtime.plugin.schemas import ServedProvider
from alphaavatar.plugins.provider.langchain import ANTHROPIC, CHAT, GOOGLE_CHAT, LangChainLLMPlugin


def task(provider: str, adapter: str | None = None) -> ProviderTaskConfig:
    body = {"backend": "langchain", "provider": provider, "model": "m", "input_adapter": adapter}
    return ProviderTaskConfig.model_validate(body)


def test_a_tasks_provider_is_one_of_those_it_may_be_set_to_and_alone_is_read() -> None:
    backend = LangChainLLMPlugin()

    # Naming one, a text task may still be set to any other: setup offers them all.
    text = task("claude")
    assert backend.providers(text) == CHAT
    assert ServedProvider.find(backend.providers(text), text.provider) is ANTHROPIC
    assert [need.name for need in backend.task_credentials(text, "chat")] == [ANTHROPIC.credential]

    # Gemini's adapter leaves Google alone; a provider it cannot serve reads nothing, as it
    # reaches nothing.
    google = task("gemini", "langchain_gemini")
    assert backend.providers(google) == (GOOGLE_CHAT,)
    read = backend.task_credentials(google, "chat")
    assert [(need.name, need.required) for need in read] == [(GOOGLE_CHAT.credential, False)]
    mixed = task("openai", "langchain_gemini")
    assert ServedProvider.find(backend.providers(mixed), mixed.provider) is None
    assert backend.task_credentials(mixed, "chat") == ()
