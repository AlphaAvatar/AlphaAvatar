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
"""How the management service is reached: its listeners (the local socket, the local entry, the
network entry) and the Web App the local entry serves. Connection facilities only: which calls
are allowed is the API's and the security policy's."""

from .listeners import Listeners
from .web_app import WebApp, app_root

__all__ = ["Listeners", "WebApp", "app_root"]
