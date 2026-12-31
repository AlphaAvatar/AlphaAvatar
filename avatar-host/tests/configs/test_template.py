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
"""The bundle `config init` and `alphaavatar setup` write: each profile written out from the
schemas its settings belong to, every value reading back as its schema's default."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any
from unittest import mock

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.agents.configs import AvatarConfig
from alphaavatar.agents.runtime.plugin import resolve_plugins
from alphaavatar.host.configs import load_application
from alphaavatar.host.configs.host_config import HostConfig
from alphaavatar.host.configs.schemas import ConfigSource
from alphaavatar.host.configs.template import create_bundle
from alphaavatar.host.service.sessions.factory import session_settings
from alphaavatar.host.workspace.schemas import ApplicationPaths

TASK = ("init_config", "conversation", "provider", "gateway", "tasks", "memory.conversation_delta")


def written(home: Path, given: dict[str, Any] | None = None):
    """The bundle ``alpha`` as written with ``given`` in place of the defaults, loaded."""
    paths = ApplicationPaths.from_root(home)
    create_bundle(paths, "alpha", avatar_id="alpha", given=given)
    bundle = paths.configs.bundles_dir / "alpha.yaml"
    return load_application(ConfigSource(bundle, "alpha", home=paths.root))


def without_implementations(avatar: AvatarConfig) -> dict:
    """The Avatar's settings but each implementation's own and the workspace load resolves."""
    dump = avatar.model_dump(mode="json")
    dump["avatar"].pop("workspace_root")
    for location in avatar.selections():
        node = dump
        for key in location.split(".")[:-1]:
            node = node[key]
        node.pop("init_config", None)
    return dump


def test_every_written_setting_reads_back_as_its_schema_gives_it(tmp_path: Path) -> None:
    """Text folded over lines, nulls, enums and nested settings alike: the Avatar's sections
    as Agents gives them, the Host's, and each selected implementation's own settings, written
    out in full, as its package gives them."""
    config = written(tmp_path / "home")
    expected = AvatarConfig.model_validate({"avatar": {"id": "alpha"}})
    assert without_implementations(config.avatar) == without_implementations(expected)

    for location, plugin in resolve_plugins(config.avatar).plugins.items():
        if location not in config.avatar.selections():
            continue  # A provider backend: its tasks are in the settings of those naming them.
        if "init_config" not in plugin.factory.settings():
            continue

        default = plugin.factory.read("init_config", {})
        own = getattr(config.avatar.section(location), "init_config", None)
        # Written out, for a person to see and edit, where it holds any setting.
        assert own or not type(default).model_fields, location
        assert plugin.factory.read("init_config", own) == default, location

    host = config.host.model_dump(mode="json")
    rtc = host["rtc"].pop("init_config")
    default_host = HostConfig.model_validate({}).model_dump(mode="json")
    default_host["rtc"].pop("init_config")
    assert host == default_host
    settings = session_settings(config.host.rtc.backend)
    assert rtc and settings.model_validate(rtc) == settings.model_validate({})


def test_given_settings_take_their_place_and_the_rest_keep_their_defaults(tmp_path: Path) -> None:
    chosen = {"provider": "anthropic", "model": "claude-sonnet-4-5"}
    given: dict[str, Any] = {"memory": {}}
    node = given["memory"]
    for key in TASK[:-1]:
        node = node.setdefault(key, {})
    node[TASK[-1]] = chosen

    def task(config) -> dict:
        found = config.avatar.memory.init_config
        for key in TASK[1:]:
            found = found[key]
        return found

    default = task(written(tmp_path / "default"))
    assert task(written(tmp_path / "given", given)) == default | chosen


def test_no_profile_holds_a_value_the_environment_holds(tmp_path: Path) -> None:
    """Schemas built may read the environment, a credential among it: the files hold the
    schemas' own defaults, never what start would read in their place."""
    environment = {
        "QDRANT_URL": "https://vectors-from-env.invalid:6333",
        "QDRANT_API_KEY": "qdrant-fictional-0042",
        "OPENAI_API_KEY": "sk-openai-fictional-0042",
        "TAVILY_API_KEY": "tvly-fictional-0042",
        "LIVEKIT_URL": "wss://livekit-from-env.invalid",
        "LIVEKIT_API_KEY": "lk-fictional-0042",
        "LIVEKIT_API_SECRET": "lk-secret-fictional-0042",
    }
    paths = ApplicationPaths.from_root(tmp_path / "home")
    with mock.patch.dict(os.environ, environment):
        created = create_bundle(paths, "alpha", avatar_id="alpha")
    for path in (created.bundle, *created.profiles):
        text = path.read_text()
        assert not [value for value in environment.values() if value in text], path

    # The session's length is written out, so the variable read only where it is absent is not.
    with mock.patch.dict(os.environ, {"ALPHAAVATAR_MAX_SESSION_SECONDS": "31"}):
        assert written(tmp_path / "limited").host.execution.max_session_seconds == 1800
