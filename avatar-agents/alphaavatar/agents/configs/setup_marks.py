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

# What `alphaavatar setup` asks of a setting whose field carries one of these as its
# json_schema_extra. Setup keeps no list of its own: a field marked here is asked, by its owner.
# A value a person gives, its default the schema's own (offered for the default implementation).
ASKED = {"setup": "asked"}
# A server of one's own in place of the provider's: its URL, with a key named after it.
SERVER = {"setup": "server"}
# A capability switched on or off; off, its models and credentials are not asked.
SWITCH = {"setup": "switch"}
