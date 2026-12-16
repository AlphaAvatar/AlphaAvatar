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
"""Remote access: its setting (``setting``: what it allows, written by revision and read back by
request) and what keeps it as the setting says (``routes``): the network entry announced on this
network (``nearby``), the gateway's mappings and the routes from outside (``mapping``), the
link to a relay service and the relay service itself (``relay``)."""

from .routes import RemoteRoutes
from .setting import RemoteAccess

__all__ = ["RemoteAccess", "RemoteRoutes"]
