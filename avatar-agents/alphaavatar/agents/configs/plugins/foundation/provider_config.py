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
from typing import Any, ClassVar

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from alphaavatar.agents.avatar.provider.enums import ProviderKind
from alphaavatar.agents.utils.env_utils import check_server_key

DEFAULT_BACKEND = "langchain"


class ProviderTaskExtra(BaseModel):
    """What a task gives its backend's client: a server of one's own and the variable its key is
    read from, which every backend reads, declared; any other setting, a key given here
    (``api_key``) among them, is the backend's own, passed on as written (``given``)."""

    model_config = ConfigDict(extra="allow")

    base_url: str | None = Field(
        default=None,
        description="A server of your own with the provider's API in place of the provider's; "
        "null: the provider's.",
    )
    api_key_env: str | None = Field(
        default=None,
        min_length=1,
        description="The environment variable holding its key; null: the provider's own.",
    )

    def given(self) -> dict[str, Any]:
        """What the client takes: every backend setting as written, null too; of those declared
        here, only the ones set (null: the provider's own)."""
        unset = {name for name in type(self).model_fields if getattr(self, name) is None}
        return self.model_dump(exclude=unset)


class ProviderTaskConfig(BaseModel):
    # Where, from the task, its server of one's own and the variable of that server's key are.
    SERVER: ClassVar[tuple[str, ...]] = ("extra", "base_url")
    SERVER_KEY: ClassVar[tuple[str, ...]] = ("extra", "api_key_env")

    kind: ProviderKind = ProviderKind.LLM

    backend: str = Field(default=DEFAULT_BACKEND, min_length=1)
    provider: str = "openai"
    model: str

    temperature: float | None = Field(default=0.1, ge=0.0, le=2.0, allow_inf_nan=False)
    timeout: float = Field(default=30.0, gt=0.0, allow_inf_nan=False)
    prompt_version: str | None = None
    input_adapter: str | None = None
    input_options: dict[str, Any] = Field(default_factory=dict)
    extra: ProviderTaskExtra = Field(default_factory=ProviderTaskExtra)

    @field_validator("model")
    @classmethod
    def check_model(cls, model: str) -> str:
        # Named at the field: an empty or blank name is no model, whichever task holds it.
        if not model.strip():
            raise ValueError("A provider task needs a model name")
        return model

    @model_validator(mode="after")
    def check_key_server(self) -> "ProviderTaskConfig":
        # Every backend's client takes its URL and key variable from extra.
        check_server_key(self.extra.api_key_env, self.extra.base_url)
        return self


class ProviderTraceConfig(BaseModel):
    enabled: bool = True
    save_prompt: bool = True
    save_raw_response: bool = False
    max_pending: int = Field(default=256, gt=0)


class ProvidersConfig(BaseModel):
    trace: ProviderTraceConfig = Field(default_factory=ProviderTraceConfig)
    tasks: dict[str, ProviderTaskConfig] = Field(default_factory=dict)
