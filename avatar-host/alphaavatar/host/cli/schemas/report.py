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
"""The parts of a text report and the answers of its questions, as commands give them to it."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class Span:
    """Part of a line, in one of the report's looks (``ATTENTION``, ``COMMAND``) or plain;
    ``whole``, kept on one line wherever a line holds it, as a command to copy."""

    text: str
    style: str | None = None
    whole: bool = False

    @classmethod
    def command(cls, text: str) -> Span:
        from ..render import COMMAND  # Here: the renderer, whose look this is, imports this module.

        return cls(text, COMMAND, whole=True)


Line = str | Span | Sequence[Span]  # A field's line: plain text, or its parts.


@dataclass(frozen=True, slots=True)
class Option:
    """One answer to a question with options: what is shown, which typing narrows a list to,
    and what choosing it gives."""

    label: str
    value: Any
