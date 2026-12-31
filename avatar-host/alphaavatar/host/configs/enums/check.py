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
    the credentials they read, the places it keeps its data, or a service the parts reach."""

    CONFIGURATION = "configuration"
    PART = "part"
    MODELS = "models"
    CREDENTIALS = "credentials"
    STORAGE = "storage"
    SERVICE = "service"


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
    valid (``validation``); or a service's server answers as a client reaches it, nothing asked
    of it (``reachability``). Never that the Avatar runs or that a call goes through: a start and
    a call say those."""

    VALIDATION = "validation"
    REACHABILITY = "reachability"


class CheckReason(StrEnum):
    """Why a check failed or was not run: a credential with no value, a package missing, a
    setting refused, a service's server not answering, whether it answers not to be told here
    (``unverifiable``: the proxy the Host reaches it by is one the check does not go through),
    another failure; a check it waits for that did not pass (``blocked``), or one kept from an
    earlier check over what is unchanged since (``unchanged``)."""

    MISSING_CREDENTIALS = "missing_credentials"
    NOT_INSTALLED = "not_installed"
    REFUSED = "refused"
    UNREACHABLE = "unreachable"
    UNVERIFIABLE = "unverifiable"
    FAILED = "failed"
    BLOCKED = "blocked"
    UNCHANGED = "unchanged"


class CheckRemedy(StrEnum):
    """What a failed check is repaired by: changing settings (the locations it names), installing
    packages, or giving credentials."""

    SETTINGS = "settings"
    INSTALL = "install"
    CREDENTIALS = "credentials"
