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


class CheckScope(StrEnum):
    """What a check of a configuration covers: the configuration as its files compose it, one
    part (an implementation a setting selects), the models and packages the parts use together,
    the credentials they read, or the places it keeps its data."""

    CONFIGURATION = "configuration"
    PART = "part"
    MODELS = "models"
    CREDENTIALS = "credentials"
    STORAGE = "storage"


class CheckState(StrEnum):
    """Where a check stands: not begun, under way, passed, failed, or not run, as what it
    depends on failed (skipped)."""

    WAITING = "waiting"
    RUNNING = "running"
    PASSED = "passed"
    FAILED = "failed"
    SKIPPED = "skipped"


class CheckKind(StrEnum):
    """What a check's passing shows: the configuration as written, installed and stored is
    valid (validation); never that a service is reached, that it runs or that a call goes
    through, which a check of another kind would say."""

    VALIDATION = "validation"


class CheckReason(StrEnum):
    """Why a check failed or was not run: a credential with no value, a package missing, a
    setting refused, another failure, or a check it waits for that did not pass (blocked)."""

    MISSING_CREDENTIALS = "missing_credentials"
    NOT_INSTALLED = "not_installed"
    REFUSED = "refused"
    FAILED = "failed"
    BLOCKED = "blocked"


class CheckRemedy(StrEnum):
    """What a failed check is repaired by: changing settings (the locations it names), installing
    packages, or giving credentials."""

    SETTINGS = "settings"
    INSTALL = "install"
    CREDENTIALS = "credentials"
