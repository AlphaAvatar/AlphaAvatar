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
"""The application settings: read (``read_settings``), and written, the default bundle and the
stored credentials they name, and a setting's removal (the Host's, moved to its own settings:
``management.layout``).

Each write reads the settings again under their lock and commits by one replacement of the
file, every setting it does not change kept.
"""

from __future__ import annotations

import os
import secrets
from typing import TYPE_CHECKING, Any

from .files.names import NAME, NAMING, bundle_path
from .files.reading import ConfigFileError, ConfigReferenceError, parse_document, read_regular

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence
    from pathlib import Path

    from alphaavatar.host.workspace.schemas import ApplicationPaths


def read_settings(paths: ApplicationPaths) -> dict[str, Any]:
    """User application settings; only ``default_bundle`` is interpreted here."""
    try:
        text = read_regular(paths.settings_file)
    except FileNotFoundError:
        return {}
    except UnicodeDecodeError:
        raise ConfigReferenceError(f"Settings are not UTF-8 text: {paths.settings_file}") from None
    except OSError as error:
        reason = error.strerror or type(error).__name__
        raise ConfigReferenceError(
            f"Settings cannot be read: {paths.settings_file} ({reason})"
        ) from None

    try:
        settings = parse_document(paths.settings_file, text)
    except ConfigFileError as error:
        at = "" if error.line is None else f" at line {error.line}"
        raise ConfigReferenceError(
            f"Settings are not valid YAML: {paths.settings_file}{at}"
        ) from None
    settings = {} if settings is None else settings
    if not isinstance(settings, dict) or not all(isinstance(key, str) for key in settings):
        raise ConfigReferenceError(f"Settings must be a mapping: {paths.settings_file}")

    default = settings.get("default_bundle")
    if default is not None and not (isinstance(default, str) and NAME.fullmatch(default)):
        raise ConfigReferenceError(
            f"default_bundle in {paths.settings_file} is not a bundle name; names use {NAMING}"
        )
    return settings


def create_directories(path: Path, created: list[Path]) -> None:
    """Make ``path`` and its missing parents, each recorded in ``created``, so that a write
    that fails removes only the directories it made."""
    missing = []
    while not path.exists():
        missing.append(path)
        path = path.parent
    for directory in reversed(missing):
        directory.mkdir()
        created.append(directory)


def _settings_lock(paths: ApplicationPaths, created: list[Path]) -> Path:
    """The settings directory, made when missing, refusing a lock reached through a link."""
    target = paths.settings_file
    create_directories(target.parent, created)
    lock = target.parent / ".write.lock"
    if lock.is_symlink():
        # Opening the lock truncates whatever a linked lock file points to.
        raise ConfigReferenceError(f"Refusing to lock settings through a symbolic link: {lock}")
    return target.parent


def _replace_settings_locked(
    paths: ApplicationPaths,
    settings: Mapping[str, Any],
    changes: Mapping[str, str],
    staged: list[Path],
) -> None:
    """Replace the settings, read as ``settings`` under their lock, with ``changes`` set."""
    import yaml

    target = paths.settings_file
    try:
        text, mode = target.read_text(encoding="utf-8"), target.stat().st_mode
    except FileNotFoundError:
        text, mode = "", None
    expected = dict(settings) | dict(changes)

    # Appending keeps every other setting and its comments, when the result still holds the
    # same values; otherwise the values are written again without comments.
    text += "\n" if text and not text.endswith("\n") else ""
    text += "".join(f"{key}: {value}\n" for key, value in changes.items())
    try:
        appended = not changes.keys() & settings.keys() and parse_document(target, text) == expected
    except ConfigFileError:  # A value written so reads as another type, or not at all
        appended = False
    if not appended:
        text = yaml.safe_dump(expected, sort_keys=False, allow_unicode=True)

    temporary = target.with_name(f".{target.name}.{secrets.token_hex(8)}.tmp")
    with temporary.open("x", encoding="utf-8", newline="\n") as stream:
        staged.append(temporary)
        stream.write(text)
        stream.flush()
        os.fsync(stream.fileno())
    if mode is not None:
        temporary.chmod(mode)
    os.replace(temporary, target)


def _without(text: str, key: str) -> str:
    """``text`` without the top-level ``key`` and the lines under it."""
    kept, skipping = [], False
    for line in text.splitlines(keepends=True):
        if line[:1] not in ("", " ", "\t", "#", "\n", "\r"):
            skipping = line.startswith(f"{key}:")
        if not skipping:
            kept.append(line)
    return "".join(kept)


def remove_setting(paths: ApplicationPaths, key: str) -> None:
    """Remove the top-level setting ``key``, every other kept (with its comments, when the text
    without it still holds the same values), by one replacement under the settings lock. None
    there: nothing written."""
    import yaml

    from alphaavatar.agents.utils.files.atomic import locked_directory

    created: list[Path] = []
    target = paths.settings_file
    with locked_directory(_settings_lock(paths, created)):
        settings = read_settings(paths)
        if key not in settings:
            return
        expected = {name: value for name, value in settings.items() if name != key}
        text = _without(target.read_text(encoding="utf-8"), key)
        try:
            kept = parse_document(target, text) or {}
        except ConfigFileError:
            kept = None
        if kept != expected:
            text = yaml.safe_dump(expected, sort_keys=False, allow_unicode=True) if expected else ""

        temporary = target.with_name(f".{target.name}.{secrets.token_hex(8)}.tmp")
        try:
            with temporary.open("x", encoding="utf-8", newline="\n") as stream:
                stream.write(text)
                stream.flush()
                os.fsync(stream.fileno())
            temporary.chmod(target.stat().st_mode)
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)


def commit_default(
    paths: ApplicationPaths,
    name: str,
    created: list[Path],
    staged: list[Path],
    *,
    replace: bool,
    credentials: Mapping[str, str] | None = None,
) -> str:
    """The default bundle once ``name`` is made it, unless one is set and not ``replace``.

    Replacing the settings commits the default and the stored credentials, with
    ``credentials`` merged in, together. What it makes is recorded in ``created`` and
    ``staged`` for the caller to remove on failure; once the file in ``staged`` is gone, the
    replacement committed.
    """
    from alphaavatar.agents.utils.files.atomic import locked_directory

    from .credentials.sources import prune_credentials_locked, write_credentials_locked

    if (default := read_settings(paths).get("default_bundle")) is not None and not replace:
        return default

    directory = _settings_lock(paths, created)
    # Read, decide and replace under one lock: concurrent inits never both become default.
    with locked_directory(directory):
        settings = read_settings(paths)
        if (default := settings.get("default_bundle")) is not None and not replace:
            return default

        changes = {"default_bundle": name}
        if credentials:
            stored = write_credentials_locked(paths, credentials)
            created.append(stored)  # Named by the replacement below, or removed.
            changes["credentials"] = stored.name
        _replace_settings_locked(paths, settings, changes, staged)
        if credentials:
            prune_credentials_locked(paths)  # Those it replaced, and any a killed run wrote.
    return name


def store_credentials(
    paths: ApplicationPaths, values: Mapping[str, str], remove: Sequence[str] = ()
) -> None:
    """Store ``values`` and remove ``remove`` from the stored credentials, the others kept: a
    new file, named by one replacement of the settings under their lock. Before it commits, a
    failure leaves the settings and the credentials they name as they were."""
    from alphaavatar.agents.utils.files.atomic import locked_directory

    from .credentials.sources import prune_credentials_locked, write_credentials_locked

    created: list[Path] = []
    staged: list[Path] = []
    try:
        with locked_directory(_settings_lock(paths, created)):
            settings = read_settings(paths)
            stored = write_credentials_locked(paths, values, remove)
            created.append(stored)
            _replace_settings_locked(paths, settings, {"credentials": stored.name}, staged)
            prune_credentials_locked(paths)
    except BaseException:
        if not staged or staged[0].exists():  # Not committed: what it wrote goes.
            for path in reversed([*created, *staged]):
                try:
                    path.rmdir() if path.is_dir() else path.unlink()
                except OSError:
                    continue
        raise


def set_default_bundle(paths: ApplicationPaths, name: str) -> None:
    """Make an existing bundle the default: one replacement of the settings, under their lock.
    Before it commits, a failure leaves the settings as they were."""
    path = bundle_path(paths, name)
    if not path.is_file():
        raise ConfigReferenceError(f"Bundle {name!r} does not exist: {path}")

    created: list[Path] = []
    staged: list[Path] = []
    try:
        commit_default(paths, name, created, staged, replace=True)
    except BaseException:
        for temporary in staged:
            temporary.unlink(missing_ok=True)  # Gone once the replacement committed.
        raise
