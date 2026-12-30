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

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping

#: The LiveKit CLI release a sign-in runs, as verified: only this one is ever run.
VERSION = "3.0.2"
RELEASE = "https://github.com/livekit/livekit-cli/releases/download/v{version}/lk_{version}_{build}.tar.gz"
#: Each of its builds: the archive's SHA-256, as the release's checksums.txt gives it, and the
#: SHA-256 of the ``lk`` binary inside it.
BUILDS: Mapping[str, tuple[str, str]] = {
    "darwin_arm64": (
        "ca0371ca48fa84a20eb997d0657f46b5876992afa83091aa0261083a66bb7f7b",
        "6d5a1e2b9402f857197b6aaceabb9312a1b2d766d4155f93002a35635a667d08",
    ),
    "darwin_amd64": (
        "ede943c034046edc1f264561e233faab52b2cb4ee47b9f1039167183706853cd",
        "f659c6b15cd439efd012e6fe4c5ab680df6d3b2085475068a9dadb9533c775de",
    ),
    "linux_amd64": (
        "dd942cea1be7a9bd7731cb571da8b0b803100885428b1828c172181d4183f76f",
        "f6e318437455bfb6a3052981d0c484bbaf54713f3c1c4747db0b97fa5525518c",
    ),
    "linux_arm64": (
        "afe31d3cedc57ac3813689a6424e570d3718c6ad9c6c143168c4666778810b7f",
        "f9aff57d1682e155cba5b565c2b0fc544d2b68721484ba8a7f83ea2a431b630a",
    ),
}
#: The page where the person approves a sign-in, as this release prints it (LiveKit Cloud's).
LINK = re.compile(r"https://cloud\.livekit\.io/cli/claim\?t=[A-Za-z0-9._~%+=/-]+")
#: The refusals this release words itself (cmd/lk/user_auth.go), for the API's 403 and 401: a
#: key refused so was not made. Any other failure, the CLI only passes on.
REFUSED = {
    "permission_denied": "doesn't have access to this project or action",
    "sign_in_refused": "to sign in again",
}
