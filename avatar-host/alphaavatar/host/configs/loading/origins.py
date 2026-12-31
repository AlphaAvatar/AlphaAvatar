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
the bundle itself, and an override merges over both, a mapping into a mapping key by key and
any other value in place of its node. A setting is located in the file of its section, at the
keys after the section for a profile, with the line of its key, or of the nearest key written
when it is not; the part's title is its schema's. Each key written in a configuration's files is
read the same way (``written``), and which bundles share each file, through the links on the
way to it (``sharing``). Only keys, names, lines, which nodes are mappings and which values are
interpolations are kept: no value, so nothing here can show a credential. Reading is pure.
"""

from __future__ import annotations

import os
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.workspace import platform_application_root, resolve_application_paths

from ..files.names import NAME, PROFILE, check_inside, check_profile_place, profile_path
from ..files.reading import ConfigFileError, ConfigReferenceError, read_config, read_overrides
from ..schemas.origin import Origin

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping, Sequence

    from alphaavatar.host.workspace.schemas import ApplicationPaths

    from ..schemas import ConfigSource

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


def _text(path: Path, texts: Mapping[Path, bytes] | None = None) -> str | None:
    """A file's text, as ``texts`` gives it where it does (``read_config``)."""
    try:
        data = texts.get(path.resolve()) if texts else None
        return (path.read_bytes() if data is None else data).decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def _part(section: str | None) -> str | None:
    """The part a section configures, by the title its schema gives it, else its name."""
    from alphaavatar.agents.configs import AvatarConfig

    field = AvatarConfig.model_fields.get(section) if section else None
    return field.title if field is not None and field.title else section


def profile_file(paths: ApplicationPaths, name: str) -> Path:
    """The file a profile name reads, wherever the links on its way lead: what bundles naming
    it by other names share with it."""
    return profile_path(paths, name).resolve()


def _bundles(paths: ApplicationPaths) -> Iterator[tuple[str, Path]]:
    """Each bundle of the home, by name, with its file as named, as start selects them: one
    whose file is outside the home's bundles is none."""
    for path in sorted(paths.configs.bundles_dir.glob("*.yaml")):
        if not NAME.fullmatch(path.stem):
            continue
        try:
            check_inside(paths, path, paths.configs.bundles_dir, path.stem)
        except ConfigReferenceError:
            continue
        yield path.stem, path


def _read_by(paths: ApplicationPaths, section: str, name: Any) -> Path | None:
    """The profile a bundle's ``profiles.<section>`` reads, as named, as loading reads it; None
    where loading refuses it before reading (``compose_profiles``): not a profile's name, one of
    another section's directory, or one leading out of its own."""
    from .composing import profile_section

    if not isinstance(name, str) or not PROFILE.fullmatch(name) or profile_section(name) != section:
        return None
    try:
        return check_profile_place(paths, name, f"profiles.{section}")
    except ConfigReferenceError:
        return None


def references(paths: ApplicationPaths, unread: list[str] | None = None) -> list[tuple[str, Path]]:
    """Each file each bundle of the home reads, as it names it: its own, then each profile its
    ``profiles`` names that loading reads (``_read_by``); a bundle that does not read as a
    mapping names none. One loading cannot read is added to ``unread`` when given: which profiles
    it names is not known."""
    found = []
    for bundle, path in _bundles(paths):
        found.append((bundle, path))
        try:
            _, document = read_config(path)
        except ConfigFileError:  # Its own check names it; this one goes on without it.
            if unread is not None:
                unread.append(bundle)
            continue
        named = document.get("profiles") if isinstance(document, dict) else None
        for section, name in named.items() if isinstance(named, dict) else ():
            if (read := _read_by(paths, str(section), name)) is not None:
                found.append((bundle, read))
    return found


def referencing(
    paths: ApplicationPaths, unread: list[str] | None = None
) -> dict[Path, tuple[str, ...]]:
    """Each file the bundles of the home read, as the file it is wherever links lead
    (``profile_file``), with the bundles reading it, whatever name each gives it
    (``references``)."""
    found: dict[Path, list[str]] = {}
    for bundle, path in references(paths, unread):
        named = found.setdefault(path.resolve(), [])
        if bundle not in named:
            named.append(bundle)
    return {file: tuple(bundles) for file, bundles in found.items()}


def _passes(path: Path) -> list[Path]:
    """Each place a name's resolution passes through, its directories' links followed: the
    name itself, then each link's target in turn, to the file it reads."""
    places = [path.parent.resolve() / path.name]
    while places[-1].is_symlink() and len(places) <= 40:  # As the system gives up on a loop.
        target = places[-1].parent / os.readlink(places[-1])
        places.append(target.parent.resolve() / target.name)
    return places


def _named(paths: ApplicationPaths, file: Path) -> str | None:
    """A configuration file's name in the home (``bundles/<name>``, ``profiles/<name>``); None
    for one outside its kind's directory."""
    for kind, directory, names in (
        ("bundles", paths.configs.bundles_dir, NAME),
        ("profiles", paths.configs.profiles_dir, PROFILE),
    ):
        with suppress(ValueError):
            name = file.relative_to(directory.resolve()).with_suffix("").as_posix()
            if file.suffix == ".yaml" and names.fullmatch(name):
                return f"{kind}/{name}"
    return None


def sharing(
    paths: ApplicationPaths, path: Path, found: Sequence[tuple[str, Path]]
) -> dict[str, Any]:
    """Who shares a configuration file, as ``path`` names it, among the files the bundles read
    (``found``, from ``references``): every bundle reading the file it leads to (``bundles``),
    whom a change of that file reaches; and, where ``path`` is itself a link, the file it leads
    to by its name in the home (None outside its directories), with the bundles reading through
    the link (``link``), whom alone a save by this name reaches, as a save replaces the file it
    names: the link, not what it leads to."""
    real = path.resolve()
    bundles = list(dict.fromkeys(bundle for bundle, named in found if named.resolve() == real))
    if not path.is_symlink():
        return {"bundles": bundles, "link": None}

    place = _passes(path)[0]
    through = dict.fromkeys(bundle for bundle, named in found if place in _passes(named))
    return {"bundles": bundles, "link": {"target": _named(paths, real), "bundles": [*through]}}


def _overridden(
    changes: Any, composed: Any, path: tuple[str, ...] = ()
) -> Iterator[tuple[str, ...]]:
    """The nodes the overrides (``changes``) put in place as loading merges them over the
    configuration ``composed`` from its files: a mapping into a mapping key by key; any other
    value, or a mapping where the files hold none, whole, at the path it is given at."""
    if isinstance(changes, dict) and isinstance(composed, dict):
        for key, change in changes.items():
            yield from _overridden(change, composed.get(key), (*path, str(key)))
    else:
        yield path


def _from_files(
    document: dict[str, Any],
    references: dict[str, Any],
    paths: ApplicationPaths,
    texts: Mapping[Path, bytes] | None = None,
) -> dict[str, Any]:
    """``document`` as loading composes it before the overrides: each section a profile fills
    as that profile holds it, or empty where it does not read as a mapping."""
    composed = {key: value for key, value in document.items() if key != "profiles"}
    for section, name in references.items():
        if (path := _read_by(paths, section, name)) is not None:
            body = None
            with suppress(ConfigFileError):
                body = read_config(path, texts=texts)[1]
            composed[section] = body if isinstance(body, dict) else {}
    return composed


def _paths(source: ConfigSource, document: dict[str, Any]) -> ApplicationPaths:
    """The application home ``source`` belongs to, or the one its ``application.home`` names."""
    if source.home is not None:
        from alphaavatar.host.workspace.schemas import ApplicationPaths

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


def _keys(node: Any, path: tuple[str, ...]) -> Iterator[dict[str, Any]]:
    """Each key under ``node`` with its line, by the keys leading to it: a mapping's, its own
    before those a merge key brings in, and a sequence's items by index; and whether a value
    is an interpolation, which loading resolves rather than takes as written."""
    import yaml

    if isinstance(node, yaml.MappingNode):
        items = [(str(key.value), key, value) for key, value in _pairs(node)]
    elif isinstance(node, yaml.SequenceNode):
        items = [(str(index), value, value) for index, value in enumerate(node.value)]
    else:
        return

    done = set()
    for key, at, value in items:
        if key in done:  # Its own first, then those merge keys bring: loading keeps the first.
            continue
        done.add(key)
        keys = (*path, key)
        expression = isinstance(value, yaml.ScalarNode) and "${" in str(value.value)
        yield {"path": list(keys), "line": at.start_mark.line + 1, "expression": expression}
        yield from _keys(value, keys)


def written(
    source: ConfigSource, files: Mapping[Path, bytes]
) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """Where a configuration's sections are written, and each key in them, from the bytes its
    load read (``load_application(files=...)``): each section with the file holding it, the
    bundle or the profile its ``profiles`` places there, by its name in the home
    (``bundles/<name>``, ``profiles/<name>``); and each key written, by the keys leading to it
    in the configuration, a profile's under its section, with its line (``_keys``). No value is
    kept."""
    import yaml

    from .loader import profile_references

    named = source.path.expanduser().absolute()
    text = files[named].decode("utf-8")
    document = yaml.safe_load(text) or {}
    paths = _paths(source, document)
    own = f"bundles/{source.bundle}" if source.bundle else shown(named, paths.root)

    sections = {key: own for key in document if key != "profiles"}
    found = [
        key
        for key in _keys(yaml.compose(text, Loader=yaml.SafeLoader), ())
        if key["path"][0] != "profiles"
    ]
    for section, name in profile_references(document).items():
        data = files.get(profile_path(paths, name))
        if data is None:  # Not read: loading refused the reference first.
            continue
        sections[section] = f"profiles/{name}"
        found += _keys(yaml.compose(data.decode("utf-8"), Loader=yaml.SafeLoader), (section,))
    return sections, found


def locate(
    source: ConfigSource,
    failures: Sequence[tuple[str, str]],
    overrides: Sequence[str] = (),
    texts: Mapping[Path, bytes] | None = None,
) -> tuple[Origin, ...]:
    """Each failure, a setting's location and what is wrong with it, with the file it was
    read from as loading composes ``source`` with ``overrides``: a setting at or under a node an
    override puts in place is the override's; any other is in its section's profile when the
    bundle places one there, else in the file itself. A file in ``texts`` is read as the bytes
    given there, as loading read it (``read_config``)."""
    from omegaconf import OmegaConf
    from omegaconf.errors import OmegaConfBaseException

    from .loader import profile_references

    if not failures:
        return ()
    try:
        _, document = read_config(source.path, texts=texts)
    except ConfigFileError:
        document = None
    document = document if isinstance(document, dict) else {}
    try:
        changes = OmegaConf.to_container(read_overrides(overrides))
        references = profile_references(document, overrides)
    except (OmegaConfBaseException, ValueError, TypeError):  # Read as loading could not.
        changes, references = {}, {}

    paths = _paths(source, document)
    overridden = [*_overridden(changes, _from_files(document, references, paths, texts))]
    named = referencing(paths) if references else {}

    origins = []
    read: dict[Path, str | None] = {}
    for location, problem in failures:
        keys = location.split(".") if location and location != "<root>" else []
        section = keys[0] if keys else None
        part = _part(section)
        # Set by an override: at or under a node it puts in place.
        if any(tuple(keys[: len(node)]) == node for node in overridden):
            origins.append(Origin(location, problem, section, part))
            continue

        reference = references.get(section) if section is not None else None
        if isinstance(reference, str) and PROFILE.fullmatch(reference):
            path, inside = profile_path(paths, reference), keys[1:]
            where, bundles = f"profiles.{section}", named.get(profile_file(paths, reference), ())
        else:
            path, inside, where, bundles = source.path, keys, None, ()

        if path not in read:
            read[path] = _text(path, texts)
        line, written = _line(read[path], inside)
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
        bundles = referencing(paths).get(error.path.resolve(), ())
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
