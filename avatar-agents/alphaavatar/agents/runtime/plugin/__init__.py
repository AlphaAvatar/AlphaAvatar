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
from .module import AvatarModule, AvatarModulePlugin, plugin_requirement
from .resolution import (
    PluginError,
    UnavailablePlugins,
    credential_needs,
    merged_needs,
    resolve_plugin,
    resolve_plugins,
    settings_tasks,
)
from .schemas import CredentialNeed, PluginSelection, ResolvedPlugin, ServedProvider

__all__ = [
    "AvatarModule",
    "AvatarModulePlugin",
    "CredentialNeed",
    "PluginError",
    "PluginSelection",
    "ResolvedPlugin",
    "ServedProvider",
    "UnavailablePlugins",
    "credential_needs",
    "merged_needs",
    "plugin_requirement",
    "resolve_plugin",
    "resolve_plugins",
    "settings_tasks",
]
