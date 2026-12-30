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

from pydantic import BaseModel, ConfigDict, Field

from alphaavatar.agents.configs.enums import SetupMark
from alphaavatar.agents.configs.setup_marks import marked, profile, shown
from alphaavatar.host.log.log_config import LogConfig
from alphaavatar.host.service.application.health_config import HealthConfig
from alphaavatar.host.service.execution.execution_config import ExecutionPolicy
from alphaavatar.host.service.processes.process_config import ProcessConfig
from alphaavatar.host.service.sessions.session_config import SessionConfig
from alphaavatar.host.tools.doctor.doctor_config import DoctorConfig


class HostConfig(BaseModel):
    # The bundle's host section, its profile written in the host layer.
    model_config = ConfigDict(
        extra="forbid", allow_inf_nan=False, json_schema_extra=profile("host")
    )

    rtc: SessionConfig = Field(
        default_factory=SessionConfig,
        title="Session transport",
        json_schema_extra=shown(
            title={"en": "Session transport", "zh": "会话传输"}, use={"en": "calls", "zh": "通话"}
        ),
    )
    processes: ProcessConfig = Field(default_factory=ProcessConfig)
    execution: ExecutionPolicy = Field(default_factory=ExecutionPolicy)
    health: HealthConfig = Field(default_factory=HealthConfig)
    log: LogConfig = Field(default_factory=LogConfig)
    doctor: DoctorConfig = Field(default_factory=DoctorConfig)
    inference_check_interval: float = Field(default=0.5, strict=True, gt=0)

    @staticmethod
    def selections() -> dict[str, str]:
        """Each setting its schema marks as selecting an implementation (``SELECTS``), by its
        path in a bundle, with the capability type its section's path is: ``host.rtc.backend``,
        ``host.rtc``."""
        return {
            location: location.rpartition(".")[0]
            for location, _ in marked(HostConfig, SetupMark.SELECTS, "host")
        }
