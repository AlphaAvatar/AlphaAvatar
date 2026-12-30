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
"""The LiveKit CLI a sign-in runs: only the pinned release, its archive and its binary checked
against the SHA-256 pinned for this computer's build before it is kept, a binary kept checked
again each time, and nothing else run in its place; and each command run in the sign-in's own
home, with no variable of the Host's and no browser to open on it; what that home holds read
as a session, none, or what cannot be read, never taken for none."""

from __future__ import annotations

import asyncio
import hashlib
import io
import os
import tarfile
from pathlib import Path

import pytest

from alphaavatar.host.configs.credentials.sign_in import SignInError
from alphaavatar.host.configs.enums import SessionState
from alphaavatar.host.service.sessions.livekit.cloud.cli import CLIHome, PinnedCLI, build_of
from alphaavatar.host.service.sessions.livekit.cloud.release import BUILDS, VERSION

BINARY = b'#!/bin/sh\necho "lk version 3.0.2"\nprintf \'%s\\n\' "$HOME" "$PATH" > "$HOME/seen"\n'


def archive(binary: bytes = BINARY, name: str = "lk") -> bytes:
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as made:
        member = tarfile.TarInfo(name)
        member.size, member.mode = len(binary), 0o755
        made.addfile(member, io.BytesIO(binary))
    return stream.getvalue()


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def pinned(tmp_path: Path, served: bytes, *, binary: bytes = BINARY, build: str = "linux_amd64"):
    """A pinned CLI whose release serves ``served``, streamed to the file it is given, as the
    Host's own fetch does (its SHA-256 as it arrived)."""
    fetched: list[str] = []

    async def fetch(url: str, path: Path) -> str:
        fetched.append(url)
        path.write_bytes(served)
        return sha(served)

    builds = {build: (sha(archive(binary)), sha(binary))}
    return PinnedCLI(tmp_path / "cache", build=build, builds=builds, fetch=fetch), fetched


def test_every_pinned_build_is_one_of_the_release_and_this_computer_maps_to_one():
    assert set(BUILDS) == {"darwin_arm64", "darwin_amd64", "linux_amd64", "linux_arm64"}
    assert all(len(a) == 64 and len(b) == 64 for a, b in BUILDS.values())
    assert (
        build_of("Linux", "x86_64") == "linux_amd64"
        and build_of("Linux", "aarch64") == "linux_arm64"
    )
    assert build_of("Darwin", "arm64") == "darwin_arm64" and build_of("Windows", "AMD64") is None
    assert "has no release build" in (
        PinnedCLI(Path("/x"), build="windows_amd64").unavailable() or ""
    )


async def test_the_release_is_streamed_and_hashed_as_it_arrives(tmp_path, owned_addresses):
    """The Host's own fetch: the archive streamed in chunks to a file beside where it is kept,
    its SHA-256 computed as it arrived, checked, then removed once the binary is kept."""
    from aiohttp import web

    served = archive()

    async def release(request: web.Request) -> web.StreamResponse:
        answer = web.StreamResponse()
        await answer.prepare(request)
        for start in range(0, len(served), 7):  # In many small chunks
            await answer.write(served[start : start + 7])
        return answer

    app = web.Application()
    app.router.add_get("/{name}", release)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 0).start()
    port = runner.addresses[0][1]
    owned_addresses.add(("127.0.0.1", port))
    try:
        builds = {"linux_amd64": (sha(served), sha(BINARY))}
        url = f"http://127.0.0.1:{port}/lk_{{version}}_{{build}}.tar.gz"
        cli = PinnedCLI(tmp_path / "cache", build="linux_amd64", builds=builds, release=url)
        path = await cli.path()
    finally:
        await runner.cleanup()
    assert path.read_bytes() == BINARY and sorted(p.name for p in path.parent.iterdir()) == ["lk"]


async def test_the_pinned_binary_is_fetched_once_checked_kept_and_checked_again_each_time(tmp_path):
    cli, fetched = pinned(tmp_path, archive())
    path = await cli.path()
    assert (
        path == tmp_path / "cache" / VERSION / "linux_amd64" / "lk" and path.read_bytes() == BINARY
    )
    assert fetched == [
        f"https://github.com/livekit/livekit-cli/releases/download/v{VERSION}/lk_{VERSION}_linux_amd64.tar.gz"
    ]
    assert await cli.path() == path and len(fetched) == 1  # Kept, checked, not fetched again
    path.write_bytes(b"changed")  # A binary kept that is no longer the pinned one: fetched again
    assert (await cli.path()).read_bytes() == BINARY and len(fetched) == 2


@pytest.mark.parametrize(
    ("served", "said"),
    [
        (archive(b"another binary"), "not the pinned release"),
        (b"not an archive", "not the pinned release"),
    ],
)
async def test_an_archive_that_is_not_the_pinned_release_is_never_kept_or_run(
    tmp_path, served, said
):
    cli, _ = pinned(tmp_path, served)
    with pytest.raises(SignInError, match=said) as refused:
        await cli.path()
    # Nothing kept, nothing half-fetched left beside it.
    kept = tmp_path / "cache" / VERSION / "linux_amd64"
    assert refused.value.code == "cli_unavailable" and list(kept.iterdir()) == []


async def test_a_pinned_archive_without_the_pinned_binary_or_unreachable_is_refused(tmp_path):
    other = archive(name="lk-other")

    async def served(url: str, path: Path) -> str:
        path.write_bytes(other)
        return sha(other)

    builds = {"linux_amd64": (sha(other), sha(BINARY))}
    cli = PinnedCLI(tmp_path / "cache", build="linux_amd64", builds=builds, fetch=served)
    with pytest.raises(SignInError, match="holds no lk"):
        await cli.path()

    async def unreachable(url: str, path: Path) -> str:
        raise OSError("network is unreachable")

    cli = PinnedCLI(tmp_path / "cache", build="linux_amd64", builds=builds, fetch=unreachable)
    with pytest.raises(SignInError, match="Cannot download") as refused:
        await cli.path()
    assert refused.value.code == "cli_unavailable"


async def test_a_pinned_archive_whose_lk_is_another_build_is_never_kept_or_run(tmp_path):
    """Review of 33f674ef: the archive's hash is pinned and its lk's too; an lk of another hash in
    an archive of the pinned hash is refused, and nothing is kept."""
    other = archive(b"#!/bin/sh\necho other\n")

    async def served(url: str, path: Path) -> str:
        path.write_bytes(other)
        return sha(other)

    builds = {"linux_amd64": (sha(other), sha(BINARY))}
    cli = PinnedCLI(tmp_path / "cache", build="linux_amd64", builds=builds, fetch=served)
    with pytest.raises(SignInError, match="is not pinned") as refused:
        await cli.path()
    kept = tmp_path / "cache" / VERSION / "linux_amd64"
    assert refused.value.code == "cli_unavailable" and list(kept.iterdir()) == []


async def test_a_command_runs_in_the_sign_in_s_own_home_with_nothing_of_the_host_s(tmp_path):
    cli, _ = pinned(tmp_path, archive())
    home = tmp_path / "sign-in-home"
    home.mkdir(mode=0o700)
    binary = await cli.path()
    code, out, _ = await CLIHome(binary, home).run("--version")
    assert code == 0 and out.strip() == "lk version 3.0.2"
    seen_home, seen_path = (home / "seen").read_text().splitlines()
    assert seen_home == str(home) and seen_path == str(home / "bin")
    assert list((home / "bin").iterdir()) == []  # Nothing a browser could be opened with
    environment = CLIHome(binary, home).environment()
    assert set(environment) == {
        "HOME",
        "PATH",
        "TMPDIR",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "LANG",
        "NO_COLOR",
        "LK_NO_SKILLS_PROMPT",
    }


async def test_a_command_that_does_not_end_in_time_or_is_canceled_is_ended(tmp_path):
    slow = b"#!/bin/sh\nexec /bin/sleep 30\n"  # By its path: the PATH given holds nothing
    cli, _ = pinned(tmp_path, archive(slow), binary=slow)
    home = tmp_path / "sign-in-home"
    home.mkdir()
    binary = await cli.path()
    started = asyncio.get_running_loop().time()
    assert await CLIHome(binary, home).run("x", timeout=0.3) == (-1, "", "")
    running = asyncio.ensure_future(CLIHome(binary, home).run("x"))
    await asyncio.sleep(0.3)
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert asyncio.get_running_loop().time() - started < 10


@pytest.mark.parametrize(
    ("config", "state"),
    [
        (None, SessionState.ABSENT),
        ("", SessionState.ABSENT),
        ("users: []\n", SessionState.ABSENT),
        ("default_user: u1\nusers:\n  - id: u1\n    session_token: ''\n", SessionState.ABSENT),
        ("users:\n  - id: u1\n    session_token: sess_x\n", SessionState.PRESENT),
        ("users: [unclosed\n", SessionState.UNREADABLE),
        ("users:\n\tsession_token: sess_x\n", SessionState.UNREADABLE),
        ("- a list, not a config\n", SessionState.UNREADABLE),
        ("users: not-a-list\n", SessionState.UNREADABLE),
        ("users:\n  - id: u1\n    session_token: 12\n", SessionState.UNREADABLE),
    ],
)
def test_what_a_home_holds_is_a_session_none_or_unreadable_never_taken_for_none(
    tmp_path, config, state
):
    """Review of 154e78a3 (H3): a config that cannot be read or understood is ``unreadable``,
    never ``absent``: the session it may hold is still to sign out."""
    home = CLIHome(tmp_path / "lk", tmp_path)
    if config is not None:
        home.config().parent.mkdir(parents=True)
        home.config().write_text(config)
    assert home.state() is state


def test_a_config_this_user_cannot_read_is_unreadable(tmp_path):
    home = CLIHome(tmp_path / "lk", tmp_path)
    home.config().parent.mkdir(parents=True)
    home.config().write_text("users:\n  - session_token: sess_x\n")
    home.config().chmod(0)
    try:
        if home.config().stat().st_uid == 0 or os.geteuid() == 0:
            pytest.skip("root reads any file")
        assert home.state() is SessionState.UNREADABLE and home.account() == (None, None)
    finally:
        home.config().chmod(0o600)
