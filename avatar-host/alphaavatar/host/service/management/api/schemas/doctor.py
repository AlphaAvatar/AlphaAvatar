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
"""Doctor: its checks, and a diagnosis run as an operation."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from .avatar import Configuration
from .base import Answer


class DoctorCheck(Answer):
    """One check: what it needs, and what it may reach once authorized."""

    id: str
    title: str
    needs_configuration: bool
    in_session: bool
    reaches: list[Literal["model downloads", "external services"]]


class DoctorChecks(Answer):
    checks: list[DoctorCheck]


class RunDoctor(Configuration):
    """A diagnosis of a configuration: its metrics, its scenario run ``rounds`` times, and
    whether it may reach what its checks reach (``authorize``)."""

    metrics: bool = True
    authorize: bool = False
    rounds: int = Field(5, ge=1, le=50)
