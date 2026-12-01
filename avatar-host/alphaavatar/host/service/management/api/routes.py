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
what the security policy says its action needs, and the Host's own lifecycle stays the local
user's. Bodies and answers are JSON; a refusal is ``{"error": {"code", "message", "details"}}``
with the status its code maps to. Nothing here logs a request's body or headers, and no answer
holds a credential's value. Each route reads its request, calls a component (or the Host) with
its caller, and answers: the rules are the components' and the policy's.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from aiohttp import web

from ..access import invitation
from ..errors import ManagementError
from ..security.enums import Action, Channel
from .middleware import CHANNEL, Handler, cors, errors, guarded, principal
from .parsing import body, overrides, string, target
from .responses import accepted, summary

if TYPE_CHECKING:
    from aiohttp.typedefs import Middleware

    from ..service import HostService


class ManagementAPI:
    """The routes of one Host's management service."""

    def __init__(self, service: HostService) -> None:
        self._service = service

    """Host"""

    async def _host(self, request: web.Request) -> web.Response:
        return web.json_response(self._service.identity())

    async def _status(self, request: web.Request) -> web.Response:
        return web.json_response(await self._service.status(principal(request)))

    async def _stop(self, request: web.Request) -> web.Response:
        self._service.stop(principal(request))
        return web.json_response({"stopping": True}, status=202)

    """Operations"""

    async def _operations(self, request: web.Request) -> web.Response:
        listed = self._service.operations.listed(principal(request), request.query.get("kind"))
        return web.json_response({"operations": [summary(operation) for operation in listed]})

    async def _get_operation(self, request: web.Request) -> web.Response:
        operations = self._service.operations
        operation = operations.find(principal(request), request.match_info["id"])
        try:
            wait = min(max(float(request.query.get("wait", "0")), 0.0), 60.0)
            after = int(request.query.get("after", str(operation.revision)))
        except ValueError:
            raise ManagementError("invalid_request", "wait is seconds, after a revision") from None
        if wait:
            await operations.wait(operation.id, after=after, timeout=wait)
        return web.json_response({"operation": operation.to_dict()})

    async def _cancel(self, request: web.Request) -> web.Response:
        operation = self._service.operations.cancel(principal(request), request.match_info["id"])
        return web.json_response({"operation": operation.to_dict()}, status=202)

    """Avatar"""

    async def _avatar(self, request: web.Request) -> web.Response:
        return web.json_response(await self._service.avatar.describe(principal(request)))

    async def _start_avatar(self, request: web.Request) -> web.Response:
        given = await body(request)
        key = request.headers.get("Idempotency-Key")
        avatar = self._service.avatar
        return accepted(avatar.start(principal(request), target(given), overrides(given), key=key))

    async def _stop_avatar(self, request: web.Request) -> web.Response:
        run_id = string(await body(request), "run", required=False)  # Only that run, if given
        key = request.headers.get("Idempotency-Key")
        return accepted(self._service.avatar.stop(principal(request), run_id=run_id, key=key))

    """Configuration"""

    async def _configs(self, request: web.Request) -> web.Response:
        return web.json_response(await self._service.configuration.listed(principal(request)))

    async def _read_config(self, request: web.Request) -> web.Response:
        kind, name = request.match_info["kind"], request.match_info["name"]
        configuration = self._service.configuration
        return web.json_response(await configuration.read(principal(request), kind, name))

    async def _write_config(self, request: web.Request) -> web.Response:
        given = await body(request)
        text, base = given.get("text"), given.get("base_revision")
        if not isinstance(text, str) or not (base is None or isinstance(base, str)):
            raise ManagementError("invalid_request", "text is a string, base_revision a string")

        kind, name = request.match_info["kind"], request.match_info["name"]
        configuration = self._service.configuration
        saved = await configuration.write(principal(request), kind, name, text, base)
        return web.json_response(saved)

    async def _create_bundle(self, request: web.Request) -> web.Response:
        given = await body(request)
        name, avatar_id = string(given, "name"), string(given, "avatar_id")
        configuration = self._service.configuration
        created = await configuration.create_bundle(principal(request), name, avatar_id)
        return web.json_response(created, status=201)

    async def _default(self, request: web.Request) -> web.Response:
        name = string(await body(request), "bundle")
        chosen = await self._service.configuration.set_default(principal(request), name)
        return web.json_response(chosen)

    async def _check(self, request: web.Request) -> web.Response:
        given = await body(request)
        key = request.headers.get("Idempotency-Key")
        configuration = self._service.configuration
        return accepted(
            configuration.check(principal(request), target(given), overrides(given), key=key)
        )

    """Credentials"""

    async def _credentials(self, request: web.Request) -> web.Response:
        return web.json_response(await self._service.configuration.credentials(principal(request)))

    async def _update_credentials(self, request: web.Request) -> web.Response:
        given = await body(request)
        values, remove = given.get("set", {}), given.get("remove", [])
        if not isinstance(values, dict) or not all(
            isinstance(name, str) and isinstance(value, str) for name, value in values.items()
        ):
            raise ManagementError("invalid_request", "set maps credential names to values")
        if not isinstance(remove, list) or not all(isinstance(name, str) for name in remove):
            raise ManagementError("invalid_request", "remove is a list of credential names")

        configuration = self._service.configuration
        return web.json_response(
            await configuration.update_credentials(principal(request), values, remove)
        )

    """Doctor"""

    async def _checks(self, request: web.Request) -> web.Response:
        checks = await self._service.configuration.doctor_checks(principal(request))
        return web.json_response({"checks": checks})

    async def _doctor(self, request: web.Request) -> web.Response:
        given = await body(request)
        chosen, extra = target(given), overrides(given)
        metrics, authorize = given.get("metrics", True), given.get("authorize", False)
        rounds = given.get("rounds", 5)
        if not isinstance(metrics, bool) or not isinstance(authorize, bool):
            raise ManagementError("invalid_request", "metrics and authorize are booleans")
        if not isinstance(rounds, int) or isinstance(rounds, bool) or not 1 <= rounds <= 50:
            raise ManagementError("invalid_request", "rounds takes 1 to 50")

        key = request.headers.get("Idempotency-Key")
        operation = self._service.configuration.diagnose(
            principal(request),
            chosen,
            extra,
            metrics=metrics,
            rounds=rounds,
            authorize=authorize,
            key=key,
        )
        return accepted(operation)

    """Pairing"""

    async def _new_code(self, request: web.Request) -> web.Response:
        # The address the invitation names, when not the Host's own (a remote HTTPS entry):
        # checked before the code is made, so a refusal leaves the current code as it is.
        url = string(await body(request), "url", required=False)
        if url is not None:
            url = invitation.checked_url(url)

        code, generated = await self._service.pairing.new_code(principal(request))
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
        return web.json_response(self._service.pairing.view(principal(request)))

    async def _request_pairing(self, request: web.Request) -> web.Response:
        given = await body(request)
        scopes = given.get("scopes", [])
        if not isinstance(scopes, list) or not all(isinstance(scope, str) for scope in scopes):
            raise ManagementError("invalid_request", "scopes is a list of scope names")

        made = self._service.pairing.request(
            string(given, "code"),
            device_name=string(given, "device_name"),
            device_key=string(given, "device_key"),
            scopes=scopes,
        )
        view = made.to_dict() | {"host_fingerprint": self._service.identity()["fingerprint"]}
        return web.json_response(view, status=201)

    async def _poll_pairing(self, request: web.Request) -> web.Response:
        key = request.headers.get("X-Device-Key", "")
        return web.json_response(self._service.pairing.poll(request.match_info["id"], key))

    async def _approve(self, request: web.Request) -> web.Response:
        device = await self._service.pairing.approve(principal(request), request.match_info["id"])
        return web.json_response({"device": device.to_dict()})

    async def _reject(self, request: web.Request) -> web.Response:
        refused = await self._service.pairing.reject(principal(request), request.match_info["id"])
        return web.json_response({"request": refused.to_dict()})

    """Devices"""

    async def _devices(self, request: web.Request) -> web.Response:
        devices = [device.to_dict() for device in self._service.devices.listed(principal(request))]
        return web.json_response({"devices": devices})

    async def _revoke(self, request: web.Request) -> web.Response:
        device = await self._service.devices.revoke(principal(request), request.match_info["id"])
        return web.json_response({"device": device.to_dict()})

    """Applications"""

    def routes(self) -> tuple[tuple[str, str, Handler, Action], ...]:
        """Every route: its method, path, handler, and the action the policy checks for it."""
        return (
            ("GET", "/v1/host", self._host, Action.HOST_IDENTITY),
            ("GET", "/v1/host/status", self._status, Action.HOST_STATUS),
            ("POST", "/v1/host/stop", self._stop, Action.HOST_STOP),
            ("GET", "/v1/operations", self._operations, Action.OPERATIONS_READ),
            ("GET", "/v1/operations/{id}", self._get_operation, Action.OPERATIONS_READ),
            ("POST", "/v1/operations/{id}/cancel", self._cancel, Action.OPERATIONS_CANCEL),
            ("GET", "/v1/avatar", self._avatar, Action.AVATAR_READ),
            ("POST", "/v1/avatar/start", self._start_avatar, Action.AVATAR_START),
            ("POST", "/v1/avatar/stop", self._stop_avatar, Action.AVATAR_STOP),
            ("GET", "/v1/configs", self._configs, Action.CONFIGS_READ),
            ("POST", "/v1/configs/bundles", self._create_bundle, Action.CONFIGS_WRITE),
            ("PUT", "/v1/configs/default", self._default, Action.CONFIGS_WRITE),
            ("POST", "/v1/configs/check", self._check, Action.CONFIGS_CHECK),
            ("GET", "/v1/configs/{kind}/{name:.+}", self._read_config, Action.CONFIGS_READ),
            ("PUT", "/v1/configs/{kind}/{name:.+}", self._write_config, Action.CONFIGS_WRITE),
            ("GET", "/v1/credentials", self._credentials, Action.CREDENTIALS_READ),
            ("PATCH", "/v1/credentials", self._update_credentials, Action.CREDENTIALS_WRITE),
            ("GET", "/v1/doctor/checks", self._checks, Action.DOCTOR_READ),
            ("POST", "/v1/doctor", self._doctor, Action.DOCTOR_RUN),
            ("POST", "/v1/pairing/codes", self._new_code, Action.PAIRING_CODE),
            ("GET", "/v1/pairing", self._pairing, Action.PAIRING_READ),
            ("POST", "/v1/pairing/requests", self._request_pairing, Action.PAIRING_REQUEST),
            ("GET", "/v1/pairing/requests/{id}", self._poll_pairing, Action.PAIRING_POLL),
            ("POST", "/v1/pairing/requests/{id}/approve", self._approve, Action.PAIRING_DECIDE),
            ("POST", "/v1/pairing/requests/{id}/reject", self._reject, Action.PAIRING_DECIDE),
            ("GET", "/v1/devices", self._devices, Action.DEVICES_READ),
            ("DELETE", "/v1/devices/{id}", self._revoke, Action.DEVICES_REVOKE),
        )

    def application(self, channel: Channel) -> web.Application:
        """The API on ``channel``: the local socket, or the network."""
        middlewares: list[Middleware] = [errors]
        if channel == Channel.NETWORK and (origins := self._service.config.origins):
            middlewares.insert(0, cors(origins))
        app = web.Application(middlewares=middlewares, client_max_size=1024 * 1024)
        app[CHANNEL] = channel
        devices = self._service.devices
        for method, path, handler, action in self.routes():
            app.router.add_route(method, path, guarded(handler, action, devices))
        return app
