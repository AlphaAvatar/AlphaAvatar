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
"""The bundle and its layered profiles, which a person edits, then loads like any other.

Each profile is written out in full from the schemas its settings belong to: the Avatar's
sections from Agents, the Host's from the Host, each selected implementation's own settings
from its installed package. Every value is its schema's default unless given; every
description is a comment. Setup writes its bundles the same way.
"""

from __future__ import annotations

import errno
import os
import textwrap
from typing import TYPE_CHECKING, Any, get_args

from pydantic import BaseModel

from .files.names import bundle_path, check_bundle_name, check_inside
from .loading.composing import layers, profile_name
from .schemas import CreatedBundle
from .settings import commit_default, create_directories, read_settings

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path

    from alphaavatar.host.workspace.schemas import ApplicationPaths

_BUNDLE = """\
# AlphaAvatar bundle {name}. Never write credentials here: set them in the environment or
# .env, or let `alphaavatar setup {name}` store those its parts read.
#   start:                    alphaavatar dev {name}
#   check without starting:   alphaavatar config check {name}
# Each profiles entry is configs/profiles/<entry>.yaml in this application home and may be
# shared by several bundles. A section's profiles are in its own directory,
# <group>/<layer>/<section>/<name>, by layer: host, agent runtime, and plugins (foundation,
# perception, tools); Setup offers each for that section alone. The Avatar identity belongs
# in this file.
# The application home (per platform, or ALPHAAVATAR_HOME) holds this file, so do not set
# application.home here.

{avatar}

profiles:
{profiles}
"""

_PROFILE = """\
# AlphaAvatar {section} profile. Bundles reference it as {reference}.
# Every setting is written out as its schema gives it; edit any, then `alphaavatar config check`.
# Never write credentials here.

{body}"""

WIDTH = 100  # Comments wrap within it.


def _model(annotation: Any) -> type[BaseModel] | None:
    """The settings model a field holds, alone or in a union with None."""
    from pydantic import BaseModel

    for candidate in (annotation, *get_args(annotation)):
        if isinstance(candidate, type) and issubclass(candidate, BaseModel):
            return candidate
    return None


def _schema(model: type[BaseModel]) -> tuple[dict[str, Any], dict[str, Any]]:
    """A schema's settings in full as its defaults give them, as JSON reads them, and each
    one's description with its own settings' descriptions. A nested schema is read, never
    made: making one may read the environment, whose values are no defaults to write."""
    from pydantic import TypeAdapter
    from pydantic_core import PydanticUndefined

    values: dict[str, Any] = {}
    notes: dict[str, Any] = {}
    for name, field in model.model_fields.items():
        nested, inner = _model(field.annotation), {}
        if nested is not None and field.default_factory is nested:
            value, inner = _schema(nested)
        elif field.default_factory is not None:
            value = field.default_factory()  # type: ignore[call-arg]
        elif field.default is not PydanticUndefined:
            value = field.default
        else:
            value = None  # Required: what is given takes its place.

        values[name] = TypeAdapter(Any).dump_python(value, mode="json")
        notes[name] = (field.description, inner)
    return values, notes


def _merged(values: Mapping[str, Any], given: Mapping[str, Any]) -> dict[str, Any]:
    """``values`` with ``given`` in place: a mapping given where one is merged into it."""
    from pydantic import TypeAdapter

    merged = dict(values)
    for key, value in given.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict) and merged[key]:
            merged[key] = _merged(merged[key], value)
        else:
            merged[key] = TypeAdapter(Any).dump_python(value, mode="json")
    return merged


def _implementation(location: str, name: Any) -> dict[str, type[BaseModel]]:
    """The settings the implementation a setting selects reads itself, each a model, by its
    key in the section (``settings``), where its package is installed: a mapping of entries,
    which holds none until one is written, has no defaults to write."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import PluginError, resolve_plugin

    if not isinstance(name, str):
        return {}
    try:
        declared = resolve_plugin(AvatarConfig.selections()[location], name).factory.settings()
    except PluginError:  # Not installed.
        return {}
    return {
        key: kind
        for key, kind in declared.items()
        if isinstance(kind, type) and issubclass(kind, BaseModel)
    }


def section_settings(
    section: str, given: Mapping[str, Any] | None = None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """A section's settings in full, and their descriptions: its schema's defaults with
    ``given`` in place, and the settings each implementation it selects reads itself (its
    ``init_config``) as that implementation's own schema makes them of what is given, where
    its package is installed."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.host.service.sessions.factory import session_settings

    from .host_config import HostConfig

    model = (
        HostConfig if section == "host" else _model(AvatarConfig.model_fields[section].annotation)
    )
    assert model is not None
    values, notes = _schema(model)
    values = _merged(values, given or {})

    # Each implementation's own settings, where they sit beside the setting selecting it.
    places: dict[tuple[str, ...], type[BaseModel]]
    if section == "host":
        places = {("rtc", "init_config"): session_settings(values["rtc"]["backend"])}
    else:
        places = {}
        for location in AvatarConfig.selections():
            *where, _ = location.split(".")
            if where[0] != section:
                continue
            owner: Any = values
            for key in where[1:]:
                owner = owner[key]
            for key, found in _implementation(location, owner.get("plugin")).items():
                if key in owner:
                    places[(*where[1:], key)] = found

    # What is given is written as given, over the defaults; each setting not given, as the
    # implementation's schema makes it of what is given: a default another setting decides
    # is the implementation's to give. What it refuses keeps its defaults, for validation to
    # name where it reads it.
    from pydantic import ValidationError

    for (*where, name), found in places.items():
        owner, described = values, notes
        for key in where:
            owner, described = owner[key], described[key][1]
        written = owner.get(name) or {}
        settings, explained = _schema(found)
        merged = _merged(settings, written)
        try:
            made = found.model_validate({setting: merged[setting] for setting in written})
        except ValidationError:
            made = None
        taken = {} if made is None else made.model_dump(mode="json")
        owner[name] = {
            setting: value if setting in written or setting not in taken else taken[setting]
            for setting, value in merged.items()
        }
        described[name] = (described[name][0], explained)
    return values, notes


def _scalar(value: Any) -> str:
    import yaml

    dumped = yaml.safe_dump(value, default_flow_style=True, width=1 << 20, allow_unicode=True)
    return dumped.split("\n...")[0].strip()


def _folded(key: str, value: str, indent: int) -> list[str] | None:
    """A long text as a folded block, if it reads back the same."""
    import yaml

    if len(value) <= 60 or "\n" in value.rstrip("\n"):
        return None
    pad = " " * (indent + 2)
    lines = textwrap.wrap(value.rstrip("\n"), WIDTH - indent - 2)
    block = [f"{' ' * indent}{key}: {'>' if value.endswith(chr(10)) else '>-'}"]
    block += [pad + line for line in lines]
    return block if yaml.safe_load("\n".join(block) + "\n") == {key: value} else None


def _written(values: Mapping[str, Any], notes: Mapping[str, Any], indent: int) -> list[str]:
    """Settings as profiles write them: each description above its setting, a mapping as a
    block, a long text folded, anything else on its line; top-level settings apart."""
    lines: list[str] = []
    for key, value in values.items():
        description, inner = notes.get(key, (None, {}))
        if indent == 0 and lines:
            lines.append("")

        pad = " " * indent
        lines += [
            pad + "# " + line for line in textwrap.wrap(description or "", WIDTH - indent - 2)
        ]
        name = _scalar(key)
        if isinstance(value, dict) and value:
            lines += [f"{pad}{name}:", *_written(value, inner, indent + 2)]
        elif isinstance(value, str) and (folded := _folded(name, value, indent)) is not None:
            lines += folded
        else:
            lines.append(f"{pad}{name}: {_scalar(value)}")
    return lines


def written(values: Mapping[str, Any], notes: Mapping[str, Any]) -> str:
    """Settings as a profile's YAML, checked to read back as they are."""
    import yaml

    text = "\n".join(_written(values, notes, 0)) + "\n"
    if yaml.safe_load(text) != values:
        raise ValueError("The settings would not read back from their profile unchanged")
    return text


def bundle_settings(
    avatar_id: str, given: Mapping[str, Mapping[str, Any]] | None = None
) -> dict[str, tuple[dict[str, Any], dict[str, Any]]]:
    """A new bundle's settings and their descriptions, by section, the Avatar's identity
    (``avatar``) first: each section as ``section_settings`` writes it, ``given`` (by section)
    in place of its defaults."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.avatar_info_config import AvatarInfoConfig

    given = dict(given or {})
    if unknown := set(given) - {*layers(), "avatar"}:
        raise ValueError(f"Unknown sections: {', '.join(sorted(unknown))}")

    # Validate the identifier itself: YAML would fold line breaks such as U+0085 into spaces.
    AvatarConfig.model_validate({"avatar": {"id": avatar_id}})
    avatar, notes = _schema(AvatarInfoConfig)
    avatar = _merged(avatar, {**given.get("avatar", {}), "id": avatar_id})
    sections = {section: section_settings(section, given.get(section)) for section in layers()}
    return {"avatar": (avatar, notes), **sections}


def render_bundle(
    name: str, avatar_id: str, given: Mapping[str, Mapping[str, Any]] | None = None
) -> dict[str, str]:
    """Bundle and profile texts by path under ``configs``, validated before any file exists:
    the settings ``bundle_settings`` gives."""
    from alphaavatar.agents.configs import AvatarConfig

    from .host_config import HostConfig

    check_bundle_name(name)
    sections = bundle_settings(avatar_id, given)
    avatar, notes = sections.pop("avatar")
    names = {section: profile_name(name, section) for section in sections}
    texts = {
        f"bundles/{name}.yaml": _BUNDLE.format(
            name=name,
            avatar=written({"avatar": avatar}, {"avatar": (None, notes)}).rstrip("\n"),
            profiles="\n".join(f"  {section}: {reference}" for section, reference in names.items()),
        )
    }
    texts |= {
        f"profiles/{names[section]}.yaml": _PROFILE.format(
            section=section, reference=names[section], body=written(*found)
        )
        for section, found in sections.items()
    }

    values = {section: found[0] for section, found in sections.items()}
    HostConfig.model_validate(values.pop("host"))
    rendered = AvatarConfig.model_validate({"avatar": avatar, **values})
    if rendered.avatar.id != avatar_id:
        raise ValueError("The Avatar ID would not survive the configuration file unchanged")
    return texts


def taken(paths: ApplicationPaths, name: str) -> Path | None:
    """What a new bundle named ``name`` would be written over, which ``create_bundle`` refuses:
    its bundle file, or its profiles' directory, which another bundle may name as well."""
    for path in (bundle_path(paths, name), paths.configs.profiles_dir / check_bundle_name(name)):
        if path.exists() or path.is_symlink():
            return path
    return None


def create_bundle(
    paths: ApplicationPaths,
    name: str,
    *,
    avatar_id: str,
    given: Mapping[str, Mapping[str, Any]] | None = None,
    texts: Mapping[str, str] | None = None,
    make_default: bool = False,
    create_only: bool = False,
    credentials: Mapping[str, str] | None = None,
) -> CreatedBundle:
    """Create the bundle and its profiles as ``render_bundle`` writes them (``given`` in place of
    their defaults), or ``texts`` it wrote elsewhere (setup's, where the plugins are installed),
    then the default; never overwrite existing files.

    ``credentials`` are stored with the default it becomes (``make_default``): one settings
    replacement commits both.

    The bundle becomes the default when none is set, or always with ``make_default``. Every
    target stays inside the real application home. Until the settings replacement commits, a
    failure or cancellation removes only the files and empty directories this call created;
    existing files, shared profiles and settings stay as they were. After it, the complete
    bundle stays and the failure propagates.
    """
    if credentials and not make_default:
        raise ValueError("Credentials are stored with the default they belong to")
    if create_only and make_default:
        raise ValueError("A bundle created only is never made the default")

    texts = dict(texts) if texts is not None else render_bundle(name, avatar_id, given)
    read_settings(paths)  # Unreadable settings refuse before any file exists.
    targets = {paths.configs.root / relative: text for relative, text in texts.items()}
    bundle, *profiles = targets

    # The same directories that loading accepts: a created bundle always loads.
    for target, directory in (
        (bundle, paths.configs.bundles_dir),
        *((profile, paths.configs.profiles_dir) for profile in profiles),
        (paths.settings_file, paths.settings_dir),
    ):
        check_inside(paths, target, directory, "Refusing to create")
    for target in targets:
        if target.exists():
            raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), str(target))

    created: list[Path] = []
    staged: list[Path] = []  # The settings replacement: once it is gone, it committed.
    try:
        for target, text in targets.items():
            create_directories(target.parent, created)
            with target.open("x", encoding="utf-8", newline="\n") as stream:
                created.append(target)
                stream.write(text)
        if create_only:  # The default as it is, none made: enabling it is another step.
            default = read_settings(paths).get("default_bundle")
        else:
            default = commit_default(
                paths, name, created, staged, replace=make_default, credentials=credentials
            )
    except BaseException:
        if not staged or staged[0].exists():
            for path in reversed([*created, *staged]):
                try:
                    path.rmdir() if path.is_dir() else path.unlink()
                except OSError:
                    continue  # Not empty or already gone: someone else's content stays.
        raise
    return CreatedBundle(name, bundle, tuple(profiles), default)
