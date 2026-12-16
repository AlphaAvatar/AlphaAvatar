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
"""Remote access: its setting (the access it allows: on the Host's network, from outside it, by a
relay), written whole by revision under a request ID of the caller's and read back by it, and
how it stands, read apart."""

from __future__ import annotations

from pydantic import Field, model_validator

from ...components.remote.enums import (
    AddressKind,
    FactName,
    FactState,
    Family,
    NearbyReason,
    NearbyState,
    Protocol,
    Reason,
    RelayState,
    RemoteState,
    RequestState,
    RouteSource,
)
from ...components.remote.schemas import REQUEST_ID as STORED_REQUEST_ID
from .base import Answer, Body, Query

REQUEST_ID = f"^{STORED_REQUEST_ID.pattern}$"  # As the setting keeps it


class RemoteAccess(Answer):
    """The access allowed: ``nearby``, devices on the Host's network (its entry open there and
    announced); ``outside``, from outside it (gateway mappings, the routes found published);
    ``relay``, through the relay service the Host's settings name, when direct routes fail."""

    nearby: bool
    outside: bool
    relay: bool


class RemoteSettingView(Answer):
    """The access allowed, as last written: its revision (0: never written, all off), the
    request that wrote it and when."""

    nearby: bool
    outside: bool
    relay: bool
    revision: int
    request_id: str | None
    changed_at: str | None


class RemoteRequest(Answer):
    """What became of one change, read back by its request ID: applied (at revision, the access
    it set; the setting may have changed since), not_applied, or unknown (older than the changes
    the Host keeps)."""

    request_id: str
    state: RequestState
    revision: int | None
    access: RemoteAccess | None


class RemoteSetting(Answer):
    """The setting, and the request asked about (or the change just made): its own fact."""

    host_id: str
    setting: RemoteSettingView
    request: RemoteRequest | None


class RemoteSettingQuery(Query):
    """A change to read back: its request ID and the revision it was based on, both or none."""

    request_id: str | None = Field(None, pattern=REQUEST_ID)
    base_revision: int | None = Field(None, ge=0)

    @model_validator(mode="after")
    def _both(self) -> RemoteSettingQuery:
        if (self.request_id is None) != (self.base_revision is None):
            raise ValueError("request_id and base_revision are given together")
        return self


class ChangeRemote(Body):
    """Set the access allowed, whole, over base_revision, under the caller's request_id: sent
    again after a lost answer, it answers what it wrote; read back with the setting's query
    rather than sent again."""

    nearby: bool
    outside: bool
    relay: bool
    base_revision: int = Field(ge=0)
    request_id: str = Field(pattern=REQUEST_ID)


class RemoteFact(Answer):
    """One thing read of the network, at its own time: found (its value), none, or failed."""

    name: FactName
    state: FactState
    value: str | None
    detail: str | None
    at: str


class RemoteMapping(Answer):
    """A mapping a gateway granted, until ``expires_at``."""

    protocol: Protocol
    family: Family
    external: str | None
    external_port: int
    internal_port: int
    granted_at: str
    expires_at: str


class RemoteEntry(Answer):
    """A route the Host is reached by: where it comes from, what its address reaches, and
    whether remote access opens and closes it (``switched``) or the Host's settings keep it open
    whatever remote access is (a configured public IP, EIP or name, say)."""

    address: str
    source: RouteSource
    reach: AddressKind
    switched: bool


class RemoteNearby(Answer):
    """How the Host stands for devices on its network: announced (under ``name``, DNS-SD) or not,
    why not, and when that last changed (``at``, the Host's clock). Being announced makes it a
    candidate there, never anyone's to trust."""

    state: NearbyState
    reason: NearbyReason | None
    name: str | None
    at: str | None


class RemoteRelay(Answer):
    """How the Host stands with its relay service: its state, the service its settings name, the
    route it publishes while linked (end to end over TLS: the relay sees no content), why the
    last link failed, and when it last changed; when the relay last took the signed document
    the Host publishes now (``published_at``; null: not since it changed), and why the last
    publication failed (``publish_problem``)."""

    state: RelayState
    service: str | None
    route: str | None
    problem: str | None
    at: str | None
    published_at: str | None
    publish_problem: str | None


class RemoteStatus(Answer):
    """How remote access stands, as the Host can tell it, for the setting's ``revision``: its
    state and, when unavailable, why; the routes it publishes from outside, candidates until a
    device reaches one (never "reachable" on the Host's word); what it read, each fact at its
    own time; the mappings it holds; and when it last read the network. Then how it stands on its
    network (``nearby``) and with its relay service (``relay``)."""

    host_id: str
    state: RemoteState
    revision: int
    entries: list[RemoteEntry]
    reason: Reason | None
    routes: list[str]
    facts: list[RemoteFact]
    mappings: list[RemoteMapping]
    checked_at: str | None
    problem: str | None
    nearby: RemoteNearby
    relay: RemoteRelay
