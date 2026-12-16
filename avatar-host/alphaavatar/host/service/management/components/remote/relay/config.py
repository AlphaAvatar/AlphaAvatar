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
"""The relay's settings, a YAML file its operator writes (``alphaavatar host relay --config``):

    url: https://relay.example.org     # Where Hosts and devices reach it (what Hosts sign)
    listen: 0.0.0.0                    # The address it listens on (default 0.0.0.0)
    port: 443                          # Its port (default 443)
    tls:                               # PEM files: a certificate a system CA signs for url
      certificate: /etc/alphaavatar-relay/fullchain.pem
      key: /etc/alphaavatar-relay/privkey.pem
    tokens: []                         # Operator tokens a Host links with; empty: any Host
    keep_days: 30                      # How long a Host's document is kept after its link ends
    limits:
      hosts: 1000                      # Hosts linked at once
      streams_per_host: 16             # Tunnels to one Host at once
      connections_per_address: 32      # A device address's tunnels and reads at once
      connections: 4096                # Connections of any kind at once

Without ``tls`` it speaks plain HTTP, for a TLS proxy in front on the same machine: on a
loopback address only, unless ``plain: true`` says the proxy is elsewhere on a private network.
The devices' traffic stays TLS end to end to their Host either way; plain HTTP would expose the
links' and tunnels' setup (host_ids, tokens) to the network.
"""

from __future__ import annotations

import ipaddress
import re
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from .protocol import service_url

if TYPE_CHECKING:
    from pathlib import Path

_TOKEN = r"^[A-Za-z0-9._~+/=-]{16,512}$"


class RelayTLS(BaseModel):
    model_config = ConfigDict(extra="forbid")

    certificate: str = Field(pattern=r"^/")
    key: str = Field(pattern=r"^/")


class RelayLimits(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hosts: int = Field(default=1000, strict=True, ge=1)
    streams_per_host: int = Field(default=16, strict=True, ge=1)
    connections_per_address: int = Field(default=32, strict=True, ge=1)
    connections: int = Field(default=4096, strict=True, ge=1)


class RelayServerConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Where it is reached and how it listens.
    url: str
    listen: str = Field(default="0.0.0.0", min_length=1)
    port: int = Field(default=443, strict=True, ge=0, le=65535)
    tls: RelayTLS | None = None
    plain: bool = False

    # Who may link, how long a document is kept, and how much it takes at once.
    tokens: list[str] = Field(default_factory=list)
    keep_days: int = Field(default=30, strict=True, ge=1, le=365)
    limits: RelayLimits = Field(default_factory=RelayLimits)

    @field_validator("url")
    @classmethod
    def _url(cls, value: str) -> str:
        return service_url(value)

    @field_validator("tokens")
    @classmethod
    def _tokens(cls, value: list[str]) -> list[str]:
        if any(re.fullmatch(_TOKEN, token) is None for token in value):
            raise ValueError("a token is 16 to 512 characters of A-Z a-z 0-9 . _ ~ + / = -")
        return value

    @model_validator(mode="after")
    def _plain(self) -> RelayServerConfig:
        """Plain HTTP only on loopback, unless ``plain`` says a TLS proxy is in front."""
        if self.tls is None and not self.plain and not self.loopback:
            raise ValueError("without tls it listens on a loopback address only, or plain: true")
        return self

    @property
    def loopback(self) -> bool:
        if self.listen == "localhost":
            return True
        try:
            return ipaddress.ip_address(self.listen).is_loopback
        except ValueError:
            return False


def relay_server_config(path: Path) -> RelayServerConfig:
    """The relay's settings in ``path``: ``ValueError``, saying what is wrong, otherwise."""
    import yaml

    try:
        data: Any = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as error:
        raise ValueError(f"The relay's settings cannot be read: {path} ({error})") from None
    if not isinstance(data, dict):
        raise ValueError(f"The relay's settings are a mapping: {path}")

    try:
        return RelayServerConfig.model_validate(data)
    except ValidationError as error:
        problems = "; ".join(
            f"{'.'.join(map(str, item['loc'])) or 'settings'}: {item['msg']}"
            for item in error.errors()
        )
        raise ValueError(f"The relay's settings: {problems}") from None
