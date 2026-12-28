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
"""Avatar configuration validation: identity is explicit and validation changes nothing."""

from __future__ import annotations

import json
import os
import traceback
from collections.abc import Iterator
from pathlib import Path
from unittest import mock

import lancedb
import pytest
import qdrant_client
from pydantic import ValidationError

# Imported at collection: the configuration package eagerly loads plugins and third-party
# libraries that adjust process variables while importing (O-2). That is an import side
# effect; validating a configuration afterwards must not write anything.
from alphaavatar.agents.configs import AvatarConfig
from alphaavatar.agents.configs.plugins.tools.tools_config import MCPConfig
from alphaavatar.core.log import format_error

EMBEDDING = {"provider": "openai", "model": "text-embedding-3-small"}
SECTIONS = {
    "memory": {"vdb_config": {"collection_name": "memory", "embedding": EMBEDDING}},
    "persona": {
        "vdb_config": {
            "host": "vectors.internal",
            "port": 6333,
            "profiler_collection_name": "profiles",
            "speaker_collection_name": "speakers",
            "embedding": EMBEDDING,
        }
    },
    "tools": {
        "deepresearch": {"plugin": None},
        "rag": {"plugin": None},
        "mcp": {
            "vdb_config": {"collection_name": "mcp", "embedding": EMBEDDING},
            "servers": {
                "docs": {
                    "url": "https://mcp.example/mcp",
                    "headers": {"Authorization": "Bearer <MCP_TEST_TOKEN>"},
                }
            },
        },
    },
}


@pytest.fixture
def vector_clients(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    constructed: list[str] = []

    def record(name: str):
        def refuse(*args: object, **kwargs: object) -> None:
            constructed.append(name)
            raise AssertionError(f"{name} constructed during configuration validation")

        return refuse

    monkeypatch.setattr(qdrant_client.QdrantClient, "__init__", record("QdrantClient"))
    monkeypatch.setattr(qdrant_client.AsyncQdrantClient, "__init__", record("AsyncQdrantClient"))
    monkeypatch.setattr(lancedb, "connect", record("lancedb.connect"))
    monkeypatch.setattr(lancedb, "connect_async", record("lancedb.connect_async"))
    return constructed


@pytest.fixture
def ambient() -> Iterator[dict[str, str]]:
    values = {
        "QDRANT_URL": "https://ambient-vectors.example:6333",
        "QDRANT_API_KEY": "ambient-vector-key",
        "MCP_TEST_TOKEN": "mcp-token",
    }
    # Restored before the isolation guard compares the process environment.
    with mock.patch.dict(os.environ, values):
        yield values


def assert_untouched(tmp_path: Path, environment: dict[str, str], constructed: list[str]) -> None:
    assert dict(os.environ) == environment
    assert constructed == []
    # The test owns cwd, HOME and TMPDIR; validation must leave all of them empty.
    assert sorted(path.name for path in tmp_path.iterdir()) == ["home", "tmp"]
    assert not any((tmp_path / "home").iterdir()) and not any((tmp_path / "tmp").iterdir())


@pytest.mark.parametrize(
    ("value", "location"),
    [(SECTIONS, ("avatar",)), ({**SECTIONS, "avatar": {"name": "Assistant"}}, ("avatar", "id"))],
    ids=["missing-avatar", "missing-id"],
)
def test_missing_avatar_identity_is_rejected_instead_of_generated(
    value: dict[str, object],
    location: tuple[str, ...],
    tmp_path: Path,
    ambient: dict[str, str],
    vector_clients: list[str],
) -> None:
    environment = dict(os.environ)
    with pytest.raises(ValidationError) as rejected:
        AvatarConfig.model_validate(value)
    assert [(error["loc"], error["type"]) for error in rejected.value.errors()] == [
        (location, "missing")
    ]
    assert_untouched(tmp_path, environment, vector_clients)


@pytest.mark.parametrize("section", list(AvatarConfig.model_fields))
def test_every_section_refuses_a_key_it_does_not_have(section: str) -> None:
    """Loading is strict: a key a section's schema does not have, one an earlier release took
    say, is refused at it, never dropped unsaid."""
    value: dict[str, dict[str, object]] = {"avatar": {"id": "assistant"}}
    value[section] = {**value.get(section, {}), "not_a_setting": 1}
    with pytest.raises(ValidationError) as refused:
        AvatarConfig.model_validate(value)
    assert [(error["loc"], error["type"]) for error in refused.value.errors()] == [
        ((section, "not_a_setting"), "extra_forbidden")
    ]


def test_accepted_configuration_only_reads_its_inputs(
    tmp_path: Path, ambient: dict[str, str], vector_clients: list[str]
) -> None:
    environment = dict(os.environ)
    value = {**SECTIONS, "avatar": {"id": "alphaavatar_demo"}}
    first = AvatarConfig.model_validate(value)
    # Repeated validation in one process must not observe state left by the first one.
    second = AvatarConfig.model_validate(value)
    assert_untouched(tmp_path, environment, vector_clients)

    assert first.model_dump() == second.model_dump()
    assert first.avatar.workspace_root is None
    # Where a store is, its settings alone say: an ambient URL names no server.
    memory = first.memory.vdb_config
    assert (memory.backend, memory.url, memory.api_key) == ("lancedb", None, None)
    # A server named, its absent key is captured.
    assert first.persona.vdb_config.api_key == ambient["QDRANT_API_KEY"]
    headers = first.tools.mcp.servers["docs"]["headers"]
    assert headers == {"Authorization": "Bearer mcp-token"}
    for secret in ambient.values():
        assert secret not in repr(first)


@pytest.mark.parametrize(
    ("section", "store", "location"),
    [
        ("memory", {"collection": "memory"}, ("memory", "vdb_config", "collection")),
        ("memory", {"embedding": {"model": " "}}, ("memory", "vdb_config", "embedding", "model")),
        ("persona", {"host": "vectors.internal"}, ("persona", "vdb_config")),
        ("tools", {"url": "https://vectors.example"}, ("tools", "mcp", "vdb_config")),
    ],
    ids=["unknown-setting", "blank-model", "host-without-port", "mcp-server"],
)
def test_a_store_setting_its_schema_refuses_is_refused_at_it(
    section: str, store: dict[str, object], location: tuple[str, ...], ambient: dict[str, str]
) -> None:
    value = {"avatar": {"id": "alphaavatar_demo"}, section: {"vdb_config": store}}
    if section == "tools":
        value["tools"] = {"mcp": {"vdb_config": store}}  # MCP's stores stay on this machine.
    with pytest.raises(ValidationError) as refused:
        AvatarConfig.model_validate(value)
    assert [error["loc"] for error in refused.value.errors()] == [location]


def test_a_part_its_settings_say_is_idle_is_selected_and_created_only_once_it_is_not(
    ambient: dict[str, str],
) -> None:
    """MCP selected with no server is selected all the same (``implementations``: installed,
    resolved, described), and creates nothing, as its own settings say (``idle``); with one, it
    is created as any part is. Off, it is neither."""
    from alphaavatar.agents.runtime.plugin import AvatarModule

    selected = (AvatarModule.MCP, "default")
    idle = AvatarConfig.model_validate({"avatar": {"id": "alphaavatar_demo"}})
    assert idle.tools.mcp.idle and idle.implementations()["tools.mcp.plugin"] == selected
    assert "tools.mcp.plugin" not in idle.plugin_factories()
    servers = {"docs": {"url": "https://mcp.example/mcp"}}
    served = AvatarConfig.model_validate(
        {"avatar": {"id": "alphaavatar_demo"}, "tools": {"mcp": {"servers": servers}}}
    )
    assert served.tools.mcp.idle is None
    assert served.plugin_factories()["tools.mcp.plugin"] == selected
    off = AvatarConfig.model_validate(
        {"avatar": {"id": "alphaavatar_demo"}, "tools": {"mcp": {"plugin": None}}}
    )
    assert "tools.mcp.plugin" not in off.implementations()


def test_unresolved_placeholder_is_rejected_without_side_effects(
    tmp_path: Path, ambient: dict[str, str], vector_clients: list[str]
) -> None:
    del os.environ["MCP_TEST_TOKEN"]
    environment = dict(os.environ)
    with pytest.raises(ValidationError) as rejected:
        AvatarConfig.model_validate({**SECTIONS, "avatar": {"id": "alphaavatar_demo"}})
    assert [error["loc"] for error in rejected.value.errors()] == [("tools", "mcp")]
    assert "MCP_TEST_TOKEN" in str(rejected.value)
    assert_untouched(tmp_path, environment, vector_clients)


SECRET = "sk-fictional-mcp-secret-0042"


@pytest.mark.parametrize(
    ("mcp", "location"),
    [
        ({"token": SECRET, "servers": {}}, ("token",)),
        ({"servers": {"docs": SECRET}}, ("servers", "docs")),
        ({"vdb_config": SECRET, "servers": {}}, ("vdb_config",)),
    ],
    ids=["unknown-field", "server-not-mapping", "vdb-not-mapping"],
)
@pytest.mark.parametrize("outer", [True, False], ids=["avatar-config", "mcp-config"])
def test_rejected_mcp_input_never_reaches_error_output(
    mcp: dict[str, object], location: tuple[str, ...], outer: bool
) -> None:
    with pytest.raises(ValidationError) as rejected:
        if outer:
            AvatarConfig.model_validate({"avatar": {"id": "assistant"}, "tools": {"mcp": mcp}})
        else:
            MCPConfig.model_validate(mcp)
    error = rejected.value
    prefix = ("tools", "mcp") if outer else ()
    # The location stays actionable; the rejected value appears in no common output.
    assert [row["loc"][: len(prefix) + len(location)] for row in error.errors()] == [
        prefix + location
    ]
    outputs = {
        "str": str(error),
        "repr": repr(error),
        "traceback": "".join(traceback.format_exception(error)),
        "diagnostic": format_error(error, details=True),
        "structured": json.dumps(error.errors(include_input=False), default=str),
        "json": error.json(include_input=False),
    }
    assert [name for name, text in outputs.items() if SECRET in text] == []
