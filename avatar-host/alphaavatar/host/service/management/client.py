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
"""How the CLI finds the Host running for an application home and talks to it, through its
local socket, as the Host's own user.

A running Host holds an exclusive lock on ``run/host/host.lock`` for its whole life and names its
socket in ``run/host/host.json``. The lock, not the file, says whether one runs: a file a killed
Host left names nothing, and is replaced by the next. A Host of an earlier layout (one still
running from before an upgrade) holds ``run/host.lock`` and names its socket in ``run/host.json``:
it is found there too (``layout``).

The CLI is a client like any other: each request carries its release version and protocol
revision, and a Host of another (one still running from before an upgrade) refuses it. The CLI
then says which is older and what to do, never sends the request another way.
"""

from __future__ import annotations

import contextlib
import errno
import fcntl
import http.client
import json
import os
import socket
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

from alphaavatar.host.version import __version__

from .api.compatibility import relation
from .api.contract import HELLO, PROTOCOL_HEADER, VERSION_HEADER, protocol

if TYPE_CHECKING:
    from collections.abc import Iterator

    from alphaavatar.host.workspace.schemas import ApplicationPaths

RUN_FILE = "host.json"
LOCK_FILE = "host.lock"
# An operation's terminal states; ``interrupted``: the Host stopped under it without settling it.
ENDED = ("succeeded", "failed", "canceled", "interrupted")


class HostUnavailable(Exception):
    """No Host answers for this application home, or it stopped answering."""


class HostIncompatible(Exception):
    """The running Host is of another release version or protocol revision than this CLI, or
    does not say which (one from before ``/hello``): what to do, said as the CLI's user does it."""

    def __init__(self, host: tuple[str, str] | None) -> None:
        self.host = host
        here = __version__
        if host is None:
            said = (
                f"The running Host does not say its version: it predates this CLI ({here}). "
                "Stop it (alphaavatar host stop) and start it again from this version"
            )
        else:
            found = relation(host=host, client=(here, protocol()))
            if found == "client_older":
                said = (
                    f"The running Host is {host[0]}, newer than this CLI ({here}): use the CLI "
                    f"of {host[0]}, or upgrade this one"
                )
            elif found == "protocol_differs":
                said = (
                    f"The running Host and this CLI are both {here} but built from different "
                    f"sources (protocol {host[1]}, this CLI {protocol()}): stop it (alphaavatar "
                    "host stop) and start it again from this build"
                )
            else:
                said = (
                    f"The running Host is {host[0]}, older than this CLI ({here}): stop it "
                    "(alphaavatar host stop) and start it again from this version"
                )
        super().__init__(said)


class _LocalConnection(http.client.HTTPConnection):
    """HTTP over the Host's Unix socket."""

    def __init__(self, path: str, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self._path)


@contextlib.contextmanager
def lock_file(run_dir: Path) -> Iterator[int]:
    """The Host lock's descriptor in ``run_dir``, the file made private and never removed:
    removing it while another process waits on it would let two Hosts run."""
    run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor = os.open(
        run_dir / LOCK_FILE, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW, 0o600
    )
    try:
        yield descriptor
    finally:
        os.close(descriptor)


def locked(descriptor: int) -> bool:
    """Whether a Host holds the lock: probed with a shared lock, released at once."""
    try:
        fcntl.flock(descriptor, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except OSError as error:
        if error.errno in (errno.EWOULDBLOCK, errno.EAGAIN):
            return True
        raise
    fcntl.flock(descriptor, fcntl.LOCK_UN)
    return False


def _current(found: Any) -> bool:
    """Whether a run file is the running Host's: its process alive, its socket there. One a
    killed Host left names neither, until the Host starting now replaces it."""
    if (
        not isinstance(found, dict)
        or not found.get("socket")
        or not isinstance(found.get("pid"), int)
    ):
        return False

    try:
        os.kill(found["pid"], 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass  # Alive, another user's: its socket says the rest.
    return Path(found["socket"]).is_socket()


def _running_in(run_dir: Path, wait: float) -> dict[str, Any] | None:
    if not (run_dir / LOCK_FILE).exists():
        return None

    deadline = time.monotonic() + wait
    with lock_file(run_dir) as descriptor:
        while locked(descriptor):
            try:
                found = json.loads((run_dir / RUN_FILE).read_text(encoding="utf-8"))
                if _current(found):
                    return found
            except (OSError, ValueError):
                pass
            if time.monotonic() >= deadline:
                raise HostUnavailable("A Host holds this home's lock but names no socket")

            time.sleep(0.1)
    return None


def running_host(paths: ApplicationPaths, *, wait: float = 5.0) -> dict[str, Any] | None:
    """The run file of the Host running for ``paths``, or None when none runs: in its place
    now, or an earlier layout's (one running from before an upgrade). A Host that holds the
    lock but has not named its own socket yet is waited for, ``wait`` seconds at most; a file
    an earlier Host left is never taken for it."""
    found = _running_in(paths.host.run_dir, wait)
    return found if found is not None else _running_in(paths.run_dir, wait)


class HostClient:
    """Requests to a running Host's management API through its local socket."""

    def __init__(self, socket_path: str, *, timeout: float = 75.0) -> None:
        self._path, self._timeout = socket_path, timeout

    @classmethod
    def for_home(cls, paths: ApplicationPaths) -> HostClient | None:
        """A client of the Host running for ``paths``, or None when none runs."""
        found = running_host(paths)
        return cls(str(found["socket"])) if found is not None else None

    def _exchange(self, method: str, path: str, body: Any = None) -> tuple[int, str]:
        connection = _LocalConnection(self._path, self._timeout)
        try:
            # Every change is JSON: one of no fields sends {}.
            if body is None and method in ("POST", "PUT", "PATCH", "DELETE"):
                body = {}
            data = None if body is None else json.dumps(body).encode("utf-8")
            headers = {VERSION_HEADER: __version__, PROTOCOL_HEADER: protocol()}
            if data is not None:
                headers["Content-Type"] = "application/json"
            connection.request(method, path, body=data, headers=headers)
            response = connection.getresponse()
            return response.status, response.read().decode("utf-8")
        except (OSError, http.client.HTTPException) as error:
            raise HostUnavailable(f"The Host does not answer: {error}") from None
        finally:
            connection.close()

    def _versions(self) -> tuple[str, str] | None:
        """The running Host's release version and protocol revision, as ``/hello`` says them;
        None when it says neither."""
        status, text = self._exchange("GET", HELLO)
        try:
            found = json.loads(text)
            version, revision = found["version"], found["protocol"]
        except (ValueError, TypeError, KeyError):
            return None
        if status != 200 or not isinstance(version, str) or not isinstance(revision, str):
            return None
        return version, revision

    def call(self, method: str, path: str, body: Any = None) -> tuple[int, dict[str, Any]]:
        """The status and JSON answer of one request: ``HostUnavailable`` if none comes,
        ``HostIncompatible`` if the Host is of another version or protocol."""
        status, text = self._exchange(method, path, body)
        try:
            answer = json.loads(text) if text else {}
        except ValueError:
            answer = None
        if status == 426 and isinstance(answer, dict):
            details = (answer.get("error") or {}).get("details") or {}
            host = details.get("host") or {}
            if isinstance(host.get("version"), str) and isinstance(host.get("protocol"), str):
                raise HostIncompatible((host["version"], host["protocol"]))
        if isinstance(answer, dict):
            return status, answer

        # Not the API's answer: a Host of another version answers another way, if at all.
        found = self._versions()
        if found is None or found != (__version__, protocol()):
            raise HostIncompatible(found)
        raise HostUnavailable("The Host answered something other than JSON")

    def settle(self, operation: dict[str, Any], *, on_change: Any = None) -> dict[str, Any]:
        """The operation once it ends, waiting on the Host; ``on_change`` sees each change."""
        while operation["state"] not in ENDED:
            path = f"/api/operations/{operation['id']}?wait=30&after={operation['revision']}"
            status, answer = self.call("GET", path)
            if status != 200:
                raise HostUnavailable(answer.get("error", {}).get("message", f"HTTP {status}"))

            if answer["operation"]["revision"] != operation["revision"] and on_change:
                on_change(answer["operation"])
            operation = answer["operation"]
        return operation
