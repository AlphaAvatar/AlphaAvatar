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

import copy
import json
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from enum import Enum
from pathlib import Path, PurePath
from typing import TYPE_CHECKING, Any
from uuid import UUID

from pydantic import SecretStr, ValidationError

from alphaavatar.agents.workspace import WorkspacePaths
from alphaavatar.host.service.sessions.factory import validate_session_config
from alphaavatar.host.service.sessions.session_config import SESSION_BACKENDS
from alphaavatar.host.workspace import platform_application_root, resolve_application_paths
from alphaavatar.host.workspace.schemas import ApplicationPaths

from ..application_config import ApplicationConfig
from ..files.reading import ConfigFileError, ConfigReferenceError, read_config, read_overrides
from ..host_config import HostConfig
from ..schemas import ConfigSource, Unserved
from .composing import compose_profiles

if TYPE_CHECKING:
    from pydantic_core import ErrorDetails

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.schemas import CredentialNeed

    from ..schemas import Settings


def _mapping(value: Any) -> dict[str, Any]:
    if not isinstance(value, Mapping) or not all(isinstance(key, str) for key in value):
        raise ValueError("Application configuration must be a mapping with string keys")
    return dict(value)


def _snapshot_scalar(value: Any) -> Any:
    # This is a private launch payload, not a log/export: masking a SecretStr here would
    # silently replace a configured credential. ApplicationConfig hides payload from repr.
    if isinstance(value, SecretStr):
        return value.get_secret_value()
    if isinstance(value, PurePath | UUID):
        return str(value)
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, set | frozenset):
        return sorted(value)
    raise ValueError("Application configuration contains a non-serializable value")


def _refusal(title: str, items: Sequence[ErrorDetails]) -> ValidationError:
    """One validation error refusing each of ``items``, as their own errors said them."""
    from pydantic_core import PydanticCustomError

    return ValidationError.from_exception_data(
        title,
        [
            {
                # The rendered message as context: braces in it are not a template.
                "type": PydanticCustomError(item["type"], "{message}", {"message": item["msg"]}),
                "loc": item["loc"],
                "input": item["input"],
            }
            for item in items
        ],
    )


def _located(error: ValidationError, *prefix: str) -> ValidationError:
    """``error`` with each failure located under ``prefix``, where the configuration holds it."""
    items = error.errors(include_url=False)
    return _refusal(error.title, [item | {"loc": (*prefix, *item["loc"])} for item in items])


def _left_out(data: Any, location: tuple[str | int, ...]) -> bool:
    """The setting at ``location`` taken out of ``data``; False when ``data`` holds none there."""
    *parents, key = location
    for parent in parents:
        try:
            data = data[parent]
        except (KeyError, IndexError, TypeError):
            return False
    if not isinstance(data, dict) or key not in data:
        return False
    del data[key]
    return True


def _leaving_out[Validated](
    validate: Callable[[dict[str, Any]], Validated],
    data: dict[str, Any],
    unknown: list[ErrorDetails],
    *,
    every: bool = False,
) -> Validated:
    """``validate`` of ``data`` with each setting this version does not have left out of a copy,
    its refusal kept in ``unknown``: such a setting decides nothing this version does, so what
    it plans from the rest is what it plans once that setting is repaired. A refusal of
    anything else fails, naming those kept too; the settings validated later (a plugin's own,
    once its section is) are reached the same way. With ``every``, a setting whose value is
    refused is left out too, its default in its place: what a form reads of the rest."""
    data = copy.deepcopy(data)
    while True:
        try:
            return validate(copy.deepcopy(data))
        except ValidationError as error:
            items = error.errors(include_url=False)
            if not all(
                (every or i["type"] == "extra_forbidden") and _left_out(data, i["loc"])
                for i in items
            ):
                if unknown:
                    raise _refusal(error.title, [*unknown, *items]) from None
                raise
            unknown += items


def _strictly[Validated](
    validate: Callable[[dict[str, Any]], Validated], data: dict[str, Any]
) -> Validated:
    """``validate`` of ``data``, each setting this version does not have refused, all of them at
    once: loading goes on without each (``_leaving_out``), so the settings read later, a part's
    own, are checked too, and one refusal names them all, with any value refused on the way.
    Another failure met on the way (a package missing, say) gives way to them: the
    configuration's own problems first."""
    unknown: list[ErrorDetails] = []
    try:
        validated = _leaving_out(validate, data, unknown)
    except ValidationError:
        raise
    except Exception:
        if unknown:
            raise _refusal("AvatarConfig", unknown) from None
        raise
    if unknown:
        raise _refusal("AvatarConfig", unknown)
    return validated


def _host(data: Any, *, session: bool, unserved: list[Unserved] | None = None) -> HostConfig:
    """The Host settings, validated, failing under ``host``; with ``session``, the selected
    session backend's own settings too, failing under ``host.rtc.init_config``. A backend no
    installed package serves fails, or, with ``unserved``, is kept there, its own settings not
    checked."""
    from alphaavatar.agents.runtime.plugin import PluginError

    try:
        host = HostConfig.model_validate(data)
    except ValidationError as error:
        raise _located(error, "host") from None
    if session:
        try:
            validate_session_config(host.rtc)
        except ValidationError as error:
            raise _located(error, "host", "rtc", "init_config") from None
        except PluginError as error:
            if unserved is None:
                raise
            (location,) = (at for at, kind in host.selections().items() if kind == SESSION_BACKENDS)
            unserved.append(Unserved(location, SESSION_BACKENDS, host.rtc.backend, error))
    return host


def _avatar(data: dict[str, Any], *, snapshot: bool = False) -> AvatarConfig:
    """The Avatar settings, validated; a variable they read that holds no value, such as an MCP
    server's ``<NAME>``, named at the setting that reads it (``MissingVariables``). From a
    launch ``snapshot``, what the first validation read from the environment is kept."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.utils.env_utils import SNAPSHOT

    from ..diagnosis.problems import missing_variables

    try:
        return AvatarConfig.model_validate(data, context=SNAPSHOT if snapshot else None)
    except ValidationError as error:
        if (missing := missing_variables(error)) is not None:
            raise missing from None
        raise


def _validate(
    value: Any,
    *,
    paths: ApplicationPaths | None = None,
    source: ConfigSource | None = None,
    snapshot: bool = False,
    unserved: list[Unserved] | None = None,
) -> ApplicationConfig:
    from alphaavatar.agents.runtime.inference import plan_inference_runners
    from alphaavatar.agents.runtime.plugin import UnavailablePlugins

    from ..diagnosis.capabilities import unavailable

    data = _mapping(value)
    avatar_data = dict(data)
    application = _mapping(avatar_data.pop("application", {}))
    unknown = set(application) - {"home", "cache_root"}
    if unknown:
        raise ValueError("Unknown application path configuration")

    # ApplicationPaths
    if "home" in application:
        paths = ApplicationPaths.from_root(
            application["home"], cache_root=application.get("cache_root")
        )
    elif paths is None:
        raise ValueError("An explicit application home or ApplicationPaths is required")
    elif "cache_root" in application:
        paths = ApplicationPaths.from_root(paths.root, cache_root=application["cache_root"])

    # HostConfig
    host = _host(avatar_data.pop("host", {}), session=True, unserved=unserved)

    # AvatarConfig
    avatar = _avatar(avatar_data, snapshot=snapshot)
    # The selected plugins resolve with their settings and providers, then runtime.inference
    # is checked against all their runners: pure, no process, model or environment.
    try:
        plan_inference_runners(avatar)
    except UnavailablePlugins as error:
        if unserved is None:
            raise unavailable(error, source) from None
        # Kept, not refused: those parts' own settings, and runtime.inference, which names the
        # runners of every part, are not checked.
        for location, problem in error.problems.items():
            module, name = error.selection.selected[location]
            unserved.append(Unserved(location, module.value, name, problem))

    # WorkspacePaths
    workspace = (
        WorkspacePaths.from_root(avatar.avatar.workspace_root)
        if avatar.avatar.workspace_root is not None
        else paths.workspace(avatar.avatar.id)
    )
    avatar.avatar.workspace_root = str(workspace.root)

    # payload
    resolved = {
        "application": {"home": str(paths.root), "cache_root": str(paths.cache.root)},
        "host": host.model_dump(mode="python"),
        **avatar.model_dump(mode="python"),
    }
    payload = json.dumps(
        resolved,
        default=_snapshot_scalar,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    )
    return ApplicationConfig(
        host=host, avatar=avatar, paths=paths, workspace=workspace, payload=payload, source=source
    )


def validate_application(
    value: Any,
    *,
    paths: ApplicationPaths | None = None,
    source: ConfigSource | None = None,
    unserved: list[Unserved] | None = None,
) -> ApplicationConfig:
    """``value`` validated as a configuration; ``source``, if given, is where it was read. With
    ``unserved``, a selection no installed package serves is kept there rather than refused
    (``_validate``)."""
    return _validate(value, paths=paths, source=source, unserved=unserved)


def restore_application(payload: str) -> ApplicationConfig:
    """Restore explicit roots and the credentials read at load, a value or none, without
    consulting the child process environment; the selected plugins resolve and load again
    here, before any session."""
    return _validate(json.loads(payload), snapshot=True)


def check_application_paths(config: ApplicationConfig) -> None:
    """Read-only checks before activation; they never create, move or delete data."""
    from alphaavatar.agents.workspace import check_legacy_identity
    from alphaavatar.host.workspace import check_workspace_continuity

    check_workspace_continuity(config.workspace, config.previous_workspace_roots)
    if config.workspace == config.paths.workspace(config.avatar.avatar.id):
        check_legacy_identity(config.paths.avatars_dir, config.avatar.avatar.id)


def validate_plugin_settings(config: ApplicationConfig) -> dict[str, Any]:
    """The settings each selected plugin reads itself, validated as it declares them
    (``settings``), by the keys leading to each (``loop``, ``init_config``).

    Pure: it reads only the accepted configuration, resolving the plugins and the provider
    backends their settings name as loading did. Settings a plugin would reject fail,
    located under their section (``loop.init_config.model``); a plugin reading none has none
    here.
    """
    from alphaavatar.agents.runtime.plugin import UnavailablePlugins, resolve_plugins

    from ..diagnosis.capabilities import unavailable

    selection = resolve_plugins(config.avatar)
    if selection.problems:
        raise unavailable(UnavailablePlugins(selection), config.source)
    return selection.settings


def _with_profiles(data: dict[str, Any], changes: Any) -> dict[str, Any]:
    """``data`` with the ``profiles.<section>=<name>`` overrides of ``changes`` (an OmegaConf
    dotlist, from which they are taken) in its references."""
    from omegaconf import OmegaConf

    if (references := changes.pop("profiles", None)) is not None:
        data = _mapping(OmegaConf.to_container(OmegaConf.merge(data, {"profiles": references})))
    return data


def _composed(
    source: str | Path | ConfigSource,
    overrides: Sequence[str],
    settings: Settings | None,
    files: dict[Path, bytes] | None = None,
    credentials: list[tuple[CredentialNeed, str | None]] | None = None,
    placed: Mapping[str, str] | None = None,
    texts: Mapping[Path, bytes] | None = None,
) -> tuple[dict[str, Any], ApplicationPaths]:
    """The file with its profiles in place and the overrides applied, interpolated; and the
    home it belongs to. With the ``settings`` loading read, the credentials it names are filled
    and hidden from logs: those it interpolates before, the others once it is interpolated. One
    an MCP it creates sends that then holds no value, empty or blank too, is refused at its
    setting. ``credentials`` keeps each read of a credential the settings marked as reading them
    name, as written (``setting_credentials``), with the value it reads, when it reads it: an
    interpolation's as the configuration is interpolated, a placeholder's once it is filled.
    ``placed`` puts the profile named under each section given, in place of what the file
    writes there, inline or by reference; a file in ``texts`` is read as the bytes given there
    (``read_config``)."""
    from omegaconf import OmegaConf
    from omegaconf.errors import OmegaConfBaseException

    from ..credentials.needs import (
        configured_credentials,
        interpolated_credentials,
        setting_credentials,
    )
    from ..credentials.sources import fill_configured
    from ..diagnosis.problems import unresolved, unset_credentials

    if not isinstance(source, ConfigSource):
        source = ConfigSource(Path(source))
    # Resolved once and read once: recorded by the name it was chosen by (a bundle through a link
    # in the home is that bundle), with these bytes, whatever the link leads to afterwards.
    named = source.path.expanduser().absolute()
    try:
        config_path = named.resolve(strict=True)
        if config_path.suffix.lower() not in (".yaml", ".yml", ".json"):
            raise ConfigFileError(named, "is not YAML or JSON, by its suffix")
        read, document = read_config(config_path, texts=texts)
    except OSError as error:
        raise ConfigFileError(named, f"cannot be read ({error.strerror})") from None
    except ConfigFileError as error:  # Said as it was named: a bundle through a link is that one.
        raise ConfigFileError(named, error.problem, line=error.line, column=error.column) from None
    if files is not None:
        files[named] = read
    if not isinstance(document, Mapping):
        raise ConfigFileError(named, "must be a mapping")
    if not all(isinstance(key, str) for key in document):
        raise ConfigFileError(named, "must have string keys")
    data = dict(document)

    changes = read_overrides(overrides)
    # These exceptions may render the original text, an inline credential among it.
    try:
        data = _with_profiles(data, changes)
        home = OmegaConf.select(OmegaConf.merge(data, changes), "application.home")
    except OmegaConfBaseException:
        raise ConfigReferenceError(
            f"{source.origin}: application.home does not resolve, or the overrides do not fit "
            "the configuration"
        ) from None

    if source.home is not None:
        if home is not None and ApplicationPaths.from_root(home).root != source.home:
            raise ConfigReferenceError(
                f"{source.origin} sets another application.home; a named bundle belongs to "
                "the home that stores it"
            )

        home = source.home

    paths = resolve_application_paths(
        os.environ, default_root=platform_application_root(os.environ, Path.home()), home=home
    )

    if placed:
        named = data.get("profiles")
        data = {key: value for key, value in data.items() if key not in placed}
        data["profiles"] = {**(named if isinstance(named, dict) else {}), **placed}
    data = compose_profiles(data, paths, source.origin, files, texts)
    try:
        merged = OmegaConf.merge(data, changes)
        written = OmegaConf.to_container(merged)
    except OmegaConfBaseException:
        raise ConfigReferenceError(
            f"{source.origin}: the overrides do not fit the configuration"
        ) from None

    reads = setting_credentials(written) if credentials is not None else []
    if settings is not None:  # Before interpolation: a value still says what it reads.
        fill_configured(interpolated_credentials(written), settings)
    interpolating = {need.name: os.environ.get(need.name) for need, by in reads if by}  # Read next.
    try:
        data = _mapping(OmegaConf.to_container(merged, resolve=True))
    except OmegaConfBaseException as error:
        # Said by setting and variable: the exception's own text may quote a value.
        raise unresolved(written, error) from None
    if (unset := unset_credentials(written, data)) is not None:  # Not sent as "Bearer ".
        raise unset

    if settings is not None:  # And after: an api_key_env may itself be interpolated.
        fill_configured(configured_credentials(data), settings)
    if credentials is not None:  # A placeholder is read as filled, once validated.
        credentials.extend(
            (need, interpolating[need.name] if by else os.environ.get(need.name))
            for need, by in reads
        )
    return data, paths


def profile_references(
    document: Mapping[str, Any], overrides: Sequence[str] = ()
) -> dict[str, Any]:
    """The profile each section of a configuration file names, its ``profiles.<section>=<name>``
    overrides read as loading reads them (quoted values included)."""
    changes = read_overrides(overrides)
    return dict(_with_profiles(_mapping(document), changes).get("profiles") or {})


def load_selections(
    source: str | Path | ConfigSource,
    overrides: Sequence[str] = (),
    settings: Settings | None = None,
    *,
    unknown: list[ErrorDetails] | None = None,
    texts: Mapping[Path, bytes] | None = None,
) -> tuple[HostConfig, AvatarConfig]:
    """A configuration's Host and Avatar settings, validated without resolving its plugins:
    what setup plans a bundle's packages from before any of them is installed. With the
    ``settings`` loading read, the credentials it names are filled as ``load_application``
    fills them; each setting this version does not have refused, all at once, or with
    ``unknown`` left out, as ``load_application`` has them; ``texts``, files read as the bytes
    a save would write, as ``load_application`` reads them."""
    data, _ = _composed(source, overrides, settings, texts=texts)
    data.pop("application", None)

    def validate(data: dict[str, Any]) -> tuple[HostConfig, AvatarConfig]:
        return _host(data.pop("host", {}), session=False), _avatar(data)

    return _strictly(validate, data) if unknown is None else _leaving_out(validate, data, unknown)


def load_application(
    source: str | Path | ConfigSource,
    overrides: Sequence[str] = (),
    settings: Settings | None = None,
    *,
    files: dict[Path, bytes] | None = None,
    unknown: list[ErrorDetails] | None = None,
    unserved: list[Unserved] | None = None,
    credentials: list[tuple[CredentialNeed, str | None]] | None = None,
    placed: Mapping[str, str] | None = None,
    texts: Mapping[Path, bytes] | None = None,
    refused: list[ErrorDetails] | None = None,
) -> ApplicationConfig:
    """Load a file, composing the profiles it references; overrides apply to the result.
    ``files`` keeps each file read, its bytes as read: what this configuration was loaded from.
    Each setting this version does not have is refused, all of them at once, a part's own too
    (``_strictly``). With ``unknown``, each is left out of what is validated instead, its
    refusal kept there (``_leaving_out``): what an upgrade plans and checks an installation
    from, the files as written; a refusal of anything else still fails.

    ``profiles.<section>=<name>`` overrides choose references; every other override applies
    after composition, as to a single file. With the ``settings`` ``load_environment`` read,
    the credentials the composed file names (each ``api_key_env``, as interpolated; in MCP
    servers, ``<NAME>`` placeholders and ``${oc.env:NAME}`` in ``Authorization``) are filled
    first from the .env file, then the stored ones, and hidden from logs.

    For a form, which reads what can be read: with ``unserved``, a selection no installed
    package serves, an Avatar part's or the session backend's, is kept there rather than
    refused, its own settings unread; and
    ``credentials`` keeps each read of a credential its settings name, with the value it reads
    (``_composed``); and ``placed`` names a profile to fill a section in place of what the file
    writes there, as the form checks one; and with ``refused``, each setting written that this
    version refuses, a value as much as a setting it does not have, is left out of what is
    validated, its refusal kept there (``_leaving_out``): the rest is read, for the form to repair
    those; a refusal of anything else, such as a setting required and not written, still fails.
    For a save, ``texts`` gives files the bytes it would write, each read as those
    (``read_config``). Start passes none of these.
    """
    data, paths = _composed(source, overrides, settings, files, credentials, placed, texts)
    if not isinstance(source, ConfigSource):
        source = ConfigSource(Path(source).expanduser().absolute())

    def validate(data: dict[str, Any]) -> ApplicationConfig:
        return validate_application(data, paths=paths, source=source, unserved=unserved)

    if refused is not None:
        config = _leaving_out(validate, data, refused, every=True)
    elif unknown is None:
        config = _strictly(validate, data)
    else:
        config = _leaving_out(validate, data, unknown)

    raw_avatar = _mapping(data.get("avatar", {}))
    if raw_avatar.get("workspace_root") is None:
        identity = config.avatar.avatar.id
        if identity not in {".", ".."} and not any(c in identity for c in "/\\\x00"):
            home = Path.home()
            previous = [home / ".local" / "share" / identity]
            if os.name == "posix":
                previous.append(Path("/var/lib") / identity)
            if os.environ.get("XDG_DATA_HOME"):
                previous.append(Path(os.environ["XDG_DATA_HOME"]) / identity)
            config = replace(config, previous_workspace_roots=tuple(previous))

    return config
