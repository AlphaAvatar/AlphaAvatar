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
"""The handover: an installer hands an upgrade to the target build's own code.

    <prefix>/versions/<target>/bin/alphaavatar upgrade --continue FD
    <prefix>/versions/<target>/bin/alphaavatar upgrade --recover FD

The installer (``alphaavatar upgrade`` of the build current runs, or the target's install.sh)
has the target's base unpacked and checked under the installation's lock. It starts the
target's command with the lock's descriptor inherited and the handover document on FD, a pipe
it wrote and closed: JSON (``Handover``, ``Recovery``), with no credential in it, nothing of it
in argv. The target's executor plans, installs, checks and switches with its own code; the
installer waits, passes a signal it alone was sent to the executor, and once it has ended says
what its result file holds. A build declares the revision of this contract in its manifest
(``handover``); an installer refuses a target that declares none, or another than its own.

    <prefix>/.upgrades/<transaction>.json

The executor records its transaction (``Transaction``) before it changes anything, and each
thing it makes before it appears; it removes the record once it has switched or rolled back,
as its last step. A record left while nobody holds the lock is a transaction whose executor is
gone: whoever takes the lock next has the target's own code recover it before anything else.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import signal
import stat
import subprocess
import sys
import tempfile
from contextlib import suppress
from typing import TYPE_CHECKING, Any

from alphaavatar.host.tools.setup.environment import SIGNALS, SetupError

from .schemas import Recovery, Transaction

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path

HANDOVER = 1  # This contract's revision: what a manifest's ``handover`` declares.
TRANSACTIONS = ".upgrades"  # <prefix>/.upgrades/<transaction>.json
_TRANSACTION = re.compile(r"[0-9a-f]{32}")


def lock_handed(prefix: Path, descriptor: int) -> None:
    """``descriptor`` is ``<prefix>/.install.lock`` itself, held: the file, no link to it, and a
    lock no other installation holds. Taking it again through the same open file changes
    nothing; a descriptor of another file, or of the lock another run holds, is refused."""
    path = prefix / ".install.lock"
    try:
        held, found = os.fstat(descriptor), os.lstat(path)
    except OSError:
        raise SetupError(f"The descriptor handed over is not {path}") from None
    if not (
        stat.S_ISREG(held.st_mode)
        and stat.S_ISREG(found.st_mode)
        and (held.st_dev, held.st_ino) == (found.st_dev, found.st_ino)
    ):
        raise SetupError(f"The descriptor handed over is not {path}")

    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SetupError(f"Another installation holds {path}, not the one handing over") from None


"""Transaction records"""


def _transaction_path(prefix: Path, transaction: str) -> Path:
    if not _TRANSACTION.fullmatch(transaction):
        raise SetupError(f"{transaction!r} names no upgrade transaction")
    return prefix / TRANSACTIONS / f"{transaction}.json"


def write_transaction(prefix: Path, record: Transaction) -> None:
    """The record in place whole, on disk before this returns: written aside, synced, renamed
    over the last, the directory synced."""
    path = _transaction_path(prefix, record.id)
    path.parent.mkdir(exist_ok=True)
    descriptor, aside = tempfile.mkstemp(prefix=f".{record.id}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(record.document(), stream, indent=1)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(aside, path)
    except BaseException:
        with suppress(OSError):
            os.unlink(aside)
        raise
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def read_transaction(prefix: Path, transaction: str) -> Transaction:
    path = _transaction_path(prefix, transaction)
    try:
        return Transaction.read(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        raise SetupError(f"{path} is not an upgrade's record; left as it is") from None


def drop_transaction(prefix: Path, transaction: str) -> None:
    """The record gone, and its directory with the last of them."""
    path = _transaction_path(prefix, transaction)
    path.unlink(missing_ok=True)
    with suppress(OSError):
        path.parent.rmdir()


def transactions(prefix: Path) -> list[Transaction]:
    """The records upgrades left unfinished in ``prefix``, oldest first."""
    directory = prefix / TRANSACTIONS
    found = sorted(directory.glob("*.json"), key=lambda path: path.stat().st_mtime)
    return [read_transaction(prefix, path.stem) for path in found if path.is_file()]


"""Running the target's executor"""


def _document(document: Mapping[str, Any]) -> int:
    """A pipe holding ``document``, written and closed: its reading end, for the executor."""
    reading, writing = os.pipe()
    with os.fdopen(writing, "w", encoding="utf-8") as stream:
        json.dump(document, stream)
    return reading


def run_executor(
    base: Path, action: str, document: Mapping[str, Any], lock: int, environ: Mapping[str, str]
) -> int:
    """``<base>/bin/alphaavatar upgrade --<action> FD``, the lock and the document inherited,
    from /: its exit status, negative for the signal that ended it. While it runs, a signal this
    process receives goes on to it, and nothing here acts on it: a Ctrl-C, which reaches both,
    the executor takes once."""
    sys.stdout.flush()
    sys.stderr.flush()
    reading = _document(document)
    try:
        process = subprocess.Popen(
            [base / "bin" / "alphaavatar", "upgrade", f"--{action}", str(reading)],
            cwd="/",
            env=dict(environ),
            pass_fds=(lock, reading),
        )
    finally:
        os.close(reading)

    def passed(signum: int, frame: object) -> None:
        with suppress(ProcessLookupError):
            process.send_signal(signum)

    handlers = {signum: signal.signal(signum, passed) for signum in SIGNALS}
    try:
        return process.wait()
    finally:
        for signum, handler in handlers.items():
            signal.signal(signum, handler)


def received(descriptor: int) -> Any:
    """The handover document on ``descriptor``, read whole, of this contract's revision."""
    try:
        with os.fdopen(descriptor, encoding="utf-8") as stream:
            document = json.load(stream)
    except (OSError, ValueError):
        raise SetupError("Nothing was handed over: no handover document") from None
    revision = document.get("revision") if isinstance(document, dict) else None
    if revision != HANDOVER:
        raise SetupError(
            f"The handover is of revision {revision}; AlphaAvatar's executor here takes {HANDOVER}"
        )
    return document


def recover_unfinished(prefix: Path, lock: int, environ: Mapping[str, str]) -> None:
    """Each transaction an executor left: recovered by its target's own code, given the lock
    this run holds; one whose target's base is gone left nothing it could finish. One that is
    not recovered stops this run, its record kept."""
    for record in transactions(prefix):
        base = prefix / "versions" / record.target
        if not (base / "bin" / "alphaavatar").is_file():
            drop_transaction(prefix, record.id)
            continue

        if record.revision != HANDOVER:
            raise SetupError(
                f"An upgrade to AlphaAvatar {record.target} was left unfinished, by handover "
                f"revision {record.revision}; install AlphaAvatar {record.target} again with its "
                "own install.sh, which recovers it"
            )

        recovery = Recovery(HANDOVER, record.id, prefix, lock)
        code = run_executor(base, "recover", recovery.document(), lock, environ)
        if code != 0:
            raise SetupError(
                f"An upgrade to AlphaAvatar {record.target} was left unfinished and its "
                f"recovery failed (exit {code}); {_transaction_path(prefix, record.id)} stays"
            )
