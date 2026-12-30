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

from collections.abc import Mapping, Sequence
from types import NoneType, UnionType
from typing import TYPE_CHECKING, Annotated, Any, Union, get_args, get_origin

from pydantic import Field

from .schemas import CredentialNeed

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from pydantic import BaseModel
    from pydantic.fields import FieldInfo

# What `alphaavatar setup` asks of a setting whose field carries one of these as its
# json_schema_extra. Setup keeps no list of its own: a field marked here is asked, by its owner,
# and a mark its field cannot answer is refused (``check_marks``).

# A part's implementation, on the setting selecting it (its plugin): of the capability type
# that is its section's path (``voice.stt.plugin``: ``voice.stt``), offered those this
# release's catalog installs of it, else those installed, never typed; null, where the setting
# takes null, is Off. A string.
SELECTS = {"setup": "selects"}
# A capability switched on or off; off, its models and credentials are not asked.
SWITCH = {"setup": "switch"}
# A switch's field: a bool, its default one as well, as it is marked.
Switch = Annotated[bool, Field(strict=True, validate_default=True, json_schema_extra=SWITCH)]
# A setting whose values are credentials, or may hold them, whatever their keys are called, such
# as a server's headers: wherever a configuration is shown, each text it holds is masked, its
# structure and keys kept.
SECRET = {"setup": "secret"}


def asked(options: Sequence[str] = (), *, custom: bool = False) -> dict[str, Any]:
    """A value a person gives, a string: one of ``options``, or, where ``custom``, any typed.
    A default, where not null, is one of the options, and offered as the one marked."""
    listed = list(options)
    if not listed and not custom:
        raise ValueError("An asked setting needs options, or custom input, or both")
    if not all(isinstance(value, str) and value.strip() for value in listed):
        raise ValueError("An asked setting's options are nonempty strings")
    return {"setup": "asked", "options": listed, "custom": custom}


def server(*, key: str, remote_https: bool = False) -> dict[str, Any]:
    """A server of one's own in place of the provider's, a URL or null (the provider's): asked
    with a key variable named after it, written in the field beside it named ``key``.
    ``remote_https``: one on another machine is reached over HTTPS only."""
    if not isinstance(key, str) or not key.strip():
        raise ValueError("A server mark names the field its key's variable is written in")
    return {"setup": "server", "remote_https": remote_https, "key": key}


def profile(layer: str) -> dict[str, Any]:
    """A section a profile fills, on the field holding it: the layer its profile is written in
    (``plugins/foundation``), as `config init` and setup write a bundle's profiles, and as
    `config check` groups what it reports."""
    if not isinstance(layer, str) or not layer.strip():
        raise ValueError("A profile mark names its layer")
    return {"setup": "profile", "layer": layer}


def credentials(*keys: str) -> dict[str, Any]:
    """A setting whose values read credentials: by ``<NAME>`` placeholders anywhere in them,
    which its owner resolves as it is validated, and by the interpolations of the texts held
    under the keys named, however cased, such as a server's ``Authorization`` header. Each is
    asked with the part's others, where the part holding it is selected."""
    if not all(isinstance(key, str) and key.strip() for key in keys):
        raise ValueError("A credentials mark names its keys by nonempty strings")
    return {"setup": "credentials", "keys": list(keys)}


def merged_needs(needs: Iterable[CredentialNeed]) -> tuple[CredentialNeed, ...]:
    """Each variable once, in the order first needed: every purpose that reads it, those for
    one service together (``memory, persona, from OpenAI``), secret and required where any
    need says so."""
    found: dict[str, CredentialNeed] = {}
    purposes: dict[str, dict[str | None, list[str]]] = {}
    for need in needs:
        uses = purposes.setdefault(need.name, {}).setdefault(need.source, [])
        if need.purpose not in uses:
            uses.append(need.purpose)

        known = found.get(need.name)
        secret = need.secret or (known is not None and known.secret)
        required = need.required or (known is not None and known.required)
        found[need.name] = CredentialNeed(need.name, "", secret, required)

    def purpose(by_source: dict[str | None, list[str]]) -> str:
        said = [
            ", ".join(uses) + (f", from {source}" if source else "")
            for source, uses in by_source.items()
        ]
        return "; ".join(said)

    return tuple(
        CredentialNeed(name, purpose(purposes[name]), need.secret, need.required)
        for name, need in found.items()
    )


def mark(field: FieldInfo) -> dict[str, Any] | None:
    """The setup mark a field carries, if any."""
    extra = field.json_schema_extra
    return extra if isinstance(extra, dict) and "setup" in extra else None


def _types(annotation: Any) -> tuple[Any, ...]:
    if get_origin(annotation) in (Union, UnionType):
        return get_args(annotation)
    return (annotation,)


def marked(model: type[BaseModel], kind: str, path: str = "") -> Iterator[tuple[str, dict]]:
    """Each field of ``model``, or of the settings it holds, marked ``kind``, by its keys."""
    from pydantic import BaseModel

    for name, field in model.model_fields.items():
        at = f"{path}.{name}" if path else name
        if (found := mark(field)) is not None and found["setup"] == kind:
            yield at, found
        for inner in _types(field.annotation):
            if isinstance(inner, type) and issubclass(inner, BaseModel):
                yield from marked(inner, kind, at)


def _problem(field: FieldInfo, found: Mapping[str, Any]) -> str | None:
    """Why a field cannot answer its mark, or None."""
    from pydantic_core import PydanticUndefined

    types, default = _types(field.annotation), field.get_default(call_default_factory=False)
    if found["setup"] == "selects":
        if not set(types) <= {str, NoneType} or str not in types:
            return "a selection is a string, or a string or null (Off)"
    elif found["setup"] == "switch":
        if types != (bool,) or not isinstance(default, bool):
            return "a switch is a bool with a bool default"
    elif found["setup"] == "asked":
        if not set(types) <= {str, NoneType} or str not in types:
            return "an asked setting is a string, or a string or null"
        values = found.get("options")
        if not isinstance(values, list) or not isinstance(found.get("custom"), bool):
            return "an asked setting's mark is made by asked()"
        if default not in (None, PydanticUndefined) and default not in values:
            return f"its default {default!r} is not one of its options"
    elif found["setup"] == "profile":
        if not isinstance(layer := found.get("layer"), str) or not layer:
            return "a profile mark is made by profile()"
    elif found["setup"] == "credentials":
        if not isinstance(keys := found.get("keys"), list) or not all(
            isinstance(key, str) and key for key in keys
        ):
            return "a credentials mark is made by credentials()"
    elif found["setup"] == "secret":
        pass  # Any value: only its texts are masked.
    elif found["setup"] == "server":
        if set(types) != {str, NoneType} or default is not None:
            return "a server is a string or null, null by default (the provider's own)"
        if not isinstance(found.get("remote_https"), bool) or not isinstance(found.get("key"), str):
            return "a server's mark is made by server()"
    else:
        return f"an unknown setup mark {found['setup']!r}"
    return None


def check_marks(model: type[BaseModel], path: str = "") -> list[str]:
    """Each field of ``model``, or of the settings it holds, whose setup mark it cannot answer:
    by its keys, with why. Setup refuses these, so a mark is never asked of a field it does not
    fit."""
    from pydantic import BaseModel

    problems = []
    for name, field in model.model_fields.items():
        at = f"{path}.{name}" if path else name
        if (found := mark(field)) is not None and (problem := _problem(field, found)):
            problems.append(f"{at}: {problem}")
        elif (
            found is not None
            and found["setup"] == "server"
            and found["key"] not in model.model_fields
        ):
            problems.append(
                f"{at}: its key's variable is written in {found['key']!r}, no field here"
            )
        for inner in _types(field.annotation):
            if isinstance(inner, type) and issubclass(inner, BaseModel):
                problems += check_marks(inner, at)
    return problems
