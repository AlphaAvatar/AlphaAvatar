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

import asyncio
import contextlib
import hashlib
import os
import platform
import tarfile
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING

from alphaavatar.host.configs.credentials.sign_in import SignInError
from alphaavatar.host.configs.enums import SessionState

from .release import BUILDS, LINK, RELEASE, VERSION

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Mapping

FETCH_TIMEOUT = 300.0  # The archive is about 40 MB
CHUNK = 1 << 20  # Read, hashed and written a MiB at a time
COMMAND_TIMEOUT = 60.0  # Each command but the sign-in, which waits for the person


def build_of(system: str | None = None, machine: str | None = None) -> str | None:
    """This computer's release build (``linux_amd64``…), None where the CLI has none."""
    systems = {"Darwin": "darwin", "Linux": "linux"}
    machines = {"x86_64": "amd64", "amd64": "amd64", "arm64": "arm64", "aarch64": "arm64"}
    name = systems.get(system or platform.system())
    arch = machines.get((machine or platform.machine()).lower())
    return f"{name}_{arch}" if name is not None and arch is not None else None


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


async def _downloaded(url: str, path: Path) -> str:
    """``url`` streamed to ``path``, hashed as it arrives: its SHA-256."""
    import aiohttp

    digest = hashlib.sha256()
    timeout = aiohttp.ClientTimeout(total=FETCH_TIMEOUT)
    async with aiohttp.ClientSession(timeout=timeout) as client, client.get(url) as answer:
        answer.raise_for_status()
        with path.open("wb") as stream:
            async for chunk in answer.content.iter_chunked(CHUNK):
                digest.update(chunk)
                await asyncio.to_thread(stream.write, chunk)
    return digest.hexdigest()


def _extracted(archive: Path, binary: Path) -> str:
    """The archive's ``lk``, a regular file, extracted to ``binary`` (mode 755, synced): its
    SHA-256. Blocking: run off the event loop."""
    with tarfile.open(archive, mode="r:gz") as opened:
        member = opened.getmember("lk")
        if not member.isfile():
            raise KeyError("lk")
        source = opened.extractfile(member)
        assert source is not None
        digest = hashlib.sha256()
        with binary.open("wb") as stream:
            while chunk := source.read(CHUNK):
                digest.update(chunk)
                stream.write(chunk)
            stream.flush()
            os.fsync(stream.fileno())
    os.chmod(binary, 0o755)
    return digest.hexdigest()


def _removed(folder: Path) -> None:
    import shutil

    shutil.rmtree(folder, ignore_errors=True)


class PinnedCLI:
    """The LiveKit CLI at its pinned release, kept in the Host's cache (``<downloads>/livekit-
    cli/<version>/<build>/lk``): fetched once from the release for this computer's build,
    streamed to the disk and hashed as it arrives, its archive and its binary each checked
    against the SHA-256 pinned before it is kept, and a binary kept checked again each time it is
    taken. Nothing else is ever run in its place; every step is off the event loop."""

    def __init__(
        self,
        directory: Path,
        *,
        build: str | None = None,
        builds: Mapping[str, tuple[str, str]] = BUILDS,
        fetch: Callable[[str, Path], Awaitable[str]] = _downloaded,
        release: str = RELEASE,
    ) -> None:
        # Where the binaries are kept, the build this computer takes and the hashes pinned for
        # each, and how an archive is fetched (from ``release``, its SHA-256 as it arrived).
        self._directory = directory
        self._build = build if build is not None else build_of()
        self._builds, self._fetch, self._release = builds, fetch, release

    def unavailable(self) -> str | None:
        """Why the CLI cannot run here (no pinned build for this computer); None: it can."""
        if self._build is None or self._build not in self._builds:
            return f"LiveKit CLI {VERSION} has no release build for this computer"
        return None

    async def path(self) -> Path:
        """The binary, checked: kept, or fetched and kept now. Refused, with nothing run, where
        none can be had or what was had is not the pinned one (``cli_unavailable``)."""
        if (reason := self.unavailable()) is not None:
            raise SignInError("cli_unavailable", reason)
        build = self._build
        assert build is not None
        archive_sha, binary_sha = self._builds[build]
        path = self._directory / VERSION / build / "lk"
        try:
            if await asyncio.to_thread(_file_sha256, path) == binary_sha:
                return path
        except OSError:
            pass  # None kept

        await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
        folder = await asyncio.to_thread(tempfile.mkdtemp, dir=path.parent, prefix=".fetch-")
        archive, binary = Path(folder) / "archive.tar.gz", Path(folder) / "lk"
        try:
            url = self._release.format(version=VERSION, build=build)
            try:
                fetched = await self._fetch(url, archive)
            except Exception as error:
                message = f"Cannot download LiveKit CLI {VERSION}: {type(error).__name__}"
                raise SignInError("cli_unavailable", message) from None
            if fetched != archive_sha:
                message = f"LiveKit CLI {VERSION} downloaded is not the pinned release"
                raise SignInError("cli_unavailable", message)
            try:
                extracted = await asyncio.to_thread(_extracted, archive, binary)
            except (KeyError, OSError, tarfile.TarError):
                message = f"LiveKit CLI {VERSION}'s archive holds no lk"
                raise SignInError("cli_unavailable", message) from None
            if extracted != binary_sha:
                raise SignInError("cli_unavailable", f"LiveKit CLI {VERSION}'s lk is not pinned")
            await asyncio.to_thread(os.replace, binary, path)
            return path
        finally:
            await asyncio.to_thread(_removed, Path(folder))


class CLIHome:
    """One sign-in's LiveKit CLI, in its own home: every command runs there, with no terminal and
    an environment of its own (none of the Host's variables, so no ``LIVEKIT_*`` of it, and a
    ``PATH`` to an empty directory, so the CLI opens no browser on the Host: the person opens the
    link on their own device). Its session is the home's config file alone; nothing of anyone
    else's CLI login is read, written or signed out. What a command prints is read here, never
    logged: it can hold a key's secret."""

    def __init__(self, binary: Path, home: Path) -> None:
        self._binary, self._home = binary, home

    @property
    def home(self) -> Path:
        return self._home

    def environment(self) -> dict[str, str]:
        home = str(self._home)
        empty = self._home / "bin"
        for directory in (empty, self._home / "tmp", self._home / ".config", self._home / ".cache"):
            directory.mkdir(mode=0o700, exist_ok=True)
        return {
            "HOME": home,
            "PATH": str(empty),
            "TMPDIR": str(self._home / "tmp"),
            "XDG_CONFIG_HOME": str(self._home / ".config"),
            "XDG_CACHE_HOME": str(self._home / ".cache"),
            "LANG": "en_US.UTF-8",
            "NO_COLOR": "1",
            "LK_NO_SKILLS_PROMPT": "1",
        }

    def config(self) -> Path:
        return self._home / ".livekit" / "cli-config.yaml"

    def _loaded(self) -> object:
        """The config as read: None where there is none (or it is empty); raises ``OSError`` or
        ``yaml.YAMLError`` where it cannot be read."""
        import yaml

        try:
            text = self.config().read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        return yaml.safe_load(text)

    def _user(self) -> dict[str, object]:
        """The signed-in user the config holds (its default, else its only one); {} for none,
        or where it cannot be read: who signed in is shown, never relied on."""
        import yaml

        try:
            loaded = self._loaded()
        except (OSError, yaml.YAMLError):
            return {}
        users = loaded.get("users") if isinstance(loaded, dict) else None
        if not isinstance(users, list):
            return {}
        default = loaded.get("default_user")
        found = [user for user in users if isinstance(user, dict)]
        chosen = [user for user in found if default in (user.get("id"), user.get("email"))]
        return (chosen or found or [{}])[0]

    def state(self) -> SessionState:
        """What the home holds: a user's session token (present); no config, an empty one, or
        users none of whom holds one (absent); or a config that cannot be read or understood
        (unreadable), never taken for none: the session it may hold is still to sign out."""
        import yaml

        try:
            loaded = self._loaded()
        except (OSError, yaml.YAMLError):
            return SessionState.UNREADABLE
        if loaded is None:
            return SessionState.ABSENT
        users = loaded.get("users") if isinstance(loaded, dict) else ()
        if not isinstance(users, list) or not all(isinstance(user, dict) for user in users):
            return SessionState.UNREADABLE
        tokens = [user.get("session_token") for user in users]
        if any(isinstance(token, str) and token != "" for token in tokens):
            return SessionState.PRESENT
        if all(token is None or token == "" for token in tokens):
            return SessionState.ABSENT
        return SessionState.UNREADABLE

    def account(self) -> tuple[str | None, str | None]:
        """Who signed in (name, email), as the config names them; read for the person alone."""
        user = self._user()
        name, email = user.get("name"), user.get("email")
        return (name if isinstance(name, str) and name else None), (
            email if isinstance(email, str) and email else None
        )

    async def _ended(self, process: asyncio.subprocess.Process) -> None:
        """``process`` ended: asked to stop, then killed if it does not."""
        if process.returncode is not None:
            return
        with contextlib.suppress(ProcessLookupError):
            process.terminate()
        try:
            await asyncio.wait_for(process.wait(), 5)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            await process.wait()

    async def run(self, *args: str, timeout: float = COMMAND_TIMEOUT) -> tuple[int, str, str]:
        """One command: its exit code (-1: it did not end in time, and was ended), stdout and
        stderr. Canceled, the command is ended too."""
        process = await asyncio.create_subprocess_exec(
            str(self._binary),
            *args,
            env=self.environment(),
            cwd=self._home,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            out, err = await asyncio.wait_for(process.communicate(), timeout)
        except TimeoutError:
            await self._ended(process)
            return -1, "", ""
        except asyncio.CancelledError:
            await self._ended(process)
            raise
        assert process.returncode is not None
        return process.returncode, out.decode(errors="replace"), err.decode(errors="replace")

    async def sign_in(self, timeout: float, link: Callable[[str], None]) -> tuple[int, str]:
        """``lk cloud auth`` for ``timeout`` seconds: the approval page's link passed to ``link``
        as soon as the CLI prints it, then its exit code and what it printed once it ends (-1:
        not in time). Canceled, it is ended."""
        process = await asyncio.create_subprocess_exec(
            str(self._binary),
            "cloud",
            "auth",
            "--timeout",
            str(int(timeout)),
            env=self.environment(),
            cwd=self._home,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )
        assert process.stderr is not None
        printed: list[str] = []
        shown = False

        async def read() -> None:
            nonlocal shown
            assert process.stderr is not None
            while line := await process.stderr.readline():
                text = line.decode(errors="replace")
                printed.append(text)
                if not shown and (found := LINK.search(text)) is not None:
                    shown = True
                    link(found[0])

        try:
            await asyncio.wait_for(asyncio.gather(read(), process.wait()), timeout + 30)
        except TimeoutError:
            await self._ended(process)
            return -1, "".join(printed)
        except asyncio.CancelledError:
            await self._ended(process)
            raise
        assert process.returncode is not None
        return process.returncode, "".join(printed)
