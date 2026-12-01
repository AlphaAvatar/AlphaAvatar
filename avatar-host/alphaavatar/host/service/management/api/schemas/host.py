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

from .avatar import AvatarView
from .base import Answer
from .hello import Build
from .operations import OperationSummary


class PairingAvailability(Answer):
    active: bool


class HostIdentity(Answer):
    """Who the Host is, as any caller may know: never its home or machine. ``tls_spki`` is the
    pin of the certificate it serves itself, null when it serves none (on loopback, or behind a
    TLS proxy)."""

    host_id: str
    version: str
    url: str | None
    tls: bool
    fingerprint: str
    tls_spki: str | None
    pairing: PairingAvailability


class Management(Answer):
    """Where the management service listens and which browser origins it answers."""

    listen: str | None
    bind: str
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
