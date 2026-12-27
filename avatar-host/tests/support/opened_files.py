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

import os
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

# Each file this process opens, in any thread, by the name it was opened by, while recorded.
_recording: list[str] | None = None


def _opened(event: str, arguments: tuple) -> None:
    names = _recording
    if (
        names is not None
        and event == "open"
        and isinstance(arguments[0], str | bytes | os.PathLike)
    ):
        names.append(os.fsdecode(arguments[0]))


sys.addaudithook(_opened)  # For the process's life: an audit hook is never removed.


@contextmanager
def recorded() -> Iterator[list[str]]:
    """Each file this process opens meanwhile, ``open`` and ``os.open`` alike, by its name."""
    global _recording
    _recording = names = []
    try:
        yield names
    finally:
        _recording = None


def opened(path: Path, names: Iterable[str]) -> bool:
    """Whether ``path`` is among ``names``, opened by its own name, through a link or where one
    leads."""
    return any(Path(name).resolve() == path.resolve() for name in names)
