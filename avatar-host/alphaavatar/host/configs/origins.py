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
"""Where each setting at fault was read: the file loading took it from, as it composes them.

A bundle places a profile under a section through its ``profiles``; any other section is in
the bundle itself, and an override applies over both. A setting is located in the file of its
section, at the keys after the section for a profile, with the line of its key, or of the
nearest key written when it is not; the part's title is its schema's. Only keys, names and
lines are read: no value is kept, so nothing here can show a credential. Reading is pure.
"""

from __future__ import annotations

import os
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .bundles import NAME, PROFILE, ConfigFileError, profile_path
from .paths import platform_application_root, resolve_application_paths
from .schemas.origin import Origin

if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

    from alphaavatar.host.workspace import ApplicationPaths

    from .schemas import ConfigSource

_MERGE = "tag:yaml.org,2002:merge"


def _pairs(node: Any) -> Iterator[tuple[Any, Any]]:
    """A mapping node's keys and values, its own before those a merge key brings in."""
    import yaml

    merged = []
    for key, value in node.value:
        if key.tag == _MERGE:
            merged += value.value if isinstance(value, yaml.SequenceNode) else [value]
        else:
            yield key, value
    for mapping in merged:
        if isinstance(mapping, yaml.MappingNode):
            yield from _pairs(mapping)


def _line(text: str | None, keys: Sequence[str]) -> tuple[int | None, bool]:
    """The line of the last of ``keys`` in the document ``text``, and whether it is written
    there; else the line of the nearest key that is. None where the text does not parse."""
    import yaml

    if text is None or not keys:
        return None, False
    try:
        node = yaml.compose(text, Loader=yaml.SafeLoader)
    except yaml.YAMLError:
        return None, False

    line = None
    for key in keys:
        found = None
        if isinstance(node, yaml.MappingNode):
            found = next((pair for pair in _pairs(node) if pair[0].value == key), None)
        elif isinstance(node, yaml.SequenceNode) and key.isdigit() and int(key) < len(node.value):
            found = (node.value[int(key)], node.value[int(key)])
        if found is None:
            return line, False
        line, node = found[0].start_mark.line + 1, found[1]
    return line, True


def _text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def _part(section: str | None) -> str | None:
    """The part a section configures, by the title its schema gives it, else its name."""
    from alphaavatar.agents.configs import AvatarConfig

    field = AvatarConfig.model_fields.get(section) if section else None
    return field.title if field is not None and field.title else section


def referencing(paths: ApplicationPaths) -> dict[str, tuple[str, ...]]:
    """Each profile name with the bundles of the home that name it, by their ``profiles``; a
    bundle that does not read as a mapping names none."""
    import yaml

    found: dict[str, list[str]] = {}
    for path in sorted(paths.configs.bundles_dir.glob("*.yaml")):
        if not NAME.fullmatch(path.stem) or (text := _text(path)) is None:
            continue
        try:
            document = yaml.safe_load(text)
        except yaml.YAMLError:
            continue
        references = document.get("profiles") if isinstance(document, dict) else None
        for name in references.values() if isinstance(references, dict) else ():
            if isinstance(name, str) and path.stem not in found.setdefault(name, []):
                found[name].append(path.stem)
    return {name: tuple(bundles) for name, bundles in found.items()}


def _overridden(overrides: Sequence[str]) -> list[tuple[str, ...]]:
    """The paths the overrides set, as loading merges them: a mapping's keys one by one into
    the node it overrides, any other value in place of the whole node it is given at."""
    from omegaconf import OmegaConf

    leaves: list[tuple[str, ...]] = []

    def walk(node: Any, path: tuple[str, ...]) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                walk(value, (*path, str(key)))
        else:
            leaves.append(path)

    walk(OmegaConf.to_container(OmegaConf.from_dotlist(list(overrides))), ())
    return leaves


def _paths(source: ConfigSource, document: dict[str, Any]) -> ApplicationPaths:
    """The application home ``source`` belongs to, or the one its ``application.home`` names."""
    if source.home is not None:
        from alphaavatar.host.workspace import ApplicationPaths

        return ApplicationPaths.from_root(source.home)
    application = document.get("application")
    chosen = application.get("home") if isinstance(application, dict) else None
    return resolve_application_paths(
        os.environ,
        default_root=platform_application_root(os.environ, Path.home()),
        home=chosen if isinstance(chosen, str) else None,
    )


def shown(path: Path, home: Path | None) -> str:
    """A file as a report names it: relative to the application home that holds it."""
    if home is not None and path.is_relative_to(home):
        return str(path.relative_to(home))
    return str(path)


def locate(
    source: ConfigSource, failures: Sequence[tuple[str, str]], overrides: Sequence[str] = ()
) -> tuple[Origin, ...]:
    """Each failure, a setting's location and what is wrong with it, with the file it was
    read from as loading composes ``source`` with ``overrides``: a setting no override sets is
    in its section's profile when the bundle places one there, else in the file itself."""
    import yaml
    from omegaconf.errors import OmegaConfBaseException

    from .loader import profile_references

    text = _text(source.path)
    try:
        document = yaml.safe_load(text) if text is not None else None
    except yaml.YAMLError:
        document = None
    document = document if isinstance(document, dict) else {}
    try:
        overridden = _overridden(overrides)
        references = profile_references(document, overrides)
    except (OmegaConfBaseException, ValueError, TypeError):  # Read as loading could not.
        overridden, references = [], {}

    paths = _paths(source, document)
    named = referencing(paths) if references else {}

    origins = []
    texts: dict[Path, str | None] = {}
    for location, problem in failures:
        keys = location.split(".") if location and location != "<root>" else []
        section = keys[0] if keys else None
        part = _part(section)
        # Set by an override: at a path it sets, or under a node it puts a whole value in place of.
        if any(tuple(keys[: len(leaf)]) == leaf for leaf in overridden if leaf):
            origins.append(Origin(location, problem, section, part))
            continue

        reference = references.get(section) if section is not None else None
        if isinstance(reference, str) and PROFILE.fullmatch(reference):
            path, inside = profile_path(paths, reference), keys[1:]
            where, bundles = f"profiles.{section}", named.get(reference, ())
        else:
            path, inside, where, bundles = source.path, keys, None, ()

        if path not in texts:
            texts[path] = _text(path)
        line, written = _line(texts[path], inside)
        origins.append(
            Origin(
                location,
                problem,
                section,
                part,
                shown(path, paths.root),
                ".".join(inside) or None,
                line,
                written,
                where,
                bundles,
            )
        )
    return tuple(origins)


def locate_file(error: ConfigFileError, source: ConfigSource | None) -> Origin:
    """Where a file loading could not read as configuration is, as the report names it: the
    file, relative to the application home; for a profile, the part its section configures,
    the reference placing it and every bundle naming it; the line the parser stopped at."""
    paths = _paths(source, {}) if source is not None else None
    section = error.reference.removeprefix("profiles.") if error.reference else None
    bundles: tuple[str, ...] = ()
    if section is not None and paths is not None:
        with suppress(ValueError):
            name = error.path.relative_to(paths.configs.profiles_dir).with_suffix("").as_posix()
            bundles = referencing(paths).get(name, ())
    return Origin(
        "",
        error.problem,
        section,
        _part(section),
        shown(error.path, paths.root if paths is not None else None),
        None,
        error.line,
        error.line is not None,
        error.reference,
        bundles,
    )
