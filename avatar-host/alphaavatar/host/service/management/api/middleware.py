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
"""What every management route goes through: refusals answered as the API answers them, the
browsers of the configured origins allowed (network channel), and the caller authenticated and
checked against the security policy before the route reads anything of the request."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from aiohttp import web

from ..errors import ManagementError
from ..security.access import authenticate, permit
from ..security.enums import Channel
from .responses import refusal

if TYPE_CHECKING:
    from aiohttp.typedefs import Middleware

    from ..security.access import DeviceLookup
    from ..security.enums import Action
    from ..security.schemas import Principal

logger = logging.getLogger(__name__)

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]
CHANNEL = web.AppKey("channel", Channel)
_HEADERS = "Authorization, Content-Type, Idempotency-Key, X-Device-Key"
_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"


@web.middleware
async def errors(request: web.Request, handler: Handler) -> web.StreamResponse:
    try:
        return await handler(request)
    except ManagementError as error:
        return refusal(error)
    except web.HTTPException:
        raise
    except Exception:
        # The type alone: a message may quote a request's values.
        logger.exception("Management request failed path=%s", request.path)
        return refusal(ManagementError("internal", "The Host could not answer this request"))


def cors(origins: list[str]) -> Middleware:
    """Answers to browsers of ``origins``: a preflight, and the headers that allow them."""

    @web.middleware
    async def allowing(request: web.Request, handler: Handler) -> web.StreamResponse:
        origin = request.headers.get("Origin")
        allowed = origin is not None and origin in origins
        if request.method == "OPTIONS" and allowed:
            response: web.StreamResponse = web.Response(status=204)
            response.headers["Access-Control-Allow-Methods"] = _METHODS
            response.headers["Access-Control-Allow-Headers"] = _HEADERS
            response.headers["Access-Control-Max-Age"] = "600"
        else:
            response = await handler(request)
        if allowed:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
        return response

    return allowing


def guarded(handler: Handler, action: Action, devices: DeviceLookup) -> Handler:
    """``handler``, for callers the policy allows ``action``: who calls, from the channel and
    the bearer token, is the request's ``principal``."""

    async def guard(request: web.Request) -> web.StreamResponse:
        authorization = request.headers.get("Authorization", "")
        principal = authenticate(request.app[CHANNEL], authorization, devices)
        permit(principal, action)
        request["principal"] = principal
        return await handler(request)

    return guard


def principal(request: web.Request) -> Principal:
    """Who calls, as the route's guard found it."""
    found: Principal = request["principal"]
    return found
