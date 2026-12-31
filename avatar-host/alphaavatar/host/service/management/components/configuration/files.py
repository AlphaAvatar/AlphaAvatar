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
"""The application home's configuration and stored credentials, as the management service
reads and writes them: the same files, names and commits as ``config init`` and setup.

A configuration file is shown as it is written, with a ``revision`` (the SHA-256 of its bytes)
that a save must name: a file someone changed meanwhile is never overwritten. A bundle is read,
for its revision too, only where it really is in the bundles directory, and a profile only where
it really is in its name's own directory, as loading reads one: one a link leads elsewhere is
never opened, and has no revision. Saving a file's
text checks only that it reads as loading reads a file and is a mapping; whether the
configuration is valid is ``config check``'s answer, and whether it runs is the Avatar's.
Credentials are never returned: a name, where its
value would come from, and when the stored ones last changed. Every function here does file
I/O and runs off the event loop.
"""

from __future__ import annotations

import errno
import hashlib
import json
import os
import re
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.core.log.records import Redactor
from alphaavatar.host.configs.files.names import (
    NAME,
    PROFILE,
    bundle_path,
    check_bundle_name,
    check_inside,
    check_profile_place,
    profile_files,
    profile_path,
)
from alphaavatar.host.configs.files.reading import (
    ConfigFileError,
    ConfigReferenceError,
    parse_document,
)
from alphaavatar.host.configs.settings import read_settings

from ...errors import ManagementError

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Iterable, Mapping, Sequence

    from alphaavatar.host.configs.schemas import ConfigSource
    from alphaavatar.host.workspace.schemas import ApplicationPaths

KINDS = ("bundles", "profiles")
MAX_TEXT = 256 * 1024  # A configuration file's bytes, far above any real one
MASK = "[redacted]"
# What a file not read has in place of a revision: gone or not readable, or a bundle or profile a
# link leads outside its directory, never opened. Neither is one a start can be bound to.
MISSING, OUTSIDE = "missing", "outside"
# Held while the process environment is replaced and filled for an Avatar's start, and while it
# is read whole: a thread iterating it as another changes it would fail.
ENVIRONMENT = threading.Lock()
# The variables whose values count as secrets, beside the credentials named as such.
_SECRET_NAME = re.compile(r"(?i)key|secret|token|passw|credential")


def _directory(paths: ApplicationPaths, kind: str) -> Path:
    return paths.configs.bundles_dir if kind == "bundles" else paths.configs.profiles_dir


def _path(paths: ApplicationPaths, kind: str, name: str) -> Path:
    """The file a configuration's kind and name select, refused outside its directory."""
    if kind not in KINDS:
        raise ManagementError("not_found", f"No configuration kind {kind!r}")

    try:
        label = f"{kind[:-1].capitalize()} {name!r}"
        if kind == "bundles":
            path = bundle_path(paths, check_bundle_name(name))
            check_inside(paths, path, _directory(paths, kind), label)
        elif PROFILE.fullmatch(name):
            path = check_profile_place(paths, name, label)
        else:
            raise ConfigReferenceError(f"{name!r} is not a profile name")
    except ConfigReferenceError as error:
        raise ManagementError("invalid_name", str(error)) from None
    return path


def _inside(paths: ApplicationPaths, path: Path, kind: str) -> bool:
    """Whether a bundle's file really is in the bundles directory, and a profile's in its name's
    own directory (``check_profile_place``), as loading checks before it reads one: resolving it
    opens nothing."""
    try:
        if kind == "profiles":
            name = path.relative_to(paths.configs.profiles_dir).with_suffix("").as_posix()
            check_profile_place(paths, name, path.name)
        else:
            check_inside(paths, path, _directory(paths, kind), path.name)
    except (ConfigReferenceError, ValueError):
        return False
    return True


def _names(paths: ApplicationPaths, kind: str) -> list[tuple[str, Path]]:
    """The bundles or profiles of the home, by name: one a link leads outside its directory is
    none, as loading refuses it (``_inside``)."""
    if kind == "profiles":
        return [(name, path) for name, path in profile_files(paths) if _inside(paths, path, kind)]

    directory = _directory(paths, kind)
    if not directory.is_dir():
        return []

    found = []
    for path in sorted(directory.glob("*.yaml")):
        name = path.relative_to(directory).with_suffix("").as_posix()
        if NAME.fullmatch(name) and path.is_file() and _inside(paths, path, kind):
            found.append((name, path))
    return found


def _read(path: Path) -> bytes:
    """A regular file's bytes as they are, refused before it can be waited on otherwise, such
    as a pipe in its place."""
    import stat

    descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
    with open(descriptor, "rb") as stream:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise OSError(errno.EINVAL, "not a regular file", str(path))
        return stream.read()


def _check_text(path: Path, text: str) -> None:
    """A configuration file's text, as loading reads ``path`` (``parse_document``): a mapping, or
    nothing; refused (``invalid_config_text``) larger than ``MAX_TEXT``, not read as YAML (or
    JSON, by its suffix) or holding a value its YAML type cannot hold, at the line and column
    the reading stopped at, and holding no mapping. Never the text, which may hold a credential."""
    if len(text.encode("utf-8")) > MAX_TEXT:
        raise ManagementError("invalid_config_text", f"Larger than {MAX_TEXT} bytes")

    try:
        data = parse_document(path, text)
    except ConfigFileError as error:
        where = "" if error.line is None else f" at line {error.line}"
        where += f", column {error.column}" if error.line is not None and error.column else ""
        place = {"line": error.line, "column": error.column}
        raise ManagementError("invalid_config_text", f"It {error.problem}{where}", result=place)
    if data is not None and not isinstance(data, dict):
        raise ManagementError("invalid_config_text", "A configuration file holds a mapping")


def _stamp(at: float) -> str:
    return datetime.fromtimestamp(at, UTC).isoformat()


def revision(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def known_secrets(paths: ApplicationPaths, environ: Mapping[str, str]) -> list[str]:
    """Every credential value this Host knows of, the longest first: the stored ones, and those
    the environment and the .env file hold under a credential's name."""
    from alphaavatar.host.configs.credentials.needs import default_credentials
    from alphaavatar.host.configs.credentials.sources import env_file_values, read_stored

    stored = dict(read_stored(paths).credentials)
    try:
        file = env_file_values(environ)
    except (OSError, ValueError):
        file = {}
    names = {*default_credentials(), *stored}
    values = {
        value
        for source in (environ, file, stored)
        for name, value in source.items()
        if (name in names or _SECRET_NAME.search(name)) and 4 <= len(value) <= 4096
    }
    return sorted(values, key=len, reverse=True)


def scrubber(paths: ApplicationPaths, environ: Mapping[str, str]) -> Callable[[str], str]:
    """What masks, in a command's output, every credential value this Host knows of, and what
    the Host log masks (URL credentials, authorization headers)."""
    known = known_secrets(paths, environ)
    with ENVIRONMENT:
        redact = Redactor()  # Reads the process environment's secrets.

    def scrub(text: str) -> str:
        for value in known:
            text = text.replace(value, MASK)
        return redact(text, limit=None)

    return scrub


def _profile(paths: ApplicationPaths, path: Path) -> str:
    """A profile a load read, by its name in the home (``profiles/<name>``): as the load named it
    in the profiles directory, or as resolved there, a home reached through an alias."""
    directory = paths.configs.profiles_dir
    for under in (directory, directory.resolve()):
        if path.is_relative_to(under):
            return f"profiles/{path.relative_to(under).with_suffix('').as_posix()}"
    return str(path)


def files_read(
    paths: ApplicationPaths, source: ConfigSource, files: Mapping[Path, bytes]
) -> dict[str, str]:
    """The revision of each file the load of ``source`` read (``load_application(files=...)``),
    as it read it, by what chose it: the configuration as it was given, a bundle by its name
    (``bundles/<name>``) and a file by its path, wherever that is, as a check names either
    (``snapshot``); each profile by its name in the home (``profiles/<name>``). The name is the
    rule its file is read by again (``current_files``): a file given by its path is never taken
    for a bundle because it lies among them."""
    given = source.path.expanduser().absolute()
    named = f"bundles/{source.bundle}" if source.bundle else str(given)
    return {
        named if path == given else _profile(paths, path): revision(data)
        for path, data in files.items()
    }


def _current(paths: ApplicationPaths, path: Path, kind: str | None) -> str:
    """A file's revision now: a bundle's or profile's (``kind``) read only where it really is in
    its kind's directory, ``outside`` for one a link leads elsewhere, never opened (``_inside``);
    a file given by its path (None) read where it is; ``missing`` for one gone or not readable."""
    if kind is not None and not _inside(paths, path, kind):
        return OUTSIDE
    try:
        return revision(_read(path))
    except OSError:
        return MISSING


def sources(
    paths: ApplicationPaths, target: str | None, overrides: Sequence[str] = ()
) -> tuple[dict[str, str], dict[str, str]]:
    """The revision of each file the configuration ``target`` and its overrides read, as start
    would choose them, now, and the file each section that names a profile is read from (by
    name; any other section is the configuration's own): the file or bundle, and the profiles it or a
    ``profiles.<section>=<name>`` override names, as loading composes them for either. Empty
    when it names nothing readable, a bundle a link leads outside the home's bundles too, never
    opened; a profile is read as loading reads one, ``outside`` and ``missing`` in place of a
    revision where it is not (``_current``). A file given by its path is read where it is."""
    import yaml
    from omegaconf.errors import OmegaConfBaseException

    from alphaavatar.host.configs.loading.loader import profile_references
    from alphaavatar.host.configs.loading.selection import is_file_argument

    try:
        if target is not None and is_file_argument(target):
            path = Path(target).expanduser().absolute()
            key = str(path)
        else:
            name = target if target is not None else read_settings(paths).get("default_bundle")
            if name is None:
                return {}, {}

            path, key = bundle_path(paths, name), f"bundles/{name}"
            if not _inside(paths, path, "bundles"):
                return {}, {}  # Refused as start selects it, before it is read
        data = _read(path)
    except (ConfigReferenceError, OSError):
        return {}, {}

    # The profiles it names, as a YAML or JSON file names them, then those overrides choose.
    files = {key: revision(data)}
    try:
        text = data.decode("utf-8")
        written = (
            json.loads(text) if path.suffix.lower() == ".json" else yaml.safe_load(text)
        ) or {}
        references = profile_references(written, overrides)
    except (yaml.YAMLError, OmegaConfBaseException, AttributeError, TypeError, ValueError):
        references = {}  # A load fails on it too, reading nothing more

    sections = {}
    for section, profile in references.items():
        if isinstance(profile, str) and PROFILE.fullmatch(profile):
            files[f"profiles/{profile}"] = _current(paths, profile_path(paths, profile), "profiles")
            sections[str(section)] = f"profiles/{profile}"
    return files, sections


def snapshot(
    paths: ApplicationPaths, target: str | None, overrides: Sequence[str] = ()
) -> dict[str, str]:
    """The revision of each file the configuration ``target`` and its overrides read, now, as
    ``sources`` reads them."""
    return sources(paths, target, overrides)[0]


def profile_revisions(paths: ApplicationPaths) -> dict[str, str | None]:
    """The revision of every profile of the home now, by its name in it (``profiles/<name>``),
    as ``profile_files`` lists them; None for one that cannot be read, and for one leading out
    of its own directory, which is never read, as loading refuses it (``_current``)."""
    found: dict[str, str | None] = {}
    for name, path in profile_files(paths):
        now = _current(paths, path, "profiles")
        found[f"profiles/{name}"] = None if now in (MISSING, OUTSIDE) else now
    return found


def current_files(paths: ApplicationPaths, files: Mapping[str, str]) -> dict[str, str]:
    """The revisions those files have now, each read by the rule its name gives (``_current``):
    a bundle or profile by its name in the home only inside its directory, ``outside`` where a
    link leads elsewhere now, never opened; a file by its path where it is; ``missing`` for one
    gone. Neither is a revision: either is a change."""
    now = {}
    for name in files:
        kind, _, rest = name.partition("/")
        if kind in KINDS:
            now[name] = _current(paths, _directory(paths, kind) / f"{rest}.yaml", kind)
        else:
            now[name] = _current(paths, Path(name), None)
    return now


"""Configuration files"""


def list_configs(paths: ApplicationPaths) -> dict[str, Any]:
    """The bundles and profiles of the home, with their revisions, and the default bundle; one
    a link leads outside its directory is not one of them, and is never opened (``_names``)."""
    try:
        default, problem = read_settings(paths).get("default_bundle"), None
    except ConfigReferenceError as error:
        default, problem = None, str(error)
    listed = {
        kind: [
            {"name": name, "revision": revision(path.read_bytes())}
            for name, path in _names(paths, kind)
        ]
        for kind in KINDS
    }
    return {"default_bundle": default, "settings_problem": problem, **listed}


def config_bytes(paths: ApplicationPaths, kind: str, name: str) -> bytes:
    """A configuration file's bytes, as its kind and name select it: refused where the name is
    not one of its kind's or its file is outside its directory (``invalid_name``), where it is
    not there (``not_found``), and where it cannot be read (``unreadable``)."""
    path = _path(paths, kind, name)
    try:
        return _read(path)
    except FileNotFoundError:
        raise ManagementError("not_found", f"No {kind[:-1]} {name!r}") from None
    except OSError:
        raise ManagementError("unreadable", f"The {kind[:-1]} {name!r} cannot be read") from None


def config_text(paths: ApplicationPaths, kind: str, name: str) -> tuple[bytes, str]:
    """A configuration file's bytes and its text, as ``config_bytes`` reads them: refused where it
    is no text (``unreadable``)."""
    data = config_bytes(paths, kind, name)
    try:
        return data, data.decode("utf-8")
    except UnicodeDecodeError:
        raise ManagementError("unreadable", f"The {kind[:-1]} {name!r} cannot be read") from None


def read_config(
    kind: str,
    name: str,
    data: bytes,
    text: str,
    known: Sequence[str],
    hidden: Collection[tuple[int, int]] | None,
) -> dict[str, Any]:
    """A configuration file as written (``data``, its ``text``), its revision that of its bytes,
    line endings and all. A credential value it holds is masked where it is written
    (``masked_credentials``): one under a credential's key, one this Host knows of (``known``),
    and each the modules installed declare a credential's, or cannot say is not one (``hidden``,
    by line and column; None: which are is not known here, so every text but a credential's name
    alone). ``editable`` is false where anything is masked, as saving the masked text would
    replace what it hides."""
    import yaml

    from alphaavatar.host.configs.view import masked_credentials

    try:
        shown = masked_credentials(text, known, hidden=hidden)
    except yaml.YAMLError as error:
        # Never shown unmasked: replacing it whole over its revision still works.
        mark = getattr(error, "problem_mark", None)
        where = f" at line {mark.line + 1}, column {mark.column + 1}" if mark else ""
        raise ManagementError(
            "config_not_yaml",
            f"The {kind[:-1]} {name!r} is not valid YAML{where}, so the credentials it may hold "
            "cannot be told apart and it is not shown: fix it on the Host, or save a "
            "replacement over its revision",
            result={"revision": revision(data)},
        ) from None
    if shown == text:
        problem = None
    elif hidden is None:
        problem = (
            "Which of its values are credentials cannot be told here, so they are masked: "
            "edit it on the Host"
        )
    else:
        problem = "It holds a credential's value: store it instead"
    return {
        "kind": kind,
        "name": name,
        "revision": revision(data),
        "text": shown,
        "editable": shown == text,
        "problem": problem,
    }


def _over(path: Path, kind: str, name: str, base_revision: str | None) -> None:
    """Refuse a write over another revision than the file has: ``exists`` for one to create,
    ``revision_conflict`` for one changed since, each with the revision it has now."""
    try:
        current = revision(path.read_bytes())
    except FileNotFoundError:
        current = None
    if current != base_revision:
        if base_revision is None:
            raise ManagementError("exists", f"The {kind[:-1]} {name!r} exists", result=current)
        message = f"The {kind[:-1]} {name!r} changed since {base_revision}"
        raise ManagementError("revision_conflict", message, result=current)


def check_write(
    paths: ApplicationPaths, kind: str, name: str, text: str, base_revision: str | None
) -> dict[str, Any]:
    """A configuration file's text to write over the revision ``base_revision`` names (None:
    the file created), checked as writing it checks (``_check_text``, ``_over``): what its
    operation records before it writes, the revision written included, never the text."""
    path = _path(paths, kind, name)
    _check_text(path, text)
    _over(path, kind, name, base_revision)
    written = revision(text.encode("utf-8"))
    return {"kind": kind, "name": name, "base_revision": base_revision, "revision": written}


def write_config(
    paths: ApplicationPaths, kind: str, name: str, text: str, base_revision: str | None
) -> dict[str, str]:
    """Save a configuration file over the revision ``base_revision`` names, or create it when
    that is None, under the home's configuration lock, replaced whole and flushed to the disk;
    refused, with the current revision, when the file is not that one (``_over``)."""
    from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

    path = _path(paths, kind, name)
    _check_text(path, text)
    paths.configs.root.mkdir(parents=True, exist_ok=True)
    with locked_directory(paths.configs.root):
        _over(path, kind, name, base_revision)
        write_text_atomic(path, text, durable=True)
    return {"kind": kind, "name": name, "revision": revision(text.encode("utf-8"))}


def create_bundle(
    paths: ApplicationPaths, name: str, avatar_id: str, *, create_only: bool = False
) -> dict[str, Any]:
    """A new bundle and its profiles, as ``config init`` creates them; ``create_only``, never
    made the default, even where none is set."""
    from alphaavatar.host.configs import create_bundle as create

    try:
        created = create(paths, name, avatar_id=avatar_id, create_only=create_only)
    except FileExistsError as error:
        raise ManagementError("exists", f"Refusing to overwrite {error.filename}") from None
    except (ConfigReferenceError, ValueError) as error:
        raise ManagementError("invalid_request", str(error)) from None
    directory = paths.configs.profiles_dir
    profiles = [path.relative_to(directory).with_suffix("").as_posix() for path in created.profiles]
    return {"bundle": name, "profiles": profiles, "default_bundle": created.default_bundle}


def set_default(
    paths: ApplicationPaths, name: str, reviewed: Mapping[str, str] | None = None
) -> dict[str, str]:
    """Make the bundle ``name`` the default. Given ``reviewed`` (each file's revision as a check
    read it, as ``snapshot`` names them), only while the files the bundle reads now are those at
    those revisions: compared under the configuration lock every write of them takes, the default
    committed before it is let go, so no write lands between (``configuration_changed``, with the
    files changed or added, the default as it was). Without it, chosen as ``config`` chooses one.
    A name no bundle may have is refused before anything is read (``invalid_name``)."""
    from alphaavatar.agents.utils.files.atomic import locked_directory
    from alphaavatar.host.configs.settings import set_default_bundle

    try:
        name = check_bundle_name(name)
    except ConfigReferenceError as error:
        raise ManagementError("invalid_name", str(error)) from None
    try:
        if reviewed is None:
            set_default_bundle(paths, name)
            return {"default_bundle": name}
        paths.configs.root.mkdir(parents=True, exist_ok=True)
        with locked_directory(paths.configs.root):
            now = snapshot(paths, name)
            changed = sorted(key for key in {*now, *reviewed} if now.get(key) != reviewed.get(key))
            if changed:
                message = "Changed since it was checked: " + ", ".join(changed)
                raise ManagementError("configuration_changed", message, result={"files": changed})
            set_default_bundle(paths, name)
    except ConfigReferenceError as error:
        raise ManagementError("not_found", str(error)) from None
    return {"default_bundle": name}


"""Credentials"""


def _sources(
    paths: ApplicationPaths, environ: Mapping[str, str]
) -> tuple[list[dict[str, Any]], Any]:
    """Where a start would read each credential this Host knows of from, never its value: the
    environment first, then the .env file, then the stored ones, as loading fills a credential
    (null: nowhere), and whether it is stored; and the stored ones as read."""
    from alphaavatar.agents.utils import credential
    from alphaavatar.host.configs.credentials.needs import default_credentials
    from alphaavatar.host.configs.credentials.sources import env_file_values, read_stored

    settings = read_stored(paths)
    stored = dict(settings.credentials)
    try:
        file = env_file_values(environ)
    except (OSError, ValueError):
        file = {}

    items = []
    for name in sorted({*default_credentials(), *stored}):
        source = next(
            (
                label
                for label, values in (
                    ("environment", environ),
                    ("env_file", file),
                    ("stored", stored),
                )
                if credential(name, values) is not None
            ),
            None,
        )
        items.append({"name": name, "source": source, "stored": name in stored})
    return items, settings


def credentials(paths: ApplicationPaths, environ: Mapping[str, str]) -> dict[str, Any]:
    """Each credential this Host knows of, never its value: where a start would read it from
    (``_sources``), whether it is stored, and when the stored ones changed."""
    from alphaavatar.host.configs.credentials.sources import credentials_path

    items, settings = _sources(paths, environ)
    try:
        path = credentials_path(paths)
        changed = _stamp(path.stat().st_mtime) if path is not None else None
    except (ConfigReferenceError, OSError):
        changed = None
    problem = str(settings.error) if settings.error is not None else None
    return {"credentials": items, "stored_changed_at": changed, "problem": problem}


def check_credentials(values: Mapping[str, str], remove: Iterable[str]) -> None:
    """Refuse, before anything is written, a write of nothing, or a value that cannot be stored
    (``invalid_credentials``: the message names it, never its value)."""
    from alphaavatar.host.configs.credentials.sources import check_values

    if not values and not list(remove):
        raise ManagementError("invalid_request", "Nothing to store or remove")
    try:
        check_values(values)
    except ValueError as error:
        raise ManagementError("invalid_credentials", str(error)) from None


def update_credentials(
    paths: ApplicationPaths, values: Mapping[str, str], remove: Iterable[str]
) -> None:
    """Store ``values`` and remove ``remove`` from the stored credentials in one commit."""
    from alphaavatar.host.configs.settings import store_credentials

    remove = list(remove)
    if not values and not remove:
        raise ManagementError("invalid_request", "Nothing to store or remove")

    try:
        store_credentials(paths, dict(values), remove)
    except (ConfigReferenceError, ValueError) as error:
        # The messages name credentials, never their values.
        raise ManagementError("invalid_credentials", str(error)) from None
