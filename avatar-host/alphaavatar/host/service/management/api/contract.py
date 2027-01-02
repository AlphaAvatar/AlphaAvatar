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
"""The management API's contract: its one source.

Every endpoint is described here, from the protocol models (``schemas``): its method and path,
who may call it, what it reads and answers, its refusals, and for an operation, how repeating
and canceling it behave. The routes are built from these descriptions, and the contract
exported from them (``contract.json``, beside this module, kept in the repository and shipped
with the Host) is what the App's types and validation are generated from
(``avatar-app/scripts/protocol.mjs``). ``scripts/protocol/export.py --check`` fails when the
file is not what the models export.

The protocol revision is the SHA-256 of the canonical contract, ``SEMANTIC_REVISION``
included, its first 16 hexadecimal digits: titles and descriptions are left out of the
contract, and nothing of a build (its time, paths, commit) is in it. A change of behavior the
structure does not show increments ``SEMANTIC_REVISION``. The Host reads the revision from the
exported file, so that what it announces is what was published, whichever pydantic runs it.

Each request under ``/api/`` carries the client's release version and protocol revision
(``AlphaAvatar-Version``, ``AlphaAvatar-Protocol``); the Host answers only its own, and refuses
any other with 426 before anything else runs. ``GET /hello``, outside ``/api/``, says both.
A request may also name the Host it is meant for (``AlphaAvatar-Host``, its ``host_id``): another
Host refuses it (``other_host``) before anything runs, so that a caller reaching whichever Host
answers a socket never changes, or reads, another one than it means.
"""

from __future__ import annotations

import functools
import hashlib
import json
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any

from pydantic.json_schema import JsonSchemaMode, models_json_schema

from ..security.access import POLICY
from ..security.enums import Action, Requirement, Scope
from .schemas import (
    Approved,
    ApprovePairing,
    AvatarView,
    Challenge,
    ChallengeRequest,
    ChangeRemote,
    CheckConfiguration,
    ChooseDefault,
    ChooseProject,
    CleanUpSignIns,
    ClosedLocal,
    CodeOperation,
    ConfigList,
    ConfigText,
    CreateBundle,
    CreatedBundle,
    Credentials,
    DecisionQuery,
    DefaultBundle,
    DeviceAnswer,
    DeviceList,
    DoctorChecks,
    ErrorEnvelope,
    Hello,
    HostDocument,
    HostStatus,
    InstallForm,
    InstallPlan,
    IssuedCode,
    LocalOperation,
    LocalOperationBody,
    LocalState,
    NewCode,
    OpenedLocal,
    OperationAnswer,
    OperationList,
    OperationRequestAnswer,
    OperationsQuery,
    OperationWait,
    PairingDecision,
    PairingPoll,
    PairingRequest,
    PairingView,
    RateLimited,
    Rejected,
    RemoteSetting,
    RemoteSettingQuery,
    RemoteStatus,
    RestartHost,
    RunDoctor,
    SaveConfig,
    SaveForm,
    SaveReview,
    SetupForm,
    SetupParts,
    SignedChallenge,
    SignedDocument,
    SignIns,
    SignInStep,
    StartAvatar,
    StartSignIn,
    StopAvatar,
    Stopping,
    SubmitLocal,
    SubmitPairing,
    UpgradeAnswer,
    VersionMismatch,
    WindowShown,
    WriteCredentials,
)
from .schemas.endpoint import Endpoint, Header

if TYPE_CHECKING:
    from collections.abc import Iterable

    from pydantic import BaseModel

# Increment when behavior changes in a way the structure does not show.
# 2: every modifying request is JSON (an operation of no fields sends {}); the local entry
#    checks where a request comes from (``api/middleware.py``).
# 3: a request naming another Host (``AlphaAvatar-Host``) is refused (``other_host``).
# 4: reading a remote access change back needs ``pair`` and may seal it by a change of no
#    effect (the setting's revision rises), answering the setting as it is after.
# 5: a route of the Host's document may be a relay service's (``https://<relay>/v1/hosts/
#    <host_id>``), reached through it by HTTP CONNECT to ``<host_id>.relay.invalid:443``, end to
#    end over TLS to the Host's own key; the Host may be announced on its network (DNS-SD,
#    ``_alphaavatar._tcp``), a candidate only.
# 6: the relay alone allowed, the Host's own entry listens on loopback only (its link's) and no
#    direct route of it is published; with no relay service set, nothing is opened instead.
# 7: remote access's status says the setting revision fully applied (``revision``), kept at the
#    one before while a setting is applied and when applying fails partway; ``nearby`` and
#    ``relay`` say how those services run (a relay still closing is still linked), never what the
#    setting asks. An App relying on it must not take an earlier Host's word for it.
# 8: an operation is recorded before the Host answers and before its work begins, and the record
#    outlives the Host: one it stopped under without settling is ``interrupted``. A request ID
#    is its caller's and its request's; a request ID found nowhere proves the request was never
#    accepted only beside an earlier reading of the record (``Journal``).
# 9: a request ID sent with the reading it was asked against (``AlphaAvatar-Journal``, the same
#    on every attempt) and found nowhere is refused (``request_expired``) once the record has
#    forgotten past that reading: its first copy and every one after are checked where repeats
#    are, so a copy arriving late never runs a request a second time.
# 10: a start can be bound to the revisions its caller reviewed (``reviewed``); a file it loads
#     at another revision fails it (``configuration_changed``) before anything runs.
# 11: a Setup form's ``needs`` lists a variable once for each source and state its reads find,
#     not once in all: an interpolation and a placeholder of it may read different values.
# 12: a bundle or profile a link leads outside its directory is never opened for a revision:
#     the configurations listed leave it out, a check's and Doctor's ``files`` say ``outside``
#     (``missing``: gone or unreadable), and a running Avatar counts it as changed. A start's
#     record and its ``reviewed`` name the configuration as it was chosen, a file given by its
#     path by that path wherever it lies. A Setup form offers a profile only for the section
#     whose directory holds it (``<group>/<layer>/<section>/<name>``); ``undetermined``: none.
# 13: a file's text is saved as an operation (``config.write``), its target the revision it is
#     written over and the one it writes; a text holding a value its YAML type cannot hold is
#     refused (``invalid_config_text``, at its line). A form is saved by its changes alone
#     (``setup.save``, after ``setup.review``), each written where its key is, all else kept,
#     through a link to the file it leads to; a save the Host stopped under tells file by file
#     whether it was written, by its target's revisions.
# 14: a request ID is its request's target too: the same ID and body for another file or bundle
#     (what the path names) is refused (``request_conflict``). A save's write, begun, runs to its
#     end however the Host closes, its operation ending as what it did; a save is checked again,
#     under the lock, against what decided it (the bundle, each file it writes or chooses, where
#     each name leads, whom it reaches). A section reads a profile of its own directory alone,
#     its file really there: one of another section's, or a link out of it, refuses the bundle.
#     A part selected but idle (MCP with no server) is selected as any: installed, resolved, its
#     settings and what installs it in the form, a bundle refused while it is not installed;
#     only start creates nothing of it.
# 15: a profile a save chooses is bound to the revision the form offered it at, given in its
#     revisions by its name as a file it writes is: changed since (``revision_conflict``) or not
#     given (``invalid_change``), it refuses the save. A text names a credential only by what
#     loading reads: an interpolation reading a variable (``${oc.env:NAME}``; ``\${`` is text) or
#     a ``<NAME>`` placeholder, alone or after its scheme.
# 16: what a form's configuration needs installed is installed as an operation
#     (``setup.install``), cancelable until current switches, the Host running what it began
#     with until it starts again (``setup.parts``' ``environment``, the result's
#     ``restart_required``); a progress names the item it is at. A form reads a bundle whose
#     written values this version refuses, each left out, its default in its place, and named
#     where it is written (``refused``); a refusal of anything else still refuses the form. How the
#     last upgrade of the installation ended is read (``setup.upgrade``).
# 17: a provider task's server of one's own and the variable of its key are its declared
#     settings (``extra.base_url``, ``extra.api_key_env``), so a form saves them as any typed
#     setting; its other ``extra`` settings stay its backend's, unknown to a form. A form says where a server and its key's variable are
#     written, as the module declares them (``server_path``, ``key_path``).
# 18: the Host restarts as an operation (``host.restart``): checked to start with the packages
#     current holds, the Avatar stopped where the caller said so (else ``avatar_running``), the
#     operation written, then the Host closed whole and started again as it was started, its
#     process replaced; refused bound to its Avatar or with no packages that start
#     (``restart_unavailable``). Credentials are written as an operation (``credentials.write``),
#     its request compared by the names it sets and removes, never their values; its result the
#     credentials as they are then. Setup's children, a check and Doctor run with the packages
#     current holds where it runs over the same base, ``setup.parts`` read so too. What
#     installing for a form would do is read before it is asked (``setup.plan``): the packages
#     and download of each stage, the room needed and free, what refuses it.
# 19: a restart, once accepted, refuses new work (``host_stopping``) until it ends, its Avatar
#     check made as it is accepted; an Avatar is not started while the Host must restart to run
#     what an installation switched current to (``restart_required``); a bundle can be created
#     only (``create_only``: never made the default, ``default_bundle`` null where none is set).
# 20: the default is chosen over the files as a check read them (``reviewed``): compared under
#     the configuration lock every write takes, a file changed or added since refuses it
#     (``configuration_changed``, 409); without it, chosen as ``config`` chooses one.
# 21: credentials can be filled by signing in to their service, as an installed sign-in offers
#     (``credentials.sign_ins``: each method, the service's name and the variable each role it
#     gives fills; a form's need names it, ``sign_in``, by that variable): ``credentials.sign_in``
#     signs in on the Host in a temporary home of its own, the person approving at the page its
#     step gives to who asked alone (``credentials.sign_in_step``, never written), then choosing
#     the project there (``credentials.sign_in_choose``); the key made for it is written with its
#     server in one commit, its session signed out whatever the end, and only the key it made and
#     did not keep is deleted. What a stopped Host or a failed cleanup left is listed
#     (``credentials.sign_ins``' ``pending``) and cleaned up as the Host starts or as asked
#     (``credentials.sign_in_cleanup``), let go only as the person decides. A credentials write
#     waits for a sign-in as for another write.
# 24: a check reports each of its checks as it changes (an operation's ``checks``: each by a
#     stable ID, what it covers and depends on, how it stands, why and what repairs it, the
#     count of changes it is at; the total once known; null once ended, its result holding
#     them), the credentials the configuration needs among them where asked (``credentials``);
#     an answer is never valid with a check failed or not run. A form names its sections,
#     parts, switches and models as their modules do (``shown``, by language) and each needed
#     credential's service and the parts reading it (``service``, ``readers``). Installing for a
#     form is asked by stage (``stage``: the parts alone, or the whole), its plan exact for the
#     local inference of the capabilities chosen where the current environment holds the parts.
# 25: a save's review answers, for each file, the lines it removes or replaces as written
#     (``removed``: a section a profile replaces, comments among them, credentials masked). A
#     check reaches, where asked (``reach``), each service its parts declare they reach, nothing
#     asked of it (checks of kind ``reachability``); keeps the parts' checks an earlier one passed
#     over unchanged files and installation (``keep``; ``unchanged``); and answers the
#     environment installed as it ran (``environment``). An installation counts the packages it
#     installs too (``unit``: ``bytes`` or ``packages``).
# 26: a service not reached fails its check, and the answer is not valid, as a part's failing
#     makes it; so does one whose reaching cannot be told here (``unverifiable``: the proxy the
#     Host reaches it by is one the check does not go through), and what the parts reach not
#     being readable. Reached says only that its server took a connection. A review's removed
#     lines mask every value the modules declare a credential's, or cannot say is not one,
#     whatever its key is called.
# 27: a service's check names the setting its address is written at where its part says it
#     (``locations``: an MCP server's ``url``, a server of one's own's ``base_url``), else its
#     part. A proxy is chosen as the clients reaching services choose it (``NO_PROXY`` by host and
#     port), and a CONNECT goes through only on a whole answer as HTTP gives one. A file's text
#     (``configs.read``) masks what the modules declare a credential's, or cannot say is not one,
#     as a review's removed lines do; where that cannot be told, every text but a credential's
#     name, never editable then. A null under a credential's key is none.
# 28: remote access is changed by the Host's own user alone (``remote.change``, and reading a
#     change back by its request, which may seal it): a device, whatever scopes it holds, reads
#     it only (``forbidden`` otherwise). ``pair`` keeps every other action it had.
SEMANTIC_REVISION = 28

HELLO = "/hello"
PREFIX = "/api/"
VERSION_HEADER = "AlphaAvatar-Version"
PROTOCOL_HEADER = "AlphaAvatar-Protocol"
HOST_HEADER = "AlphaAvatar-Host"
JOURNAL_HEADER = "AlphaAvatar-Journal"
FILE = Path(__file__).with_name("contract.json")

# The status each refusal code answers with: ``{"error": {"code", "message", "details"}}``.
ERRORS: dict[str, int] = {
    "invalid_request": 400,
    "invalid_name": 400,
    "version_required": 400,
    "unauthorized": 401,
    "forbidden": 403,
    "origin_refused": 403,
    "pairing_refused": 403,
    "not_found": 404,
    "exists": 409,
    "revision_conflict": 409,
    "config_changed": 409,
    "impact_changed": 409,
    "request_conflict": 409,
    "request_expired": 409,
    "already_approved": 409,
    "already_paired": 409,
    "avatar_running": 409,
    "restart_required": 409,
    "configuration_changed": 409,
    "avatar_changed": 409,
    "avatar_not_running": 409,
    "operation_in_progress": 409,
    "operation_ended": 409,
    "not_cancellable": 409,
    "sign_in_chosen": 409,
    "sign_in_not_choosing": 409,
    "pairing_decided": 409,
    "pairing_mismatch": 409,
    "pairing_unavailable": 409,
    "pairing_code_changed": 409,
    "bootstrap_closed": 409,
    "local_request_pending": 409,
    "too_large": 413,
    "invalid_media_type": 415,
    "misdirected": 421,
    "other_host": 421,
    "invalid_config_text": 422,
    "config_not_yaml": 422,
    "config_refused": 422,
    "config_uneditable": 422,
    "invalid_change": 422,
    "credential_value": 422,
    "invalid_credentials": 422,
    "install_unavailable": 422,
    "sign_in_unavailable": 422,
    "restart_unavailable": 409,
    "version_mismatch": 426,
    "rate_limited": 429,
    "internal": 500,
    "unreadable": 500,
    "host_stopping": 503,
    "operations_unavailable": 503,
}
# Refusals whose details have a shape of their own; every other code's are its own JSON.
DETAILS: dict[str, type[BaseModel]] = {
    "version_mismatch": VersionMismatch,
    "rate_limited": RateLimited,
}
# What the Host signs, as the texts its signed answers carry: a client parses each after it
# verified the signature over its bytes.
SIGNED: dict[str, type[BaseModel]] = {"host_document": HostDocument, "challenge": Challenge}
# The codes an operation's ``error`` holds when it fails, is canceled or was interrupted.
OPERATION_ERRORS = (
    "canceled",
    "interrupted",
    "revision_conflict",
    "exists",
    "config_unwritable",
    "command_failed",
    "command_output",
    "avatar_configuration",
    "configuration_changed",
    "avatar_failed",
    "install_failed",
    "invalid_credentials",
    "restart_unavailable",
    "internal",
)

# How repeating a request that starts an operation behaves: the same request ID (22 base64url
# characters), from the same caller for the same endpoint, what its path names and body, answers
# the operation it started, whatever its state; from another caller or for another request (the
# same body for another file or bundle among them) it is refused
# (``request_conflict``), and a repeat of one kept only ended is refused (``operation_ended``,
# its end in ``details``): nothing runs again. The operation is recorded before the answer, and
# the record outlives the Host; ``operations.request`` reads back what became of a request ID.
IDEMPOTENT: dict[str, Any] = {
    "header": "Idempotency-Key",
    "format": "base64url_22",
    "scope": "host",
    "kept": "with_the_record",
    "ended_kept": 64,
    "ended_kept_without_result": 1024,
    "compares_body": True,
    "compares_path": True,
    "compares_caller": True,
    "survives_restart": True,
    "recorded_before_answer": True,
    "conflict": "request_conflict",
    "forgotten_result": "operation_ended",
    "read_back": "operations.request",
    "reading_header": JOURNAL_HEADER,
    "reading_format": "<epoch>:<sequence>",
    "reading_moved_past": "request_expired",
}
# How an operation that can be canceled stops: ``cancel_requested`` until its work settles,
# then ``canceled``; a command it runs is interrupted (SIGINT, then killed past its grace) and
# its output kept. The Host stopping cancels it too.
CANCELABLE: dict[str, Any] = {
    "endpoint": "operations.cancel",
    "requested": "cancel_requested",
    "settled": "canceled",
    "repeat": "answers_the_operation",
    "ended": "operation_ended",
    "host_stop": "cancels",
}
UNCANCELABLE: dict[str, Any] = {"endpoint": None, "refused": "not_cancellable"}

_KEY = Header("Idempotency-Key", required=False)
# The reading of the Host's record a request ID was asked against: the same on every attempt.
_READING = Header(JOURNAL_HEADER, required=False)
# A pairing request's own credential, before it is a device's: proof of who made the request.
_CREDENTIAL = Header("Authorization", required=True)
# What refuses a form's save, checked or made: its bundle, a file changed since the form read it,
# a change the form cannot make, a credential's value, a file that cannot take it as written,
# and a configuration that would not load.
_SAVE_REFUSALS = (
    "not_found",
    "invalid_name",
    "unreadable",
    "revision_conflict",
    "invalid_change",
    "credential_value",
    "config_uneditable",
    "config_refused",
)

ENDPOINTS: tuple[Endpoint, ...] = (
    Endpoint("hello", "GET", HELLO, Action.HELLO, Hello, versioned=False),
    # Host
    Endpoint("host.identity", "GET", "/api/host/identity", Action.HOST_IDENTITY, SignedDocument),
    Endpoint(
        "host.challenge",
        "POST",
        "/api/host/challenge",
        Action.HOST_CHALLENGE,
        SignedChallenge,
        body=ChallengeRequest,
    ),
    Endpoint("host.status", "GET", "/api/host/status", Action.HOST_STATUS, HostStatus),
    Endpoint("host.stop", "POST", "/api/host/stop", Action.HOST_STOP, Stopping, status=202),
    Endpoint(
        "host.restart",
        "POST",
        "/api/host/restart",
        Action.HOST_RESTART,
        OperationAnswer,
        status=202,
        body=RestartHost,
        headers=(_KEY, _READING),
        errors=(
            "avatar_running",
            "restart_unavailable",
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=UNCANCELABLE,
    ),
    # Operations
    Endpoint(
        "operations.list",
        "GET",
        "/api/operations",
        Action.OPERATIONS_READ,
        OperationList,
        query=OperationsQuery,
    ),
    Endpoint(
        "operations.get",
        "GET",
        "/api/operations/{id}",
        Action.OPERATIONS_READ,
        OperationAnswer,
        query=OperationWait,
        errors=("not_found",),
    ),
    Endpoint(
        "operations.cancel",
        "POST",
        "/api/operations/{id}/cancel",
        Action.OPERATIONS_CANCEL,
        OperationAnswer,
        status=202,
        errors=("not_found", "operation_ended", "not_cancellable"),
    ),
    Endpoint(
        "operations.request",
        "GET",
        "/api/operations/requests/{key}",
        Action.OPERATIONS_READ,
        OperationRequestAnswer,
    ),
    # Avatar
    Endpoint("avatar.get", "GET", "/api/avatar", Action.AVATAR_READ, AvatarView),
    Endpoint(
        "avatar.start",
        "POST",
        "/api/avatar/start",
        Action.AVATAR_START,
        OperationAnswer,
        status=202,
        body=StartAvatar,
        headers=(_KEY, _READING),
        errors=(
            "avatar_running",
            "restart_required",
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=CANCELABLE,
    ),
    Endpoint(
        "avatar.stop",
        "POST",
        "/api/avatar/stop",
        Action.AVATAR_STOP,
        OperationAnswer,
        status=202,
        body=StopAvatar,
        headers=(_KEY, _READING),
        errors=(
            "avatar_not_running",
            "avatar_changed",
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=UNCANCELABLE,
    ),
    # Configuration
    Endpoint("configs.list", "GET", "/api/configs", Action.CONFIGS_READ, ConfigList),
    Endpoint(
        "configs.create_bundle",
        "POST",
        "/api/configs/bundles",
        Action.CONFIGS_WRITE,
        CreatedBundle,
        status=201,
        body=CreateBundle,
        errors=("exists",),
    ),
    Endpoint(
        "configs.set_default",
        "PUT",
        "/api/configs/default",
        Action.CONFIGS_WRITE,
        DefaultBundle,
        body=ChooseDefault,
        errors=("invalid_name", "not_found", "configuration_changed"),
    ),
    Endpoint(
        "configs.check",
        "POST",
        "/api/configs/check",
        Action.CONFIGS_CHECK,
        OperationAnswer,
        status=202,
        body=CheckConfiguration,
        headers=(_KEY, _READING),
        errors=(
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=CANCELABLE,
    ),
    Endpoint(
        "configs.read",
        "GET",
        "/api/configs/{kind}/{name:.+}",
        Action.CONFIGS_READ,
        ConfigText,
        errors=("not_found", "invalid_name", "unreadable", "config_not_yaml"),
    ),
    Endpoint(
        "configs.write",
        "PUT",
        "/api/configs/{kind}/{name:.+}",
        Action.CONFIGS_WRITE,
        OperationAnswer,
        status=202,
        body=SaveConfig,
        headers=(_KEY, _READING),
        errors=(
            "not_found",
            "invalid_name",
            "exists",
            "revision_conflict",
            "invalid_config_text",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=UNCANCELABLE,
    ),
    # Setup
    Endpoint("setup.parts", "GET", "/api/setup/parts", Action.CONFIGS_READ, SetupParts),
    Endpoint("setup.upgrade", "GET", "/api/setup/upgrade", Action.CONFIGS_READ, UpgradeAnswer),
    Endpoint(
        "setup.form",
        "GET",
        "/api/setup/bundles/{name}",
        Action.CONFIGS_READ,
        SetupForm,
        errors=("not_found", "invalid_name", "unreadable", "config_changed", "config_refused"),
    ),
    Endpoint(
        "setup.review",
        "POST",
        "/api/setup/bundles/{name}/review",
        Action.CONFIGS_WRITE,
        SaveReview,
        body=SaveForm,
        errors=_SAVE_REFUSALS,
    ),
    Endpoint(
        "setup.save",
        "POST",
        "/api/setup/bundles/{name}/save",
        Action.CONFIGS_WRITE,
        OperationAnswer,
        status=202,
        body=SaveForm,
        headers=(_KEY, _READING),
        errors=(
            *_SAVE_REFUSALS,
            "impact_changed",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=UNCANCELABLE,
    ),
    Endpoint(
        "setup.plan",
        "POST",
        "/api/setup/bundles/{name}/plan",
        Action.SETUP_INSTALL,
        InstallPlan,
        body=InstallForm,
        errors=(*_SAVE_REFUSALS, "install_unavailable"),
    ),
    Endpoint(
        "setup.install",
        "POST",
        "/api/setup/bundles/{name}/install",
        Action.SETUP_INSTALL,
        OperationAnswer,
        status=202,
        body=InstallForm,
        headers=(_KEY, _READING),
        errors=(
            *_SAVE_REFUSALS,
            "install_unavailable",
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=CANCELABLE,
    ),
    # Credentials
    Endpoint("credentials.get", "GET", "/api/credentials", Action.CREDENTIALS_READ, Credentials),
    Endpoint(
        "credentials.write",
        "PATCH",
        "/api/credentials",
        Action.CREDENTIALS_WRITE,
        OperationAnswer,
        status=202,
        body=WriteCredentials,
        headers=(_KEY, _READING),
        errors=(
            "invalid_credentials",
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=UNCANCELABLE,
    ),
    Endpoint(
        "credentials.sign_ins", "GET", "/api/credentials/sign-in", Action.CREDENTIALS_READ, SignIns
    ),
    Endpoint(
        "credentials.sign_in",
        "POST",
        "/api/credentials/sign-in",
        Action.CREDENTIALS_WRITE,
        OperationAnswer,
        status=202,
        body=StartSignIn,
        headers=(_KEY, _READING),
        errors=(
            "invalid_request",
            "invalid_credentials",
            "sign_in_unavailable",
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=CANCELABLE,
    ),
    Endpoint(
        "credentials.sign_in_step",
        "GET",
        "/api/credentials/sign-in/{operation}",
        Action.CREDENTIALS_WRITE,
        SignInStep,
        errors=("not_found", "forbidden"),
    ),
    Endpoint(
        "credentials.sign_in_choose",
        "POST",
        "/api/credentials/sign-in/{operation}/choice",
        Action.CREDENTIALS_WRITE,
        SignInStep,
        body=ChooseProject,
        errors=(
            "invalid_request",
            "not_found",
            "forbidden",
            "operation_ended",
            "sign_in_chosen",
            "sign_in_not_choosing",
        ),
    ),
    Endpoint(
        "credentials.sign_in_cleanup",
        "POST",
        "/api/credentials/sign-in/cleanup",
        Action.CREDENTIALS_WRITE,
        OperationAnswer,
        status=202,
        body=CleanUpSignIns,
        headers=(_KEY, _READING),
        errors=(
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=UNCANCELABLE,
    ),
    # Doctor
    Endpoint("doctor.checks", "GET", "/api/doctor/checks", Action.DOCTOR_READ, DoctorChecks),
    Endpoint(
        "doctor.run",
        "POST",
        "/api/doctor",
        Action.DOCTOR_RUN,
        OperationAnswer,
        status=202,
        body=RunDoctor,
        headers=(_KEY, _READING),
        errors=(
            "operation_in_progress",
            "request_conflict",
            "request_expired",
            "operation_ended",
            "host_stopping",
            "operations_unavailable",
        ),
        idempotency=IDEMPOTENT,
        cancellation=CANCELABLE,
    ),
    # Pairing
    Endpoint(
        "pairing.new_code",
        "POST",
        "/api/pairing/codes",
        Action.PAIRING_CODE,
        IssuedCode,
        status=201,
        body=NewCode,
        errors=("request_conflict", "pairing_code_changed"),
        idempotency={"key": "operation", "compares_body": False, "survives_restart": False},
    ),
    Endpoint(
        "pairing.code_operation",
        "GET",
        "/api/pairing/codes/operations/{operation}",
        Action.PAIRING_CODE,
        CodeOperation,
        errors=("not_found",),
    ),
    Endpoint("pairing.get", "GET", "/api/pairing", Action.PAIRING_READ, PairingView),
    Endpoint(
        "pairing.submit",
        "PUT",
        "/api/pairing/requests/{id}",
        Action.PAIRING_SUBMIT,
        PairingRequest,
        body=SubmitPairing,
        errors=("pairing_refused", "pairing_unavailable", "request_conflict", "already_paired"),
        idempotency={"key": "request_id", "compares_body": True, "survives_restart": False},
    ),
    Endpoint(
        "pairing.poll",
        "GET",
        "/api/pairing/requests/{id}",
        Action.PAIRING_POLL,
        PairingPoll,
        headers=(_CREDENTIAL,),
        errors=("not_found",),
    ),
    Endpoint(
        "pairing.withdraw",
        "DELETE",
        "/api/pairing/requests/{id}",
        Action.PAIRING_WITHDRAW,
        PairingPoll,
        headers=(_CREDENTIAL,),
        errors=("not_found", "already_approved"),
    ),
    Endpoint(
        "pairing.decision",
        "GET",
        "/api/pairing/requests/{id}/decision",
        Action.PAIRING_READ,
        PairingDecision,
        query=DecisionQuery,
    ),
    Endpoint(
        "pairing.approve",
        "POST",
        "/api/pairing/requests/{id}/approve",
        Action.PAIRING_DECIDE,
        Approved,
        body=ApprovePairing,
        errors=("not_found", "pairing_decided", "pairing_mismatch"),
    ),
    Endpoint(
        "pairing.reject",
        "POST",
        "/api/pairing/requests/{id}/reject",
        Action.PAIRING_DECIDE,
        Rejected,
        errors=("not_found", "pairing_decided"),
    ),
    # A first device's request without a code, through this computer's local entry.
    Endpoint(
        "pairing.local_state", "GET", "/api/pairing/local", Action.PAIRING_LOCAL_STATE, LocalState
    ),
    Endpoint(
        "pairing.submit_local",
        "PUT",
        "/api/pairing/local/{id}",
        Action.PAIRING_LOCAL_SUBMIT,
        PairingRequest,
        body=SubmitLocal,
        errors=("bootstrap_closed", "local_request_pending", "request_conflict", "already_paired"),
        idempotency={"key": "request_id", "compares_body": True, "survives_restart": False},
    ),
    Endpoint(
        "pairing.open_local",
        "POST",
        "/api/pairing/local/open",
        Action.PAIRING_LOCAL_OPEN,
        OpenedLocal,
        body=LocalOperationBody,
        errors=("request_conflict",),
        idempotency={"key": "operation", "compares_body": False, "survives_restart": False},
    ),
    Endpoint(
        "pairing.close_local",
        "POST",
        "/api/pairing/local/close",
        Action.PAIRING_LOCAL_OPEN,
        ClosedLocal,
        body=LocalOperationBody,
        errors=("request_conflict",),
        idempotency={"key": "operation", "compares_body": False, "survives_restart": False},
    ),
    Endpoint(
        "pairing.local_operation",
        "GET",
        "/api/pairing/local/operations/{operation}",
        Action.PAIRING_LOCAL_OPEN,
        LocalOperation,
        errors=("not_found",),
    ),
    Endpoint(
        "pairing.window_shown",
        "PUT",
        "/api/pairing/local/window",
        Action.PAIRING_LOCAL_OPEN,
        LocalState,
        body=WindowShown,
    ),
    # Devices: a device's own before any device by ID, which "self" is not.
    Endpoint(
        "devices.confirm_self",
        "POST",
        "/api/devices/self/confirm",
        Action.DEVICES_SELF,
        DeviceAnswer,
        errors=("not_found",),
    ),
    Endpoint(
        "devices.revoke_self",
        "DELETE",
        "/api/devices/self",
        Action.DEVICES_SELF,
        DeviceAnswer,
        errors=("not_found",),
    ),
    Endpoint("devices.list", "GET", "/api/devices", Action.DEVICES_READ, DeviceList),
    Endpoint(
        "devices.revoke",
        "DELETE",
        "/api/devices/{id}",
        Action.DEVICES_REVOKE,
        DeviceAnswer,
        errors=("not_found",),
    ),
    # Remote access
    Endpoint(
        "remote.setting",
        "GET",
        "/api/remote/setting",
        Action.REMOTE_READ,
        RemoteSetting,
        query=RemoteSettingQuery,
        errors=("unreadable",),
    ),
    Endpoint(
        "remote.change",
        "PUT",
        "/api/remote/setting",
        Action.REMOTE_WRITE,
        RemoteSetting,
        body=ChangeRemote,
        errors=("revision_conflict", "request_conflict", "unreadable"),
    ),
    Endpoint("remote.status", "GET", "/api/remote/status", Action.REMOTE_READ, RemoteStatus),
)

_PARAMETER = re.compile(r"\{(\w+)(?::([^}]*))?\}")
_ANNOTATIONS = frozenset({"title", "description"})


def _structural(node: Any) -> Any:
    """A JSON Schema without its titles and descriptions: a property, a definition or an
    operation is never taken for one of those keywords, only the keyword is."""
    if isinstance(node, list):
        return [_structural(item) for item in node]
    if not isinstance(node, dict):
        return node

    kept = {}
    for key, value in node.items():
        if key in _ANNOTATIONS:
            continue
        if key in ("properties", "$defs"):
            kept[key] = {name: _structural(schema) for name, schema in value.items()}
        else:
            kept[key] = _structural(value)
    return kept


def _access(action: Action) -> dict[str, Any]:
    needs = POLICY[action]
    if needs == Requirement.PUBLIC:
        return {"requires": "anyone"}
    if needs == Requirement.OWNER:
        return {"requires": "owner"}
    if needs == Requirement.DEVICE:
        return {"requires": "device"}
    if needs == Requirement.VISITOR:
        return {"requires": "visitor"}
    if needs == Requirement.PAIRED:
        return {"requires": "paired"}
    return {"requires": "scope", "scope": Scope(needs).value}


def _errors(endpoint: Endpoint) -> list[str]:
    """Its refusals: its own, and those every endpoint like it can give."""
    # The local entry answers its own Host name only; there, a modifying request comes from its
    # own origin. Everywhere, a modifying request is JSON (``api/middleware.py``).
    # On the network entry, a peer asking too often is told to wait (``security/limits.py``).
    found = {*endpoint.errors, "internal", "misdirected", "rate_limited"}
    if endpoint.method != "GET":
        found |= {"origin_refused", "invalid_media_type", "invalid_request", "too_large"}
    if endpoint.versioned:
        found |= {"version_required", "version_mismatch", "other_host"}
    if POLICY[endpoint.action] != Requirement.PUBLIC:
        found |= {"unauthorized", "forbidden"}
    if endpoint.body or endpoint.query or any(header.required for header in endpoint.headers):
        found.add("invalid_request")
    unknown = found - ERRORS.keys()
    if unknown:
        raise ValueError(f"{endpoint.id}: refusals without a status: {sorted(unknown)}")
    return sorted(found, key=lambda code: (ERRORS[code], code))


def _models() -> list[tuple[type[BaseModel], JsonSchemaMode]]:
    """Every model the contract names, in the mode it is read in: answers as serialized,
    request bodies and queries as validated."""
    found: dict[type[BaseModel], JsonSchemaMode] = {ErrorEnvelope: "serialization"}
    for model in [*DETAILS.values(), *SIGNED.values()]:
        found[model] = "serialization"
    for endpoint in ENDPOINTS:
        found[endpoint.answer] = "serialization"
        for read in (endpoint.body, endpoint.query):
            if read is not None:
                found[read] = "validation"
    return list(found.items())


def _path(endpoint: Endpoint) -> tuple[str, list[dict[str, Any]]]:
    """The path as the contract writes it, and its parameters: each a non-empty string, one
    segment or, for ``{name:.+}``, any number."""
    parameters = [
        {
            "name": name,
            "segments": "many" if pattern == ".+" else "one",
            "schema": {"type": "string", "minLength": 1},
        }
        for name, pattern in _PARAMETER.findall(endpoint.path)
    ]
    return _PARAMETER.sub(lambda found: "{" + found[1] + "}", endpoint.path), parameters


def document() -> dict[str, Any]:
    """The contract as the protocol models describe it, without its revision."""
    models = _models()
    references, definitions = models_json_schema(models, ref_template="#/schemas/{model}")
    schemas = _structural(definitions.get("$defs", {}))
    if bad := [name for name in schemas if not re.fullmatch(r"[A-Z][A-Za-z0-9]*", name)]:
        raise ValueError(f"Schema names that are not one model's: {bad}")

    def ref(model: type[BaseModel] | None, mode: JsonSchemaMode) -> dict[str, Any] | None:
        return None if model is None else references[(model, mode)]

    endpoints = []
    for endpoint in ENDPOINTS:
        path, parameters = _path(endpoint)
        endpoints.append(
            {
                "id": endpoint.id,
                "method": endpoint.method,
                "path": path,
                "path_params": parameters,
                "query": ref(endpoint.query, "validation"),
                "headers": [
                    {"name": header.name, "required": header.required}
                    for header in endpoint.headers
                ],
                "versioned": endpoint.versioned,
                "access": _access(endpoint.action),
                "body": ref(endpoint.body, "validation"),
                "status": endpoint.status,
                "answer": ref(endpoint.answer, "serialization"),
                "errors": _errors(endpoint),
                "idempotency": endpoint.idempotency,
                "cancellation": endpoint.cancellation,
            }
        )
    return {
        "semantic_revision": SEMANTIC_REVISION,
        "bootstrap": HELLO,
        "prefix": PREFIX,
        "headers": {"version": VERSION_HEADER, "protocol": PROTOCOL_HEADER, "host": HOST_HEADER},
        "principals": {
            "owner": "local_socket",
            "device": "bearer_credential_of_a_paired_device",
            "visitor": "local_entry_without_a_device_credential",
            "anyone": "no_credential",
        },
        "errors": {
            code: {"status": status, "details": ref(DETAILS.get(code), "serialization")}
            for code, status in ERRORS.items()
        },
        "refusal": ref(ErrorEnvelope, "serialization"),
        "signed": {name: ref(model, "serialization") for name, model in SIGNED.items()},
        "operation_errors": list(OPERATION_ERRORS),
        "endpoints": endpoints,
        "schemas": schemas,
    }


def canonical(found: dict[str, Any]) -> bytes:
    """The contract's canonical bytes: keys sorted, no whitespace, ASCII, its revision left out."""
    content = {key: value for key, value in found.items() if key != "protocol"}
    text = json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return text.encode("ascii")


def revision(found: dict[str, Any]) -> str:
    """The protocol revision of a contract."""
    return hashlib.sha256(canonical(found)).hexdigest()[:16]


def exported() -> dict[str, Any]:
    """The contract with its revision, as ``contract.json`` holds it."""
    found = document()
    return {"protocol": revision(found), **found}


def text(found: dict[str, Any]) -> str:
    """The contract as ``contract.json`` writes it."""
    return json.dumps(found, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


@functools.cache
def published() -> dict[str, Any]:
    """The contract this Host was published with: ``contract.json``."""
    found: dict[str, Any] = json.loads(FILE.read_text(encoding="utf-8"))
    return found


def protocol() -> str:
    """This Host's protocol revision, as published."""
    return str(published()["protocol"])


def endpoints(ids: Iterable[str] | None = None) -> tuple[Endpoint, ...]:
    """The endpoints, or those of ``ids``."""
    if ids is None:
        return ENDPOINTS
    wanted = set(ids)
    return tuple(endpoint for endpoint in ENDPOINTS if endpoint.id in wanted)
