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
browsers of the configured origins allowed (network channel), the release version and protocol
revision checked under ``/api/`` before anything else, and the caller authenticated and
checked against the security policy before the route reads anything of the request."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from aiohttp import web

from ..errors import ManagementError
from ..security.access import authenticate, permit
from ..security.enums import Channel
from .compatibility import relation
from .contract import PREFIX, PROTOCOL_HEADER, VERSION_HEADER
from .responses import refusal
from .schemas import VersionMismatch, Versions

if TYPE_CHECKING:
    from aiohttp.typedefs import Middleware

    from ..security.access import DeviceLookup
    from ..security.enums import Action
    from ..security.schemas import Principal

logger = logging.getLogger(__name__)

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]
CHANNEL = web.AppKey("channel", Channel)
# What a browser may send: the version headers too, which its preflight names but never holds.
_HEADERS = (
    f"Authorization, Content-Type, Idempotency-Key, X-Device-Key, {VERSION_HEADER}, "
    f"{PROTOCOL_HEADER}"
)
_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"


def _mismatch(host: Versions, client: Versions) -> str:
    """What to do, as the Host says it to a client of another version or protocol."""
    found = relation(host=(host.version, host.protocol), client=(client.version, client.protocol))
    if found == "host_older":
        return f"This Host is {host.version}, older than this client ({client.version}): upgrade the Host"
    if found == "client_older":
        return f"This client is {client.version}, older than this Host ({host.version}): upgrade it"
    if found == "protocol_differs":
        return (
            f"This Host and this client are both {host.version} but speak protocol revisions "
            f"{host.protocol} and {client.protocol}: builds of different sources, to rebuild "
            "from the same one"
        )
    return f"This client's version {client.version!r} is not a release's X.Y.Z"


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


def versioned(version: str, protocol: str) -> Middleware:
    """Requests under ``/api/`` answered only when they carry this Host's release version and
    protocol revision: refused before the caller is authenticated or the request read, so that
    nothing runs under another version's meaning. A preflight carries no values: it is the
    browser's, not the client's, and is answered by ``cors`` or refused as a method."""
    host = Versions(version=version, protocol=protocol)

    @web.middleware
    async def checking(request: web.Request, handler: Handler) -> web.StreamResponse:
        if request.method != "OPTIONS" and request.path.startswith(PREFIX):
            given = request.headers.get(VERSION_HEADER), request.headers.get(PROTOCOL_HEADER)
            if not given[0] or not given[1]:
                raise ManagementError(
                    "version_required",
                    f"A request under {PREFIX} carries {VERSION_HEADER} and {PROTOCOL_HEADER}",
                )
            client = Versions(version=given[0], protocol=given[1])
            if client != host:
                details = VersionMismatch(host=host, client=client).model_dump(mode="json")
                raise ManagementError("version_mismatch", _mismatch(host, client), result=details)
        return await handler(request)

    return checking


def guarded(handler: Handler, action: Action, devices: DeviceLookup) -> Handler:
    """``handler``, for callers the policy allows ``action``: who calls, from the channel and
    the bearer credential, is the request's ``principal``."""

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
