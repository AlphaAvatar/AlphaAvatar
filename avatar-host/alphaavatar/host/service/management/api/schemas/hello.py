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
"""``GET /hello``: what any client may ask before anything else, carrying no secret."""

from __future__ import annotations

from typing import Literal

from .base import Bootstrap


class Build(Bootstrap):
    """The Linux package build the Host runs from, for diagnosis only: never compared."""

    id: str | None
    release: str | None


class Hello(Bootstrap):
    """The product, its release version and its protocol revision, which a client compares with
    its own before sending anything else; and the build, for diagnosis."""

    product: Literal["alphaavatar"]
    version: str
    protocol: str
    build: Build | None
