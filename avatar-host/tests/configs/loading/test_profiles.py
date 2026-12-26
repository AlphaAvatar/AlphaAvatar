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

import pytest

from alphaavatar.host.configs.loading.composing import claimed_sections

# What each setting selecting an implementation can select here, None where it may be Off: as
# the form gives it from the parts this Host offers.
OFFERED = {
    "context.plugin": {"default"},
    "loop.plugin": {"realtime"},
    "status.plugin": {"default"},
    "router.plugin": {"default"},
    "character.plugin": {"airi", None},
    "memory.plugin": {"default"},
    "persona.plugin": {"default"},
}
DEFAULTS = ["context", "status", "router", "memory", "persona"]  # Each has a ``default``.
# A profile's body, and the sections it says it fills.
CLAIMS = {
    "empty": ({}, []),
    "only what several sections have": ({"init_config": {}, "vdb_config": {}}, []),
    "a selection of no implementation known here": ({"plugin": "elsewhere"}, []),
    "Off, which only one section may be": ({"plugin": None, "init_config": {}}, ["character"]),
    "an implementation of one type": ({"plugin": "realtime", "init_config": {}}, ["loop"]),
    "an implementation of several types": ({"plugin": "default"}, DEFAULTS),
    "a Host setting": ({"log": {"level": "DEBUG"}}, ["host"]),
    "a runtime setting": ({"engine": {}}, ["runtime"]),
    "a vision setting": ({"enabled": False}, ["vision"]),
    "a voice setting, its selection unknown": ({"stt": {"plugin": "typo"}}, ["voice"]),
    "a memory setting": ({"maximum_memory_num": 3, "vdb_config": {}}, ["memory"]),
    "two sections' settings": ({"plugin": "realtime", "maximum_memory_num": 3}, ["loop", "memory"]),
    "a setting no section has": ({"unknown": 1}, []),
}


@pytest.mark.parametrize("case", list(CLAIMS))
def test_a_profile_says_the_sections_it_fills_by_what_only_they_have_or_select(case):
    """A profile says it fills a section by a setting only that section has, or by the setting
    selecting its implementation naming one of that type, or Off where it may be off; not by
    what several sections have, which every one of them takes by its defaults as it takes an
    empty profile, nor by validating."""
    body, claimed = CLAIMS[case]
    assert claimed_sections(body, OFFERED) == claimed
