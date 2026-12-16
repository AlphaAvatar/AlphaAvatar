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
"""The Host management service: the Host's outermost layer, reached through its local socket by
its own user and over the network by paired devices.

``service`` assembles it and owns its lifecycle; ``components`` hold what it is made of, by
function (the Avatar, configuration, operations, pairing and its invitations, devices, the
entries it is reached by, remote access and its relay), what decides knowing nothing of the
network; ``security`` decides who calls and what each action needs; ``api`` adapts HTTP to the
components; ``client`` is the local CLI's way in."""
