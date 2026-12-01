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
"""The management API, as the contract (``contract``) describes it: each endpoint's route
reads its request (version, then caller, then body, query and headers), calls a component (or
the Host) with its caller, and answers what its model describes.

The local channel is a Unix socket in a private directory: whoever reaches it is the Host's
own user and holds every scope. The network channel answers anyone only the bootstrap
(``/hello``), who the Host is and how to pair; every other endpoint needs a paired device's
token (``Authorization: Bearer``) holding what the security policy says its action needs, and
the Host's own lifecycle stays the local user's. Bodies and answers are JSON; a refusal is
``{"error": {"code", "message", "details"}}`` with the status its code maps to. Nothing here
logs a request's body or headers, and no answer holds a credential's value.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from aiohttp import web

from alphaavatar.host.version import __version__

from ..access import invitation
from ..security.enums import Channel
from . import parsing
from .contract import ENDPOINTS, protocol
from .middleware import CHANNEL, Handler, cors, errors, guarded, principal, versioned
from .responses import answer
from .schemas import Call

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from aiohttp.typedefs import Middleware

    from ..components.operations.schemas import Operation
    from ..service import HostService
    from .schemas import Endpoint

    Route = Callable[[Call], Awaitable[Any]]


def _summary(operation: Operation) -> dict[str, Any]:
    """An operation without its result, as lists show it: a report can be large."""
    return {key: value for key, value in operation.to_dict().items() if key != "result"}


def _operation(operation: Operation) -> dict[str, Any]:
    return {"operation": operation.to_dict()}


class ManagementAPI:
    """The routes of one Host's management service."""

    def __init__(self, service: HostService) -> None:
        self._service = service

    """Host"""

    async def _hello(self, call: Call) -> Any:
        return self._service.hello()

    async def _host(self, call: Call) -> Any:
        return self._service.identity()

    async def _status(self, call: Call) -> Any:
        return await self._service.status(call.principal)

    async def _stop(self, call: Call) -> Any:
        self._service.stop(call.principal)
        return {"stopping": True}

    """Operations"""

    async def _operations(self, call: Call) -> Any:
        listed = self._service.operations.listed(call.principal, call.query.kind)
        return {"operations": [_summary(operation) for operation in listed]}

    async def _get_operation(self, call: Call) -> Any:
        operations = self._service.operations
        operation = operations.find(call.principal, call.params["id"])
        if call.query.wait:
            after = operation.revision if call.query.after is None else call.query.after
            await operations.wait(operation.id, after=after, timeout=call.query.wait)
        return _operation(operation)

    async def _cancel(self, call: Call) -> Any:
        return _operation(self._service.operations.cancel(call.principal, call.params["id"]))

    """Avatar"""

    async def _avatar(self, call: Call) -> Any:
        return await self._service.avatar.describe(call.principal)

    async def _start_avatar(self, call: Call) -> Any:
        given, key = call.body, call.headers["Idempotency-Key"]
        avatar = self._service.avatar
        return _operation(avatar.start(call.principal, given.target, given.overrides, key=key))

    async def _stop_avatar(self, call: Call) -> Any:
        avatar, key = self._service.avatar, call.headers["Idempotency-Key"]
        return _operation(avatar.stop(call.principal, run_id=call.body.run, key=key))

    """Configuration"""

    async def _configs(self, call: Call) -> Any:
        return await self._service.configuration.listed(call.principal)

    async def _read_config(self, call: Call) -> Any:
        kind, name = call.params["kind"], call.params["name"]
        return await self._service.configuration.read(call.principal, kind, name)

    async def _write_config(self, call: Call) -> Any:
        kind, name, given = call.params["kind"], call.params["name"], call.body
        configuration = self._service.configuration
        return await configuration.write(
            call.principal, kind, name, given.text, given.base_revision
        )

    async def _create_bundle(self, call: Call) -> Any:
        given, configuration = call.body, self._service.configuration
        return await configuration.create_bundle(call.principal, given.name, given.avatar_id)

    async def _default(self, call: Call) -> Any:
        return await self._service.configuration.set_default(call.principal, call.body.bundle)

    async def _check(self, call: Call) -> Any:
        given, key = call.body, call.headers["Idempotency-Key"]
        configuration = self._service.configuration
        return _operation(
            configuration.check(call.principal, given.target, given.overrides, key=key)
        )

    """Credentials"""

    async def _credentials(self, call: Call) -> Any:
        return await self._service.configuration.credentials(call.principal)

    async def _update_credentials(self, call: Call) -> Any:
        given, configuration = call.body, self._service.configuration
        return await configuration.update_credentials(call.principal, given.values, given.remove)

    """Doctor"""

    async def _checks(self, call: Call) -> Any:
        return {"checks": await self._service.configuration.doctor_checks(call.principal)}

    async def _doctor(self, call: Call) -> Any:
        given = call.body
        operation = self._service.configuration.diagnose(
            call.principal,
            given.target,
            given.overrides,
            metrics=given.metrics,
            rounds=given.rounds,
            authorize=given.authorize,
            key=call.headers["Idempotency-Key"],
        )
        return _operation(operation)

    """Pairing"""

    async def _new_code(self, call: Call) -> Any:
        # The address the invitation names, when not the Host's own (a remote HTTPS entry):
        # checked before the code is made, so a refusal leaves the current code as it is.
        url = call.body.url
        if url is not None:
            url = invitation.checked_url(url)

        code, generated = await self._service.pairing.new_code(call.principal)
        identity = self._service.identity()
        made = generated.to_dict()
        return {
            "code": code,
            **made,
            "url": identity["url"],
            "host_fingerprint": identity["fingerprint"],
            "tls_spki": identity["tls_spki"],
            **self._service.invite(code, made["expires_at"], url),
        }

    async def _pairing(self, call: Call) -> Any:
        return self._service.pairing.view(call.principal)

    async def _request_pairing(self, call: Call) -> Any:
        given = call.body
        made = self._service.pairing.request(
            given.code,
            device_name=given.device_name,
            device_key=given.device_key,
            scopes=[scope.value for scope in given.scopes],
        )
        return made.to_dict() | {"host_fingerprint": self._service.identity()["fingerprint"]}

    async def _poll_pairing(self, call: Call) -> Any:
        return self._service.pairing.poll(call.params["id"], call.headers["X-Device-Key"] or "")

    async def _approve(self, call: Call) -> Any:
        device = await self._service.pairing.approve(call.principal, call.params["id"])
        return {"device": device.to_dict()}

    async def _reject(self, call: Call) -> Any:
        refused = await self._service.pairing.reject(call.principal, call.params["id"])
        return {"request": refused.to_dict()}

    """Devices"""

    async def _devices(self, call: Call) -> Any:
        listed = self._service.devices.listed(call.principal)
        return {"devices": [device.to_dict() for device in listed]}

    async def _revoke(self, call: Call) -> Any:
        device = await self._service.devices.revoke(call.principal, call.params["id"])
        return {"device": device.to_dict()}

    """Applications"""

    def _handlers(self) -> dict[str, Route]:
        return {
            "hello": self._hello,
            "host.identity": self._host,
            "host.status": self._status,
            "host.stop": self._stop,
            "operations.list": self._operations,
            "operations.get": self._get_operation,
            "operations.cancel": self._cancel,
            "avatar.get": self._avatar,
            "avatar.start": self._start_avatar,
            "avatar.stop": self._stop_avatar,
            "configs.list": self._configs,
            "configs.create_bundle": self._create_bundle,
            "configs.set_default": self._default,
            "configs.check": self._check,
            "configs.read": self._read_config,
            "configs.write": self._write_config,
            "credentials.get": self._credentials,
            "credentials.update": self._update_credentials,
            "doctor.checks": self._checks,
            "doctor.run": self._doctor,
            "pairing.new_code": self._new_code,
            "pairing.get": self._pairing,
            "pairing.request": self._request_pairing,
            "pairing.poll": self._poll_pairing,
            "pairing.approve": self._approve,
            "pairing.reject": self._reject,
            "devices.list": self._devices,
            "devices.revoke": self._revoke,
        }

    @staticmethod
    def _served(endpoint: Endpoint, route: Route) -> Handler:
        """``route`` as ``endpoint`` reads and answers it."""

        async def serve(request: web.Request) -> web.StreamResponse:
            body = await parsing.body(request, endpoint.body) if endpoint.body else None
            query = parsing.query(request, endpoint.query) if endpoint.query else None
            call = Call(
                principal=principal(request),
                params=dict(request.match_info),
                body=body,
                query=query,
                headers=parsing.headers(request, endpoint.headers),
            )
            return answer(endpoint, await route(call))

        return serve

    def routes(self) -> tuple[tuple[Endpoint, Handler], ...]:
        """Every endpoint of the contract with the route that serves it; one without a route,
        or a route without an endpoint, is a mistake found here."""
        handlers = self._handlers()
        described = {endpoint.id for endpoint in ENDPOINTS}
        if described != handlers.keys():
            missing, extra = described - handlers.keys(), handlers.keys() - described
            raise RuntimeError(f"Routes and contract differ: {sorted(missing)} {sorted(extra)}")
        return tuple(
            (endpoint, self._served(endpoint, handlers[endpoint.id])) for endpoint in ENDPOINTS
        )

    def application(self, channel: Channel) -> web.Application:
        """The API on ``channel``: the local socket, or the network."""
        middlewares: list[Middleware] = [errors, versioned(__version__, protocol())]
        if channel == Channel.NETWORK and (origins := self._service.config.origins):
            middlewares.insert(0, cors(origins))
        app = web.Application(middlewares=middlewares, client_max_size=1024 * 1024)
        app[CHANNEL] = channel
        devices = self._service.devices
        for endpoint, handler in self.routes():
            app.router.add_route(
                endpoint.method, endpoint.path, guarded(handler, endpoint.action, devices)
            )
        return app
