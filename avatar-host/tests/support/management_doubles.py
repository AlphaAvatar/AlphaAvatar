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
"""Stand-ins for the Host management service's tests: a runtime as ``AvatarHost`` behaves, and a
configuration load as start's."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from alphaavatar.host.configs.schemas import ConfigSource
from alphaavatar.host.service.management.components.avatar.schemas import LoadedAvatar
from alphaavatar.host.service.management.components.configuration.files import revision
from alphaavatar.host.workspace.schemas import ApplicationPaths


class StandIn:
    """A runtime as ``AvatarHost`` behaves: ready after its start, running until stopped."""

    def __init__(self, *, ready_after: float = 0.0, fail_after: float | None = None) -> None:
        self.stop_event = asyncio.Event()
        self.ready = False
        self.closed = False
        self._ready_after, self._fail_after = ready_after, fail_after

    def status(self) -> dict:
        return {"inference_ready": self.ready, "active_executions": 0}

    async def run(self) -> None:
        try:
            # A stop during its start ends it there, as AvatarHost cancels its startup.
            try:
                await asyncio.wait_for(self.stop_event.wait(), self._ready_after)
                return
            except TimeoutError:
                self.ready = True
            if self._fail_after is not None:
                await asyncio.sleep(self._fail_after)
                raise RuntimeError("Execution process supervision failed")

            await self.stop_event.wait()
        finally:
            self.ready, self.closed = False, True


def configured(paths: ApplicationPaths, bundle: str = "demo") -> LoadedAvatar:
    """A load as start's, of a bundle written in ``paths``: a config with what a run reads,
    and the bundle's revision as read."""
    path = paths.configs.bundles_dir / f"{bundle}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_text("avatar:\n  id: demo\n")
    config = SimpleNamespace(
        avatar=SimpleNamespace(avatar=SimpleNamespace(id="demo")),
        paths=paths,
        host=SimpleNamespace(log=None),
        workspace=SimpleNamespace(root=paths.avatars_dir / "demo"),
    )
    files = {f"bundles/{bundle}": revision(path.read_bytes())}
    return LoadedAvatar(config, ConfigSource(path, bundle, home=paths.root), files)
