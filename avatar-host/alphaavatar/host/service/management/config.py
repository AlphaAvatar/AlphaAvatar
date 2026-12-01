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
"""The Host management service's settings: ``management`` in the application home's settings
(``settings/settings.yaml``), read before any Avatar configuration, which may be missing or
invalid.

    management:
      bind: 127.0.0.1      # The network listener's address; off loopback, always over TLS
      port: 8091           # 0: a free port
      url: https://host.example:8091  # Where clients reach it, when not its listening address
      tls:                 # PEM files, for clients that reach the Host over a network
        certificate: /path/to/host.crt
        key: /path/to/host.key
      origins: []          # Web App origins a browser may call the API from

Off loopback without ``tls``, the Host serves a certificate of its own (``tls.py``), which
devices trust by its public key. The Host's own user reaches it through a local socket
regardless; the network listener answers paired devices, and anyone only who the Host is and
how to pair.
"""

from __future__ import annotations

import ipaddress

from pydantic import BaseModel, ConfigDict, Field


class TLSConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    certificate: str
    key: str


class ManagementConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bind: str = "127.0.0.1"
    port: int = Field(default=8091, strict=True, ge=0, le=65535)
    # The URL clients use, as pairing shows it: a TLS proxy's, or this machine's name. Unset,
    # it is the listening address, unless that is every address (0.0.0.0, ::): then unknown.
    url: str | None = Field(default=None, pattern=r"^https?://[^\s/]+(/\S*)?$")
    tls: TLSConfig | None = None
    origins: list[str] = Field(default_factory=list)

    @property
    def every_address(self) -> bool:
        """Whether it listens on every address, which no client can connect to as such."""
        return self.bind in ("0.0.0.0", "::", "")

    @property
    def loopback(self) -> bool:
        if self.bind == "localhost":
            return True

        try:
            return ipaddress.ip_address(self.bind).is_loopback
        except ValueError:
            return False

    @property
    def own_tls(self) -> bool:
        """Whether the Host serves a certificate of its own: off loopback, none configured.
        Device tokens and credentials cross that network, never in the clear; a TLS proxy in
        front keeps the bind on loopback."""
        return not self.loopback and self.tls is None
