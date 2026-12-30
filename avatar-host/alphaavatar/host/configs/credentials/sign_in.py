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

from typing import TYPE_CHECKING, Any, Protocol

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping
    from pathlib import Path

    from ..enums import KeyKind, SessionState
    from ..schemas import SignInAccount, SignInMade, SignInProject


class SignInError(Exception):
    """A sign-in step that ended without what it was for, by a stable ``code`` (``cli_unavailable``,
    ``sign_in_denied``, ``sign_in_expired``, ``sign_in_failed``, ``permission_denied``) and a
    message safe to show: never a value it read."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code, self.message = code, message


class SignInSession(Protocol):
    """One sign-in to a credential's service, in a temporary home of its own on the Host: what
    its home holds (``state``: a session, none, or what cannot be read, never taken for none),
    signed in as the person approves it on their own device (``link`` given the page), its
    projects listed, one key made in the chosen one (None: its making not known, looked up by its
    mark, never made again), a key found by its mark or deleted, and signed out (true only once
    its home holds none). Every step is asynchronous and blocks nothing; what a step reads is
    never logged."""

    def state(self) -> SessionState: ...

    async def sign_in(self, link: Callable[[str], None]) -> SignInAccount: ...

    async def projects(self) -> list[SignInProject]: ...

    async def create(self, project: SignInProject, mark: str) -> SignInMade | None: ...

    async def looked_up(self, project: str, mark: str) -> list[str] | None: ...

    async def delete(self, project: str, key: str, mark: str) -> bool: ...

    async def sign_out(self) -> bool: ...


class SignInProvider(Protocol):
    """A way to fill credentials by signing in to their service, as the part that reads them
    offers it (a session backend's ``sign_ins``): its method's name, the service's name as shown,
    the variable each role it gives fills (``fills``), the kind of key it makes (``key_kind``),
    the version of what it runs, whether it can run on this Host, and a session in a temporary
    home (``cache``: where what it runs is kept between sign-ins). Nothing of it is imported by
    what offers it until a sign-in asks."""

    @property
    def method(self) -> str: ...

    @property
    def name(self) -> str: ...

    @property
    def fills(self) -> Mapping[str, str]: ...

    @property
    def key_kind(self) -> KeyKind: ...

    @property
    def version(self) -> str: ...

    def unavailable(self) -> str | None: ...

    async def session(self, home: Path, cache: Path) -> SignInSession: ...


def installed_sign_ins() -> tuple[SignInProvider, ...]:
    """The sign-ins the installed packages offer, through what reads their credentials: each
    session backend's (``SessionPlugin.sign_ins``); one that does not load offers none."""
    from alphaavatar.agents.runtime.plugin import PluginError
    from alphaavatar.host.service.sessions.factory import session_backends, session_plugin

    found: list[SignInProvider] = []
    for backend in session_backends():
        try:
            found.extend(session_plugin(backend).sign_ins())
        except PluginError:
            continue
    return tuple(found)


def sign_in_roles(providers: tuple[SignInProvider, ...] | None = None) -> dict[str, dict[str, Any]]:
    """Each variable a sign-in fills, by name: its method, the role it takes, and the service's
    name; what a form's need says of it (``sign_in``)."""
    roles: dict[str, dict[str, Any]] = {}
    for provider in installed_sign_ins() if providers is None else providers:
        for role, variable in provider.fills.items():
            roles.setdefault(
                variable, {"method": provider.method, "role": role, "name": provider.name}
            )
    return roles
