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
from __future__ import annotations

import os
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .enums import ExecutionAction

MAX_SESSION_SECONDS = "ALPHAAVATAR_MAX_SESSION_SECONDS"


class ExecutionPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    on_session_end: ExecutionAction = ExecutionAction.FINISH_EXECUTION
    on_control_loss: ExecutionAction = ExecutionAction.FINISH_EXECUTION
    max_session_seconds: int = Field(default=1800, strict=True, ge=0)
    reservation_timeout: float = Field(default=15.0, strict=True, gt=0)
    ledger_capacity: int = Field(default=10000, strict=True, ge=1)

    @model_validator(mode="before")
    @classmethod
    def _session_seconds(cls, value: Any) -> Any:
        """A session's length unless the settings give it: the environment's, if it holds one."""
        duration = os.getenv(MAX_SESSION_SECONDS)
        if isinstance(value, dict) and "max_session_seconds" not in value and duration is not None:
            return {**value, "max_session_seconds": int(duration)}
        return value

    def ends_execution(self) -> bool:
        return self.on_session_end == ExecutionAction.FINISH_EXECUTION
