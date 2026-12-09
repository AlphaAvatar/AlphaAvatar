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
from .avatar import AvatarFailure, AvatarRun, AvatarView, ConfigSource, Configuration, StopAvatar
from .base import Answer, Body, Bootstrap, Query
from .call import Call
from .configs import (
    ChooseDefault,
    ConfigFile,
    ConfigKind,
    ConfigList,
    ConfigText,
    CreateBundle,
    CreatedBundle,
    DefaultBundle,
    SaveConfig,
    SavedConfig,
)
from .credentials import Credential, Credentials, UpdateCredentials
from .devices import DeviceAnswer, DeviceList, DeviceView
from .doctor import DoctorCheck, DoctorChecks, RunDoctor
from .endpoint import Endpoint, Header
from .errors import ErrorEnvelope, Refusal, VersionMismatch, Versions
from .hello import Build, Hello
from .host import (
    Challenge,
    ChallengeRequest,
    HostDocument,
    HostIdentity,
    HostStatus,
    Management,
    PairingAvailability,
    SignedChallenge,
    SignedDocument,
    Stopping,
)
from .operations import (
    OperationAnswer,
    OperationError,
    OperationKind,
    OperationList,
    OperationsQuery,
    OperationSummary,
    OperationView,
    OperationWait,
    Progress,
)
from .pairing import (
    Approved,
    ApprovePairing,
    ClosedLocal,
    CodeOperation,
    DecisionQuery,
    IssuedCode,
    LocalOperation,
    LocalOperationBody,
    LocalState,
    LocalWindow,
    NewCode,
    OpenedLocal,
    PairingCode,
    PairingDecision,
    PairingPoll,
    PairingRequest,
    PairingView,
    Rejected,
    SubmitLocal,
    SubmitPairing,
    WindowShown,
)

__all__ = [
    "ApprovePairing",
    "ClosedLocal",
    "CodeOperation",
    "DecisionQuery",
    "WindowShown",
    "PairingDecision",
    "LocalOperation",
    "LocalOperationBody",
    "LocalState",
    "LocalWindow",
    "OpenedLocal",
    "SubmitLocal",
    "SubmitPairing",
    "SignedDocument",
    "SignedChallenge",
    "HostDocument",
    "ChallengeRequest",
    "Challenge",
    "Answer",
    "Approved",
    "AvatarFailure",
    "AvatarRun",
    "AvatarView",
    "Body",
    "Bootstrap",
    "Build",
    "Call",
    "ChooseDefault",
    "ConfigFile",
    "ConfigKind",
    "ConfigList",
    "ConfigSource",
    "ConfigText",
    "Configuration",
    "CreateBundle",
    "CreatedBundle",
    "Credential",
    "Credentials",
    "DefaultBundle",
    "DeviceAnswer",
    "DeviceList",
    "DeviceView",
    "DoctorCheck",
    "DoctorChecks",
    "Endpoint",
    "ErrorEnvelope",
    "Header",
    "Hello",
    "HostIdentity",
    "HostStatus",
    "IssuedCode",
    "Management",
    "NewCode",
    "OperationAnswer",
    "OperationError",
    "OperationKind",
    "OperationList",
    "OperationSummary",
    "OperationView",
    "OperationWait",
    "OperationsQuery",
    "PairingAvailability",
    "PairingCode",
    "PairingPoll",
    "PairingRequest",
    "PairingView",
    "Progress",
    "Query",
    "Refusal",
    "Rejected",
    "RunDoctor",
    "SaveConfig",
    "SavedConfig",
    "StopAvatar",
    "Stopping",
    "UpdateCredentials",
    "VersionMismatch",
    "Versions",
]
