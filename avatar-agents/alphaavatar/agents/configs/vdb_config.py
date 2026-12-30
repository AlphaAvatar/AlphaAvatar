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

from typing import Any, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator

from alphaavatar.agents.avatar.provider.enums import ProviderKind
from alphaavatar.agents.configs.plugins.foundation.provider_config import ProviderTaskConfig
from alphaavatar.agents.configs.setup_marks import shown
from alphaavatar.agents.utils.env_utils import credential, from_snapshot
from alphaavatar.agents.utils.vdb.backend import (
    LOCAL_BACKEND,
    SERVER_BACKEND,
    SERVER_KEY,
    vdb_embeddings,
)


class VectorEmbeddingConfig(ProviderTaskConfig):
    """The embeddings a vector store's vectors are made with: a provider task of their kind, by
    the backend its runner loads (``vdb_embeddings``)."""

    kind: Literal[ProviderKind.EMBEDDING] = ProviderKind.EMBEDDING
    provider: str = "openai"
    model: str = "text-embedding-3-small"

    @field_validator("backend")
    @classmethod
    def check_backend(cls, backend: str) -> str:
        if backend not in (loaded := [name for _, name in vdb_embeddings()]):
            raise ValueError(f"A vector store's embeddings are made by {', '.join(loaded)}")
        return backend


class VectorStoreConfig(BaseModel):
    """Where a part keeps its vectors, and the embeddings they are made with: on a vector
    database server where its settings name one (``url``, else ``host`` and ``port``), else on
    this machine; never by the environment. A part keeping them on this machine only says so
    (``servers``). Each part adds the collections it keeps."""

    # A server's key is a credential: errors report locations only.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    servers: ClassVar[bool] = True

    embedding: VectorEmbeddingConfig = Field(
        default_factory=VectorEmbeddingConfig,
        description="The embeddings its vectors are made with; a store holds one model's.",
        json_schema_extra=shown(title={"en": "Embedding", "zh": "嵌入模型"}),
    )
    client_path: str | None = Field(
        default=None,
        min_length=1,
        description="The directory of a store on this machine; null: the part's own in the "
        "Avatar workspace.",
    )
    url: str | None = Field(default=None, min_length=1, description="A vector database server.")
    host: str | None = Field(
        default=None, min_length=1, description="A vector database server's host, with its port."
    )
    port: int | None = Field(default=None, ge=1, le=65535, description="The server host's port.")
    api_key: str | None = Field(
        default=None,
        repr=False,
        description=f"The server's key; null: {SERVER_KEY} where set when the settings are "
        "first read, never written here.",
    )
    prefer_grpc: bool = Field(default=False, description="Reach the server over gRPC.")

    @property
    def backend(self) -> str:
        return SERVER_BACKEND if self.url or self.host else LOCAL_BACKEND

    @model_validator(mode="after")
    def _server(self, info: ValidationInfo) -> VectorStoreConfig:
        if (self.url or self.host) and not self.servers:
            raise ValueError("This part keeps its vectors on this machine: name no server")
        if self.host is not None and self.port is None:
            raise ValueError("A server's host requires an explicit port")
        # Read once: a launch snapshot keeps what was read, a key or none.
        if self.backend == SERVER_BACKEND and self.api_key is None and not from_snapshot(info):
            self.api_key = credential(SERVER_KEY)
        return self

    def server_settings(self) -> dict[str, Any]:
        """What the server's client is made with."""
        return {
            "url": self.url,
            "host": self.host,
            "port": self.port,
            "api_key": self.api_key,
            "prefer_grpc": self.prefer_grpc,
        }
