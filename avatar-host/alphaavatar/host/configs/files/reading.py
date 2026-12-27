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

import errno
import os
import stat
from functools import cache
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence
    from pathlib import Path


class ConfigReferenceError(ValueError):
    """A selection or reference that cannot be resolved.

    Messages hold only fixed text, validated names, section keys and paths, never file
    contents, so they are safe to show.
    """


class ConfigFileError(ConfigReferenceError):
    """A configuration file loading cannot read as one: unreadable, not UTF-8 text, not YAML
    (or JSON, by its suffix) or not a mapping. Its ``path``, what is wrong in fixed text
    (``problem``), the ``line`` and ``column`` the parser stopped at when it names them, and
    for a profile the setting placing it (``reference``, as ``profiles.voice``); never a line
    of the file, which may hold a credential."""

    def __init__(
        self,
        path: Path,
        problem: str,
        *,
        line: int | None = None,
        column: int | None = None,
        reference: str | None = None,
        origin: str | None = None,
    ) -> None:
        self.path, self.problem, self.line, self.column = path, problem, line, column
        self.reference = reference
        at = "" if line is None else f" at line {line}" + (f", column {column}" if column else "")
        placed = f"{origin}: {reference}: " if origin and reference else ""
        super().__init__(f"{placed}{path} {problem}{at}")


@cache
def _yaml_loader() -> type:
    """``yaml.SafeLoader``, keeping the node whose value did not construct: it fills a mapping
    or a sequence after making it, so a failure is under way in that one node's construction."""
    import yaml

    class Loader(yaml.SafeLoader):
        failed: Any = None

        def construct_object(self, node: Any, deep: bool = False) -> Any:
            try:
                return super().construct_object(node, deep=deep)
            except Exception:
                self.failed = node
                raise

    return Loader


def parse_document(
    path: Path, text: str, *, reference: str | None = None, origin: str | None = None
) -> Any:
    """``text``, read from ``path``, as a document: JSON by its suffix, YAML otherwise. What
    does not read as one fails as ``ConfigFileError``, where the parser stopped when it says;
    in YAML, a value its type cannot hold too, a 13th month or ``!!int`` on a word, at that
    value. Never in the parser's words: they quote what they read, a credential among it."""
    import json

    import yaml

    def failed(problem: str, line: int | None = None, column: int | None = None) -> ConfigFileError:
        return ConfigFileError(
            path, problem, line=line, column=column, reference=reference, origin=origin
        )

    def marked(problem: str, mark: Any) -> ConfigFileError:
        return failed(problem, mark.line + 1, mark.column + 1) if mark else failed(problem)

    if path.suffix.lower() == ".json":
        try:
            return json.loads(text)
        except json.JSONDecodeError as error:  # Its own message names a position only.
            raise failed("is not valid JSON", error.lineno, error.colno) from None
        except RecursionError:
            raise failed("nests too deeply to read") from None
        except ValueError:  # An integer longer than Python converts.
            raise failed("has a number too long to read") from None

    loader = None
    try:
        loader = _yaml_loader()(text)  # Its reader refuses a character YAML does not allow.
        return loader.get_single_data()
    except yaml.reader.ReaderError as error:  # Placed by the character's index, not a mark.
        at = error.position
        raise failed(
            "is not valid YAML", text.count("\n", 0, at) + 1, at - text.rfind("\n", 0, at)
        ) from None
    except yaml.YAMLError as error:
        mark = getattr(error, "problem_mark", None) or getattr(error, "context_mark", None)
        raise marked("is not valid YAML", mark) from None
    except RecursionError:
        raise failed("nests too deeply to read") from None
    except (ArithmeticError, AttributeError, LookupError, TypeError, ValueError):
        # Raised by the constructor of a value's type, as its node named: the scalar it read.
        node = getattr(loader, "failed", None)
        raise marked("has a value its YAML type cannot hold", node and node.start_mark) from None
    finally:
        if loader is not None:
            loader.dispose()


def read_config(
    path: Path,
    *,
    reference: str | None = None,
    origin: str | None = None,
    texts: Mapping[Path, bytes] | None = None,
) -> tuple[bytes, Any]:
    """``path``'s bytes as read and its document (``parse_document``); a file that cannot be read
    as one fails as ``ConfigFileError``. With ``texts``, each file's bytes by the file it is
    wherever links lead, a file there is read as those bytes in place of what it holds: what
    the file would be once saved."""

    def failed(problem: str) -> ConfigFileError:
        return ConfigFileError(path, problem, reference=reference, origin=origin)

    try:
        data = texts.get(path.resolve()) if texts else None
        data = path.read_bytes() if data is None else data
    except OSError as error:
        raise failed(f"cannot be read ({error.strerror or type(error).__name__})") from None
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise failed("is not UTF-8 text") from None
    return data, parse_document(path, text, reference=reference, origin=origin)


def read_overrides(overrides: Sequence[str]) -> Any:
    """The overrides as loading reads them: an OmegaConf dotlist, each value YAML. One that
    does not read fails as ``ConfigReferenceError``, by its place among them, the setting it
    sets and where in its value the parser stopped; never its value, which may be a
    credential, or the parser's words, which quote it."""
    import yaml
    from omegaconf import OmegaConf
    from omegaconf.errors import OmegaConfBaseException

    from ..diagnosis.problems import path

    changes = OmegaConf.create()
    for number, override in enumerate(overrides, 1):
        try:
            changes.merge_with_dotlist([override])
        except (
            OmegaConfBaseException,
            yaml.YAMLError,
            RecursionError,
            ArithmeticError,
            AttributeError,
            LookupError,
            TypeError,
            ValueError,
        ) as error:
            setting = path(*override.partition("=")[0].split("."))
            named = f"Override {number}" + (f" ({setting})" if "?" not in setting else "")
            message = f"{named} is not KEY=VALUE as the configuration reads it"
            mark = getattr(error, "problem_mark", None) or getattr(error, "context_mark", None)
            if mark is not None:  # One line, unless the shell passed it more.
                where = f"line {mark.line + 1}, " if mark.line else ""
                message += f": its value stops at {where}column {mark.column + 1}"
            raise ConfigReferenceError(message) from None
    return changes


def read_regular(path: Path) -> str:
    """A regular file's UTF-8 text; anything else is refused before it can be waited on, such
    as a pipe in its place."""
    descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
    with open(descriptor, encoding="utf-8") as stream:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise OSError(errno.EINVAL, "not a regular file", str(path))
        return stream.read()
