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

from typing import TYPE_CHECKING

from alphaavatar.host.configs.enums import KeyKind

from ..livekit_config import LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LIVEKIT_URL
from .cli import CLIHome, PinnedCLI, build_of
from .release import BUILDS, VERSION
from .session import LiveKitSession

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path


class LiveKitCloud:
    """The ``livekit_cloud`` sign-in, the LiveKit session backend's: the person approves on their
    own device, the Host signs in with the LiveKit CLI pinned at its verified release
    (``PinnedCLI``), in a temporary home of its own, and the project they choose gets one key,
    a personal key owned by their account (the CLI's default kind, not a service account), whose
    server, key and secret fill what this backend reads. Only a sign-in imports it."""

    def __init__(self, *, cli: PinnedCLI | None = None, sign_in_timeout: float = 900.0) -> None:
        # The CLI it runs (none given: the pinned one, kept in the cache it is given), and how long
        # the person has to approve.
        self._cli, self._timeout = cli, sign_in_timeout

    @property
    def method(self) -> str:
        return "livekit_cloud"

    @property
    def name(self) -> str:
        return "LiveKit Cloud"

    @property
    def fills(self) -> Mapping[str, str]:
        return {"url": LIVEKIT_URL, "api_key": LIVEKIT_API_KEY, "api_secret": LIVEKIT_API_SECRET}

    @property
    def key_kind(self) -> KeyKind:
        """The CLI's default: a personal key of the account that signs in (LiveKit Cloud's API
        keys: full access to the project, the member's revoked as they are removed from it)."""
        return KeyKind.PERSONAL

    @property
    def version(self) -> str:
        return VERSION

    def unavailable(self) -> str | None:
        if self._cli is not None:
            return self._cli.unavailable()
        if build_of() not in BUILDS:
            return f"LiveKit CLI {VERSION} has no release build for this computer"
        return None

    async def session(self, home: Path, cache: Path) -> LiveKitSession:
        """A session over ``home``, the pinned CLI fetched and checked first, kept in ``cache``
        (``cli_unavailable`` where it cannot be)."""
        cli = self._cli if self._cli is not None else PinnedCLI(cache / "livekit-cli")
        return LiveKitSession(CLIHome(await cli.path(), home), self._timeout)
