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
own user and holds every scope. The local entry (this computer's browser over loopback) and the
network entry answer anyone only the bootstrap (``/hello``), the Host's signed identity and
challenges, and pairing requests (a request's progress and withdrawal to the credential it was
made with); the local entry alone takes a first device's request without a code, and serves the
App's Web export (``components/entries/web_app.py``). Every other endpoint needs a paired device's
credential (``Authorization: Bearer``) holding what the security policy says its action needs,
and the Host's own lifecycle stays the local user's. Bodies and answers are JSON, a change of no
fields included (``{}``); a refusal is ``{"error": {"code", "message", "details"}}`` with the
status its code maps to. Nothing here logs a request's body or headers, and no answer holds a
credential's value.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from aiohttp import web

from alphaavatar.host.configs.files.editing import Change
from alphaavatar.host.version import __version__

from ..components.entries.web_app import WebApp, app_root
from ..components.operations import requested
from ..components.pairing import invitation
from ..components.pairing.schemas import Replacing
from ..components.remote.schemas import Access
from ..components.setup.schemas import FormSave
from ..security.enums import Channel
from ..security.limits import RateLimit
from . import parsing
from .contract import ENDPOINTS, JOURNAL_HEADER, protocol
from .middleware import (
    CHANNEL,
    LIMIT,
    MODIFYING,
    Handler,
    addressed,
    cors,
    errors,
    guarded,
    json_only,
    local_entry,
    principal,
    versioned,
)
from .responses import answer
from .schemas import Call

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from aiohttp.typedefs import Middleware

    from ..components.operations.schemas import Operation, OperationRequest
    from ..components.pairing.schemas import PairingCode
    from ..service import HostService
    from .schemas import Endpoint

    Route = Callable[[Call], Awaitable[Any]]


def _operation(operation: Operation) -> dict[str, Any]:
    return {"operation": operation.to_dict()}


def _form_save(body: Any) -> FormSave:
    """A form's save as Setup reads it, from the body that asks it (``SaveForm``)."""
    changes = tuple(Change(tuple(c.path), c.value, c.remove) for c in body.changes)
    return FormSave(dict(body.revisions), changes, dict(body.profiles), tuple(body.reaches))


def _requested(call: Call, endpoint: str, body: Any = None) -> OperationRequest | None:
    """The request ID the call names (``Idempotency-Key``), for what ``endpoint`` asks of what
    its path names, with the reading of the Host's record it was asked against
    (``AlphaAvatar-Journal``); compared by ``body`` where given, else by the call's body."""
    if body is None:
        body = call.body.model_dump(mode="json") if call.body is not None else None
    key, reading = call.headers["Idempotency-Key"], call.headers[JOURNAL_HEADER]
    return requested(call.principal, key, endpoint, body, reading, call.params)


class ManagementAPI:
    """The routes of one Host's management service."""

    def __init__(self, service: HostService) -> None:
        # The Host it serves, and how often a peer may ask its network entries (one count for
        # them all: the one set and remote access's own).
        self._service = service
        self._limit = RateLimit()

    """Host"""

    async def _hello(self, call: Call) -> Any:
        return self._service.hello()

    async def _identity(self, call: Call) -> Any:
        document, signature = await asyncio.to_thread(self._service.signed_document)
        return {"document": document, "signature": signature}

    async def _challenge(self, call: Call) -> Any:
        given, network = call.body, call.channel == Channel.NETWORK
        here = call.channel == Channel.LOOPBACK
        signed = self._service.challenge
        challenge, signature = await asyncio.to_thread(
            lambda: signed(given.nonce, given.origin, given.tls_spki, network=network, here=here)
        )
        return {"challenge": challenge, "signature": signature}

    async def _status(self, call: Call) -> Any:
        return await self._service.status(call.principal)

    async def _stop(self, call: Call) -> Any:
        self._service.stop(call.principal)
        return {"stopping": True}

    async def _restart(self, call: Call) -> Any:
        request = _requested(call, "host.restart")
        restarted = self._service.restart(
            call.principal, stop_avatar=call.body.stop_avatar, request=request
        )
        return _operation(await restarted)

    """Operations"""

    async def _operations(self, call: Call) -> Any:
        operations = self._service.operations
        listed = operations.listed(call.principal, call.query.kind)
        journal = operations.journal.to_dict()
        return {"operations": [operation.summary() for operation in listed], "journal": journal}

    async def _get_operation(self, call: Call) -> Any:
        operations = self._service.operations
        operation = operations.find(call.principal, call.params["id"])
        if call.query.wait:
            after = operation.revision if call.query.after is None else call.query.after
            await operations.wait(operation.id, after=after, timeout=call.query.wait)
        return _operation(operation)

    async def _cancel(self, call: Call) -> Any:
        return _operation(self._service.operations.cancel(call.principal, call.params["id"]))

    async def _operation_request(self, call: Call) -> Any:
        return self._service.operations.lookup(call.principal, call.params["key"])

    """Avatar"""

    async def _avatar(self, call: Call) -> Any:
        return await self._service.avatar.describe(call.principal)

    async def _start_avatar(self, call: Call) -> Any:
        given, request = call.body, _requested(call, "avatar.start")
        avatar = self._service.avatar
        started = avatar.start(
            call.principal, given.target, given.overrides, reviewed=given.reviewed, request=request
        )
        return _operation(await started)

    async def _stop_avatar(self, call: Call) -> Any:
        avatar, request = self._service.avatar, _requested(call, "avatar.stop")
        return _operation(await avatar.stop(call.principal, run_id=call.body.run, request=request))

    """Configuration"""

    async def _configs(self, call: Call) -> Any:
        return await self._service.configuration.listed(call.principal)

    async def _read_config(self, call: Call) -> Any:
        kind, name = call.params["kind"], call.params["name"]
        return await self._service.configuration.read(call.principal, kind, name)

    async def _write_config(self, call: Call) -> Any:
        kind, name, given = call.params["kind"], call.params["name"], call.body
        configuration, request = self._service.configuration, _requested(call, "configs.write")
        written = configuration.write(
            call.principal, kind, name, given.text, given.base_revision, request=request
        )
        return _operation(await written)

    async def _create_bundle(self, call: Call) -> Any:
        given, configuration = call.body, self._service.configuration
        created = configuration.create_bundle(
            call.principal, given.name, given.avatar_id, create_only=given.create_only
        )
        return await created

    async def _default(self, call: Call) -> Any:
        given, configuration = call.body, self._service.configuration
        return await configuration.set_default(call.principal, given.bundle, given.reviewed)

    async def _check(self, call: Call) -> Any:
        given, request = call.body, _requested(call, "configs.check")
        configuration = self._service.configuration
        checked = configuration.check(
            call.principal,
            given.target,
            given.overrides,
            credentials=given.credentials,
            reach=given.reach,
            keep=None if given.keep is None else given.keep.model_dump(),
            request=request,
        )
        return _operation(await checked)

    """Setup"""

    async def _setup_parts(self, call: Call) -> Any:
        return await self._service.setup.parts(call.principal)

    async def _setup_upgrade(self, call: Call) -> Any:
        return await self._service.setup.upgrade(call.principal)

    async def _setup_form(self, call: Call) -> Any:
        return await self._service.setup.form(call.principal, call.params["name"])

    async def _review_form(self, call: Call) -> Any:
        given = _form_save(call.body)
        return await self._service.setup.review(call.principal, call.params["name"], given)

    async def _save_form(self, call: Call) -> Any:
        setup, request = self._service.setup, _requested(call, "setup.save")
        given = _form_save(call.body)
        saved = setup.save(call.principal, call.params["name"], given, request=request)
        return _operation(await saved)

    async def _plan_form(self, call: Call) -> Any:
        given = _form_save(call.body)
        stage = call.body.stage
        return await self._service.setup.plan(call.principal, call.params["name"], given, stage)

    async def _install_form(self, call: Call) -> Any:
        setup, request = self._service.setup, _requested(call, "setup.install")
        given = _form_save(call.body)
        stage = call.body.stage
        installed = setup.install(
            call.principal, call.params["name"], given, stage, request=request
        )
        return _operation(await installed)

    """Credentials"""

    async def _credentials(self, call: Call) -> Any:
        return await self._service.configuration.credentials(call.principal)

    async def _write_credentials(self, call: Call) -> Any:
        given, configuration = call.body, self._service.configuration
        # Compared, as a repeat, by the names it sets and removes: no value is hashed or kept.
        names = {"set": sorted(given.values), "remove": sorted(given.remove)}
        request = _requested(call, "credentials.write", names)
        written = configuration.write_credentials(
            call.principal, given.values, given.remove, request=request
        )
        return _operation(await written)

    async def _sign_ins(self, call: Call) -> Any:
        return await self._service.sign_in.methods(call.principal)

    async def _sign_in(self, call: Call) -> Any:
        given, request = call.body, _requested(call, "credentials.sign_in")
        started = self._service.sign_in.start(call.principal, given.method, request=request)
        return _operation(await started)

    async def _sign_in_step(self, call: Call) -> Any:
        return self._service.sign_in.step(call.principal, call.params["operation"])

    async def _sign_in_choose(self, call: Call) -> Any:
        operation, project = call.params["operation"], call.body.project
        return self._service.sign_in.choose(call.principal, operation, project)

    async def _sign_in_cleanup(self, call: Call) -> Any:
        request = _requested(call, "credentials.sign_in_cleanup")
        started = self._service.sign_in.clean_up(call.principal, call.body.forget, request=request)
        return _operation(await started)

    """Doctor"""

    async def _checks(self, call: Call) -> Any:
        return {"checks": await self._service.configuration.doctor_checks(call.principal)}

    async def _doctor(self, call: Call) -> Any:
        given = call.body
        operation = await self._service.configuration.diagnose(
            call.principal,
            given.target,
            given.overrides,
            metrics=given.metrics,
            rounds=given.rounds,
            authorize=given.authorize,
            request=_requested(call, "doctor.run"),
        )
        return _operation(operation)

    """Pairing"""

    def _issued(self, code: str, generated: PairingCode, url: str | None) -> dict[str, Any]:
        """A code as it is now, with who the Host is and the invitation that carries it."""
        made = generated.to_dict()
        return {
            "code": code,
            **made,
            "url": self._service.url,
            "host_id": self._service.host_id,
            "host_fingerprint": self._service.fingerprint,
            "tls_spki": self._service.tls_spki,
            **self._service.invite(code, made["generation"], made["expires_at"], url),
        }

    async def _new_code(self, call: Call) -> Any:
        # The address the invitation names, when not the Host's own (a remote HTTPS entry):
        # checked before the code is made, so a refusal leaves the current code as it is.
        url = call.body.url
        if url is not None:
            url = invitation.checked_url(url)

        # Given (even as null): made only while that code is still the current one.
        given = "replaces" in call.body.model_fields_set
        code, generated = await self._service.pairing.new_code(
            call.principal,
            operation=call.body.operation,
            url=url,
            replacing=Replacing(call.body.replaces) if given else None,
        )
        return self._issued(code, generated, url)

    async def _code_operation(self, call: Call) -> Any:
        made = self._service.pairing.code_operation(call.principal, call.params["operation"])
        issued = None
        if made.issued is not None and made.code is not None:
            issued = self._issued(made.code, made.issued, made.url)
        return {
            "host_id": self._service.host_id,
            "operation": made.operation,
            "state": made.state,
            "issued": issued,
        }

    async def _pairing(self, call: Call) -> Any:
        return {"host_id": self._service.host_id, **self._service.pairing.view(call.principal)}

    async def _submit(self, call: Call) -> Any:
        given = call.body
        made = self._service.pairing.submit(
            call.params["id"],
            code=given.code,
            device_name=given.device_name,
            scopes=[scope.value for scope in given.scopes],
            credential_sha256=given.credential_sha256,
            generation=given.generation,
        )
        return made.to_dict()

    @staticmethod
    def _progress(request: Any) -> dict[str, Any]:
        return {
            "id": request.id,
            "state": request.state.value,
            "comparison_code": request.comparison_code,
            "device_id": request.device_id,
        }

    async def _poll(self, call: Call) -> Any:
        credential = parsing.bearer(call.headers["Authorization"])
        return self._progress(self._service.pairing.poll(call.params["id"], credential))

    async def _withdraw(self, call: Call) -> Any:
        credential = parsing.bearer(call.headers["Authorization"])
        return self._progress(await self._service.pairing.withdraw(call.params["id"], credential))

    async def _approve(self, call: Call) -> Any:
        given = call.body
        device = await self._service.pairing.approve(
            call.principal,
            call.params["id"],
            comparison_code=given.comparison_code,
            credential_sha256=given.credential_sha256,
            scopes=[scope.value for scope in given.scopes],
        )
        return {"device": device.to_dict()}

    async def _reject(self, call: Call) -> Any:
        refused = await self._service.pairing.reject(call.principal, call.params["id"])
        return {"request": refused.to_dict()}

    async def _decision(self, call: Call) -> Any:
        pairing = self._service.pairing
        found = pairing.decision(call.principal, call.params["id"], call.query.credential_sha256)
        return {"host_id": self._service.host_id, **found}

    async def _local_state(self, call: Call) -> Any:
        return self._service.pairing.local_state(call.principal)

    async def _submit_local(self, call: Call) -> Any:
        given = call.body
        made = self._service.pairing.submit_local(
            call.principal,
            call.params["id"],
            device_name=given.device_name,
            scopes=[scope.value for scope in given.scopes],
            credential_sha256=given.credential_sha256,
        )
        return made.to_dict()

    async def _open_local(self, call: Call) -> Any:
        pairing = self._service.pairing
        window = await pairing.open_local(call.principal, operation=call.body.operation)
        return {"window": window.to_dict()}

    async def _close_local(self, call: Call) -> Any:
        pairing = self._service.pairing
        window = await pairing.close_local(call.principal, operation=call.body.operation)
        return {"window": None if window is None else window.to_dict()}

    async def _local_operation(self, call: Call) -> Any:
        found = self._service.pairing.local_operation(call.principal, call.params["operation"])
        return {"host_id": self._service.host_id, **found}

    async def _window_shown(self, call: Call) -> Any:
        return self._service.pairing.window_shown(call.principal, call.body.shown)

    """Devices"""

    async def _devices(self, call: Call) -> Any:
        listed = self._service.devices.listed(call.principal)
        return {"devices": [device.to_dict() for device in listed]}

    async def _revoke(self, call: Call) -> Any:
        device = await self._service.devices.revoke(call.principal, call.params["id"])
        return {"device": device.to_dict()}

    async def _confirm_self(self, call: Call) -> Any:
        device = await self._service.devices.confirm_self(call.principal)
        self._service.pairing.complete(device.id)
        return {"device": device.to_dict()}

    async def _revoke_self(self, call: Call) -> Any:
        return {"device": (await self._service.devices.revoke_self(call.principal)).to_dict()}

    """Remote access"""

    async def _remote_setting(self, call: Call) -> Any:
        # A change read back answers with the setting as it is after that answer, never before.
        remote, query = self._service.remote, call.query
        request = None
        if query.request_id is None:
            setting = remote.setting(call.principal)
        else:
            setting, request = await remote.request(
                call.principal, query.request_id, query.base_revision
            )
        return {
            "host_id": self._service.host_id,
            "setting": setting.to_dict(),
            "request": request.to_dict() if request is not None else None,
        }

    async def _change_remote(self, call: Call) -> Any:
        remote, body = self._service.remote, call.body
        access = Access(body.nearby, body.outside, body.relay)
        await remote.change(
            call.principal,
            access=access,
            base_revision=body.base_revision,
            request_id=body.request_id,
        )
        setting, request = await remote.request(call.principal, body.request_id, body.base_revision)
        return {
            "host_id": self._service.host_id,
            "setting": setting.to_dict(),
            "request": request.to_dict(),
        }

    async def _remote_status(self, call: Call) -> Any:
        status = self._service.remote_routes.status(call.principal)
        entries = await asyncio.to_thread(self._service.entries)
        return {
            "host_id": self._service.host_id,
            **status.to_dict(),
            "entries": [entry.to_dict() for entry in entries],
        }

    """Applications"""

    def _handlers(self) -> dict[str, Route]:
        return {
            "hello": self._hello,
            "host.identity": self._identity,
            "host.challenge": self._challenge,
            "host.status": self._status,
            "host.stop": self._stop,
            "host.restart": self._restart,
            "operations.list": self._operations,
            "operations.get": self._get_operation,
            "operations.cancel": self._cancel,
            "operations.request": self._operation_request,
            "avatar.get": self._avatar,
            "avatar.start": self._start_avatar,
            "avatar.stop": self._stop_avatar,
            "configs.list": self._configs,
            "configs.create_bundle": self._create_bundle,
            "configs.set_default": self._default,
            "configs.check": self._check,
            "configs.read": self._read_config,
            "configs.write": self._write_config,
            "setup.parts": self._setup_parts,
            "setup.upgrade": self._setup_upgrade,
            "setup.form": self._setup_form,
            "setup.review": self._review_form,
            "setup.plan": self._plan_form,
            "setup.save": self._save_form,
            "setup.install": self._install_form,
            "credentials.get": self._credentials,
            "credentials.write": self._write_credentials,
            "credentials.sign_ins": self._sign_ins,
            "credentials.sign_in": self._sign_in,
            "credentials.sign_in_step": self._sign_in_step,
            "credentials.sign_in_choose": self._sign_in_choose,
            "credentials.sign_in_cleanup": self._sign_in_cleanup,
            "doctor.checks": self._checks,
            "doctor.run": self._doctor,
            "pairing.new_code": self._new_code,
            "pairing.get": self._pairing,
            "pairing.submit": self._submit,
            "pairing.poll": self._poll,
            "pairing.withdraw": self._withdraw,
            "pairing.approve": self._approve,
            "pairing.reject": self._reject,
            "pairing.decision": self._decision,
            "pairing.local_state": self._local_state,
            "pairing.submit_local": self._submit_local,
            "pairing.open_local": self._open_local,
            "pairing.close_local": self._close_local,
            "pairing.local_operation": self._local_operation,
            "pairing.code_operation": self._code_operation,
            "pairing.window_shown": self._window_shown,
            "devices.confirm_self": self._confirm_self,
            "devices.revoke_self": self._revoke_self,
            "devices.list": self._devices,
            "devices.revoke": self._revoke,
            "remote.setting": self._remote_setting,
            "remote.change": self._change_remote,
            "remote.status": self._remote_status,
        }

    @staticmethod
    def _served(endpoint: Endpoint, route: Route) -> Handler:
        """``route`` as ``endpoint`` reads and answers it."""

        async def serve(request: web.Request) -> web.StreamResponse:
            body = await parsing.body(request, endpoint.body) if endpoint.body else None
            if endpoint.body is None and endpoint.method in MODIFYING:
                await parsing.empty(request)
            query = parsing.query(request, endpoint.query) if endpoint.query else None
            call = Call(
                principal=principal(request),
                channel=request.app[CHANNEL],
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
        """The API on ``channel``: the local socket, the local entry (with the App's Web
        export after the API's routes), or the network entry."""
        middlewares: list[Middleware] = [
            errors,
            json_only,
            versioned(__version__, protocol()),
            addressed(self._service.host_id),
        ]
        if channel == Channel.LOOPBACK:
            middlewares.insert(1, local_entry)
        if channel == Channel.NETWORK and (origins := self._service.config.origins):
            middlewares.insert(0, cors(origins))
        app = web.Application(middlewares=middlewares, client_max_size=1024 * 1024)
        app[CHANNEL] = channel
        if channel == Channel.NETWORK:
            app[LIMIT] = self._limit
        devices = self._service.devices
        for endpoint, handler in self.routes():
            app.router.add_route(
                endpoint.method, endpoint.path, guarded(handler, endpoint.action, devices)
            )
        if channel == Channel.LOOPBACK:
            pages = WebApp(app_root(self._service.config))
            app.router.add_route("GET", "/{tail:.*}", pages.page)
        return app
