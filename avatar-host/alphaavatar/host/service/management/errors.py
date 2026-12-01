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
"""How the management service refuses: a stable code, a message safe to show, and what the
work still produced. Every layer raises it; the API answers with the status its code maps to."""

from __future__ import annotations

from typing import Any


class ManagementError(Exception):
    """A refused request or an operation's expected failure: a stable ``code`` the API maps to
    its status, a message safe to show, and what it still produced (``result``), such as the
    report of a diagnosis that could not finish."""

    def __init__(self, code: str, message: str, *, result: Any = None) -> None:
        super().__init__(message)
        self.code, self.message, self.result = code, message, result
