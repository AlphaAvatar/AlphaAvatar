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
"""Remote access's data types: its setting as kept (``setting``), how it stands and what it read
(``remote``, ``mapping``, ``network``), and what the relay service reads and keeps (``relay``)."""

from .mapping import Gateway, Outcome, PortMapping, Ports
from .network import Listening, Local
from .relay import Head, StoredDocument
from .remote import Entry, Fact, Lease, NearbyStatus, RelayStatus, Status, Wanted
from .setting import REQUEST_ID, Access, Change, Request, Setting, request_id_of

__all__ = [
    "REQUEST_ID",
    "Access",
    "Change",
    "Entry",
    "Fact",
    "Gateway",
    "Head",
    "Lease",
    "Listening",
    "Local",
    "NearbyStatus",
    "Outcome",
    "PortMapping",
    "Ports",
    "RelayStatus",
    "Request",
    "Setting",
    "Status",
    "StoredDocument",
    "Wanted",
    "request_id_of",
]
