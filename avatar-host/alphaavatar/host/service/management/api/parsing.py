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
"""What the management API reads of a request: its JSON body and the values in it, checked;
a request that does not hold them is refused as ``invalid_request``."""

from __future__ import annotations

import os
from typing import TYPE_CHECKING, Any

from ..errors import ManagementError

if TYPE_CHECKING:
    from aiohttp import web


async def body(request: web.Request) -> dict[str, Any]:
    if not request.can_read_body:
        return {}

    try:
        body = await request.json()
    except ValueError:
        raise ManagementError("invalid_request", "The body is not JSON") from None
    if not isinstance(body, dict):
        raise ManagementError("invalid_request", "The body is a JSON object")
    return body


def string(body: dict[str, Any], key: str, *, required: bool = True) -> str | None:
    value = body.get(key)
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value:
        raise ManagementError("invalid_request", f"{key} is a non-empty string")
    return value


def target(body: dict[str, Any]) -> str | None:
    """A configuration: a bundle by its name, or a file by its absolute path. A relative one
    would be read from the Host's working directory, not the caller's."""
    from alphaavatar.host.configs.bundles import is_file_argument

    target = string(body, "target", required=False)
    if target is not None and is_file_argument(target) and not os.path.isabs(target):
        raise ManagementError(
            "invalid_request", "A configuration file is named by its absolute path"
        )
    return target


def overrides(body: dict[str, Any]) -> list[str]:
    """KEY=VALUE overrides, as the CLI takes them."""
    items = body.get("overrides", [])
    if not isinstance(items, list) or not all(
        isinstance(item, str) and "=" in item and item.partition("=")[0] for item in items
    ):
        raise ManagementError("invalid_request", "overrides is a list of KEY=VALUE strings")
    return items
