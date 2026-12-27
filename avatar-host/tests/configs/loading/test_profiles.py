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

from alphaavatar.host.configs.loading.composing import layers, profile_name, profile_section


@pytest.mark.parametrize("section", list(layers()))
def test_each_section_s_profiles_are_those_its_own_directory_holds(section):
    """A profile is the section's whose directory, by its layer, holds it: ``<group>/<layer>/
    <section>/<name>``, any name, any group, and nowhere else."""
    assert profile_section(profile_name("demo", section)) == section
    assert profile_section(profile_name("work/home", section, "other")) == section
    assert profile_section(profile_name("demo", section).removeprefix("demo/")) is None


@pytest.mark.parametrize(
    "name",
    [
        "demo/plugins/perception/memory",  # The section's name as a file, not its directory
        "demo/plugins/foundation/memory/main",  # Another layer's directory
        "mine/a-mcp",
        "main",
    ],
)
def test_a_profile_no_section_s_directory_holds_is_none_s(name):
    assert profile_section(name) is None
