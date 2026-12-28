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
"""The Host: who it is, and how it runs."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from .avatar import AvatarView
from .base import Answer, Body
from .hello import Build
from .operations import OperationSummary


class PairingAvailability(Answer):
    active: bool


class HostIdentity(Answer):
    """Who the Host is: never its home or machine. ``identity_key`` is its identity's public
    key (SPKI DER, base64url), ``host_id`` its hash; ``tls_spki`` the pin of the certificate it
    serves itself, null when it serves none (on loopback, or behind a TLS proxy)."""

    host_id: str
    identity_key: str
    version: str
    url: str | None
    tls: bool
    fingerprint: str
    tls_spki: str | None
    pairing: PairingAvailability


class Management(Answer):
    """Where the management service listens: its local entry (this computer's browser), its
    network entry (``bind`` null: none), and which browser origins the network entry answers."""

    local: str | None
    listen: str | None
    bind: str | None
    port: int
    origins: list[str]


class HostStatus(HostIdentity):
    """The running Host, for its user and its managers: its process, its build and protocol,
    its Avatar and its running operations."""

    pid: int
    home: str
    started_at: str
    bound: bool
    build: Build | None
    protocol: str
    management: Management
    avatar: AvatarView
    operations: list[OperationSummary]


class Stopping(Answer):
    stopping: bool


class RestartHost(Body):
    """Restart the Host; ``stop_avatar``: the Avatar runs or starts, and the person agreed that
    it stops, its sessions ending."""

    stop_avatar: bool = False


class HostDocument(Answer):
    """What the Host signs of itself, as the text a ``SignedDocument`` carries: who it is
    (``host_id`` follows from ``identity_key``), the pins of the TLS keys its network listener
    serves, the routes it is reached by and its version, with a ``sequence`` that rises whenever
    those change, valid from ``issued_at`` to ``expires_at`` (24 hours, issued again every 12)."""

    v: Literal[1]
    host_id: str
    identity_key: str
    sequence: int
    issued_at: str
    expires_at: str
    tls_spki: list[str]
    routes: list[str]
    version: str
    protocol: str


class SignedDocument(Answer):
    """A ``HostDocument`` as its exact text, and the identity key's signature over its UTF-8
    bytes (ECDSA P-256 / SHA-256, P1363, base64url)."""

    document: str
    signature: str


class ChallengeRequest(Body):
    """A fresh nonce (base64url, 128 bits at least), the origin the client reached and, where
    it sees it, the pin of the TLS key this connection presented to it."""

    nonce: str = Field(min_length=22, max_length=128)
    origin: str | None = Field(None, min_length=1, max_length=512)
    tls_spki: str | None = Field(None, pattern=r"^[A-Za-z0-9_-]{43}$")


class Challenge(Answer):
    """What the Host signs of a challenge: the nonce, the pin of the TLS key the client says
    this connection presented, if it is one the Host signs as its own (null otherwise), and the
    origin, if it is one of the Host's routes."""

    v: Literal[1]
    purpose: Literal["alphaavatar.challenge"]
    host_id: str
    nonce: str
    tls_spki: str | None
    origin: str | None
    issued_at: str


class SignedChallenge(Answer):
    """A ``Challenge`` as its exact text, and the identity key's signature over it."""

    challenge: str
    signature: str
