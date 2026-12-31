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
"""The Host management service's settings: ``management`` in the Host's settings
(``settings/host/settings.yaml``, apart from the user's: ``layout``), read before any Avatar
configuration, which may be missing or invalid.

    management:
      local_port: 8091     # The local entry: http://127.0.0.1:<local_port>, this computer's browser
      app: /path/to/app    # The Web App export the local entry serves; unset: the package's
      bind: 0.0.0.0        # The network entry's address; unset: none. Off loopback, always TLS
      port: 8092           # The network entry's port; 0: a free port
      url: https://host.example:8092  # Where clients reach it, when not its listening address
      tls:                 # PEM files, for clients that reach the Host over a network
        certificate: /path/to/host.crt
        key: /path/to/host.key
      proxy_certificate: /path/to/fullchain.pem  # Advanced, off by default: a trusted TLS proxy
      origins: []          # Web App origins a browser may call the network entry from
      relay:               # A relay service its operator runs (`alphaavatar host relay`)
        url: https://relay.example.org  # Where it is reached: https, its host and port only
        token: …           # The operator's token, when the relay links only Hosts with one
        ca: /path/to/ca.pem  # Only for a relay whose certificate no system CA signs

The local entry is one origin, ``http://127.0.0.1:<local_port>``, whatever the network entry is
or becomes: what a browser of this computer keeps there (its device's credential, under that
origin) stays its own when the network entry is turned on, moved or off. Changing
``local_port`` is changing that origin: what was kept under the old one is no longer reached
there, and that browser pairs again (its old device stays authorized until revoked). Local-only
actions (a first device's request) are the local entry's, never the network entry's, even when
that one listens on loopback behind a proxy.

Off loopback without ``tls``, the network entry serves a certificate of the Host's own
(``security/tls.py``), which devices trust by its public key. The Host's identity signs the keys of the certificates its
clients see as its own: the one its listener serves and, only when ``proxy_certificate`` names
one, a TLS proxy's, read each time it signs (a renewed certificate is followed). That brings the
proxy into what devices trust: it decrypts the management traffic passing through it, and the
signature says the Host authorized its key, not that the traffic is end-to-end to the Host. The Host's own user reaches it through a local socket
regardless; the network listener answers paired devices, and anyone only who the Host is and
how to pair.

``relay`` names a relay service: when remote access allows it, the Host links to it, and devices
that no direct route reaches reach the Host through it, their TLS still ending at the Host
(``components/remote/relay``). Its operator runs it and says its URL and token; with no relay
named, remote access has no relay to use.
"""

from __future__ import annotations

import ipaddress
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .errors import ManagementError

if TYPE_CHECKING:
    from alphaavatar.host.workspace.schemas import ApplicationPaths


class TLSConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    certificate: str
    key: str


class RelayConfig(BaseModel):
    """A relay service: its URL (https, its host and port only), the operator's token when it
    asks for one, and a CA file only for a relay whose certificate no system CA signs."""

    model_config = ConfigDict(extra="forbid")

    url: str
    token: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._~+/=-]{16,512}$")
    ca: str | None = Field(default=None, pattern=r"^/")

    @field_validator("url")
    @classmethod
    def _url(cls, value: str) -> str:
        from .components.remote.relay.protocol import service_url

        return service_url(value)


class ManagementConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The local entry: this computer's browser and a first device's request; 0: a free port.
    local_port: int = Field(default=8091, strict=True, ge=0, le=65535)
    # Where Setup's installations find this build's own wheels when it is no release: a
    # directory from /, or a URL, as ``setup --artifacts`` takes them.
    artifacts: str | None = Field(default=None, pattern=r"^(/|https?://)")
    app: str | None = Field(default=None, min_length=1)
    # The network entry: none until ``bind`` names an address.
    bind: str | None = Field(default=None, min_length=1)
    port: int = Field(default=8092, strict=True, ge=0, le=65535)
    # The URL clients use, as pairing shows it: a TLS proxy's, or this machine's name. Unset,
    # it is the listening address, unless that is every address (0.0.0.0, ::): then unknown.
    url: str | None = Field(default=None, pattern=r"^https?://[^\s/]+(/\S*)?$")
    tls: TLSConfig | None = None
    # Advanced, off by default: the certificate (PEM; its first is the one served) a TLS proxy
    # the user trusts serves in front of the Host. The Host signs its key as one of its own, so
    # that a device that sees TLS keys (the App on a phone) binds its connection through the
    # proxy to it; the proxy then sees the management traffic decrypted.
    proxy_certificate: str | None = Field(default=None, min_length=1)
    origins: list[str] = Field(default_factory=list)
    # A relay service, for devices no direct route reaches: none until named.
    relay: RelayConfig | None = None

    @model_validator(mode="after")
    def _apart(self) -> ManagementConfig:
        """The network entry never takes the local entry's address: on loopback, or every
        address, with the same port."""
        app = self.app
        if app is not None and not app.startswith("/"):
            raise ValueError("app is an absolute path")
        shared = self.bind is not None and (self.loopback or self.every_address)
        if shared and self.port != 0 and self.port == self.local_port:
            raise ValueError("port is the network entry's, apart from local_port")
        return self

    @property
    def network(self) -> bool:
        """Whether there is a network entry."""
        return self.bind is not None

    @property
    def every_address(self) -> bool:
        """Whether the network entry listens on every address, which no client can connect to
        as such."""
        return self.bind in ("0.0.0.0", "::")

    @property
    def loopback(self) -> bool:
        if self.bind == "localhost":
            return True
        if self.bind is None:
            return False

        try:
            return ipaddress.ip_address(self.bind).is_loopback
        except ValueError:
            return False

    @property
    def own_tls(self) -> bool:
        """Whether the network entry serves a certificate of the Host's own: off loopback, none
        configured. Device and provider credentials cross that network, never in the clear; a
        TLS proxy in front keeps the bind on loopback."""
        return self.network and not self.loopback and self.tls is None


def management_config(paths: ApplicationPaths, **changes: Any) -> ManagementConfig:
    """The ``management`` settings of the home (``layout.management_settings``), with
    ``changes`` (such as the CLI's ``bind`` and ``port``) over them."""
    from pydantic import ValidationError

    from .layout import management_settings

    settings = management_settings(paths)
    if not isinstance(settings, dict):
        raise ManagementError("invalid_settings", "management in the settings is a mapping")

    try:
        return ManagementConfig.model_validate(
            settings | {k: v for k, v in changes.items() if v is not None}
        )
    except ValidationError as error:
        problems = "; ".join(
            f"{'.'.join(map(str, item['loc'])) or 'management'}: {item['msg']}"
            for item in error.errors()
        )
        raise ManagementError("invalid_settings", f"management settings: {problems}") from None
