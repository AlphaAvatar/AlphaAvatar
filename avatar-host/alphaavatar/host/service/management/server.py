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
"""The Host management API, version 1: one route table served on two channels.

The local channel is a Unix socket in a private directory: whoever reaches it is the Host's
own user and holds every scope. The network channel answers anyone only who the Host is and how
to pair; every other route needs a paired device's token (``Authorization: Bearer``) holding
the route's scope, and the Host's own lifecycle stays the local user's. Bodies and answers are
JSON; a refusal is ``{"error": {"code", "message", "details"}}`` with the status its code maps
to. Nothing here logs a request's body or headers, and no answer holds a credential's value.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from dataclasses import asdict
from typing import TYPE_CHECKING, Any

from aiohttp import web

from . import home, invitation
from .enums import Scope
from .operations import ManagementError

if TYPE_CHECKING:
    from .schemas import Device, Operation
    from .service import HostService

logger = logging.getLogger(__name__)

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]
OWNER, PUBLIC = "owner", "public"  # Access beside the scopes: the local user alone, anyone
CHANNEL = web.AppKey("channel", str)  # "local" or "network"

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
_HEADERS = "Authorization, Content-Type, Idempotency-Key, X-Device-Key"
_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"


def _refusal(error: ManagementError) -> web.Response:
    body = {"error": {"code": error.code, "message": error.message, "details": error.result}}
    return web.json_response(body, status=_STATUS.get(error.code, 500))


async def _body(request: web.Request) -> dict[str, Any]:
    if not request.can_read_body:
        return {}

    try:
        body = await request.json()
    except ValueError:
        raise ManagementError("invalid_request", "The body is not JSON") from None
    if not isinstance(body, dict):
        raise ManagementError("invalid_request", "The body is a JSON object")
    return body


def _string(body: dict[str, Any], key: str, *, required: bool = True) -> str | None:
    value = body.get(key)
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value:
        raise ManagementError("invalid_request", f"{key} is a non-empty string")
    return value


def _target(body: dict[str, Any]) -> str | None:
    """A configuration: a bundle by its name, or a file by its absolute path. A relative one
    would be read from the Host's working directory, not the caller's."""
    from alphaavatar.host.configs.bundles import is_file_argument

    target = _string(body, "target", required=False)
    if target is not None and is_file_argument(target) and not os.path.isabs(target):
        raise ManagementError(
            "invalid_request", "A configuration file is named by its absolute path"
        )
    return target


def _overrides(body: dict[str, Any]) -> list[str]:
    """KEY=VALUE overrides, as the CLI takes them."""
    items = body.get("overrides", [])
    if not isinstance(items, list) or not all(
        isinstance(item, str) and "=" in item and item.partition("=")[0] for item in items
    ):
        raise ManagementError("invalid_request", "overrides is a list of KEY=VALUE strings")
    return items


def _accepted(operation: Operation) -> web.Response:
    return web.json_response({"operation": operation.to_dict()}, status=202)


def _summary(operation: Operation) -> dict[str, Any]:
    """An operation without its result, as lists show it: a report can be large."""
    return {key: value for key, value in operation.to_dict().items() if key != "result"}


class ManagementAPI:
    """The routes of one Host's management service, and who may call each."""

    def __init__(self, service: HostService) -> None:
        self._service = service

    @staticmethod
    @web.middleware
    async def _errors(request: web.Request, handler: Handler) -> web.StreamResponse:
        try:
            return await handler(request)
        except ManagementError as error:
            return _refusal(error)
        except web.HTTPException:
            raise
        except Exception:
            # The type alone: a message may quote a request's values.
            logger.exception("Management request failed path=%s", request.path)
            failure = ManagementError("internal", "The Host could not answer this request")
            return _refusal(failure)

    """Access"""

    def _principal(self, request: web.Request) -> Device | str | None:
        """``OWNER`` on the local channel; the device a bearer token belongs to; else None."""
        if request.app[CHANNEL] == "local":
            return OWNER

        header = request.headers.get("Authorization", "")
        scheme, _, token = header.partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            return None
        return self._service.devices.authorize(token.strip())

    def _guard(self, handler: Handler, access: Scope | str) -> Handler:
        async def guarded(request: web.Request) -> web.StreamResponse:
            principal = self._principal(request)
            if access != PUBLIC:
                if principal is None:
                    raise ManagementError("unauthorized", "This route needs a paired device")
                if principal != OWNER and (access == OWNER or access not in principal.scopes):
                    raise ManagementError("forbidden", f"This route needs {access}")
            request["principal"] = principal
            return await handler(request)

        return guarded

    def _cors(self, origins: list[str]) -> Callable:
        @web.middleware
        async def cors(request: web.Request, handler: Handler) -> web.StreamResponse:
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

        return cors

    """Host"""

    async def _host(self, request: web.Request) -> web.Response:
        return web.json_response(self._service.identity())

    async def _status(self, request: web.Request) -> web.Response:
        return web.json_response(await self._service.status())

    async def _stop(self, request: web.Request) -> web.Response:
        self._service.request_stop()
        return web.json_response({"stopping": True}, status=202)

    """Operations"""

    def _operation(self, request: web.Request) -> Operation:
        operation = self._service.operations.get(request.match_info["id"])
        if operation is None:
            raise ManagementError("not_found", "No such operation (or no longer kept)")
        return operation

    async def _operations(self, request: web.Request) -> web.Response:
        kind = request.query.get("kind")
        listed = [_summary(o) for o in self._service.operations.recent() if kind in (None, o.kind)]
        return web.json_response({"operations": listed})

    async def _get_operation(self, request: web.Request) -> web.Response:
        operation = self._operation(request)
        try:
            wait = min(max(float(request.query.get("wait", "0")), 0.0), 60.0)
            after = int(request.query.get("after", str(operation.revision)))
        except ValueError:
            raise ManagementError("invalid_request", "wait is seconds, after a revision") from None
        if wait:
            await self._service.operations.wait(operation.id, after=after, timeout=wait)
        return web.json_response({"operation": operation.to_dict()})

    async def _cancel(self, request: web.Request) -> web.Response:
        operation = self._service.operations.cancel(self._operation(request).id)
        return web.json_response({"operation": operation.to_dict()}, status=202)

    """Avatar"""

    async def _avatar(self, request: web.Request) -> web.Response:
        return web.json_response(await self._service.avatar.describe())

    async def _start_avatar(self, request: web.Request) -> web.Response:
        body = await _body(request)
        target, overrides = _target(body), _overrides(body)
        key = request.headers.get("Idempotency-Key")
        return _accepted(self._service.avatar.start(target, overrides, key=key))

    async def _stop_avatar(self, request: web.Request) -> web.Response:
        run_id = _string(await _body(request), "run", required=False)  # Only that run, if given
        key = request.headers.get("Idempotency-Key")
        return _accepted(self._service.avatar.stop(run_id=run_id, key=key))

    """Configuration"""

    async def _configs(self, request: web.Request) -> web.Response:
        return web.json_response(await asyncio.to_thread(home.list_configs, self._service.paths))

    async def _read_config(self, request: web.Request) -> web.Response:
        kind, name = request.match_info["kind"], request.match_info["name"]
        paths, environ = self._service.paths, self._service.environ
        known = await asyncio.to_thread(home.known_secrets, paths, environ)
        read = home.read_config
        return web.json_response(await asyncio.to_thread(read, paths, kind, name, known))

    async def _write_config(self, request: web.Request) -> web.Response:
        body = await _body(request)
        text, base = body.get("text"), body.get("base_revision")
        if not isinstance(text, str) or not (base is None or isinstance(base, str)):
            raise ManagementError("invalid_request", "text is a string, base_revision a string")

        kind, name = request.match_info["kind"], request.match_info["name"]
        write = home.write_config
        saved = await asyncio.to_thread(write, self._service.paths, kind, name, text, base)
        return web.json_response(saved)

    async def _create_bundle(self, request: web.Request) -> web.Response:
        body = await _body(request)
        name, avatar_id = _string(body, "name"), _string(body, "avatar_id")
        create = home.create_bundle
        created = await asyncio.to_thread(create, self._service.paths, name, avatar_id)
        return web.json_response(created, status=201)

    async def _default(self, request: web.Request) -> web.Response:
        name = _string(await _body(request), "bundle")
        chosen = await asyncio.to_thread(home.set_default, self._service.paths, name)
        return web.json_response(chosen)

    async def _check(self, request: web.Request) -> web.Response:
        body = await _body(request)
        target, overrides = _target(body), _overrides(body)
        key = request.headers.get("Idempotency-Key")
        return _accepted(self._service.check_config(target, overrides, key=key))

    """Credentials"""

    async def _credentials(self, request: web.Request) -> web.Response:
        found = home.credentials
        paths, environ = self._service.paths, self._service.environ
        return web.json_response(await asyncio.to_thread(found, paths, environ))

    async def _update_credentials(self, request: web.Request) -> web.Response:
        body = await _body(request)
        values, remove = body.get("set", {}), body.get("remove", [])
        if not isinstance(values, dict) or not all(
            isinstance(name, str) and isinstance(value, str) for name, value in values.items()
        ):
            raise ManagementError("invalid_request", "set maps credential names to values")
        if not isinstance(remove, list) or not all(isinstance(name, str) for name in remove):
            raise ManagementError("invalid_request", "remove is a list of credential names")

        update = home.update_credentials
        await asyncio.to_thread(update, self._service.paths, values, remove)
        return await self._credentials(request)

    """Doctor"""

    async def _checks(self, request: web.Request) -> web.Response:
        def listed() -> list[dict[str, Any]]:
            from alphaavatar.host.tools.doctor import CHECKS

            return [asdict(spec) for spec in CHECKS]

        return web.json_response({"checks": await asyncio.to_thread(listed)})

    async def _doctor(self, request: web.Request) -> web.Response:
        body = await _body(request)
        target, overrides = _target(body), _overrides(body)
        metrics, authorize = body.get("metrics", True), body.get("authorize", False)
        rounds = body.get("rounds", 5)
        if not isinstance(metrics, bool) or not isinstance(authorize, bool):
            raise ManagementError("invalid_request", "metrics and authorize are booleans")
        if not isinstance(rounds, int) or isinstance(rounds, bool) or not 1 <= rounds <= 50:
            raise ManagementError("invalid_request", "rounds takes 1 to 50")

        key = request.headers.get("Idempotency-Key")
        operation = self._service.diagnose(
            target, overrides, metrics=metrics, rounds=rounds, authorize=authorize, key=key
        )
        return _accepted(operation)

    """Pairing"""

    async def _new_code(self, request: web.Request) -> web.Response:
        # The address the invitation names, when not the Host's own (a remote HTTPS entry):
        # checked before the code is made, so a refusal leaves the current code as it is.
        url = _string(await _body(request), "url", required=False)
        if url is not None:
            url = invitation.checked_url(url)

        code, generated = await self._service.devices.new_code()
        identity = self._service.identity()
        made = generated.to_dict()
        return web.json_response(
            {
                "code": code,
                **made,
                "url": identity["url"],
                "host_fingerprint": identity["fingerprint"],
                "tls_spki": identity["tls_spki"],
                **self._service.invite(code, made["expires_at"], url),
            },
            status=201,
        )

    async def _pairing(self, request: web.Request) -> web.Response:
        return web.json_response(self._service.devices.pairing())

    async def _request_pairing(self, request: web.Request) -> web.Response:
        body = await _body(request)
        scopes = body.get("scopes", [])
        if not isinstance(scopes, list) or not all(isinstance(scope, str) for scope in scopes):
            raise ManagementError("invalid_request", "scopes is a list of scope names")

        made = self._service.devices.request(
            _string(body, "code"),
            device_name=_string(body, "device_name"),
            device_key=_string(body, "device_key"),
            scopes=scopes,
        )
        view = made.to_dict() | {"host_fingerprint": self._service.identity()["fingerprint"]}
        return web.json_response(view, status=201)

    async def _poll_pairing(self, request: web.Request) -> web.Response:
        key = request.headers.get("X-Device-Key", "")
        return web.json_response(self._service.devices.poll(request.match_info["id"], key))

    async def _approve(self, request: web.Request) -> web.Response:
        device = await self._service.devices.approve(request.match_info["id"])
        return web.json_response({"device": device.to_dict()})

    async def _reject(self, request: web.Request) -> web.Response:
        refused = await self._service.devices.reject(request.match_info["id"])
        return web.json_response({"request": refused.to_dict()})

    """Devices"""

    async def _devices(self, request: web.Request) -> web.Response:
        devices = [device.to_dict() for device in self._service.devices.devices()]
        return web.json_response({"devices": devices})

    async def _revoke(self, request: web.Request) -> web.Response:
        device = await self._service.devices.revoke(request.match_info["id"])
        return web.json_response({"device": device.to_dict()})

    """Applications"""

    def application(self, channel: str) -> web.Application:
        """The API on ``channel``: ``local`` (the Unix socket) or ``network``."""
        middlewares = [self._errors]
        if channel == "network" and (origins := self._service.config.origins):
            middlewares.insert(0, self._cors(origins))
        app = web.Application(middlewares=middlewares, client_max_size=1024 * 1024)
        app[CHANNEL] = channel
        routes = (
            ("GET", "/v1/host", self._host, PUBLIC),
            ("GET", "/v1/host/status", self._status, Scope.MANAGE),
            ("POST", "/v1/host/stop", self._stop, OWNER),
            ("GET", "/v1/operations", self._operations, Scope.MANAGE),
            ("GET", "/v1/operations/{id}", self._get_operation, Scope.MANAGE),
            ("POST", "/v1/operations/{id}/cancel", self._cancel, Scope.MANAGE),
            ("GET", "/v1/avatar", self._avatar, Scope.MANAGE),
            ("POST", "/v1/avatar/start", self._start_avatar, Scope.MANAGE),
            ("POST", "/v1/avatar/stop", self._stop_avatar, Scope.MANAGE),
            ("GET", "/v1/configs", self._configs, Scope.MANAGE),
            ("POST", "/v1/configs/bundles", self._create_bundle, Scope.MANAGE),
            ("PUT", "/v1/configs/default", self._default, Scope.MANAGE),
            ("POST", "/v1/configs/check", self._check, Scope.MANAGE),
            ("GET", "/v1/configs/{kind}/{name:.+}", self._read_config, Scope.MANAGE),
            ("PUT", "/v1/configs/{kind}/{name:.+}", self._write_config, Scope.MANAGE),
            ("GET", "/v1/credentials", self._credentials, Scope.MANAGE),
            ("PATCH", "/v1/credentials", self._update_credentials, Scope.MANAGE),
            ("GET", "/v1/doctor/checks", self._checks, Scope.MANAGE),
            ("POST", "/v1/doctor", self._doctor, Scope.MANAGE),
            ("POST", "/v1/pairing/codes", self._new_code, Scope.PAIR),
            ("GET", "/v1/pairing", self._pairing, Scope.PAIR),
            ("POST", "/v1/pairing/requests", self._request_pairing, PUBLIC),
            ("GET", "/v1/pairing/requests/{id}", self._poll_pairing, PUBLIC),
            ("POST", "/v1/pairing/requests/{id}/approve", self._approve, Scope.PAIR),
            ("POST", "/v1/pairing/requests/{id}/reject", self._reject, Scope.PAIR),
            ("GET", "/v1/devices", self._devices, Scope.PAIR),
            ("DELETE", "/v1/devices/{id}", self._revoke, Scope.PAIR),
        )
        for method, path, handler, access in routes:
            app.router.add_route(method, path, self._guard(handler, access))
        return app
