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

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ServiceAddress:
    """A service a part reaches as it runs, as the part declares it: how a person knows it
    (``title``, such as its provider's name), the address it is reached at, whether that
    address is itself a credential (``secret``: never shown, only reached), whether it is a
    server of one's own its settings name (``server``: repaired there, shown by its host), and
    where its settings write it (``setting``: the keys leading to it within the settings
    selecting the part; none for the part's own default)."""

    title: str
    url: str
    secret: bool = False
    server: bool = False
    setting: tuple[str, ...] = ()
