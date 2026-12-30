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

import contextlib
import re
from collections.abc import Iterator, Mapping
from typing import TYPE_CHECKING, Any, get_args, get_origin

if TYPE_CHECKING:
    from alphaavatar.agents.configs.schemas import CredentialNeed

    from ..application_config import ApplicationConfig


_VARIABLE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")  # What ``oc.env`` reads a variable by.


def default_credentials() -> tuple[str, ...]:
    """Every variable a part reads where its settings name none of their own: as each installed
    implementation says under its kind's default settings, each provider a provider backend
    serves (and the one read in its place), each installed session backend's and a vector
    store's."""
    from importlib.metadata import entry_points

    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import AvatarModule, PluginError, resolve_plugin
    from alphaavatar.agents.utils.vdb.backend import SERVER_KEY
    from alphaavatar.host.service.sessions.factory import session_backends, session_credentials

    def installed(module: AvatarModule) -> Iterator[Any]:
        for entry in entry_points(group=module.group):
            with contextlib.suppress(PluginError):
                yield resolve_plugin(module, entry.name).factory

    defaults = AvatarConfig.model_validate({"avatar": {"id": "defaults"}})
    names: dict[str, None] = {}
    for location, module in AvatarConfig.selections().items():
        for factory in installed(module):
            names |= dict.fromkeys(
                need.name for need in factory.credentials(defaults.section(location))
            )
    for module in (AvatarModule.PROVIDER_LLM, AvatarModule.PROVIDER_EMBEDDING):
        for factory in installed(module):
            for served in factory.providers():
                names |= dict.fromkeys(filter(None, (served.credential, served.fallback)))

    for backend in session_backends():
        with contextlib.suppress(PluginError):  # One that does not load reads nothing known.
            names |= dict.fromkeys(need.name for need in session_credentials(backend))
    return (*names, SERVER_KEY)


def configuration_needs(config: ApplicationConfig) -> tuple[CredentialNeed, ...]:
    """The credentials a configuration's parts read, as each installed implementation says
    (``credential_needs``), and its session backend's: each variable once. A backend no
    installed package serves, as a part not installed, reads nothing known."""
    from dataclasses import replace

    from alphaavatar.agents.configs.setup_marks import merged_needs
    from alphaavatar.agents.runtime.plugin import PluginError, credential_needs
    from alphaavatar.host.service.sessions.factory import session_credentials
    from alphaavatar.host.service.sessions.session_config import SESSION_BACKENDS

    try:
        session = session_credentials(config.host.rtc.backend)
    except PluginError:
        session = ()
    (location,) = (at for at, kind in config.host.selections().items() if kind == SESSION_BACKENDS)
    hosted = [replace(need, readers=(location,)) for need in session]
    return merged_needs([*credential_needs(config.avatar), *hosted])


def check_credentials(config: ApplicationConfig) -> None:
    """Each credential a loaded configuration needs (``configuration_needs``) holding a value,
    as start reads them; else one error naming each missing one and what reads it, never a
    value. Holding one is not its being accepted: only its service can say that."""
    from alphaavatar.agents.utils import credential

    from ..diagnosis.problems import MissingCredentials
    from ..schemas import Problem

    needs = configuration_needs(config)
    if missing := [need for need in needs if need.required and credential(need.name) is None]:
        # "NAME, for …", as setup asks: "NAME: …" reads to the log redactor as a secret's value.
        problems = tuple(
            Problem(
                f"{need.name}, for {need.purpose}", need.name, "holds no value", variable=need.name
            )
            for need in missing
        )
        raise MissingCredentials(
            "Credentials hold no value; set them in the environment or .env, or store them "
            "with `alphaavatar setup`",
            problems,
        )


def _held(data: Any, keys: tuple[str, ...]) -> Any:
    """What ``data``, as written, holds at ``keys``; None where nothing is."""
    for key in keys:
        data = data.get(key) if isinstance(data, Mapping) else None
    return data


def _credential_settings() -> tuple[tuple[tuple[str, ...], frozenset[str]], ...]:
    """Each setting the Avatar's schemas mark as reading credentials (``credentials``), by its
    keys, with the keys under it whose texts read them, casefolded."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.configs.enums import SetupMark
    from alphaavatar.agents.configs.setup_marks import marked

    return tuple(
        (tuple(location.split(".")), frozenset(key.casefold() for key in found["keys"]))
        for location, found in marked(AvatarConfig, SetupMark.CREDENTIALS)
    )


def _chosen(data: Any, location: str) -> Any:
    """The implementation the setting at ``location`` selects in ``data``, as written: its value,
    its schema's default where left out; None for a part off."""
    from alphaavatar.agents.configs import AvatarConfig

    *section, name = location.split(".")
    held = _held(data, tuple(section))
    if isinstance(held, Mapping) and name in held:
        return held[name]
    model: Any = AvatarConfig
    for key in section:
        model = model.model_fields[key].annotation
    return model.model_fields[name].default


def selected(data: Any, keys: tuple[str, ...]) -> bool:
    """Whether the part holding the setting at ``keys`` is selected in ``data``, as written: the
    setting selecting its implementation not null, its schema's default where left out."""
    from alphaavatar.agents.configs import AvatarConfig

    for location in sorted(AvatarConfig.selections(), key=len, reverse=True):
        section = tuple(location.split(".")[:-1])
        if section == keys[: len(section)]:
            return _chosen(data, location) is not None
    return True


def env_calls(value: str) -> Iterator[tuple[str, str, bool, bool]]:
    """Each ``${oc.env:NAME}`` that ``value`` interpolates, as OmegaConf's own grammar reads it
    (``\\${`` is text), nested ones too: the variable, the call as written, whether it gives
    a default, and whether it is outermost, its value then part of ``value``'s."""
    if "${" not in value:
        return

    from omegaconf import grammar_parser
    from omegaconf.errors import GrammarParseError
    from omegaconf.grammar.gen.OmegaConfGrammarParser import OmegaConfGrammarParser as Grammar

    try:
        tree = grammar_parser.parse(value)
    except GrammarParseError:
        return  # Interpolating it fails too, and says where.

    def walk(node: Any, top: bool) -> Iterator[tuple[str, str, bool, bool]]:
        for child in getattr(node, "children", None) or ():
            if isinstance(child, Grammar.InterpolationResolverContext):
                sequence = child.sequence()
                arguments = sequence.element() if sequence is not None else []
                name = arguments[0].getText().strip("'\"") if arguments else ""
                if child.resolverName().getText() == "oc.env" and _VARIABLE.fullmatch(name):
                    call = value[child.start.start : child.stop.stop + 1]
                    # A comma gives the default, "" when nothing follows it, as OmegaConf passes.
                    yield name, call, bool(sequence.COMMA()), top
                yield from walk(child, False)
            else:
                nested = isinstance(child, Grammar.InterpolationNodeContext)
                yield from walk(child, top and not nested)

    yield from walk(tree, True)


def credential_texts(data: Mapping[str, Any]) -> Iterator[tuple[tuple[str, ...], str]]:
    """Each text ``data``, as written, holds under a setting marked as reading credentials, in
    a key its mark names, however cased, such as an MCP server's ``Authorization``: the keys
    leading to it, and the text."""

    def walk(value: Any, keys: tuple[str, ...], named: frozenset[str]) -> Iterator:
        if isinstance(value, Mapping):
            for key, item in value.items():
                at = (*keys, str(key))
                if str(key).casefold() in named and isinstance(item, str):
                    yield at, item
                else:
                    yield from walk(item, at, named)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                yield from walk(item, (*keys, str(index)), named)

    for location, named in _credential_settings():
        yield from walk(_held(data, location), location, named)


def interpolated_credentials(data: Mapping[str, Any]) -> set[str]:
    """The variables a composed configuration, as written, interpolates as credentials: each
    ``${oc.env:NAME}`` of a text its schemas mark as one (``credential_texts``), such as an MCP
    server's ``Authorization`` header, which once interpolated no longer says what it read. Any
    other interpolation reads an ordinary variable."""
    return {name for _, value in credential_texts(data) for name, *_ in env_calls(value)}


def _texts(value: Any, keys: tuple[str, ...]) -> Iterator[tuple[tuple[str, ...], str]]:
    """Each text ``value`` holds, by the keys leading to it."""
    if isinstance(value, Mapping):
        for key, item in value.items():
            yield from _texts(item, (*keys, str(key)))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _texts(item, (*keys, str(index)))
    elif isinstance(value, str):
        yield keys, value


def _secrets(kind: Any, value: Any, keys: tuple[str, ...]) -> Iterator[tuple[tuple[str, ...], str]]:
    """Each text ``value``, as written, holds in a field ``kind``, the type it is read as, marks
    as a secret (``SECRET``: a value that may be a credential, whatever its key is called), by
    the keys leading to it."""
    from pydantic import BaseModel

    from alphaavatar.agents.configs.setup_marks import SECRET, mark

    if isinstance(kind, type) and issubclass(kind, BaseModel):
        for name, field in kind.model_fields.items():
            if isinstance(value, Mapping) and name in value:
                if mark(field) == SECRET:
                    yield from _texts(value[name], (*keys, name))
                else:
                    yield from _secrets(field.annotation, value[name], (*keys, name))
    elif get_origin(kind) is dict and isinstance(value, Mapping):
        for key, item in value.items():
            yield from _secrets(get_args(kind)[-1], item, (*keys, str(key)))
    elif get_origin(kind) is list and isinstance(value, list):
        for index, item in enumerate(value):
            yield from _secrets(get_args(kind)[0], item, (*keys, str(index)))
    else:
        for inner in get_args(kind):  # An optional value, a union, an annotated type.
            yield from _secrets(inner, value, keys)


def _declared_secrets(written: Mapping[str, Any]) -> Iterator[tuple[tuple[str, ...], str]]:
    """Each text ``written`` holds in a setting a selected part's installed implementation
    declares it reads itself (``settings``) and marks as a secret (``_secrets``), such as an MCP
    server's header, whatever it is called; none of a part not installed."""
    from alphaavatar.agents.configs import AvatarConfig
    from alphaavatar.agents.runtime.plugin import PluginError, resolve_plugin

    for location, module in AvatarConfig.selections().items():
        if not isinstance(name := _chosen(written, location), str):
            continue  # Off, or not one a package could declare.
        try:
            declared = resolve_plugin(module, name).factory.settings()
        except PluginError:
            continue  # Not installed: what it reads is not known.
        section = tuple(location.split(".")[:-1])
        for key, kind in declared.items():
            yield from _secrets(kind, _held(written, (*section, key)), (*section, key))


def setting_credentials(written: Mapping[str, Any]) -> list[tuple[CredentialNeed, bool]]:
    """The credentials a composed configuration, as written, reads in its settings, where the
    part holding each is selected: in each its schemas mark as reading them (``credentials``),
    each ``${oc.env:NAME}`` of a text under a key the mark names and each ``<NAME>`` placeholder
    anywhere in it; and in each text an installed implementation declares a secret (``SECRET``,
    ``_declared_secrets``), such as an MCP server's header, whatever it is called, each of
    either. A ``${oc.env:NAME}`` is needed unless it gives a default, a placeholder always;
    each for the setting holding it, by its location
    (``tools.mcp.servers.docs.headers.X-Token``). Each read as found, unmerged (``merged_needs``
    gives each variable once), with whether it is read as the configuration is interpolated (a
    ``${oc.env:NAME}``) rather than by name once it is (a placeholder)."""
    from alphaavatar.agents.configs.schemas import CredentialNeed
    from alphaavatar.agents.utils.env_utils import ENV_PATTERN

    def interpolated(keys: tuple[str, ...], text: str) -> list[tuple[CredentialNeed, bool]]:
        return [
            (CredentialNeed(name, ".".join(keys), required=top and not default), True)
            for name, _, default, top in env_calls(text)
        ]

    def named(keys: tuple[str, ...], text: str) -> list[tuple[CredentialNeed, bool]]:
        return [(CredentialNeed(name, ".".join(keys)), False) for name in ENV_PATTERN.findall(text)]

    reads = [
        read
        for keys, text in credential_texts(written)
        if selected(written, keys)
        for read in interpolated(keys, text)
    ]
    for location, _ in _credential_settings():
        if selected(written, location):
            for keys, text in _texts(_held(written, location), location):
                reads += named(keys, text)
    for keys, text in _declared_secrets(written):
        reads += interpolated(keys, text) + named(keys, text)
    return reads


def configured_credentials(data: Mapping[str, Any]) -> set[str]:
    """The variables a composed, interpolated configuration reads credentials from by name:
    each ``api_key_env`` it holds, wherever, and the ``<NAME>`` placeholders of the settings its
    schemas mark as reading credentials, such as MCP's servers, which resolve as credentials
    when it is validated."""
    from alphaavatar.agents.utils.env_utils import ENV_PATTERN

    names: set[str] = set()

    def walk(value: Any, placeholders: bool) -> None:
        if isinstance(value, Mapping):
            for key, item in value.items():
                if key == "api_key_env" and isinstance(item, str):
                    names.add(item)
                walk(item, placeholders)
        elif isinstance(value, list):
            for item in value:
                walk(item, placeholders)
        elif placeholders and isinstance(value, str):
            names.update(ENV_PATTERN.findall(value))

    walk(data, False)
    for location, _ in _credential_settings():
        walk(_held(data, location), True)
    return names
