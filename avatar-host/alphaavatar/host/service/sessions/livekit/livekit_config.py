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

import os
from dataclasses import dataclass, field
from typing import TYPE_CHECKING
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from alphaavatar.agents.configs.schemas import CredentialNeed
from alphaavatar.agents.utils import credential

from .enums import ConnectionMode

LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET = (
    "LIVEKIT_URL",
    "LIVEKIT_API_KEY",
    "LIVEKIT_API_SECRET",
)

if TYPE_CHECKING:
    from collections.abc import Mapping


class LiveKitConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    connection_mode: ConnectionMode = ConnectionMode.DISPATCH
    room_name: str | None = Field(default=None, min_length=1, max_length=256)
    device_id: str | None = Field(default=None, min_length=1, max_length=256)
    connect_timeout: float = Field(default=30.0, strict=True, gt=0)
    participant_timeout: float = Field(default=60.0, strict=True, gt=0)
    registration_timeout: float = Field(default=15.0, strict=True, gt=0)
    reconnect_attempts: int = Field(default=16, strict=True, ge=0)
    status_interval: float = Field(default=2.0, strict=True, gt=0)
    ping_interval: float = Field(default=5.0, strict=True, gt=0)
    pong_timeout: float = Field(default=30.0, strict=True, gt=0)
    max_message_bytes: int = Field(default=1048576, strict=True, ge=1024, le=4194304)

    @model_validator(mode="after")
    def check_mode(self) -> LiveKitConfig:
        if (self.connection_mode == ConnectionMode.DIRECT) != (self.room_name is not None):
            raise ValueError("room_name is required only in direct connection mode")
        if self.pong_timeout <= self.ping_interval:
            raise ValueError("pong_timeout must exceed ping_interval")
        return self


def livekit_credentials() -> tuple[CredentialNeed, ...]:
    """What a LiveKit session backend reads, whatever its settings: its server and its keys."""
    return (
        CredentialNeed(LIVEKIT_URL, "the LiveKit server sessions use", secret=False),
        CredentialNeed(LIVEKIT_API_KEY, "sessions", source="LiveKit"),
        CredentialNeed(LIVEKIT_API_SECRET, "sessions", source="LiveKit"),
    )


def websocket_url(value: str) -> str:
    """The LiveKit server's WebSocket URL. Errors never quote the value, which may hold
    credentials typed into the wrong field; nor do they chain the parser's, which do."""
    try:
        parsed = urlsplit(value)
        _ = parsed.port  # A port that is not a number in range raises, quoting it.
    except ValueError:
        parsed = None
    if (
        parsed is None
        or parsed.scheme not in ("ws", "wss", "http", "https")
        or not parsed.hostname
        or any(character.isspace() for character in value)
    ):
        raise ValueError(
            "LiveKit URL is not valid: give wss://host[:port][/path] (ws:// only on this "
            "machine), the port a number and an IPv6 address in brackets"
        )
    if (
        parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("LiveKit URL must not contain credentials, query, or fragment")
    if parsed.scheme in ("ws", "http") and parsed.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("Remote LiveKit connections require TLS")

    scheme = {"http": "ws", "https": "wss"}.get(parsed.scheme, parsed.scheme)
    return urlunsplit((scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


@dataclass(frozen=True, slots=True)
class LiveKitCredentials:
    url: str
    api_key: str = field(repr=False)
    api_secret: str = field(repr=False)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> LiveKitCredentials:
        """The credentials start reads, from ``env`` (the process environment by default);
        checked offline, never contacting the server."""
        env = os.environ if env is None else env
        names = [need.name for need in livekit_credentials()]
        if missing := [name for name in names if credential(name, env) is None]:
            listed = (
                ", ".join(missing[:-1]) + " and " + missing[-1] if len(missing) > 1 else missing[0]
            )
            raise ValueError(f"{listed} {'are' if len(missing) > 1 else 'is'} required")

        url = websocket_url(env[LIVEKIT_URL])
        return cls(url=url, api_key=env[LIVEKIT_API_KEY], api_secret=env[LIVEKIT_API_SECRET])
