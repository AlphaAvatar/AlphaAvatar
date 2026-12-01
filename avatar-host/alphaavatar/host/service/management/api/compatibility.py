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
"""Whether a client and this Host may talk: the same release version and protocol revision,
nothing else. A release version is ``X.Y.Z`` (``VERSION``), compared number by number, never
as text; the build is never compared."""

from __future__ import annotations

import re
from typing import Literal

_RELEASE = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")

Relation = Literal["same", "host_older", "client_older", "protocol_differs", "unrecognized"]


def release(version: str) -> tuple[int, int, int] | None:
    """A release version's numbers; None for text that is no release's ``X.Y.Z``."""
    found = _RELEASE.fullmatch(version)
    return None if found is None else (int(found[1]), int(found[2]), int(found[3]))


def relation(*, host: tuple[str, str], client: tuple[str, str]) -> Relation:
    """How a client's (version, protocol) stands to the Host's: the same; one release older
    than the other; the same release but another protocol revision (builds of different
    sources); or a version that is no release's, which says nothing of which is older."""
    if host == client:
        return "same"
    if host[0] == client[0]:
        return "protocol_differs"
    host_release, client_release = release(host[0]), release(client[0])
    if host_release is None or client_release is None:
        return "unrecognized"
    return "host_older" if host_release < client_release else "client_older"
