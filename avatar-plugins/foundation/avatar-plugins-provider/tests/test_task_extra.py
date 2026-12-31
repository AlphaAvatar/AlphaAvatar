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
"""A task's ``extra`` reaches its backend's client as written, an explicit null too, as before
its server and key variable were declared; only those two, null, are left out (the provider's
own). The SDK's client is replaced, so nothing reaches a provider."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest

from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
from alphaavatar.plugins.provider.langchain import OPENROUTER
from alphaavatar.plugins.provider.langchain.llms.models import create_llm_model
from alphaavatar.plugins.provider.langchain.resources import ModelResources

KEY = "openai-fictional-0042"


class Chat:
    """The SDK's chat model, recording how it was made."""

    made: list[dict[str, Any]] = []

    def __init__(self, **kwargs: Any) -> None:
        Chat.made.append(kwargs)


@pytest.fixture
def chat(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[dict[str, Any]]]:
    import langchain_openai

    Chat.made = []
    monkeypatch.setattr(langchain_openai, "ChatOpenAI", Chat)
    yield Chat.made


def made(provider: str, **extra: Any) -> None:
    config = {"provider": provider, "model": "fictional-model", "extra": {"api_key": KEY} | extra}
    resources = ModelResources()
    create_llm_model(ProviderTaskConfig.model_validate(config), resources)
    asyncio.run(resources.aclose())


def test_a_backend_setting_written_null_reaches_the_client_as_null(
    chat: list[dict[str, Any]],
) -> None:
    made("openai", temperature=None, timeout=None, max_retries=None)
    assert {name: chat[0][name] for name in ("temperature", "timeout", "max_retries")} == {
        "temperature": None,
        "timeout": None,
        "max_retries": None,
    }


def test_the_server_and_key_variable_left_null_are_the_providers_own(
    chat: list[dict[str, Any]],
) -> None:
    made("openrouter", base_url=None, api_key_env=None)
    # The address its provider declares, the one a reachability check reaches.
    assert chat[0]["base_url"] == OPENROUTER.address is not None
    assert "api_key_env" not in chat[0]
    assert chat[0]["api_key"] == KEY


def test_the_extra_given_keeps_what_is_written_and_leaves_out_only_its_declared_nulls() -> None:
    extra = ProviderTaskConfig.model_validate(
        {"model": "m", "extra": {"base_url": None, "temperature": None, "seed": 7}}
    ).extra
    assert extra.given() == {"temperature": None, "seed": 7}
    served = {"base_url": "https://models.example.org/v1", "api_key_env": "MY_KEY"}
    assert (
        ProviderTaskConfig.model_validate({"model": "m", "extra": served}).extra.given() == served
    )
