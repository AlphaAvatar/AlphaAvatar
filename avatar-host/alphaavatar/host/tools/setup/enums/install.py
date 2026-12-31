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
from enum import StrEnum


class InstallStage(StrEnum):
    """What installing for a bundle installs: its parts alone, or with the packages for the
    local inference of the capabilities on (the whole), as setup installs a bundle."""

    PARTS = "parts"
    WHOLE = "whole"


class ProgressUnit(StrEnum):
    """What an installation counts as it goes: the bytes of what it fetches, then the packages it
    installs."""

    BYTES = "bytes"
    PACKAGES = "packages"
