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
"""The relay: the service where devices reach Hosts no direct route reaches, through end-to-end TLS
it never decrypts, and where they read a Host's latest signed document (``server``, run by its
operator: ``alphaavatar host relay``); and the Host's link to it (``link``), made when its
settings name one and remote access allows it. ``protocol`` is what both speak."""

from .config import RelayServerConfig, relay_server_config
from .link import RelayLink
from .server import RelayServer, context_of

__all__ = ["RelayLink", "RelayServer", "RelayServerConfig", "context_of", "relay_server_config"]
