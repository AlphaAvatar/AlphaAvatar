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
"""Authentication and authorization of the management service, in one place.

A call is authenticated by where it comes in: the local socket is the Host's own user, holding
every scope; on the network, a paired device's credential (``Authorization: Bearer``), which
the device made and of which the Host keeps the hash, names the device, and nothing names
anyone else. Authorization is the policy below: what each action
needs. The API checks it before it reads a request, and each component checks it again at its
entry points, so that no caller reaches business logic without the policy, HTTP or not.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Protocol

from ..errors import ManagementError
from .enums import Action, Channel, PrincipalKind, Requirement, Scope
from .schemas import Principal

if TYPE_CHECKING:
    from collections.abc import Iterable

OWNER = Principal(PrincipalKind.OWNER)
ANONYMOUS = Principal(PrincipalKind.ANONYMOUS)

# What each action needs: anyone, the Host's own user alone, or a scope (which the Host's own
# user holds too). The Host's lifecycle stays its own user's.
POLICY: dict[Action, Scope | Requirement] = {
    Action.HELLO: Requirement.PUBLIC,
    Action.HOST_IDENTITY: Requirement.PUBLIC,
    Action.HOST_CHALLENGE: Requirement.PUBLIC,
    Action.HOST_STATUS: Scope.MANAGE,
    Action.HOST_STOP: Requirement.OWNER,
    Action.OPERATIONS_READ: Scope.MANAGE,
    Action.OPERATIONS_CANCEL: Scope.MANAGE,
    Action.AVATAR_READ: Scope.MANAGE,
    Action.AVATAR_START: Scope.MANAGE,
    Action.AVATAR_STOP: Scope.MANAGE,
    Action.CONFIGS_READ: Scope.MANAGE,
    Action.CONFIGS_WRITE: Scope.MANAGE,
    Action.CONFIGS_CHECK: Scope.MANAGE,
    Action.CREDENTIALS_READ: Scope.MANAGE,
    Action.CREDENTIALS_WRITE: Scope.MANAGE,
    Action.DOCTOR_READ: Scope.MANAGE,
    Action.DOCTOR_RUN: Scope.MANAGE,
    Action.PAIRING_CODE: Scope.PAIR,
    Action.PAIRING_READ: Scope.PAIR,
    # A device's own request, before it is a device: it proves the credential it was made with.
    Action.PAIRING_SUBMIT: Requirement.PUBLIC,
    Action.PAIRING_POLL: Requirement.PUBLIC,
    Action.PAIRING_WITHDRAW: Requirement.PUBLIC,
    Action.PAIRING_DECIDE: Scope.PAIR,
    Action.DEVICES_READ: Scope.PAIR,
    Action.DEVICES_REVOKE: Scope.PAIR,
    Action.DEVICES_SELF: Requirement.DEVICE,
}


class Authorized(Protocol):
    """A device as authentication needs it: its ID and the scopes approved for it."""

    @property
    def id(self) -> str: ...

    @property
    def scopes(self) -> Iterable[Scope]: ...


class DeviceLookup(Protocol):
    """Where a credential finds its device: the devices this Host authorizes."""

    def authorize(self, credential: str) -> Authorized | None: ...


def authenticate(channel: Channel, authorization: str, devices: DeviceLookup) -> Principal:
    """Who calls: the Host's own user on the local socket; the device a bearer credential
    belongs to; else anyone."""
    if channel == Channel.LOCAL:
        return OWNER

    scheme, _, credential = authorization.partition(" ")
    if scheme.lower() != "bearer" or not credential.strip():
        return ANONYMOUS
    device = devices.authorize(credential.strip())
    if device is None:
        return ANONYMOUS
    return Principal(PrincipalKind.DEVICE, device.id, tuple(device.scopes))


def permit(principal: Principal, action: Action) -> None:
    """Refuse ``principal`` an action it may not take: ``unauthorized`` when it needs a paired
    device and none called, ``forbidden`` when the caller lacks what it needs."""
    needs = POLICY[action]
    if needs == Requirement.PUBLIC:
        return
    if needs == Requirement.DEVICE:
        # What a device does as itself: the Host's own user is no device.
        if principal.kind == PrincipalKind.DEVICE:
            return
        if principal.kind == PrincipalKind.OWNER:
            raise ManagementError("forbidden", "This route is a paired device's own")
        raise ManagementError("unauthorized", "This route needs a paired device")
    if principal.kind == PrincipalKind.OWNER:
        return
    if principal.kind == PrincipalKind.ANONYMOUS:
        raise ManagementError("unauthorized", "This route needs a paired device")
    if needs == Requirement.OWNER or needs not in principal.scopes:
        raise ManagementError("forbidden", f"This route needs {needs}")
