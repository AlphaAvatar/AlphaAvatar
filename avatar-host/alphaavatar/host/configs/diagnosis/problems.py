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
"""What a configuration that does not load or check says, the same for every command.

`config check`, Doctor, setup and `start` describe such a failure through here: each setting at
fault by its path, the variable or package it needs, why, and what fixes it, with the command
for the bundle it came from; a file gets no command setup cannot run. A failure of the
configuration as written, not of what is installed, is located in the file each setting was
read from (``origins``). Only fixed text, setting paths and validated names are shown, never a
value as written, a validation message or an exception's own text: any of them may hold a
credential.
"""

from __future__ import annotations

import os
import re
from dataclasses import asdict
from typing import TYPE_CHECKING, Any

from alphaavatar.core.log.diagnostics import format_error
from alphaavatar.core.log.records import Redactor

from ..files.reading import ConfigReferenceError
from ..schemas import Problem

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping, Sequence
    from pathlib import Path

    from pydantic_core import ErrorDetails

    from ..schemas import ConfigSource

# Keys and paths as they are shown; any other spelling, which data might hold, is not.
_KEY = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_:-]{0,63}")
_PATH = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.:\[\]-]{0,255}")
_INDEX = re.compile(r"\[(\d+)\]")  # OmegaConf's a.b[0], as a path says it: a.b.0.
_PROBE = "__alphaavatar_credential__"  # Where a credential's call is evaluated, beside its header.
_SET = "set them in the environment or in the .env file ENV_FILE names (default .env)"


def format_failure(error: BaseException, *, details: bool = False) -> str:
    """``format_error``, except that a reference failure, and a service not reached or whose
    reaching cannot be told, also show their safe message (a service's never names where)."""
    from .reach import Unreachable, Unverifiable

    if isinstance(error, ConfigReferenceError | Unreachable | Unverifiable):
        # The Host log boundary still applies: environment secrets and control characters.
        return f"  error: {type(error).__name__}\n    {Redactor()(str(error), limit=None)}"
    return format_error(error, details=details)


class ConfigProblems(ConfigReferenceError):
    """Settings at fault, each a ``Problem``, under a heading that says what to do."""

    def __init__(self, heading: str, items: tuple[Problem, ...]) -> None:
        super().__init__(heading + ":" + "".join(f"\n      {item.line}" for item in items))
        self.items = items


class MissingCredentials(ConfigProblems):
    """Credentials a configuration's parts read, as each says, that hold no value: each by its
    variable and what reads it, never a value."""


class MissingVariables(ConfigProblems):
    """Variables the configuration reads that hold no value, by the setting that reads each;
    with the other fields validation refused alongside them, by path alone."""


def path(*parts: object) -> str:
    """A setting's path, from the keys leading to it; a key no setting could be named is ``?``."""
    return ".".join(str(part) if _KEY.fullmatch(str(part)) else "?" for part in parts) or "<root>"


def setup_installs(source: ConfigSource | None) -> str:
    """How a report says that setup installs a package: with the command for the bundle, the
    configuration setup takes; for a file, which it does not take, no command."""
    if source is None:
        return "`alphaavatar setup <bundle>` installs it"
    if source.bundle is not None:
        return f"`alphaavatar setup {source.bundle}` installs it"
    return "setup installs it for a bundle, not a file"


def _variable(location: str, name: str, *, credential: bool, default: bool = False) -> Problem:
    # Never "<setting>: ...": after a setting such as Authorization, the log boundary would take
    # what follows for its value and hide it, the variable's name with it.
    state = "is empty" if os.environ.get(name) is not None else "is not set"
    problem = f"reads {'the credential ' if credential else ''}{name}, which {state}"
    if not credential:  # An ordinary one is an interpolation's: a default would stand for it.
        problem += f", and ${{oc.env:{name}}} has no default"
    elif default and state == "is not set":  # Its default stands in, holding none.
        problem += ", and its default is empty"
    return Problem(f"{location} {problem}", location, problem, variable=name)


def _missing(items: list[Problem]) -> MissingVariables:
    others = any(item.variable is None for item in items)
    heading = "Variables the configuration reads hold no value"
    heading += ", and other fields are not valid" if others else ""
    return MissingVariables(f"{heading}; {_SET}", tuple(items))


def missing_variables(error: Exception) -> MissingVariables | None:
    """A validation error's variables that hold no value (``MissingVariable``), each at the
    setting that reads it, such as an MCP server's header; None when it has none. Other fields
    it refused are named alongside, by path alone, as validation located them."""
    from alphaavatar.agents.utils.env_utils import MissingVariable

    rows = error.errors(include_url=False, include_input=False)
    causes = [(row.get("ctx") or {}).get("error") for row in rows]
    if not any(isinstance(cause, MissingVariable) for cause in causes):
        return None

    items = []
    for row, cause in zip(rows, causes, strict=True):
        if isinstance(cause, MissingVariable):
            # Placeholders resolve as credentials: unset, empty or blank is none.
            items.append(_variable(path(*row["loc"], *cause.location), cause.name, credential=True))
        else:
            location = path(*row["loc"])
            items.append(Problem(f"{location} is not valid", location, "is not valid"))
    return _missing(items)


def _strings(value: Any, keys: tuple[str, ...] = ()) -> Iterator[tuple[tuple[str, ...], str]]:
    if isinstance(value, dict):
        for key, item in value.items():
            yield from _strings(item, (*keys, str(key)))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _strings(item, (*keys, str(index)))
    elif isinstance(value, str):
        yield keys, value


def _sends(config: Any, keys: tuple[str, ...], call: str) -> bool | None:
    """Whether ``call``, evaluated by OmegaConf beside the header at ``keys``, nested defaults
    and all, holds a value: not empty, blank or null; None when it does not evaluate."""
    from omegaconf.errors import OmegaConfBaseException

    node = config
    for key in keys[:-1]:
        node = node[key]
    node[_PROBE] = call
    try:
        value = node[_PROBE]
    except OmegaConfBaseException:
        return None
    finally:
        del node[_PROBE]
    return value is not None and bool(str(value).strip())


def _unset(written: Any, *, ordinary: bool, selection: Any) -> list[Problem]:
    """Each ``${oc.env:NAME}`` that ``written`` reads to no value, at its setting, as OmegaConf
    parses and evaluates it. In a text its schemas mark as a credential (``credential_texts``),
    such as an MCP server's ``Authorization``, where its part is selected (in ``selection``), a
    credential: each outermost call evaluated as it is sent, once filled, and refused empty,
    blank or null; one that does not evaluate, only if unset with no default. With
    ``ordinary``, any other call without a default whose variable is unset: empty is a value,
    and a call whose default reads an unset one fails as that one does."""
    from omegaconf import OmegaConf

    from ..credentials.needs import credential_texts, env_calls, selected

    sent = {keys for keys, _ in credential_texts(written) if selected(selection, keys)}
    config = OmegaConf.create(written) if sent else None
    items: dict[tuple[str, str], Problem] = {}
    for keys, value in _strings(written):
        at = path(*keys)
        for name, call, default, top in env_calls(value):
            if keys in sent and top:
                held = _sends(config, keys, call)
                if held is False or (held is None and not default and name not in os.environ):
                    found = _variable(at, name, credential=True, default=default)
                    items.setdefault((at, name), found)
            elif ordinary and not default and name not in os.environ:
                items.setdefault((at, name), _variable(at, name, credential=keys in sent))
    return list(items.values())


def unset_credentials(written: Any, data: Any) -> MissingVariables | None:
    """The credentials a configuration, as ``written``, interpolates in the texts its schemas
    mark as credentials, such as an MCP server's ``Authorization``, that hold no value, where
    their part is selected once interpolated (``data``): empty or blank interpolates, as
    ``Bearer ``, but sends none. Each at its setting, as a ``<NAME>`` placeholder is; None when
    every one holds one."""
    items = _unset(written, ordinary=False, selection=data)
    return _missing(items) if items else None


def unresolved(written: Any, error: Exception) -> Exception:
    """Why a composed configuration, as ``written``, did not interpolate: each ``${oc.env:NAME}``
    without a default whose variable holds no value (``_unset``), at its setting, and the setting
    whose interpolation failed where it is another; else the file or an override is not valid."""
    items = _unset(written, ordinary=True, selection=written)

    key = getattr(error, "full_key", None)
    location = _INDEX.sub(r".\1", key) if isinstance(key, str) else ""
    if _PATH.fullmatch(location) and all(item.location != location for item in items):
        problem = "holds an interpolation that cannot be resolved"
        items.append(Problem(f"{location} {problem}", location, problem))

    if any(item.variable is not None for item in items):
        return _missing(items)
    if items:
        return ConfigProblems("An interpolation cannot be resolved; fix what it reads", (*items,))
    return ValueError("Invalid YAML, configuration override, or interpolation")


def next_step(error: BaseException, source: ConfigSource | None = None) -> str:
    """What to do about a configuration that did not load or check, as every command says it."""
    from .capabilities import MissingCapabilities, offered

    if isinstance(error, MissingVariables):
        names = list(dict.fromkeys(item.variable for item in error.items if item.variable))
        step = f"Set {', '.join(names)} in the environment or in the .env file ENV_FILE names"
        others = any(item.variable is None for item in error.items)
        return f"{step} (default .env)" + (", and fix the other fields" if others else "")

    if isinstance(error, MissingCapabilities):
        if offered() is None:
            install = "Install the named packages into this Python environment"
        elif source is not None and source.bundle is not None:
            install = f"Run `alphaavatar setup {source.bundle}` for what it installs"
        else:
            install = "Setup installs for a bundle, not a file: use a bundle for what it installs"
        return install + ", or change the settings that select the rest"

    if isinstance(error, ModuleNotFoundError) and error.name:
        return f"Install the package that provides the Python module {error.name!r}"
    from .reach import Unreachable, Unverifiable

    if isinstance(error, Unreachable):
        return "Check this Host's network, the proxy it uses or the service's address, then check again"
    if isinstance(error, Unverifiable):
        return (
            "Check the proxy this Host uses, or let it reach the service directly, then check again"
        )
    return "Fix the reported field or reference, then check again"


def _wrong(kind: str) -> str:
    """What a validation failure of ``kind`` says of its setting, in fixed text: the current
    schema's verdict, never where else it might belong."""
    if kind == "extra_forbidden":
        return "is not a setting of this version"
    if kind == "missing":
        return "is required and not set"
    if kind.endswith(("_type", "_parsing")):
        return "is not of the type it takes"
    if kind in ("literal_error", "enum"):
        return "is not one of the values it takes"
    if kind.startswith(("greater_than", "less_than", "too_short", "too_long", "multiple_of")):
        return "is out of the range it takes"
    if kind == "string_pattern_mismatch":
        return "does not have the form it takes"
    return "is not accepted by its check"


def configuration_at_fault(error: BaseException) -> bool:
    """Whether a failure is the configuration's as written, which its owner repairs: a setting,
    a reference, a variable it reads or a selection; not a package missing from what is
    installed."""
    from pydantic import ValidationError

    from .capabilities import MissingCapabilities

    return isinstance(error, ValidationError | ConfigReferenceError) and not isinstance(
        error, MissingCapabilities
    )


def refused_failures(rows: Sequence[ErrorDetails]) -> list[tuple[str, str]]:
    """Each setting validation refused (its rows), with what is wrong with it, in fixed text."""
    return [(path(*row["loc"]), _wrong(row["type"])) for row in rows]


def failures(error: BaseException) -> list[tuple[str, str]]:
    """Each setting a failure names, with what is wrong with it, in fixed text: every one, as
    the diagnostic's bounded list of fields is not."""
    from pydantic import ValidationError

    if isinstance(error, ConfigProblems):
        return [(item.location, item.problem) for item in error.items]
    if not isinstance(error, ValidationError):
        return []
    rows = error.errors(include_url=False, include_context=False, include_input=False)
    return refused_failures(rows)


def describe_error(
    error: BaseException,
    source: ConfigSource | None = None,
    overrides: Sequence[str] = (),
    texts: Mapping[Path, bytes] | None = None,
) -> dict[str, Any]:
    """Structured failure metadata: the type, the settings at fault, the bounded diagnostic and
    the next step; each problem with its parts, for a tool to show as it likes. Whether the
    configuration as written is at fault, and then, for one read from ``source`` (with
    ``overrides``, and ``texts`` as loading read them), the file each setting at fault was read
    from (``origins``); a file loading could not read as configuration is the one origin, at the
    line its parser stopped at."""
    from alphaavatar.core.log import error_fields
    from alphaavatar.core.log.records import Redactor

    from ..files.reading import ConfigFileError
    from ..loading.origins import locate, locate_file

    items = error.items if isinstance(error, ConfigProblems) else ()
    redact = Redactor()  # As the diagnostic text: environment secrets never pass.
    problems = [
        {k: redact(v, limit=None) if isinstance(v, str) else v for k, v in asdict(item).items()}
        for item in items
    ]
    fields = [problem["location"] for problem in problems] or list(error_fields(error))
    configuration = configuration_at_fault(error)
    if isinstance(error, ConfigFileError):  # The file itself, not a setting in it.
        found: tuple[Any, ...] = (locate_file(error, source),)
    else:
        found = (
            locate(source, failures(error), overrides, texts) if configuration and source else ()
        )
    return {
        "type": type(error).__name__,
        "fields": fields,
        "diagnostic": format_failure(error),
        "problems": problems,
        "action": redact(next_step(error, source), limit=None),  # It may name the bundle.
        "configuration": configuration,
        "origins": [
            {k: redact(v, limit=None) if isinstance(v, str) else v for k, v in asdict(o).items()}
            for o in found
        ],
    }
