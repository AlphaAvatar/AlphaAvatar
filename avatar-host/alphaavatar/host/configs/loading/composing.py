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

from functools import cache
from typing import TYPE_CHECKING, Any

from ..files.names import NAMING, PROFILE, check_inside, profile_path
from ..files.reading import ConfigFileError, ConfigReferenceError, read_config

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path

    from alphaavatar.host.workspace import ApplicationPaths


MAIN = "main"  # The name each section's profile has in its directory as `config init` writes it


@cache
def layers() -> dict[str, str]:
    """The layer of every section a profile may fill, as its schema declares it (``profile``):
    where `config init` and setup write its profile, and how `config check` groups it. The
    Host's section first, then the Avatar's in their order; the Avatar identity, which declares
    none, stays in the bundle."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.setup_marks import mark

    from ..host_config import HostConfig

    found = {"host": HostConfig.model_config["json_schema_extra"]["layer"]}
    for name, field in AvatarConfig.model_fields.items():
        if (declared := mark(field)) is not None and declared["setup"] == "profile":
            found[name] = declared["layer"]
    return found


def profile_sections() -> frozenset[str]:
    """Sections a profile may fill: the Host, the Agent runtime and every Avatar plugin."""
    return frozenset(layers())


def profile_name(group: str, section: str, name: str = MAIN) -> str:
    """A profile's name in ``section``'s directory of ``group``: ``<group>/<layer>/<section>/
    <name>``, its layer the section's (``layers``), where `config init` writes each (``MAIN``)
    and Setup offers it for that section alone (``profile_section``)."""
    return f"{group}/{layers()[section]}/{section}/{name}"


def profile_section(name: str) -> str | None:
    """The section a profile's name places it in, by the directory holding it (``<group>/
    <layer>/<section>/<name>``, ``profile_name``), or none where no section's directory holds
    it. Setup offers a profile for that section alone; loading takes any profile in any section
    a bundle names it for."""
    *directories, _ = name.split("/")
    for section, layer in layers().items():
        place = [*layer.split("/"), section]
        if len(directories) > len(place) and directories[-len(place) :] == place:
            return section
    return None


def compose_profiles(
    document: dict[str, Any],
    paths: ApplicationPaths,
    origin: str,
    files: dict[Path, bytes] | None = None,
    texts: Mapping[Path, bytes] | None = None,
) -> dict[str, Any]:
    """Place each referenced profile under its section; the result has no ``profiles``. Each
    profile read is kept in ``files``, its bytes as read, when given; one in ``texts`` is read
    as the bytes given there (``read_config``).

    A bundle's ``profiles`` mapping places one profile under each section a profile may fill::

        profiles:
          # configs/profiles/my-avatar/plugins/foundation/voice/main.yaml
          voice: my-avatar/plugins/foundation/voice/main

    A profile is one section body and references nothing, so references cannot form a cycle.
    A section comes from the configuration file or from one profile, never both. Reading is
    pure: it creates no directory and changes no setting or environment variable."""
    references = document.pop("profiles", None)
    if references is None:
        return document

    sections = profile_sections()
    if not isinstance(references, dict):
        raise ConfigReferenceError(f"{origin}: profiles must map sections to profile names")

    for section, name in references.items():
        if section not in sections:
            raise ConfigReferenceError(
                f"{origin}: profiles may only fill {', '.join(sorted(sections))}"
            )

        where = f"profiles.{section}"
        if section in document:
            raise ConfigReferenceError(f"{origin}: {section} is set both inline and by {where}")
        if not isinstance(name, str) or not PROFILE.fullmatch(name):
            raise ConfigReferenceError(
                f"{origin}: {where} must be a profile name, <directory>/<name> with {NAMING}"
            )

        path = profile_path(paths, name)
        if not path.is_file():
            raise ConfigReferenceError(
                f"{origin}: {where} references missing profile {name!r}: {path}"
            )

        check_inside(paths, path, paths.configs.profiles_dir, f"{origin}: {where}")

        data, body = read_config(path, reference=where, origin=origin, texts=texts)
        if files is not None:
            files[path] = data

        body = {} if body is None else body
        if not isinstance(body, dict):
            raise ConfigFileError(path, "must be a mapping", reference=where, origin=origin)
        if "profiles" in body:
            raise ConfigReferenceError(
                f"{origin}: profile {name!r} references profiles; only bundles do"
            )

        document[section] = body
    return document
