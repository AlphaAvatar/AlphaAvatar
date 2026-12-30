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

import asyncio
import json
from typing import TYPE_CHECKING, Any

from alphaavatar.host.configs.credentials.sign_in import SignInError
from alphaavatar.host.configs.enums import SessionState
from alphaavatar.host.configs.schemas import SignInAccount, SignInMade, SignInProject

from .release import REFUSED

if TYPE_CHECKING:
    from collections.abc import Callable

    from .cli import CLIHome

LIST_TRIES, LIST_GAP = 4, 3.0  # A key whose making is not known is looked for this many times


def _refusal(printed: str) -> str | None:
    lowered = printed.lower()
    return next((kind for kind, words in REFUSED.items() if words in lowered), None)


def _listed(printed: str) -> list[dict[str, Any]] | None:
    try:
        found = json.loads(printed)
    except ValueError:
        return None
    return [item for item in found if isinstance(item, dict)] if isinstance(found, list) else None


class LiveKitSession:
    """A sign-in to LiveKit Cloud on the Host, through the pinned CLI in one home of its own
    (``CLIHome``): signed in as the person approves on their own device, its projects listed,
    one key made in the project they choose, found by its mark when its answer is not known,
    deleted where it was made but not kept, and signed out."""

    def __init__(self, home: CLIHome, sign_in_timeout: float) -> None:
        self._home, self._timeout = home, sign_in_timeout

    def state(self) -> SessionState:
        return self._home.state()

    async def sign_in(self, link: Callable[[str], None]) -> SignInAccount:
        """Signed in as the person approves the page ``link`` is given, else refused: declined
        or not approved in time (``sign_in_denied``, ``sign_in_expired``), or another failure
        (``sign_in_failed``)."""
        code, printed = await self._home.sign_in(self._timeout, link)
        if code == 0 and self._home.state() is SessionState.PRESENT:
            return SignInAccount(*self._home.account())
        lowered = printed.lower()
        if "access denied" in lowered:
            raise SignInError("sign_in_denied", "The sign-in was declined in the browser")
        if code == -1 or "timed out" in lowered or "session expired" in lowered:
            raise SignInError("sign_in_expired", "The sign-in was not approved in time")
        raise SignInError("sign_in_failed", "LiveKit Cloud did not complete the sign-in")

    async def projects(self) -> list[SignInProject]:
        """The projects the account can use, each with its server; refused where they cannot be
        read (``sign_in_failed``)."""
        code, out, _ = await self._home.run("project", "list", "--json")
        found = _listed(out) if code == 0 else None
        if found is None:
            raise SignInError("sign_in_failed", "LiveKit Cloud's projects could not be read")
        return [
            SignInProject(str(item["id"]), str(item.get("name") or item["id"]), str(item["url"]))
            for item in found
            if item.get("id") and isinstance(item.get("url"), str) and item["url"]
        ]

    async def find(self, project: str, mark: str) -> list[str] | None:
        """The keys of ``project`` described ``mark`` (None: the list could not be read)."""
        code, out, _ = await self._home.run(
            "project", "key", "list", "--project", project, "--json"
        )
        found = _listed(out) if code == 0 else None
        if found is None:
            return None
        return [
            str(item["apiKey"])
            for item in found
            if item.get("description") == mark and item.get("apiKey")
        ]

    async def create(self, project: SignInProject, mark: str) -> SignInMade | None:
        """One key made in ``project``, described ``mark``, sent once: its values by role. A
        refusal the CLI words itself is the key not made (``permission_denied``, or
        ``sign_in_failed`` for the sign-in refused); any other end is not known (None): the
        caller looks the key up by its mark, never making another."""
        args = (
            "project",
            "key",
            "create",
            "--description",
            mark,
            "--project",
            project.id,
            "--json",
        )
        code, out, err = await self._home.run(*args)
        if code != 0:
            if (refused := _refusal(err)) == "permission_denied":
                message = f"This account cannot create API keys in {project.name}"
                raise SignInError("permission_denied", message)
            if refused == "sign_in_refused":
                raise SignInError("sign_in_failed", "LiveKit Cloud refused the sign-in")
            return None
        try:
            answer = json.loads(out)
        except ValueError:
            return None
        key = answer.get("apiKey") if isinstance(answer, dict) else None
        secret = answer.get("secret") if isinstance(answer, dict) else None
        if not isinstance(key, str) or not key or not isinstance(secret, str) or not secret:
            return None
        return SignInMade(key, {"url": project.url, "api_key": key, "api_secret": secret})

    async def looked_up(self, project: str, mark: str) -> list[str] | None:
        """The keys described ``mark``, looked for a few times a few seconds apart (a key made
        may take a moment to be listed): the first found; [] only where every list was read
        without it; None where one could not be read."""
        every_read = True
        for attempt in range(LIST_TRIES):
            found = await self.find(project, mark)
            if found:
                return found
            every_read = every_read and found is not None
            if attempt < LIST_TRIES - 1:
                await asyncio.sleep(LIST_GAP)
        return [] if every_read else None

    async def delete(self, project: str, key: str, mark: str) -> bool:
        """``key`` deleted, and confirmed gone: no longer listed under ``mark``."""
        await self._home.run(
            "project", "key", "delete", key, "--project", project, "--yes", "--json"
        )
        after = await self.find(project, mark)
        return after is not None and key not in after

    async def sign_out(self) -> bool:
        """The session signed out (``lk cloud auth --revoke``), confirmed only where the CLI
        says so and the home then holds none (a home that cannot be read is never taken for
        signed out). Short-lived tokens it got for that session may stay valid until they
        expire; no key is deleted by it."""
        code, _, _ = await self._home.run("cloud", "auth", "--revoke")
        return code == 0 and self._home.state() is SessionState.ABSENT
