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
"""The management API's answers: a refusal as ``{"error": {"code", "message", "details"}}`` with
the status its code maps to, and the shapes of an accepted operation."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from aiohttp import web

if TYPE_CHECKING:
    from ..components.operations.schemas import Operation
    from ..errors import ManagementError

# The status each refusal code answers with; any other is 500.
_STATUS = {
    "invalid_request": 400,
    "invalid_name": 400,
    "unauthorized": 401,
    "forbidden": 403,
    "pairing_refused": 403,
    "not_found": 404,
    "exists": 409,
    "revision_conflict": 409,
    "avatar_running": 409,
    "avatar_changed": 409,
    "avatar_not_running": 409,
    "operation_in_progress": 409,
    "operation_ended": 409,
    "not_cancellable": 409,
    "pairing_decided": 409,
    "pairing_unavailable": 409,
    "invalid_config_text": 422,
    "config_not_yaml": 422,
    "invalid_credentials": 422,
    "host_stopping": 503,
}


def refusal(error: ManagementError) -> web.Response:
    body = {"error": {"code": error.code, "message": error.message, "details": error.result}}
    return web.json_response(body, status=_STATUS.get(error.code, 500))


def accepted(operation: Operation) -> web.Response:
    return web.json_response({"operation": operation.to_dict()}, status=202)


def summary(operation: Operation) -> dict[str, Any]:
    """An operation without its result, as lists show it: a report can be large."""
    return {key: value for key, value in operation.to_dict().items() if key != "result"}
