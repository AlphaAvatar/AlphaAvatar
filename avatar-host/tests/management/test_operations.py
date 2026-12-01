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
"""Long operations: each ends in one terminal state, cancellation included, and says how."""

from __future__ import annotations

import asyncio
import os
import sys

import pytest

from alphaavatar.host.service.management.components.configuration.commands import run_command
from alphaavatar.host.service.management.components.operations import Operations
from alphaavatar.host.service.management.components.operations.enums import OperationState
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER


async def test_an_operation_succeeds_fails_or_is_canceled_and_says_which():
    operations = Operations()

    async def done(progress):
        progress.phase("working")
        progress.count(1, 2, "steps")
        return {"answer": 42}

    async def refused(progress):
        raise ManagementError("invalid_request", "Not that one", result={"partial": True})

    async def broken(progress):
        raise RuntimeError("OPENAI_API_KEY=sk-not-shown")

    ok, no, bad = (
        operations.start(kind, work) for kind, work in (("a", done), ("b", refused), ("c", broken))
    )
    for operation in (ok, no, bad):
        await operations.settled(operation)

    assert ok.state == OperationState.SUCCEEDED and ok.result == {"answer": 42}
    assert ok.progress == {"completed": 1, "total": 2, "unit": "steps"}
    assert no.state == OperationState.FAILED and no.result == {"partial": True}
    assert no.error == {"code": "invalid_request", "message": "Not that one"}
    assert bad.state == OperationState.FAILED and bad.error["code"] == "internal"
    assert "sk-not-shown" not in bad.error["message"]  # Redacted, as Host logs are.
    assert ok.to_dict()["cancellable"] is False  # Ended: nothing to cancel.


async def test_cancel_is_requested_until_the_work_settles_and_keeps_what_it_returned():
    operations = Operations()
    released = asyncio.Event()

    async def slow(progress):
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            await released.wait()  # Its cleanup, which the cancellation waits for.
            raise ManagementError("canceled", "Stopped", result={"kept": 1})

    operation = operations.start("slow", slow)
    await asyncio.sleep(0)
    operations.cancel(OWNER, operation.id)
    assert operation.state == OperationState.CANCEL_REQUESTED and not operation.terminal
    released.set()
    await operations.settled(operation)
    assert operation.state == OperationState.CANCELED
    assert operation.result == {"kept": 1}
    assert operation.error == {"code": "canceled", "message": "canceled on request"}
    with pytest.raises(ManagementError, match="already canceled"):
        operations.cancel(OWNER, operation.id)


async def test_closing_cancels_what_runs_as_the_host_stopping():
    operations = Operations()
    operation = operations.start("slow", lambda progress: asyncio.sleep(60))
    await asyncio.sleep(0)
    await operations.aclose()
    assert operation.state == OperationState.CANCELED
    assert operation.error["message"] == "the Host is stopping"
    with pytest.raises(ManagementError, match="stopping"):
        operations.start("late", lambda progress: asyncio.sleep(0))


async def test_a_waiter_wakes_on_the_next_change_and_a_key_returns_the_same_operation():
    operations = Operations()
    gate = asyncio.Event()

    async def gated(progress):
        await gate.wait()
        progress.phase("after the gate")

    operation = operations.start("gated", gated, key="k")
    assert operations.start("gated", gated, key="k") is operation
    assert operations.keyed("gated", "k") is operation
    await asyncio.sleep(0)
    seen = operation.revision
    waiting = asyncio.create_task(operations.wait(operation.id, after=seen, timeout=5))
    await asyncio.sleep(0.05)
    assert not waiting.done()  # Nothing changed yet.
    gate.set()
    assert (await waiting).revision > seen


async def test_an_operation_that_just_ended_is_kept_however_long_it_ran():
    operations = Operations(keep=2)
    gate = asyncio.Event()
    long = operations.start("long", lambda progress: gate.wait())
    for index in range(3):
        quick = operations.start(f"quick{index}", lambda progress: asyncio.sleep(0))
        await operations.settled(quick)
    gate.set()
    await operations.settled(long)
    # Listed newest first; the ones ended longest ago are forgotten.
    assert [o.kind for o in operations.recent()] == ["quick2", "long"]
    assert operations.get(long.id) is long


async def test_a_canceled_command_is_stopped_with_sigint_and_its_output_kept():
    # Answers SIGINT with JSON, as config check and doctor do.
    script = (
        "import json, signal, sys, time\n"
        "def stop(*_):\n"
        "    print(json.dumps({'interrupted': True, 'key': 'sk-not-shown'})); sys.exit(130)\n"
        "signal.signal(signal.SIGINT, stop)\n"
        "print('started', file=sys.stderr, flush=True)\n"
        "time.sleep(60)\n"
    )
    scrub = lambda text: text.replace("sk-not-shown", "[redacted]")  # noqa: E731
    running = asyncio.create_task(
        run_command([sys.executable, "-c", script], environ={}, scrub=scrub, grace=10)
    )
    await asyncio.sleep(1.0)
    running.cancel()
    finished = await running
    assert finished.canceled and finished.code == 130
    assert finished.output == {"interrupted": True, "key": "[redacted]"}
    assert finished.log == ("started",)


async def test_a_command_deaf_to_sigint_is_killed_past_its_grace():
    script = "import signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\ntime.sleep(60)\n"
    running = asyncio.create_task(
        run_command([sys.executable, "-c", script], environ={}, scrub=str, grace=0.5)
    )
    await asyncio.sleep(0.5)
    running.cancel()
    finished = await asyncio.wait_for(running, 10)
    assert finished.canceled and finished.code < 0  # Killed
    assert finished.output is None


async def test_a_canceled_command_is_reaped_even_when_canceled_again_while_it_stops(tmp_path):
    # Slow to answer SIGINT: the Host closes (a second cancellation) while it is being stopped.
    marker = tmp_path / "pid"
    script = (
        "import os, signal, sys, time\n"
        f"open({str(marker)!r}, 'w').write(str(os.getpid()))\n"
        "def stop(*_):\n"
        "    time.sleep(1.0); sys.exit(130)\n"
        "signal.signal(signal.SIGINT, stop)\n"
        "time.sleep(60)\n"
    )
    operations = Operations()

    async def work(progress):
        finished = await run_command([sys.executable, "-c", script], environ={}, scrub=str)
        raise ManagementError("canceled", "Stopped", result={"code": finished.code})

    operation = operations.start("command", work)
    while not marker.exists() or not marker.read_text():
        await asyncio.sleep(0.05)
    pid = int(marker.read_text())
    operations.cancel(OWNER, operation.id)
    await asyncio.sleep(0.2)  # Its SIGINT sent; it is still stopping
    await operations.aclose()  # The second cancellation

    assert operation.state == OperationState.CANCELED
    with pytest.raises(ProcessLookupError):  # Reaped, not merely signaled
        os.kill(pid, 0)
