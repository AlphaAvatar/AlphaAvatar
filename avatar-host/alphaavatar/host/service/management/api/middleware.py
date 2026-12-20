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
"""What every management route goes through: refusals answered as the API answers them; on the
local entry, where a request comes from (``local_entry``); the browsers of the configured
origins allowed (network entry); a modifying request read as JSON only (``json_only``); the
release version and protocol revision checked under ``/api/`` before anything else, and the Host
a request names, if it names one (``addressed``); and the caller authenticated and checked against the security policy before the route reads anything of
the request, what anyone may ask the network entry counted against its peer's requests and
read small (``guarded``)."""

from __future__ import annotations

import ipaddress
import logging
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from aiohttp import web

from ..errors import ManagementError
from ..security.access import POLICY, authenticate, permit
from ..security.enums import Action, Channel, Requirement
from ..security.limits import GUESS, RateLimit
from .compatibility import relation
from .contract import HELLO, HOST_HEADER, JOURNAL_HEADER, PREFIX, PROTOCOL_HEADER, VERSION_HEADER
from .responses import refusal
from .schemas import VersionMismatch, Versions

if TYPE_CHECKING:
    from aiohttp.typedefs import Middleware

    from ..security.access import DeviceLookup
    from ..security.schemas import Principal

logger = logging.getLogger(__name__)

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]
CHANNEL = web.AppKey("channel", Channel)
LIMIT = web.AppKey("limit", RateLimit)  # The network entry's alone
PUBLIC_BODY = 16 * 1024  # What anyone may send the network entry: a pairing request is far less
# What a browser may send: the version headers too, which its preflight names but never holds.
_HEADERS = (
    f"Authorization, Content-Type, Idempotency-Key, {JOURNAL_HEADER}, X-Device-Key, "
    f"{VERSION_HEADER}, {PROTOCOL_HEADER}, {HOST_HEADER}"
)
_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
MODIFYING = frozenset({"POST", "PUT", "PATCH", "DELETE"})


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
    except web.HTTPRequestEntityTooLarge:
        return refusal(ManagementError("too_large", "This request's body is too large"))
    except web.HTTPException:
        raise
    except Exception:
        # The type alone: a message may quote a request's values.
        logger.exception("Management request failed path=%s", request.path)
        return refusal(ManagementError("internal", "The Host could not answer this request"))


def _loopback(address: str) -> bool:
    try:
        return ipaddress.ip_address(address.split("%")[0]).is_loopback
    except ValueError:
        return False


def local_origin(request: web.Request) -> str:
    """The local entry's one origin, as the listener a request came in on has it:
    ``http://127.0.0.1:<port>``. Its Web App's storage lives under it: no other name of this
    computer stands for it."""
    sockname = request.transport.get_extra_info("sockname") if request.transport else None
    if not sockname:
        raise ManagementError("forbidden", "Where this request came in is unknown")
    return f"http://127.0.0.1:{sockname[1]}"


@web.middleware
async def local_entry(request: web.Request, handler: Handler) -> web.StreamResponse:
    """The local entry, this computer's browser over loopback: who calls is whoever the
    connection is from, never what a header says (``Forwarded``, ``X-Forwarded-For`` and the
    like are not read). It answers its own name only (``127.0.0.1`` and its port), against DNS
    rebinding: a page asked for under another name of this computer is sent to that one, so its
    storage is always the same origin's; anything else is refused. A modifying request comes from
    its own origin, as the browser says it (``Origin``, and ``Sec-Fetch-Site`` when given): one
    from another site, or without an origin, is refused before anything reads it. No other
    origin is ever allowed (no CORS): the refusal is the Host's, whatever a browser would do."""
    peer = request.transport.get_extra_info("peername") if request.transport else None
    if not peer or not _loopback(str(peer[0])):
        raise ManagementError("forbidden", "The local entry answers this computer only")
    origin = local_origin(request)
    named = origin.removeprefix("http://")
    if request.host != named:
        port = named.rsplit(":", 1)[1]
        page = request.method == "GET" and not (
            request.path.startswith(PREFIX) or request.path == HELLO
        )
        if page and request.host == f"localhost:{port}":
            raise web.HTTPPermanentRedirect(origin + request.path_qs)
        raise ManagementError("misdirected", f"The local entry is {origin}")
    if request.method in MODIFYING:
        fetched = request.headers.get("Sec-Fetch-Site")
        if request.headers.get("Origin") != origin or fetched not in (None, "same-origin"):
            raise ManagementError(
                "origin_refused", "A change through the local entry comes from its own page"
            )
    return await handler(request)


@web.middleware
async def json_only(request: web.Request, handler: Handler) -> web.StreamResponse:
    """A modifying request is JSON, whatever its channel: ``Content-Type: application/json``
    and an object (``{}`` for an operation of no fields, checked by the route). A form or text
    another site could send unasked is refused before anything reads it."""
    if request.method in MODIFYING and request.content_type != "application/json":
        raise ManagementError("invalid_media_type", "A change is sent as application/json")
    return await handler(request)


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


def addressed(host_id: str) -> Middleware:
    """Requests under ``/api/`` that name the Host they are meant for (``AlphaAvatar-Host``):
    answered only by that Host. Another refuses (``other_host``) before the caller is
    authenticated or the request read: whoever reaches a socket another Host now answers changes
    nothing there, and is told so rather than given this Host's answers (no record, no device)
    as if they were the other's. A request naming none is answered as before."""

    @web.middleware
    async def checking(request: web.Request, handler: Handler) -> web.StreamResponse:
        named = request.headers.get(HOST_HEADER)
        if named is not None and request.path.startswith(PREFIX) and named != host_id:
            raise ManagementError("other_host", f"This is not the Host {HOST_HEADER} names")
        return await handler(request)

    return checking


def guarded(handler: Handler, action: Action, devices: DeviceLookup) -> Handler:
    """``handler``, for callers the policy allows ``action``: who calls, from the channel and
    the bearer credential, is the request's ``principal``. On the network entry, what anyone
    may ask, and a credential refused, count against the peer's requests (``LIMIT``), and what
    anyone may send is small (``PUBLIC_BODY``)."""
    public = POLICY[action] == Requirement.PUBLIC
    cost = GUESS if action == Action.PAIRING_SUBMIT else 1.0

    async def guard(request: web.Request) -> web.StreamResponse:
        limit = request.app.get(LIMIT)
        if limit is not None and public:
            limit.take(request.remote, cost)
            request = request.clone(client_max_size=PUBLIC_BODY)

        authorization = request.headers.get("Authorization", "")
        principal = authenticate(request.app[CHANNEL], authorization, devices)
        try:
            permit(principal, action)
        except ManagementError as error:
            if limit is not None and error.code == "unauthorized":
                limit.take(request.remote, GUESS)
            raise

        request["principal"] = principal
        return await handler(request)

    return guard


def principal(request: web.Request) -> Principal:
    """Who calls, as the route's guard found it."""
    found: Principal = request["principal"]
    return found
