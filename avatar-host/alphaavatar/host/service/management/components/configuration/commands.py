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
"""The CLI commands the management service runs for its operations, each in a child process
of its own: ``config check`` and ``doctor``, as a person would run them.

A child gets the environment the Host started with, never the one an Avatar run filled with
credentials, so it reads the .env file and the stored credentials as they are now. It runs in
a session of its own, so the terminal's Ctrl+C reaches the Host alone, which then stops it as
an operation is canceled: SIGINT first, which these commands answer with what they finished,
then, past a grace period, SIGKILL to its whole process group.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
from collections import deque
from typing import TYPE_CHECKING, Any

from alphaavatar.core.cleanup import wait_for_cleanup

from ...errors import ManagementError
from .schemas import Finished

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from ..operations import Progress

# What one command may print, a report being far smaller; what of its stderr is kept.
MAX_OUTPUT = 32 * 1024 * 1024
LOG_LINES = 200
LOG_LINE_CHARS = 1000


async def _read_output(stream: asyncio.StreamReader) -> bytes:
    """What a command prints, to its end: every chunk, as one read returns only what has
    arrived. Past ``MAX_OUTPUT`` the rest is read and dropped, so the command never waits on a
    full pipe; what is kept is then no JSON, and refused as such."""
    chunks: list[bytes] = []
    kept = 0
    while chunk := await stream.read(64 * 1024):
        if kept < MAX_OUTPUT:
            chunks.append(chunk[: MAX_OUTPUT - kept])
            kept += len(chunks[-1])
    return b"".join(chunks)


async def _read_reports(
    stream: asyncio.StreamReader,
    reports: Callable[[dict[str, Any]], None],
    scrub: Callable[[str], str],
) -> bytes:
    """A command reporting as it goes, one JSON line each: each line but its answer (``result``
    or ``error``) heard by ``reports``, scrubbed; the answer, the last one, as what it printed.
    A line that is no JSON object is what it printed, refused as such."""
    answer = b""
    while line := await stream.readline():
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            parsed = None
        if not isinstance(parsed, dict):
            answer = line
        elif "result" in parsed or "error" in parsed:
            answer = line
        else:
            reports(scrubbed(parsed, scrub))
    return answer


async def _read_log(
    stream: asyncio.StreamReader, lines: deque[str], scrub: Callable[[str], str]
) -> None:
    """Keep the last lines of ``stream``, each scrubbed and bounded, until it ends."""
    while line := await stream.readline():
        text = line.decode("utf-8", errors="replace").rstrip("\n")
        lines.append(scrub(text)[:LOG_LINE_CHARS])


async def _stop(process: asyncio.subprocess.Process, grace: float) -> None:
    """SIGINT, which the command answers by finishing; SIGKILL to its group past ``grace``."""
    with contextlib.suppress(ProcessLookupError):
        process.send_signal(signal.SIGINT)
    try:
        await asyncio.wait_for(asyncio.shield(process.wait()), grace)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        await process.wait()


def command(*arguments: str) -> list[str]:
    """The Host CLI with ``arguments``, run by the Python the Host's children run with
    (``interpreter``): in an installation, the packages current holds."""
    from alphaavatar.host.tools.setup.environment import interpreter

    return [interpreter(), "-m", "alphaavatar.host.main", *arguments]


def configuration_arguments(target: str | None, overrides: Sequence[str]) -> list[str]:
    """A command's configuration as the CLI takes it: the bundle or file, then KEY=VALUE."""
    return [*([target] if target is not None else []), *overrides]


def scrubbed(value: Any, scrub: Callable[[str], str]) -> Any:
    """``value``, parsed JSON, with each of its strings scrubbed: its structure stays."""
    if isinstance(value, str):
        return scrub(value)
    if isinstance(value, dict):
        return {key: scrubbed(item, scrub) for key, item in value.items()}
    if isinstance(value, list):
        return [scrubbed(item, scrub) for item in value]
    return value


async def _write(stream: asyncio.StreamWriter, data: bytes) -> None:
    """``data`` to a command's stdin, then its end; one that stopped reading is not waited on."""
    with contextlib.suppress(BrokenPipeError, ConnectionResetError):
        stream.write(data)
        await stream.drain()
    stream.close()


def setup_command(tool: str) -> tuple[str, ...]:
    """Setup's ``tools.setup.<tool>`` (``describe``, its reading of a bundle or of what a file's
    settings are; ``additional``, what a bundle needs installed, installed), run by the Python
    the Host's children run with (``interpreter``): in an installation, the packages current
    holds, those installed since this Host began among them."""
    from alphaavatar.host.tools.setup.environment import interpreter

    return (interpreter(), "-m", f"alphaavatar.host.tools.setup.{tool}")


async def run_command(
    arguments: Sequence[str],
    *,
    environ: Mapping[str, str],
    scrub: Callable[[str], str],
    progress: Progress | None = None,
    grace: float = 30.0,
    request: bytes | None = None,
    reports: Callable[[dict[str, Any]], None] | None = None,
) -> Finished:
    """Run ``arguments`` (``command``) to its end, ``request`` its stdin if given. Canceled, it
    stops the command and returns what the command said by then, ``canceled`` set, rather than
    raising: a diagnosis keeps what it finished. Canceled again meanwhile, it raises, once the
    command is reaped. The command prints JSON or nothing; with ``reports``, a JSON line for each
    report as it goes, which ``reports`` hears, then its answer (``_read_reports``)."""
    process = await asyncio.create_subprocess_exec(
        *arguments,
        stdin=asyncio.subprocess.DEVNULL if request is None else asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=dict(environ),
        start_new_session=True,
        limit=MAX_OUTPUT,
    )

    # Both streams are read to their ends, and the request written; a cancellation stops the
    # command, never the reading.
    assert process.stdout is not None and process.stderr is not None
    lines: deque[str] = deque(maxlen=LOG_LINES)
    reading = asyncio.gather(
        _read_output(process.stdout)
        if reports is None
        else _read_reports(process.stdout, reports, scrub),
        _read_log(process.stderr, lines, scrub),
        *([] if request is None or process.stdin is None else [_write(process.stdin, request)]),
    )

    async def stopped() -> list[Any]:
        await _stop(process, grace)
        return await reading

    # Stopping and reaping the command run in a task of their own, which a second cancellation
    # (the Host closing as a canceled command stops) waits for rather than interrupts.
    canceled = False
    try:
        output, *_ = await asyncio.shield(reading)
        await process.wait()
    except asyncio.CancelledError:
        canceled = True
        if progress is not None:
            progress.phase("stopping")
        output, *_ = await wait_for_cleanup(asyncio.create_task(stopped()))
    except BaseException:
        await wait_for_cleanup(asyncio.create_task(stopped()))
        raise

    text = output.decode("utf-8", errors="replace") if output else ""
    try:
        parsed = json.loads(text) if text.strip() else None
    except json.JSONDecodeError:
        raise ManagementError(
            "command_output", "The command printed something other than JSON"
        ) from None
    assert process.returncode is not None
    return Finished(process.returncode, scrubbed(parsed, scrub), tuple(lines), canceled)


async def check_configuration(
    target: str | None,
    overrides: Sequence[str],
    *,
    credentials: bool,
    reach: bool = False,
    keep: Sequence[str] = (),
    environ: Mapping[str, str],
    scrub: Callable[[str], str],
    progress: Progress,
) -> dict[str, Any]:
    """``config check --report`` (``--credentials``, ``--reach`` and ``--keep`` as asked): each
    of its checks heard as it changes (``progress``), then
    its answer, valid or not, with every check as it ended; a check that could not run fails
    the operation."""

    def reported(line: dict[str, Any]) -> None:
        if isinstance(checks := line.get("checks"), dict) and isinstance(checks.get("total"), int):
            progress.checks_total(checks["total"])
        elif isinstance(item := line.get("check"), dict):
            progress.check(item)

    progress.phase("checking")
    finished = await run_command(
        command(
            "config",
            "check",
            *configuration_arguments(target, overrides),
            "--report",
            *(["--credentials"] if credentials else []),
            *(["--reach"] if reach else []),
            *(argument for check in keep for argument in ("--keep", check)),
        ),
        environ=environ,
        scrub=scrub,
        progress=progress,
        reports=reported,
    )
    if finished.canceled:
        raise ManagementError("canceled", "The check was stopped")
    answer = finished.output.get("result") if isinstance(finished.output, dict) else None
    if finished.code not in (0, 2) or not isinstance(answer, dict):
        message = f"config check ended with exit code {finished.code}"
        raise ManagementError("command_failed", message, result={"log": list(finished.log)})
    return {"exit_code": finished.code, "check": answer}


async def diagnose(
    target: str | None,
    overrides: Sequence[str],
    *,
    metrics: bool,
    rounds: int,
    authorize: bool,
    environ: Mapping[str, str],
    scrub: Callable[[str], str],
    progress: Progress,
) -> dict[str, Any]:
    """``doctor --json``: its report, whatever the checks found. ``authorize`` is a person's
    consent to the runtime diagnosis, which no terminal asks for here: without it, and without
    the configuration's own (``host.doctor.external_services``), only the static checks run.
    Canceled, the report of what finished stays the operation's result."""
    arguments = configuration_arguments(target, overrides)
    if authorize:
        arguments.append("host.doctor.external_services=true")
    flags = ["--json", "--rounds", str(rounds), *([] if metrics else ["--no-metrics"])]

    progress.phase("diagnosing")
    finished = await run_command(
        command("doctor", *arguments, *flags), environ=environ, scrub=scrub, progress=progress
    )
    if not isinstance(finished.output, dict):
        message = f"Doctor ended with exit code {finished.code} and no report"
        raise ManagementError("command_failed", message, result={"log": list(finished.log)})

    result = {"exit_code": finished.code, "report": finished.output}
    if finished.canceled:
        raise ManagementError("canceled", "The diagnosis was stopped", result=result)
    return result
