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
"""The marks setup asks settings by: each field marked answers its mark, or is named."""

from __future__ import annotations

from importlib.metadata import entry_points
from typing import get_args

import pytest
from pydantic import BaseModel, Field, ValidationError

from alphaavatar.agents.configs import AvatarConfig
from alphaavatar.agents.configs.setup_marks import (
    SELECTS,
    SWITCH,
    Switch,
    asked,
    check_marks,
    server,
)
from alphaavatar.agents.runtime.plugin import AvatarModule, resolve_plugin

# Every installed implementation, loaded at collection: some adjust process variables while
# importing (O-2).
FACTORIES = [
    (f"{module.value} {entry.name}", resolve_plugin(module, entry.name).factory)
    for module in AvatarModule
    for entry in entry_points(group=module.group)
]


class Marked(BaseModel):
    enabled: Switch = Field(default=True)
    voice: str | None = Field(default="ash", json_schema_extra=asked(("ash",), custom=True))
    url: str | None = Field(default=None, json_schema_extra=server(key="url_key"))
    url_key: str | None = None


class Misused(BaseModel):
    on: str = Field(default="yes", json_schema_extra=SWITCH)
    voice: str = Field(default="coral", json_schema_extra=asked(("ash",)))
    url: str = Field(default="https://speech.example", json_schema_extra=server(key="url_key"))
    other: str | None = Field(default=None, json_schema_extra=server(key="other_key"))
    level: int = Field(default=1, json_schema_extra={"setup": "dial"})
    plugin: int = Field(default=1, json_schema_extra=SELECTS)
    servers: dict = Field(default_factory=dict, json_schema_extra={"setup": "credentials"})
    section: dict = Field(default_factory=dict, json_schema_extra={"setup": "profile"})
    nested: Marked = Field(default_factory=Marked)


def test_a_mark_its_field_cannot_answer_is_named_by_its_keys() -> None:
    assert check_marks(Marked, "memory.init_config") == []
    assert check_marks(Misused, "memory.init_config") == [
        "memory.init_config.on: a switch is a bool with a bool default",
        "memory.init_config.voice: its default 'coral' is not one of its options",
        "memory.init_config.url: a server is a string or null, null by default (the provider's "
        "own)",
        "memory.init_config.other: its key's variable is written in 'other_key', no field here",
        "memory.init_config.level: an unknown setup mark 'dial'",
        "memory.init_config.plugin: a selection is a string, or a string or null (Off)",
        "memory.init_config.servers: a credentials mark is made by credentials()",
        "memory.init_config.section: a profile mark is made by profile()",
    ]
    with pytest.raises(ValueError, match="needs options, or custom input"):
        asked(())
    with pytest.raises(ValueError, match="names the field its key's variable"):
        server(key=" ")
    # A switch is a bool, given or by default.
    with pytest.raises(ValidationError):
        Marked(enabled="yes")

    class Defaulted(BaseModel):
        enabled: Switch = Field(default="no")

    with pytest.raises(ValidationError):
        Defaulted()


def test_every_installed_schema_answers_its_marks() -> None:
    found = check_marks(AvatarConfig)
    for name, factory in FACTORIES:
        # Each model a factory reads, its own or each entry's of a mapping it reads.
        for key, kind in factory.settings().items():
            for model in (kind, *get_args(kind)):
                if isinstance(model, type) and issubclass(model, BaseModel):
                    found += check_marks(model, f"{name}.{key}")
    assert found == []


def test_merged_needs_keep_their_one_service_and_every_reader_merged_again_unchanged() -> None:
    from alphaavatar.agents.configs.schemas import CredentialNeed
    from alphaavatar.agents.configs.setup_marks import merged_needs

    first = merged_needs(
        [
            CredentialNeed("OPENAI_API_KEY", "loop", source="OpenAI", readers=("loop.plugin",)),
            CredentialNeed("OPENAI_API_KEY", "memory", source="OpenAI", readers=("memory.plugin",)),
            CredentialNeed("OPENAI_API_KEY", "own server", readers=("voice.stt.plugin",)),
            CredentialNeed("MIXED", "a", source="OpenAI"),
            CredentialNeed("MIXED", "b", source="Google"),
        ]
    )
    openai, mixed = first
    assert openai.service == "OpenAI" and openai.source is None
    assert openai.readers == ("loop.plugin", "memory.plugin", "voice.stt.plugin")
    assert openai.purpose == "loop, memory, from OpenAI; own server"
    assert mixed.service is None  # Two services: none named
    # A merged need merged again (as a configuration's needs and its session's are) says the same.
    assert merged_needs(first) == first


def test_shown_names_by_language_and_refuses_what_says_nothing() -> None:
    from alphaavatar.agents.configs.setup_marks import shown, shown_of

    marked = shown(title={"en": "Memory", "zh": "记忆"}, use={"en": "memory"})
    assert marked == {"shown": {"title": {"en": "Memory", "zh": "记忆"}, "use": {"en": "memory"}}}
    field = Field(json_schema_extra={"setup": "switch"} | marked)
    assert shown_of(field) == {
        "title": {"en": "Memory", "zh": "记忆"},
        "purpose": {},
        "use": {"en": "memory"},
    }
    assert shown_of(Field()) == {"title": {}, "purpose": {}, "use": {}}
    with pytest.raises(ValueError, match="shown"):
        shown()
    with pytest.raises(ValueError, match="nonempty"):
        shown(title={"en": " "})
