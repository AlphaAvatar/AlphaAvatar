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

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Mapping

    from ..files.reading import ConfigReferenceError


@dataclass(frozen=True, slots=True)
class Settings:
    """One read of the settings and the stored credentials they name, consistent with each
    other; or why the settings could not be read. ``file`` holds the .env file's values loading
    found with it, which credentials a configuration names are filled from before the stored."""

    values: Mapping[str, Any] = field(default_factory=dict)
    credentials: Mapping[str, str] = field(default_factory=dict, repr=False)  # Never shown.
    error: ConfigReferenceError | None = None
    file: Mapping[str, str] = field(default_factory=dict, repr=False)

    def checked(self) -> Mapping[str, Any]:
        if self.error is not None:
            raise self.error
        return self.values
