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
"""Who may call the management service, and for what."""

from __future__ import annotations

from enum import StrEnum


class Scope(StrEnum):
    """What a caller may do through the management API. The Host's own user, through its local
    socket, holds every scope; a paired device holds those approved for it."""

    MANAGE = "manage"  # Configuration, credentials, Doctor, the Avatar and operations
    PAIR = "pair"  # Pairing codes, pairing decisions and the authorized devices


class Requirement(StrEnum):
    """What an action needs beside a scope: anyone may take it, the Host's own user alone, a
    paired device (any, whatever its scopes: what it does is its own), a visitor of the local
    entry (whoever uses this computer's browser, before any device is theirs), or anyone paired
    (the Host's own user, or a device of any scopes)."""

    PUBLIC = "public"
    OWNER = "owner"
    DEVICE = "device"
    VISITOR = "visitor"
    PAIRED = "paired"


class Action(StrEnum):
    """Each thing a caller can ask of the management service; the policy says what it needs."""

    HELLO = "hello"
    HOST_IDENTITY = "host.identity"
    HOST_CHALLENGE = "host.challenge"
    HOST_STATUS = "host.status"
    HOST_STOP = "host.stop"
    HOST_RESTART = "host.restart"
    OPERATIONS_READ = "operations.read"
    OPERATIONS_CANCEL = "operations.cancel"
    AVATAR_READ = "avatar.read"
    AVATAR_START = "avatar.start"
    AVATAR_STOP = "avatar.stop"
    CONFIGS_READ = "configs.read"
    CONFIGS_WRITE = "configs.write"
    CONFIGS_CHECK = "configs.check"
    SETUP_INSTALL = "setup.install"
    CREDENTIALS_READ = "credentials.read"
    CREDENTIALS_WRITE = "credentials.write"
    DOCTOR_READ = "doctor.read"
    DOCTOR_RUN = "doctor.run"
    PAIRING_CODE = "pairing.code"
    PAIRING_READ = "pairing.read"
    PAIRING_SUBMIT = "pairing.submit"
    PAIRING_POLL = "pairing.poll"
    PAIRING_WITHDRAW = "pairing.withdraw"
    PAIRING_DECIDE = "pairing.decide"
    PAIRING_LOCAL_STATE = "pairing.local.state"
    PAIRING_LOCAL_SUBMIT = "pairing.local.submit"
    PAIRING_LOCAL_OPEN = "pairing.local.open"
    DEVICES_READ = "devices.read"
    DEVICES_REVOKE = "devices.revoke"
    DEVICES_SELF = "devices.self"
    REMOTE_READ = "remote.read"
    REMOTE_WRITE = "remote.write"


class Channel(StrEnum):
    """Where a call comes in: the local socket (the Host's own user); the local entry, this
    computer's browser over loopback; or the network entry."""

    LOCAL = "local"
    LOOPBACK = "loopback"
    NETWORK = "network"


class PrincipalKind(StrEnum):
    """Who calls: the Host's own user, a paired device, a visitor of the local entry (anyone
    on this computer, without a device's credential), or anyone."""

    OWNER = "owner"
    DEVICE = "device"
    VISITOR = "visitor"
    ANONYMOUS = "anonymous"
