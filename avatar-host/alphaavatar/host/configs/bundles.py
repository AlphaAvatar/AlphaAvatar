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
"""Named bundles, the plugin profiles they reference, and the default bundle setting.

A bundle is an application configuration stored as ``configs/bundles/<name>.yaml`` in the
application home. Its ``profiles`` mapping places one profile under each plugin section::

    profiles:
      # configs/profiles/my-avatar/plugins/foundation/voice.yaml
      voice: my-avatar/plugins/foundation/voice

A profile is one section body and references nothing, so references cannot form a cycle.
A section comes from the configuration file or from one profile, never both. Names use a
fixed alphabet and are never paths, and their real locations, symbolic links resolved, stay
in their directory of the application home; explicit configuration files keep their own path
rules. Reading is pure: it creates no directory and changes no setting or environment
variable.
"""

from __future__ import annotations

import errno
import os
import re
import stat
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.core.log.diagnostics import format_error
from alphaavatar.core.log.records import Redactor

from .paths import platform_application_root, resolve_application_paths
from .schemas import ConfigSource

if TYPE_CHECKING:
    from collections.abc import Sequence

    from alphaavatar.host.workspace import ApplicationPaths

    from .schemas import Settings

NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
PROFILE = re.compile(rf"{NAME.pattern}(?:/{NAME.pattern})*")
_NAMES = "1-64 lowercase letters, digits, '-' or '_', starting with a letter or digit"


class ConfigReferenceError(ValueError):
    """A selection or reference that cannot be resolved.

    Messages hold only fixed text, validated names, section keys and paths, never file
    contents, so they are safe to show.
    """


class ConfigFileError(ConfigReferenceError):
    """A configuration file loading cannot read as one: unreadable, not UTF-8 text, not YAML
    (or JSON, by its suffix) or not a mapping. Its ``path``, what is wrong in fixed text
    (``problem``), the ``line`` and ``column`` the parser stopped at when it names them, and
    for a profile the setting placing it (``reference``, as ``profiles.voice``); never a line
    of the file, which may hold a credential."""

    def __init__(
        self,
        path: Path,
        problem: str,
        *,
        line: int | None = None,
        column: int | None = None,
        reference: str | None = None,
        origin: str | None = None,
    ) -> None:
        self.path, self.problem, self.line, self.column = path, problem, line, column
        self.reference = reference
        at = "" if line is None else f" at line {line}" + (f", column {column}" if column else "")
        placed = f"{origin}: {reference}: " if origin and reference else ""
        super().__init__(f"{placed}{path} {problem}{at}")


@cache
def _yaml_loader() -> type:
    """``yaml.SafeLoader``, keeping the node whose value did not construct: it fills a mapping
    or a sequence after making it, so a failure is under way in that one node's construction."""
    import yaml

    class Loader(yaml.SafeLoader):
        failed: Any = None

        def construct_object(self, node: Any, deep: bool = False) -> Any:
            try:
                return super().construct_object(node, deep=deep)
            except Exception:
                self.failed = node
                raise

    return Loader


def _document(
    path: Path, text: str, *, reference: str | None = None, origin: str | None = None
) -> Any:
    """``text``, read from ``path``, as a document: JSON by its suffix, YAML otherwise. What
    does not read as one fails as ``ConfigFileError``, where the parser stopped when it says;
    in YAML, a value its type cannot hold too, a 13th month or ``!!int`` on a word, at that
    value. Never in the parser's words: they quote what they read, a credential among it."""
    import json

    import yaml

    def failed(problem: str, line: int | None = None, column: int | None = None) -> ConfigFileError:
        return ConfigFileError(
            path, problem, line=line, column=column, reference=reference, origin=origin
        )

    def marked(problem: str, mark: Any) -> ConfigFileError:
        return failed(problem, mark.line + 1, mark.column + 1) if mark else failed(problem)

    if path.suffix.lower() == ".json":
        try:
            return json.loads(text)
        except json.JSONDecodeError as error:  # Its own message names a position only.
            raise failed("is not valid JSON", error.lineno, error.colno) from None
        except RecursionError:
            raise failed("nests too deeply to read") from None
        except ValueError:  # An integer longer than Python converts.
            raise failed("has a number too long to read") from None

    loader = None
    try:
        loader = _yaml_loader()(text)  # Its reader refuses a character YAML does not allow.
        return loader.get_single_data()
    except yaml.reader.ReaderError as error:  # Placed by the character's index, not a mark.
        at = error.position
        raise failed(
            "is not valid YAML", text.count("\n", 0, at) + 1, at - text.rfind("\n", 0, at)
        ) from None
    except yaml.YAMLError as error:
        mark = getattr(error, "problem_mark", None) or getattr(error, "context_mark", None)
        raise marked("is not valid YAML", mark) from None
    except RecursionError:
        raise failed("nests too deeply to read") from None
    except (ArithmeticError, AttributeError, LookupError, TypeError, ValueError):
        # Raised by the constructor of a value's type, as its node named: the scalar it read.
        node = getattr(loader, "failed", None)
        raise marked("has a value its YAML type cannot hold", node and node.start_mark) from None
    finally:
        if loader is not None:
            loader.dispose()


def read_config(
    path: Path, *, reference: str | None = None, origin: str | None = None
) -> tuple[bytes, Any]:
    """``path``'s bytes as read and its document (``_document``); a file that cannot be read
    as one fails as ``ConfigFileError``."""

    def failed(problem: str) -> ConfigFileError:
        return ConfigFileError(path, problem, reference=reference, origin=origin)

    try:
        data = path.read_bytes()
    except OSError as error:
        raise failed(f"cannot be read ({error.strerror or type(error).__name__})") from None
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise failed("is not UTF-8 text") from None
    return data, _document(path, text, reference=reference, origin=origin)


def read_overrides(overrides: Sequence[str]) -> Any:
    """The overrides as loading reads them: an OmegaConf dotlist, each value YAML. One that
    does not read fails as ``ConfigReferenceError``, by its place among them, the setting it
    sets and where in its value the parser stopped; never its value, which may be a
    credential, or the parser's words, which quote it."""
    import yaml
    from omegaconf import OmegaConf
    from omegaconf.errors import OmegaConfBaseException

    from .problems import path

    changes = OmegaConf.create()
    for number, override in enumerate(overrides, 1):
        try:
            changes.merge_with_dotlist([override])
        except (
            OmegaConfBaseException,
            yaml.YAMLError,
            RecursionError,
            ArithmeticError,
            AttributeError,
            LookupError,
            TypeError,
            ValueError,
        ) as error:
            setting = path(*override.partition("=")[0].split("."))
            named = f"Override {number}" + (f" ({setting})" if "?" not in setting else "")
            message = f"{named} is not KEY=VALUE as the configuration reads it"
            mark = getattr(error, "problem_mark", None) or getattr(error, "context_mark", None)
            if mark is not None:  # One line, unless the shell passed it more.
                where = f"line {mark.line + 1}, " if mark.line else ""
                message += f": its value stops at {where}column {mark.column + 1}"
            raise ConfigReferenceError(message) from None
    return changes


def format_failure(error: BaseException, *, details: bool = False) -> str:
    """``format_error``, except that a reference failure also shows its safe message."""
    if isinstance(error, ConfigReferenceError):
        # The Host log boundary still applies: environment secrets and control characters.
        return f"  error: {type(error).__name__}\n    {Redactor()(str(error), limit=None)}"
    return format_error(error, details=details)


@cache
def layers() -> dict[str, str]:
    """The layer of every section a profile may fill, as its schema declares it (``profile``):
    where `config init` and setup write its profile, and how `config check` groups it. The
    Host's section first, then the Avatar's in their order; the Avatar identity, which declares
    none, stays in the bundle."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.setup_marks import mark
    from alphaavatar.host.service.application.host_config import HostConfig

    found = {"host": HostConfig.model_config["json_schema_extra"]["layer"]}
    for name, field in AvatarConfig.model_fields.items():
        if (declared := mark(field)) is not None and declared["setup"] == "profile":
            found[name] = declared["layer"]
    return found


def profile_sections() -> frozenset[str]:
    """Sections a profile may fill: the Host, the Agent runtime and every Avatar plugin."""
    return frozenset(layers())


def check_bundle_name(name: str) -> str:
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise ConfigReferenceError(f"Bundle names use {_NAMES}")
    return name


def bundle_path(paths: ApplicationPaths, name: str) -> Path:
    return paths.configs.bundles_dir / f"{check_bundle_name(name)}.yaml"


def profile_path(paths: ApplicationPaths, name: str) -> Path:
    *directories, leaf = name.split("/")
    return paths.configs.profiles_dir.joinpath(*directories, f"{leaf}.yaml")


def check_inside(paths: ApplicationPaths, path: Path, directory: Path, label: str) -> None:
    """A named file's real location stays in its directory, itself in the real home.

    Resolving both sides keeps a home reached through an alias valid.
    """
    real, boundary = path.resolve(), directory.resolve()
    if not (real.is_relative_to(boundary) and boundary.is_relative_to(paths.root.resolve())):
        raise ConfigReferenceError(f"{label}: {path} resolves outside {directory} to {real}")


def application_paths(overrides: Sequence[str] = ()) -> ApplicationPaths:
    """The home holding bundles and settings, chosen as for loading; settings never choose it."""
    from omegaconf import OmegaConf
    from omegaconf.errors import OmegaConfBaseException

    changes = read_overrides(overrides)
    try:
        home = OmegaConf.select(changes, "application.home")
    except OmegaConfBaseException:
        raise ValueError("Invalid YAML, configuration override, or interpolation") from None

    return resolve_application_paths(
        os.environ, default_root=platform_application_root(os.environ, Path.home()), home=home
    )


def read_regular(path: Path) -> str:
    """A regular file's UTF-8 text; anything else is refused before it can be waited on, such
    as a pipe in its place."""
    descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
    with open(descriptor, encoding="utf-8") as stream:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise OSError(errno.EINVAL, "not a regular file", str(path))
        return stream.read()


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
        settings = _document(paths.settings_file, text)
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
            f"default_bundle in {paths.settings_file} is not a bundle name; names use {_NAMES}"
        )
    return settings


def is_file_argument(target: str) -> bool:
    return any(separator in target for separator in {"/", os.sep, os.altsep} - {None}) or bool(
        Path(target).suffix
    )


def select_configuration(
    target: str | None, overrides: Sequence[str] = (), settings: Settings | None = None
) -> ConfigSource:
    """A path-like argument is a file, any other is a bundle name, none is the default bundle.

    The spelling alone decides: a missing bundle never falls back to a file, nor the reverse.
    ``settings`` is the read the credentials were loaded from: the default comes from the
    same one, whatever a setup commits meanwhile.
    """
    if target is not None and is_file_argument(target):
        return ConfigSource(Path(target).expanduser().absolute())

    paths = application_paths(overrides)
    default = target is None
    if default:
        values = read_settings(paths) if settings is None else settings.checked()
        target = values.get("default_bundle")
        if target is None:
            raise ConfigReferenceError(
                f"No configuration given and no default bundle in {paths.settings_file}; "
                "pass a bundle name or a file, or create a bundle with "
                "`alphaavatar config init <name> --avatar-id <id>`"
            )

    path, label = bundle_path(paths, target), f"{'Default b' if default else 'B'}undle {target!r}"
    if not path.is_file():
        raise ConfigReferenceError(f"{label} does not exist: {path}")

    check_inside(paths, path, paths.configs.bundles_dir, label)
    return ConfigSource(path, target, default=default, home=paths.root)


def compose_profiles(
    document: dict[str, Any],
    paths: ApplicationPaths,
    origin: str,
    files: dict[Path, bytes] | None = None,
) -> dict[str, Any]:
    """Place each referenced profile under its section; the result has no ``profiles``. Each
    profile read is kept in ``files``, its bytes as read, when given."""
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
                f"{origin}: {where} must be a profile name, <directory>/<name> with {_NAMES}"
            )

        path = profile_path(paths, name)
        if not path.is_file():
            raise ConfigReferenceError(
                f"{origin}: {where} references missing profile {name!r}: {path}"
            )

        check_inside(paths, path, paths.configs.profiles_dir, f"{origin}: {where}")

        data, body = read_config(path, reference=where, origin=origin)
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
