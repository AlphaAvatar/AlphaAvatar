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
"""Announcing the Host to the devices on its network: DNS-SD (``_alphaavatar._tcp``, RFC 6763),
through the system's own responder (macOS's mDNSResponder by ``dns-sd``, Avahi by
``avahi-publish``), a process of the Host's own for as long as it is announced.

An announcement names a candidate only: its name, port and ``id`` (the Host's host_id) are
anyone's to claim. A device that finds it still proves the Host's identity by its signed
document and pairs as with any address (the code the Host shows, its owner's approval): nothing
found here is trusted or allowed anything.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import socket
import sys
import time
from typing import TYPE_CHECKING

from alphaavatar.core.cleanup import wait_for_cleanup

from .enums import NearbyReason, NearbyState
from .schemas import NearbyStatus

if TYPE_CHECKING:
    from collections.abc import Callable

logger = logging.getLogger(__name__)

SERVICE = "_alphaavatar._tcp"
DNS_SD = "/usr/bin/dns-sd"  # macOS's own
TAKEN = 0.5  # A responder still running after this long took the announcement
STOP_WAIT = 2.0
RETRY = (30.0, 60.0, 120.0, 300.0)  # After a responder that stopped, later each time


def computer_name() -> str:
    """This computer's name as its network knows it, for people to tell it by."""
    return socket.gethostname().split(".")[0] or "AlphaAvatar"


def responder(name: str, port: int, record: list[str]) -> list[str] | None:
    """The system's command that announces ``name`` at ``port`` with the TXT ``record`` for as
    long as it runs: None when this system has none (Linux without Avahi's tools)."""
    if sys.platform == "darwin":
        return [DNS_SD, "-R", name, SERVICE, "local", str(port), *record]
    if (avahi := shutil.which("avahi-publish")) is not None:
        return [avahi, "-s", name, SERVICE, str(port), *record]
    return None


class Announcer:
    """Announces the Host on its network while asked to, by a responder process of its own,
    started again (later each time) when it stops."""

    def __init__(
        self,
        host_id: Callable[[], str],
        *,
        name: Callable[[], str] = computer_name,
        command: Callable[[str, int, list[str]], list[str] | None] = responder,
    ) -> None:
        # What it announces (the Host's host_id, read once the Host knows it, under this
        # computer's name), and by what.
        self._host_id = host_id
        self._name = name
        self._command = command

        # How it stands, and the port announced.
        self._status = NearbyStatus()
        self._port: int | None = None

        # Lifecycle: the task keeping the responder running, and its process.
        self._keeping: asyncio.Task[None] | None = None
        self._process: asyncio.subprocess.Process | None = None

    @property
    def status(self) -> NearbyStatus:
        return self._status

    def _set(self, state: NearbyState, reason: NearbyReason | None, name: str | None) -> None:
        """Stand as said, since now."""
        self._status = NearbyStatus(state, reason, name, time.time())

    """Responder"""

    async def _stop(self) -> None:
        """End the responder this Announcer started (its own process, by its handle)."""
        process, self._process = self._process, None
        if process is None or process.returncode is not None:
            return

        process.terminate()
        try:
            await asyncio.wait_for(process.wait(), STOP_WAIT)
        except TimeoutError:
            process.kill()
            await process.wait()

    async def _run(self, command: list[str], name: str) -> int:
        """Run the responder until it stops: its exit code. Announced once it ran ``TAKEN``."""
        self._process = await asyncio.create_subprocess_exec(
            *command,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            return await asyncio.wait_for(asyncio.shield(self._process.wait()), TAKEN)
        except TimeoutError:
            self._set(NearbyState.ANNOUNCED, None, name)
        return await self._process.wait()

    async def _consume_responder(self, port: int) -> None:
        """Keep the Host announced at ``port``: a responder that stops is said so, and started
        again later; one this system has none of is said so once."""
        failures = 0
        try:
            while True:
                name = self._name()
                command = self._command(name, port, [f"id={self._host_id()}"])
                if command is None:
                    self._set(NearbyState.UNANNOUNCED, NearbyReason.NO_RESPONDER, name)
                    return

                try:
                    code = await self._run(command, name)
                    problem = f"exited with {code}"
                except OSError as error:
                    problem = str(error)
                logger.warning("The Host's announcement on its network stopped: %s", problem)
                self._set(NearbyState.UNANNOUNCED, NearbyReason.RESPONDER_FAILED, name)
                failures += 1
                await asyncio.sleep(RETRY[min(failures, len(RETRY)) - 1])
        finally:
            await self._stop()

    def _keeping_done(self, task: asyncio.Task[None]) -> None:
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.error("Announcing the Host stopped: %s", error, exc_info=error)
            self._set(NearbyState.UNANNOUNCED, NearbyReason.RESPONDER_FAILED, None)

    """Announcing"""

    async def announce(self, port: int) -> None:
        """Announce the Host at ``port`` (its network entry's), from now until ``withdraw``:
        already so, nothing changes; at another port, announced again there."""
        if self._keeping is not None and not self._keeping.done() and self._port == port:
            return

        await self.withdraw()
        self._port = port
        self._set(NearbyState.UNANNOUNCED, None, self._name())
        self._keeping = asyncio.create_task(self._consume_responder(port), name="announce")
        self._keeping.add_done_callback(self._keeping_done)

    async def withdraw(self) -> None:
        """No longer announced: the responder ended (a caller canceled meanwhile still has it
        ended)."""
        keeping, self._keeping = self._keeping, None
        self._port = None
        if keeping is None:
            self._status = NearbyStatus()
            return

        # Said off once the responder ended, never while it still answers.
        keeping.cancel()
        try:
            await wait_for_cleanup(keeping)
        except asyncio.CancelledError:
            if (current := asyncio.current_task()) is not None and current.cancelling():
                self._status = NearbyStatus()
                raise  # The caller's own, once the responder ended
        self._status = NearbyStatus()
