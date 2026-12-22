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
"""Credentials `alphaavatar setup` stores for the services it configured.

They live in a private file in the application home's settings, the one the settings name
(``credentials``), read into the environment by the commands that load a configuration,
after the .env file and never over a value already set: an empty or blank one counts as
unset there, as it does anywhere a credential is read. Which variables are credentials the
configuration says (``configured_credentials``), with the ones its parts read when it names
none, as each installed implementation says (``default_credentials``), and those stored.
Storing writes a new file beside
it, which the settings replacement that makes the bundle the default then names: the
default and the credentials it reads commit together, and a run killed before that leaves
the settings, and so every bundle, reading what they read. Values are never printed, logged
or written elsewhere.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import re
import secrets
from collections.abc import Iterable, Iterator, Mapping, MutableMapping, Sequence
from dataclasses import replace
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from pathlib import Path

    from alphaavatar.agents.runtime.plugin import CredentialNeed
    from alphaavatar.host.workspace import ApplicationPaths

    from .application_config import ApplicationConfig
    from .schemas import Settings

NAME = re.compile(r"[A-Z][A-Z0-9_]*")
FILE = re.compile(r"credentials-[0-9a-f]{16}\.env")
# The .env file's values a command read, as JSON, for the commands it runs to read instead of a
# file: upgrade's target runs from /, where a relative ENV_FILE names another or none.
FILE_VALUES = "ALPHAAVATAR_ENV_FILE_VALUES"
_VARIABLE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")  # What ``oc.env`` reads a variable by.
_DISABLED = {"1", "true", "t", "yes", "y"}  # PYTHON_DOTENV_DISABLED, as python-dotenv reads it.


def default_credentials() -> tuple[str, ...]:
    """Every variable a part reads where its settings name none of their own: as each installed
    implementation says under its kind's default settings, each provider a provider backend
    serves (and the one read in its place), each installed session backend's and a vector
    store's."""
    from importlib.metadata import entry_points

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import AvatarModule, PluginError, resolve_plugin
    from alphaavatar.agents.utils.vdb.backend import SERVER_KEY
    from alphaavatar.host.service.sessions.factory import session_backends, session_credentials

    def installed(module: AvatarModule) -> Iterator[Any]:
        for entry in entry_points(group=module.group):
            with contextlib.suppress(PluginError):
                yield resolve_plugin(module, entry.name).factory

    defaults = AvatarConfig.model_validate({"avatar": {"id": "defaults"}})
    names: dict[str, None] = {}
    for location, module in AvatarConfig.selections().items():
        for factory in installed(module):
            names |= dict.fromkeys(
                need.name for need in factory.credentials(defaults.section(location))
            )
    for module in (AvatarModule.PROVIDER_LLM, AvatarModule.PROVIDER_EMBEDDING):
        for factory in installed(module):
            for served in factory.providers():
                names |= dict.fromkeys(filter(None, (served.credential, served.fallback)))

    for backend in session_backends():
        names |= dict.fromkeys(need.name for need in session_credentials(backend))
    return (*names, SERVER_KEY)


def configuration_needs(config: ApplicationConfig) -> tuple[CredentialNeed, ...]:
    """The credentials a configuration's parts read, as each installed implementation says
    (``credential_needs``), and its session backend's: each variable once."""
    from alphaavatar.agents.runtime.plugin import credential_needs, merged_needs
    from alphaavatar.host.service.sessions.factory import session_credentials

    return merged_needs(
        [*credential_needs(config.avatar), *session_credentials(config.host.rtc.backend)]
    )


def check_credentials(config: ApplicationConfig) -> None:
    """Each credential a loaded configuration needs (``configuration_needs``) holding a value,
    as start reads them; else one error naming each missing one and what reads it, never a
    value. Holding one is not its being accepted: only its service can say that."""
    from alphaavatar.agents.utils import credential

    from .problems import MissingCredentials
    from .schemas import Problem

    needs = configuration_needs(config)
    if missing := [need for need in needs if need.required and credential(need.name) is None]:
        # "NAME, for …", as setup asks: "NAME: …" reads to the log redactor as a secret's value.
        problems = tuple(
            Problem(
                f"{need.name}, for {need.purpose}", need.name, "holds no value", variable=need.name
            )
            for need in missing
        )
        raise MissingCredentials(
            "Credentials hold no value; set them in the environment or .env, or store them "
            "with `alphaavatar setup`",
            problems,
        )


def _quoted(value: str) -> str:
    # Double quotes, with the backslash escapes python-dotenv reads back.
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _named(paths: ApplicationPaths, settings: Mapping[str, Any]) -> Path | None:
    from .bundles import ConfigReferenceError

    name = settings.get("credentials")
    if name is None:
        return None
    if not (isinstance(name, str) and FILE.fullmatch(name)):
        raise ConfigReferenceError(
            f"credentials in {paths.settings_file} is not a file setup stored"
        )
    return paths.settings_dir / name


def credentials_path(paths: ApplicationPaths) -> Path | None:
    """The stored credentials the settings name, if they name any."""
    from .bundles import read_settings

    return _named(paths, read_settings(paths))


def read_stored(paths: ApplicationPaths) -> Settings:
    """The settings and the stored credentials they name, as of one moment.

    A stored file is written whole before the settings name it, never changed, and removed
    only once they name another: one gone since the settings were read means they changed,
    so they are read again; named again, it is missing. A file opened reads whole even if it
    is removed meanwhile.
    """
    from dotenv import dotenv_values

    from .bundles import ConfigReferenceError, read_regular, read_settings
    from .schemas import Settings

    missing: Path | None = None
    for _ in range(16):
        path: Path | None = None
        try:
            settings = read_settings(paths)
            path = _named(paths, settings)
            if path is None:
                return Settings(settings)

            text = read_regular(path)
        except FileNotFoundError:
            if path == missing:
                gone = ConfigReferenceError(f"Stored credentials are missing: {path}")
                return Settings(error=gone)

            missing = path
            continue
        except ConfigReferenceError as error:
            return Settings(error=error)
        except (OSError, UnicodeDecodeError):
            return Settings(
                error=ConfigReferenceError(f"Stored credentials cannot be read: {path}")
            )

        stored = dotenv_values(stream=io.StringIO(text), interpolate=False)
        values = {name: value for name, value in stored.items() if value is not None}
        return Settings(settings, values)

    changing = ConfigReferenceError(f"Settings in {paths.settings_dir} kept changing while read")
    return Settings(error=changing)


def stored_credentials(paths: ApplicationPaths) -> dict[str, str]:
    """The stored credentials, refusing settings that cannot be read."""
    settings = read_stored(paths)
    settings.checked()
    return dict(settings.credentials)


def fill_credentials(
    environ: MutableMapping[str, str], names: Iterable[str], *sources: Mapping[str, str | None]
) -> None:
    """Set each of ``names`` that ``environ`` holds no value for to the first value of
    ``sources`` that holds one. Unset, empty or only whitespace is none, there as in each
    source: it gives way to the next and never displaces one, and a value is set as it is."""
    from alphaavatar.agents.utils import credential

    for name in names:
        if credential(name, environ) is None:
            for source in sources:
                if (value := credential(name, source)) is not None:
                    environ[name] = value
                    break


def _hide(names: Iterable[str]) -> None:
    from alphaavatar.agents.utils.env_utils import SERVER_KEY
    from alphaavatar.core.log.records import hide_variables

    # Their names need not say they hold one: a server's key, one a configuration names.
    hide_variables({*names, *(name for name in os.environ if name.startswith(SERVER_KEY))})


def load_credentials(paths: ApplicationPaths, file: Mapping[str, str] | None = None) -> Settings:
    """Fill the default credentials and the stored ones the environment holds no value for,
    from the .env file's values (``file``), then from one read of the stored ones. The read is
    returned with the file's values: the default bundle is chosen from it, and the credentials
    a configuration names are filled from both (``fill_configured``).

    Settings that cannot be read name none: a named bundle still loads, as it does without
    them, and Doctor's home check says what to fix. Choosing the default, and setup, refuse
    them.
    """
    settings = replace(read_stored(paths), file=dict(file or {}))
    names = (*default_credentials(), *settings.credentials)
    fill_credentials(os.environ, names, settings.file, settings.credentials)
    _hide(())
    return settings


def _held(data: Any, keys: tuple[str, ...]) -> Any:
    """What ``data``, as written, holds at ``keys``; None where nothing is."""
    for key in keys:
        data = data.get(key) if isinstance(data, Mapping) else None
    return data


def _credential_settings() -> tuple[tuple[tuple[str, ...], frozenset[str]], ...]:
    """Each setting the Avatar's schemas mark as reading credentials (``credentials``), by its
    keys, with the keys under it whose texts read them, casefolded."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.setup_marks import marked

    return tuple(
        (tuple(location.split(".")), frozenset(key.casefold() for key in found["keys"]))
        for location, found in marked(AvatarConfig, "credentials")
    )


def selected(data: Any, keys: tuple[str, ...]) -> bool:
    """Whether the part holding the setting at ``keys`` is selected in ``data``, as written: the
    setting selecting its implementation not null, its schema's default where left out."""
    from alphaavatar.agents.configs import AvatarConfig

    for location in sorted(AvatarConfig.selections(), key=len, reverse=True):
        *section, name = location.split(".")
        if tuple(section) == keys[: len(section)]:
            held = _held(data, tuple(section))
            if isinstance(held, Mapping) and name in held:
                return held[name] is not None
            model: Any = AvatarConfig
            for key in section:
                model = model.model_fields[key].annotation
            return model.model_fields[name].default is not None
    return True


def env_calls(value: str) -> Iterator[tuple[str, str, bool, bool]]:
    """Each ``${oc.env:NAME}`` that ``value`` interpolates, as OmegaConf's own grammar reads it
    (``\\${`` is text), nested ones too: the variable, the call as written, whether it gives
    a default, and whether it is outermost, its value then part of ``value``'s."""
    if "${" not in value:
        return

    from omegaconf import grammar_parser
    from omegaconf.errors import GrammarParseError
    from omegaconf.grammar.gen.OmegaConfGrammarParser import OmegaConfGrammarParser as Grammar

    try:
        tree = grammar_parser.parse(value)
    except GrammarParseError:
        return  # Interpolating it fails too, and says where.

    def walk(node: Any, top: bool) -> Iterator[tuple[str, str, bool, bool]]:
        for child in getattr(node, "children", None) or ():
            if isinstance(child, Grammar.InterpolationResolverContext):
                sequence = child.sequence()
                arguments = sequence.element() if sequence is not None else []
                name = arguments[0].getText().strip("'\"") if arguments else ""
                if child.resolverName().getText() == "oc.env" and _VARIABLE.fullmatch(name):
                    call = value[child.start.start : child.stop.stop + 1]
                    # A comma gives the default, "" when nothing follows it, as OmegaConf passes.
                    yield name, call, bool(sequence.COMMA()), top
                yield from walk(child, False)
            else:
                nested = isinstance(child, Grammar.InterpolationNodeContext)
                yield from walk(child, top and not nested)

    yield from walk(tree, True)


def credential_texts(data: Mapping[str, Any]) -> Iterator[tuple[tuple[str, ...], str]]:
    """Each text ``data``, as written, holds under a setting marked as reading credentials, in
    a key its mark names, however cased, such as an MCP server's ``Authorization``: the keys
    leading to it, and the text."""

    def walk(value: Any, keys: tuple[str, ...], named: frozenset[str]) -> Iterator:
        if isinstance(value, Mapping):
            for key, item in value.items():
                at = (*keys, str(key))
                if str(key).casefold() in named and isinstance(item, str):
                    yield at, item
                else:
                    yield from walk(item, at, named)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                yield from walk(item, (*keys, str(index)), named)

    for location, named in _credential_settings():
        yield from walk(_held(data, location), location, named)


def interpolated_credentials(data: Mapping[str, Any]) -> set[str]:
    """The variables a composed configuration, as written, interpolates as credentials: each
    ``${oc.env:NAME}`` of a text its schemas mark as one (``credential_texts``), such as an MCP
    server's ``Authorization`` header, which once interpolated no longer says what it read. Any
    other interpolation reads an ordinary variable."""
    return {name for _, value in credential_texts(data) for name, *_ in env_calls(value)}


def configured_credentials(data: Mapping[str, Any]) -> set[str]:
    """The variables a composed, interpolated configuration reads credentials from by name:
    each ``api_key_env`` it holds, wherever, and the ``<NAME>`` placeholders of the settings its
    schemas mark as reading credentials, such as MCP's servers, which resolve as credentials
    when it is validated."""
    from alphaavatar.agents.utils.env_utils import ENV_PATTERN

    names: set[str] = set()

    def walk(value: Any, placeholders: bool) -> None:
        if isinstance(value, Mapping):
            for key, item in value.items():
                if key == "api_key_env" and isinstance(item, str):
                    names.add(item)
                walk(item, placeholders)
        elif isinstance(value, list):
            for item in value:
                walk(item, placeholders)
        elif placeholders and isinstance(value, str):
            names.update(ENV_PATTERN.findall(value))

    walk(data, False)
    for location, _ in _credential_settings():
        walk(_held(data, location), True)
    return names


def fill_configured(names: Iterable[str], settings: Settings) -> None:
    """Fill the credentials a configuration names (``interpolated_credentials`` before it is
    interpolated, ``configured_credentials`` after) that the environment holds no value for,
    from the .env file, then the stored ones, as ``load_credentials`` read them; and hide
    their values from logs."""
    names = set(names)
    fill_credentials(os.environ, names, settings.file, settings.credentials)
    _hide(names)


def env_file_values(environ: Mapping[str, str]) -> dict[str, str]:
    """The .env file's values as ``load_env_file`` reads them in ``environ``, which nothing
    here changes: the file ``ENV_FILE`` names (default ``.env``), the values another command
    read (``FILE_VALUES``) in its place, or none when python-dotenv is disabled."""
    from dotenv.main import DotEnv

    if (given := environ.get(FILE_VALUES)) is not None:
        return json.loads(given)
    if environ.get("PYTHON_DOTENV_DISABLED", "").casefold() in _DISABLED:
        return {}

    # ``${NAME}`` in the file reads the process environment, as loading does.
    dotenv = DotEnv(environ.get("ENV_FILE", ".env"), encoding="utf-8", override=False)
    return {name: value for name, value in dotenv.dict().items() if value is not None}


def load_env_file() -> dict[str, str]:
    """Load the .env file ``ENV_FILE`` names (default ``.env``) as python-dotenv loads it, parsed
    once: a variable the environment sets stays, empty too, and ``${NAME}`` reads the
    environment as it was first. Its values are returned, for credentials to be filled from;
    ALPHAAVATAR_HOME, which chooses the home that stores them, is filled here: an empty or blank
    one takes the file's. A missing file sets nothing. Given the values another command read
    (``FILE_VALUES``), they load in its place, and no file is read."""
    values = env_file_values(os.environ)
    for name, value in values.items():
        os.environ.setdefault(name, value)  # As load_dotenv sets them: one set stays, empty too.
    fill_credentials(os.environ, ("ALPHAAVATAR_HOME",), values)
    return values


def load_environment(overrides: Sequence[str] = ()) -> Settings:
    """The .env file start reads (ENV_FILE), then the credentials stored for the home; the
    settings read, to choose the default bundle from, with the file's values."""
    from .bundles import application_paths

    file = load_env_file()  # It may set ALPHAAVATAR_HOME, which chooses the home.
    return load_credentials(application_paths(overrides), file)


def write_credentials_locked(
    paths: ApplicationPaths, values: Mapping[str, str], remove: Iterable[str] = ()
) -> Path:
    """The stored credentials merged with values, without those named in ``remove``, in a new
    private file nothing names yet.

    Other stored names keep their values. Call it under the settings lock, then name the
    file in the settings replacement, or remove it.
    """
    for name, value in values.items():
        if not NAME.fullmatch(name) or not isinstance(value, str) or not value.strip():
            raise ValueError(f"Invalid credential {name}")
        if any(character in value for character in "\r\n\x00"):
            raise ValueError(f"{name} holds a line break")

    stored = stored_credentials(paths)
    if missing := sorted(set(remove) - set(stored)):
        raise ValueError(f"Not stored, so not removed: {', '.join(missing)}")
    if both := sorted(set(remove) & set(values)):
        raise ValueError(f"Both stored and removed: {', '.join(both)}")

    stored = {name: value for name, value in stored.items() if name not in set(remove)}
    stored |= dict(values)

    text = "".join(f"{name}={_quoted(value)}\n" for name, value in sorted(stored.items()))
    path = paths.settings_dir / f"credentials-{secrets.token_hex(8)}.env"
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return path


def prune_credentials_locked(paths: ApplicationPaths) -> None:
    """Remove the stored credential files the settings no longer name: replaced ones, and
    those a killed run wrote. Call it under the settings lock."""
    named = credentials_path(paths)
    for path in paths.settings_dir.glob("credentials-*.env"):
        if FILE.fullmatch(path.name) and path != named:
            with contextlib.suppress(OSError):
                path.unlink()
