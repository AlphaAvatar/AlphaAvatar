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
"""Where the Host's files are in the application home, apart from the user's settings
(``ApplicationPaths.host``):

    settings/host/settings.yaml   its management settings (``management:``)
    settings/host/identity.key, identity.json, management.json, management.key, management.crt
    run/host/host.lock, host.json

An earlier layout kept them directly under ``settings/`` (its management settings as
``management:`` in ``settings/settings.yaml``) and ``run/``. ``migrate`` moves such a home's, once,
under the Host's lock and the earlier lock (``service._lock_home``): the same Host starts from the
new places, its identity, document sequence, paired devices and certificate as they were, so no
device pairs again. It never overwrites: a file in both places with other contents, or management
settings in both with other values, stops the Host with ``invalid_settings`` naming both, nothing
moved further. Each file moves by a link and an unlink, so a migration cut short leaves every file
in one place or the other (or, at worst, the same file in both, which the next one finishes), and
the Host never makes a new identity, certificate or store while an earlier one is still to move
(``unmoved``). A symbolic link moves as a link pointing where it did: at the same file, or, when
that is one of the Host's files moving with it, at its new place; a relative one stays relative
(``_target``).
"""

from __future__ import annotations

import contextlib
import errno
import logging
import os
from typing import TYPE_CHECKING, Any

from .errors import ManagementError

if TYPE_CHECKING:
    from pathlib import Path

    from alphaavatar.host.workspace.schemas import ApplicationPaths

logger = logging.getLogger(__name__)

# The Host's files that moved from settings/ to settings/host/, the identity key first.
MOVED = ("identity.key", "identity.json", "management.json", "management.key", "management.crt")
SECTION = "management"


def _same(one: Path, other: Path) -> bool:
    """Whether two entries hold the same: one file (links to it), or the same bytes. One that
    cannot be read is not the same."""
    try:
        return (
            os.path.realpath(one) == os.path.realpath(other)
            or one.read_bytes() == other.read_bytes()
        )
    except OSError:
        return False


def _there(path: Path) -> bool:
    """Whether an entry is at ``path``: a file, or a link, even one pointing at nothing."""
    return os.path.lexists(path)


def _target(paths: ApplicationPaths, old: Path, new: Path) -> str:
    """What the link ``old``, moving to ``new``, points at from there: the same file, at its new
    place when it is one of the Host's files moving too (``identity.key`` linked to
    ``management.key``, say); relative still when it was.

    Which file a link names is found as the file system finds it: its directory resolved, links
    in it followed before any ``..`` (``keys/../management.key``, ``keys`` a link elsewhere, is
    not ``management.key`` here); never by the text alone."""
    given = os.readlink(old)
    named = os.path.join(old.parent, given)
    directory = os.path.realpath(os.path.dirname(named))
    name = os.path.basename(named)
    if directory == os.path.realpath(paths.settings_dir) and name in MOVED:
        moved = paths.host.settings_dir / name
        if os.path.isabs(given):
            return str(moved)
        return os.path.relpath(
            os.path.realpath(moved.parent) + os.sep + name, os.path.realpath(new.parent)
        )
    if os.path.isabs(given):
        return given  # Wherever the link is, it names the same file.
    # From the new directory, as the file system walks it: physical paths, not their text.
    return os.path.relpath(os.path.join(directory, name), os.path.realpath(new.parent))


def _move(paths: ApplicationPaths, old: Path, new: Path) -> bool:
    """``old`` to ``new``, never over another file: whether it moved. The same file in both (a
    migration cut short after its link): the earlier one goes. A symbolic link stays one,
    pointing where it did (``_target``)."""
    if _there(new):
        linked = (
            old.is_symlink() and new.is_symlink() and os.readlink(new) == _target(paths, old, new)
        )
        if not linked and not _same(old, new):
            raise ManagementError(
                "invalid_settings",
                f"The Host's {old.name} is in both {old} and {new}, and they differ: keep the one "
                "this Host is, remove the other, and start it again",
            )
        old.unlink()
        return False

    new.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if old.is_symlink():
        os.symlink(
            _target(paths, old, new), new
        )  # Fails if one appeared meanwhile: never replaced.
        old.unlink()
        return True
    try:
        os.link(old, new)  # Fails if one appeared meanwhile: never replaced.
    except OSError as error:
        if error.errno not in (errno.EPERM, errno.EOPNOTSUPP, errno.EXDEV):
            raise
        os.rename(old, new)  # No hard links here: the lock keeps anyone else out.
        return True
    old.unlink()
    return True


def host_settings(paths: ApplicationPaths) -> dict[str, Any]:
    """The Host's settings file (``settings/host/settings.yaml``) as a mapping; empty when it
    is not there. One that does not read as loading reads a file (``parse_document``: not YAML,
    or a value its YAML type cannot hold) is ``invalid_settings``, at its line."""
    from alphaavatar.host.configs.files.reading import ConfigFileError, parse_document, read_regular

    path = paths.host.settings_file
    try:
        text = read_regular(path)
    except FileNotFoundError:
        return {}
    except (OSError, UnicodeDecodeError) as error:
        raise ManagementError("invalid_settings", f"{path} cannot be read: {error}") from None
    try:
        read = parse_document(path, text)
    except ConfigFileError as error:
        raise ManagementError("invalid_settings", str(error)) from None
    read = {} if read is None else read
    if not isinstance(read, dict):
        raise ManagementError("invalid_settings", f"{path} must be a mapping")
    return read


def management_settings(paths: ApplicationPaths) -> dict[str, Any]:
    """The ``management`` settings: from the Host's settings file; before a home is migrated,
    from the user's settings, read only. In both, with other values: ``invalid_settings``."""
    from alphaavatar.host.configs.files.reading import ConfigReferenceError
    from alphaavatar.host.configs.settings import read_settings

    own = host_settings(paths)
    try:
        earlier = read_settings(paths).get(SECTION)
    except ConfigReferenceError as error:
        raise ManagementError("invalid_settings", str(error)) from None
    if SECTION in own:
        if earlier is not None and earlier != own[SECTION]:
            raise ManagementError(
                "invalid_settings",
                f"management settings are in both {paths.host.settings_file} and "
                f"{paths.settings_file}, with other values: keep them in "
                f"{paths.host.settings_file} only",
            )
        return own[SECTION] or {}
    return earlier or {}


def unmoved(paths: ApplicationPaths) -> list[str]:
    """The Host's files still in their earlier place: the Host makes none of them anew while
    its earlier one is there."""
    return [name for name in MOVED if _there(paths.settings_dir / name)]


def migrate(paths: ApplicationPaths) -> list[str]:
    """Move an earlier home's Host files to their places now, under the Host's lock and the
    earlier lock (the caller's): what moved, by name. Already moved, or a new home: nothing."""
    from alphaavatar.agents.utils.files.atomic import write_text_atomic
    from alphaavatar.host.configs.files.reading import ConfigReferenceError
    from alphaavatar.host.configs.settings import read_settings, remove_setting

    moved = [name for name in MOVED if _there(paths.settings_dir / name)]
    for name in list(moved):
        if not _move(paths, paths.settings_dir / name, paths.host.settings_dir / name):
            moved.remove(name)

    # The management settings: written to the Host's file first, then removed from the user's,
    # so that a migration cut short leaves them in both, the same (``management_settings``).
    try:
        earlier = read_settings(paths).get(SECTION)
    except ConfigReferenceError as error:
        raise ManagementError("invalid_settings", str(error)) from None
    if earlier is not None:
        own = host_settings(paths)
        if SECTION not in own:
            import yaml

            paths.host.settings_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            text = yaml.safe_dump({**own, SECTION: earlier}, sort_keys=False, allow_unicode=True)
            write_text_atomic(paths.host.settings_file, text)
            paths.host.settings_file.chmod(0o600)
            moved.append("settings")
        elif own[SECTION] != earlier:
            management_settings(paths)  # Raises, naming both.
        remove_setting(paths, SECTION)

    # The earlier run file names nothing: the earlier lock is the caller's, so none runs there.
    with contextlib.suppress(FileNotFoundError):
        (paths.run_dir / "host.json").unlink()
    if moved:
        logger.info("The Host's files moved to %s: %s", paths.host.settings_dir, ", ".join(moved))
    return moved
