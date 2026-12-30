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

from enum import StrEnum


class SetupMark(StrEnum):
    """What setup asks of a setting whose field carries the mark (``setup_marks``): the
    implementation a part selects, a capability's switch, a setting whose texts are secrets, a
    value asked, a server of one's own, the section a profile fills, or a setting whose values
    read credentials."""

    SELECTS = "selects"
    SWITCH = "switch"
    SECRET = "secret"
    ASKED = "asked"
    SERVER = "server"
    PROFILE = "profile"
    CREDENTIALS = "credentials"
