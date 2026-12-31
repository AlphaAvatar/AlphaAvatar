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
"""Safe projections of an accepted configuration for people and tools.

The launch payload keeps real credentials and is never shown. This view keeps typed plugin
selections, runtime parameters and resolved paths; plugin-defined mappings keep only their
structure and non-text values, and every string that may carry a credential is masked: one
under a sensitive key, or in a setting its schema marks as one (``SECRET``).
"""

from __future__ import annotations

import json
import re
import typing
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel

from alphaavatar.core.log.records import Redactor

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Mapping, Sequence

    from .application_config import ApplicationConfig
    from .schemas import ConfigSource

HIDDEN = "[hidden]"
REDACTED = "[redacted]"
_SENSITIVE = re.compile(r"(?i)token|secret|passw|api[_-]?key|auth|credential|cookie|private")
_SCHEME = re.compile(r"(?i)^(?:Bearer|Basic)\s+")
_PLACEHOLDER = re.compile(r"<[A-Z][A-Z0-9_]*>")  # An MCP server's credential, by its variable
_READ = re.compile(r"\$\{oc\.env:[A-Za-z_][A-Za-z0-9_]*\}")  # A variable read, with no default
# The properties a YAML node is written with before its value: its anchor and its tag.
_PROPERTIES = re.compile(r"(?:[&!]\S*\s+)*")


def _opaque(annotation: Any) -> bool:
    # Untyped plugin mappings cannot say which of their values are credentials.
    return annotation is dict or typing.get_origin(annotation) is dict


class _DynamicKey(str):
    """A mapping key taken from configuration data rather than from a model field."""


def _hide(value: Any) -> Any:
    if isinstance(value, dict):
        # Plugin-defined keys are data; _DynamicKey marks them for the output boundary.
        return {_DynamicKey(key): _hide(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_hide(item) for item in value]
    return HIDDEN if isinstance(value, str) else value


def _typed(key: str, value: Any) -> Any:
    if isinstance(value, dict):
        return {name: _typed(name, item) for name, item in value.items()}
    if isinstance(value, list):
        return [_typed(key, item) for item in value]
    return REDACTED if isinstance(value, str) and _SENSITIVE.search(key) else value


def _masked(value: Any) -> Any:
    """``value`` with each text it holds masked, its structure and keys kept."""
    if isinstance(value, dict):
        return {_DynamicKey(key): _masked(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_masked(item) for item in value]
    return REDACTED if isinstance(value, str) else value


def _model(model: BaseModel, dumped: dict[str, Any]) -> dict[str, Any]:
    from alphaavatar.agents.configs.setup_marks import SECRET, mark

    view = {}
    for name, field in type(model).model_fields.items():
        value = getattr(model, name)
        if mark(field) == SECRET:  # Its values may be credentials, whatever their keys say.
            view[name] = _masked(dumped[name])
        elif isinstance(value, BaseModel):
            view[name] = _model(value, dumped[name])
        elif _opaque(field.annotation):
            view[name] = _hide(dumped[name])
        else:
            view[name] = _typed(name, dumped[name])
    return view


def _secrets(value: Any, key: str = "") -> set[str]:
    """Credential values present anywhere in the launch payload, under sensitive keys."""
    if isinstance(value, dict):
        return {secret for name, item in value.items() for secret in _secrets(item, str(name))}
    if isinstance(value, list):
        return {secret for item in value for secret in _secrets(item, key)}
    if isinstance(value, str) and _SENSITIVE.search(key):
        # Short or empty remainders (for example "Bearer ") would rewrite ordinary text.
        return {secret for secret in (value, _SCHEME.sub("", value)) if len(secret.strip()) >= 4}
    return set()


def names_credential(value: str) -> bool:
    """Whether a text names a credential rather than holding one, as loading reads it: an
    interpolation reading a variable (``${oc.env:NAME}``, as OmegaConf's own grammar reads it,
    ``env_calls``: ``\\${`` is text, reading none), or a ``<NAME>`` placeholder, alone or after
    its scheme (``Bearer <NAME>``)."""
    from .credentials.needs import env_calls

    return any(env_calls(value)) or bool(_PLACEHOLDER.fullmatch(_SCHEME.sub("", value).strip()))


def names_only(value: str) -> bool:
    """Whether a text is nothing but a credential's name, as loading reads one: a variable read
    with no default (``${oc.env:NAME}``) or a ``<NAME>`` placeholder, alone or after its scheme
    (``Bearer <NAME>``). Showing it shows no credential; anything beside the name might be one."""
    bare = _SCHEME.sub("", value.strip()).strip()
    return bool(_READ.fullmatch(bare) or _PLACEHOLDER.fullmatch(bare))


def holds_credential(key: str, value: str) -> bool:
    """Whether ``value``, written under ``key``, is a credential's: under a sensitive key, as
    ``_secrets`` finds them in a launch payload; not one naming a credential
    (``names_credential``), nor a ``*_env`` setting, which names one."""
    bare = _SCHEME.sub("", value).strip()
    return (
        bool(_SENSITIVE.search(key))
        and not key.endswith("_env")
        and not names_credential(value)
        and len(bare) >= 4
    )


def _bare(kind: Any) -> Any:
    """A type without what only annotates it or lets it be None: ``Annotated[X, ...]`` and
    ``X | None`` are ``X``; any other union stays."""
    import types

    while True:
        origin = typing.get_origin(kind)
        if origin is typing.Annotated:
            kind = typing.get_args(kind)[0]
        elif origin in (typing.Union, types.UnionType):
            members = [arg for arg in typing.get_args(kind) if arg is not type(None)]
            if len(members) != 1:
                return kind
            kind = members[0]
        else:
            return kind


def declared(kind: Any, path: Sequence[str]) -> str:
    """What the type ``kind`` declares a value at ``path`` within it to be, as the form masks
    it: ``secret`` at or under a field its schema marks as holding credentials (``SECRET``),
    whatever its keys; ``untyped`` in a mapping whose values no model types (``_opaque``),
    which cannot say which of its texts are credentials; ``unknown`` past what the type
    declares; else ``plain``."""
    from alphaavatar.agents.configs.setup_marks import SECRET, mark

    for key in path:
        kind = _bare(kind)
        if isinstance(kind, type) and issubclass(kind, BaseModel):
            field = kind.model_fields.get(key)
            if field is None:
                return "unknown"
            if mark(field) == SECRET:
                return "secret"
            kind = field.annotation
        elif typing.get_origin(kind) is dict or kind is dict:
            value = _bare(typing.get_args(kind)[1]) if typing.get_args(kind) else Any
            if not (isinstance(value, type) and issubclass(value, BaseModel)):
                return "untyped"
            kind = value
        elif kind is Any:
            return "untyped"
        else:
            return "unknown"
    return "plain"


def _spans(
    node: Any, key: str, known: Sequence[str], hidden: Collection[tuple[int, int]] | None = ()
) -> list[tuple[int, int]]:
    """Where in the text each credential value of ``node`` is written: a scalar under a
    sensitive key, one holding a ``known`` value, or a text written where ``hidden`` names (by
    its line and column; None: every text but a credential's name alone, none being known not
    to be one)."""
    import yaml

    if isinstance(node, yaml.MappingNode):
        return [
            span
            for name, item in node.value
            for span in _spans(item, str(getattr(name, "value", "")), known, hidden)
        ]
    if isinstance(node, yaml.SequenceNode):
        return [span for item in node.value for span in _spans(item, key, known, hidden)]

    if isinstance(node, yaml.ScalarNode):
        value = str(node.value)
        text = node.tag == "tag:yaml.org,2002:str"
        at = (node.start_mark.line, node.start_mark.column)
        placed = (text and not names_only(value)) if hidden is None else at in hidden
        # Under a credential's key, a text alone is one: a null, a number or a flag never is.
        keyed = text and holds_credential(key, value)
        if placed or keyed or any(secret in value for secret in known):
            return [(node.start_mark.index, node.end_mark.index)]
    return []


def masked_credentials(
    text: str,
    known: Sequence[str] = (),
    *,
    keep_lines: bool = False,
    hidden: Collection[tuple[int, int]] | None = (),
) -> str:
    """A configuration file's text with each credential value masked where it is written, by
    its place in the YAML: a value under a sensitive key, however written (quoted, escaped, a
    block over several lines), a text written where ``hidden`` names, by its line and column
    (what the modules declare a credential's, or cannot say is not one; None: every text), and
    any value holding one of the ``known`` credentials, whose literal copies are masked
    elsewhere too, such as in a comment. A value's anchor and tag stay, so that an alias to it
    still resolves;
    ``keep_lines``: a value over several lines keeps them, empty, so that each line stands where
    it is written. A text that is not YAML raises ``yaml.YAMLError``: where its credentials are
    cannot be told."""
    import yaml

    root = yaml.compose(text, Loader=yaml.SafeLoader)
    masked = text
    spans = _spans(root, "", known, hidden) if root is not None else []
    for start, end in sorted(set(spans), reverse=True):
        written = masked[start:end]
        kept = _PROPERTIES.match(written)[0]
        ending = "\n" if written.endswith("\n") else ""  # A block's line end
        if keep_lines:
            ending = "\n" * written.count("\n")
        masked = f"{masked[:start]}{kept}'{REDACTED}'{ending}{masked[end:]}"
    for secret in sorted(known, key=len, reverse=True):
        masked = masked.replace(secret, REDACTED)
    return masked


def output_scrubber(config: ApplicationConfig | None = None) -> Callable[[Any], Any]:
    """One output boundary: known credentials, Host log redaction and control characters.

    Without an accepted configuration only the Host log redaction and cleaning apply.
    """
    payload = json.loads(config.payload) if config is not None else {}
    secrets = sorted(_secrets(payload), key=len, reverse=True)
    redact = Redactor()  # The same boundary as Host logs: environment secrets and URLs.

    def text(value: str) -> str:
        if value in (HIDDEN, REDACTED):
            return value

        for secret in secrets:
            value = value.replace(secret, REDACTED)
        return redact(value, limit=None)  # Complete values: long paths stay copyable.

    def scrub(value: Any) -> Any:
        if isinstance(value, dict):
            # Model field names are fixed output structure; only data keys are filtered.
            return {
                text(str(key)) if isinstance(key, _DynamicKey) else key: scrub(item)
                for key, item in value.items()
            }
        if isinstance(value, list):
            return [scrub(item) for item in value]
        return text(value) if isinstance(value, str) else value

    return scrub


def _settings(value: Any) -> Any:
    """Settings as an implementation reads them, shown by their types: a model by its fields,
    a mapping's entries each as it is; anything else as an untyped value is."""
    if isinstance(value, BaseModel):
        return _model(value, value.model_dump(mode="json"))
    if isinstance(value, dict):
        return {_DynamicKey(key): _settings(item) for key, item in value.items()}
    return _hide(value)


def describe_application(
    config: ApplicationConfig, settings: Mapping[tuple[str, ...], Any] | None = None
) -> dict[str, Any]:
    """The effective configuration with credentials removed; safe for text or JSON output.
    ``settings``, by the keys leading to each, are those selected parts' implementations read
    themselves, as they read them (``init_config``, MCP's servers): each shown by its type,
    rather than as an untyped mapping."""
    view = {
        "application": {"home": str(config.paths.root), "cache_root": str(config.paths.cache.root)},
        "host": _model(config.host, config.host.model_dump(mode="json")),
        **_model(config.avatar, config.avatar.model_dump(mode="json")),
    }
    for keys, value in (settings or {}).items():
        node = view
        for key in keys[:-1]:
            node = node[key]
        node[keys[-1]] = _settings(value)
    return output_scrubber(config)(view)


def _switched(model: BaseModel) -> dict[str, bool]:
    """Each capability ``model``'s schema marks as switched on or off (``Switch``), as ``model``
    has it, by the keys of the settings holding it: ``conversation`` for
    ``conversation.enabled``; its own name where ``model`` holds it itself."""
    from alphaavatar.agents.configs.enums import SetupMark
    from alphaavatar.agents.configs.setup_marks import marked

    found = {}
    for location, _ in marked(type(model), SetupMark.SWITCH):
        *keys, name = location.split(".")
        value: Any = model
        for key in location.split("."):
            value = getattr(value, key, None)
        if isinstance(value, bool):
            found[".".join(keys) or name] = value
    return found


def _part(section: BaseModel, name: str, settings: Sequence[Any]) -> dict[str, Any]:
    """A part as its setting ``name`` selects it: its implementation; selected, why it creates
    nothing yet where its settings say (``idle``), else its vector stores' backends, found by
    their type, and its capabilities switched as the settings its implementation reads
    itself (``settings``) have them."""
    from alphaavatar.agents.configs.vdb_config import VectorStoreConfig

    part: dict[str, Any] = {"plugin": getattr(section, name)}
    if part["plugin"] is None:
        return part
    if idle := getattr(section, "idle", None):
        return part | {"idle": idle}

    values = (getattr(section, field) for field in type(section).model_fields)
    stores = {value.backend for value in values if isinstance(value, VectorStoreConfig)}
    if stores:
        part["vdb"] = ", ".join(sorted(stores))
    switched = {
        key: value
        for own in settings
        if isinstance(own, BaseModel)
        for key, value in _switched(own).items()
    }
    if switched:
        part["switches"] = switched
    return part


def describe_summary(
    config: ApplicationConfig, source: ConfigSource | None = None
) -> dict[str, Any]:
    """What check reports, through the same boundary as the full view.

    Only the selected file or bundle, typed selections and facts derived from them, never
    service URLs or other plugin-defined settings: each part, by its section, in the schemas'
    order, as ``_part`` says it; each other Avatar section its schema switches, with its
    switches; runner workers and the health address.
    """
    from alphaavatar.agents.runtime.inference import plan_inference_runners

    from .loading.loader import validate_plugin_settings

    avatar, host = config.avatar, config.host
    settings = validate_plugin_settings(config)

    parts: dict[str, dict[str, Any]] = {}
    for location in host.selections():
        *keys, name = location.split(".")
        section: Any = host
        for key in keys[1:]:
            section = getattr(section, key)
        parts[".".join(keys)] = _part(section, name, ())
    for field in type(avatar).model_fields:
        inside = [found for found in avatar.selections() if found.split(".")[0] == field]
        for location in inside:
            path, _, name = location.rpartition(".")
            where = tuple(path.split("."))
            own = [value for keys, value in settings.items() if keys[:-1] == where]
            parts[path] = _part(avatar.section(location), name, own)
        if not inside and isinstance(section := getattr(avatar, field), BaseModel):
            if switched := _switched(section):
                parts[field] = {"switches": switched}

    inference = avatar.runtime.inference
    runners = plan_inference_runners(avatar)  # The plan the Host will start, checked again.

    selected = (
        {"config": {"bundle": source.bundle, "default": source.default, "file": str(source.path)}}
        if source is not None
        else {}
    )
    return output_scrubber(config)(
        {
            **selected,
            "avatar_id": avatar.avatar.id,
            "home": str(config.paths.root),
            "workspace": str(config.workspace.root),
            "plugins": parts,
            "inference": {method: inference.workers(method) for method in runners},
            "health": {"bind": host.health.bind, "port": host.health.port},
        }
    )
