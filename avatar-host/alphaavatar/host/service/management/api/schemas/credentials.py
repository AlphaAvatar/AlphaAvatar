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
"""Credentials: names and where each comes from, never a value in an answer."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from .base import Answer, Body


class Credential(Answer):
    """Where a start would read it from, the environment first, then the .env file, then the
    stored ones (null: nowhere), and whether it is stored."""

    name: str
    source: Literal["environment", "env_file", "stored"] | None
    stored: bool


class Credentials(Answer):
    credentials: list[Credential]
    stored_changed_at: str | None
    problem: str | None


class WriteCredentials(Body):
    """Store ``set`` (names to values) and remove ``remove``, in one commit."""

    values: dict[str, str] = Field(default_factory=dict, alias="set")
    remove: list[str] = []


Left = Literal["not_needed", "confirmed", "kept", "held", "unreadable", "unknown", "forgotten"]


class SignInMethod(Answer):
    """A sign-in this Host offers (``credentials.sign_in``): its method, the service's name as
    shown, the variable each role it gives fills, the kind of key it makes (``key_kind``:
    ``personal``, owned by the account that signs in, able to do in the project what any of its
    keys can, and ending as that account leaves the project; ``service``, owned by no person), the
    version of what it runs, and whether it can run here (``reason`` where not)."""

    method: str
    name: str
    fills: dict[str, str]
    key_kind: Literal["personal", "service"]
    version: str
    available: bool
    reason: str | None


class LeftBehind(Answer):
    """A sign-in that ended with something left (a Host stopped under it, a sign-out or a
    deletion that failed): what it still leaves, item by item (``left``: ``key``, ``session``),
    as its last cleanup found it; ``readable`` false where its record cannot be read."""

    operation: str
    readable: bool
    method: str | None = None
    project: str | None = None
    left: dict[str, Left] | None = None


class SignIns(Answer):
    methods: list[SignInMethod]
    pending: list[LeftBehind]


class StartSignIn(Body):
    """Sign in by ``method``, filling the variables it says it fills (``SignInMethod.fills``)."""

    method: str


class SignInProject(Answer):
    id: str
    name: str
    url: str


class SignInAccount(Answer):
    name: str | None
    email: str | None


class SignInStep(Answer):
    """Where a sign-in stands, for the one who asked for it alone, never written: the page to
    approve it at (``link``, while it waits for that), who signed in, the projects to choose from
    and what the Host holds now under the variables it fills (``existing``: where each is read
    from, whether stored; while it waits for the choice), and the project chosen. Once it ended,
    or the Host restarted, all but its operation and phase are null."""

    operation: str
    phase: str
    link: str | None
    account: SignInAccount | None
    projects: list[SignInProject] | None
    existing: list[Credential] | None
    chosen: str | None


class ChooseProject(Body):
    project: str


class CleanUpSignIns(Body):
    """Clean up again what sign-ins left; let go of what cannot be done for those in ``forget``,
    as the person decided."""

    forget: list[str] = []
