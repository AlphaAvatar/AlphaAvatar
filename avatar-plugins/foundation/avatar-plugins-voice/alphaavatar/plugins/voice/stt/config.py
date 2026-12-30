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

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from alphaavatar.agents.configs.setup_marks import asked, server, shown
from alphaavatar.agents.utils.env_utils import check_server_key

# How an interface names what setup asks here.
MODEL = shown(title={"en": "Recognition model", "zh": "识别模型"})
SERVER = shown(title={"en": "Use your own server", "zh": "使用自有服务器"})


class OpenAISTTConfig(BaseModel):
    """What both OpenAI speech recognitions take: the language, and a server of one's own."""

    model_config = ConfigDict(extra="forbid")

    language: str | None = Field(
        default=None,
        pattern=r"^(auto|[a-z]{2,3})$",
        description=(
            "The language the speech is in, as an ISO-639-1 code (zh, en): a hint the model "
            "takes as given. Unset or auto: the model detects it, as for speech that mixes or "
            "switches languages."
        ),
    )
    base_url: str | None = Field(
        default=None,
        description="A server of your own with OpenAI's API in place of OpenAI's; null: OpenAI.",
        json_schema_extra=server(key="api_key_env", remote_https=True) | SERVER,
    )
    api_key_env: str | None = Field(
        default=None,
        pattern=r"^[A-Z][A-Z0-9_]*$",
        description="The environment variable holding its API key; null: OPENAI_API_KEY.",
    )

    @property
    def detected(self) -> str | None:
        """The language as the model is given it: none where it detects the language itself."""
        return None if self.language in (None, "auto") else self.language

    @model_validator(mode="after")
    def check_key_server(self) -> OpenAISTTConfig:
        check_server_key(self.api_key_env, self.base_url)
        return self


class OpenAISegmentSTTConfig(OpenAISTTConfig):
    """Speech recognized segment by segment, each a request."""

    model: str = Field(
        default="gpt-4o-transcribe",
        pattern=r"\S",
        description="The transcription model.",
        json_schema_extra=asked(
            ("gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"), custom=True
        )
        | MODEL,
    )
    prompt: str | None = Field(
        default=None,
        min_length=1,
        max_length=1024,
        description="Text that guides the transcription (its names, its style); none when unset.",
    )
    max_concurrent_requests: int = Field(
        default=4, ge=1, strict=True, description="Concurrent transcription requests per source."
    )


class OpenAIRealtimeSTTConfig(OpenAISTTConfig):
    """Speech recognized as it streams, one connection per source."""

    model: str = Field(
        default="gpt-4o-transcribe",
        pattern=r"\S",
        description="The transcription model.",
        json_schema_extra=asked(
            ("gpt-4o-transcribe", "gpt-4o-mini-transcribe", "gpt-realtime-whisper"), custom=True
        )
        | MODEL,
    )
    delay: Literal["minimal", "low", "medium", "high", "xhigh"] = Field(
        default="low", description="Realtime transcription latency/quality preference."
    )
