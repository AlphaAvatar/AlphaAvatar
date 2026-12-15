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
"""Answers: a refusal as ``{"error": {"code", "message", "details"}}`` with the status the
contract maps its code to, and an endpoint's answer, checked against its model first."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from aiohttp import web

from .contract import ERRORS

if TYPE_CHECKING:
    from ..errors import ManagementError
    from .schemas import Endpoint


def refusal(error: ManagementError) -> web.Response:
    body = {"error": {"code": error.code, "message": error.message, "details": error.result}}
    response = web.json_response(body, status=ERRORS.get(error.code, 500))
    if error.code == "version_mismatch":
        # A 426 names the protocol to change to: this Host's release.
        response.headers["Upgrade"] = f"AlphaAvatar/{error.result['host']['version']}"
    if error.code == "rate_limited":
        response.headers["Retry-After"] = str(error.result["retry_after"])
    return response


def answer(endpoint: Endpoint, result: Any) -> web.Response:
    """``result`` as ``endpoint`` answers it: one its model does not describe is an internal
    failure, never sent as it is."""
    model = endpoint.answer.model_validate(result)
    return web.json_response(model.model_dump(mode="json", by_alias=True), status=endpoint.status)
