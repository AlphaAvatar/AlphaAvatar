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

A running Host holds an exclusive lock on ``run/host.lock`` for its whole life and names its
socket in ``run/host.json``. The lock, not the file, says whether one runs: a file a killed
Host left names nothing, and is replaced by the next.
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

if TYPE_CHECKING:
    from collections.abc import Iterator

    from alphaavatar.host.workspace import ApplicationPaths

RUN_FILE = "host.json"
LOCK_FILE = "host.lock"


class HostUnavailable(Exception):
    """No Host answers for this application home, or it stopped answering."""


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
def lock_file(paths: ApplicationPaths) -> Iterator[int]:
    """The Host lock's descriptor, the file made private and never removed: removing it while
    another process waits on it would let two Hosts run."""
    paths.run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor = os.open(
        paths.run_dir / LOCK_FILE, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW, 0o600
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


def running_host(paths: ApplicationPaths, *, wait: float = 5.0) -> dict[str, Any] | None:
    """The run file of the Host running for ``paths``, or None when none runs. A Host that
    holds the lock but has not named its own socket yet is waited for, ``wait`` seconds at
    most; a file an earlier Host left is never taken for it."""
    if not (paths.run_dir / LOCK_FILE).exists():
        return None

    deadline = time.monotonic() + wait
    with lock_file(paths) as descriptor:
        while locked(descriptor):
            try:
                found = json.loads((paths.run_dir / RUN_FILE).read_text(encoding="utf-8"))
                if _current(found):
                    return found
            except (OSError, ValueError):
                pass
            if time.monotonic() >= deadline:
                raise HostUnavailable("A Host holds this home's lock but names no socket")

            time.sleep(0.1)
    return None


class HostClient:
    """Requests to a running Host's management API through its local socket."""

    def __init__(self, socket_path: str, *, timeout: float = 75.0) -> None:
        self._path, self._timeout = socket_path, timeout

    @classmethod
    def for_home(cls, paths: ApplicationPaths) -> HostClient | None:
        """A client of the Host running for ``paths``, or None when none runs."""
        found = running_host(paths)
        return cls(str(found["socket"])) if found is not None else None

    def call(self, method: str, path: str, body: Any = None) -> tuple[int, dict[str, Any]]:
        """The status and JSON answer of one request; ``HostUnavailable`` if none comes."""
        connection = _LocalConnection(self._path, self._timeout)
        try:
            data = None if body is None else json.dumps(body).encode("utf-8")
            headers = {"Content-Type": "application/json"} if data is not None else {}
            connection.request(method, path, body=data, headers=headers)
            response = connection.getresponse()
            text = response.read().decode("utf-8")
        except (OSError, http.client.HTTPException) as error:
            raise HostUnavailable(f"The Host does not answer: {error}") from None
        finally:
            connection.close()
        try:
            answer = json.loads(text) if text else {}
        except ValueError:
            raise HostUnavailable("The Host answered something other than JSON") from None
        return response.status, answer

    def settle(self, operation: dict[str, Any], *, on_change: Any = None) -> dict[str, Any]:
        """The operation once it ends, waiting on the Host; ``on_change`` sees each change."""
        while operation["state"] not in ("succeeded", "failed", "canceled"):
            path = f"/v1/operations/{operation['id']}?wait=30&after={operation['revision']}"
            status, answer = self.call("GET", path)
            if status != 200:
                raise HostUnavailable(answer.get("error", {}).get("message", f"HTTP {status}"))

            if answer["operation"]["revision"] != operation["revision"] and on_change:
                on_change(answer["operation"])
            operation = answer["operation"]
        return operation
