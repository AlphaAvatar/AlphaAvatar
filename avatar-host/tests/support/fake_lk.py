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
"""A stand-in for the LiveKit CLI ``lk``, answering the commands a sign-in runs as v3.0.2's
source does (the approval link on stderr, ``--json`` shapes, ``--yes`` on a delete, the
refusals it words itself), and LiveKit Cloud's side of them, kept in files of its own folder:
the person approving or declining in a browser is a test writing a file; a key made while its
answer is still to come (``create_wait``: made, then a long wait; ``create_wait_first``: the wait
before it is made) is a create its caller can end midway; ``create_lost_none`` loses the answer
of a create that made nothing. Nothing reaches LiveKit. Every call is
logged with the home and the environment's names it ran with."""

from __future__ import annotations

import json
import secrets
import sys
from pathlib import Path

SCRIPT = r"""
import json, os, secrets, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
def read(name, default):
    try:
        with open(os.path.join(HERE, name)) as f:
            return json.load(f)
    except OSError:
        return default
def write(name, value):
    with open(os.path.join(HERE, name), "w") as f:
        json.dump(value, f)
modes = set(read("modes.json", []))
args = sys.argv[1:]
with open(os.path.join(HERE, "calls.log"), "a") as log:
    log.write(json.dumps({"args": args, "home": os.environ.get("HOME"), "env": sorted(os.environ)}) + "\n")
config = os.path.join(os.environ.get("HOME", ""), ".livekit", "cli-config.yaml")
def session():
    try:
        with open(config) as f:
            text = f.read()
    except OSError:
        return None
    for line in text.splitlines():
        if line.strip().startswith("session_token:"):
            return line.split(":", 1)[1].strip()
    return None
def flag(name):
    return args[args.index(name) + 1] if name in args else None
def seen(*values):
    write("seen.json", read("seen.json", []) + list(values))
if args[:2] == ["cloud", "auth"] and "--revoke" in args:
    if session() is None:
        print("nobody is signed in, so there is no session to revoke", file=sys.stderr); sys.exit(1)
    if "revoke_fail" in modes:
        print("couldn't revoke the session, which is still signed in: network", file=sys.stderr); sys.exit(1)
    if "revoke_lies" in modes:
        print("Signed out", file=sys.stderr); sys.exit(0)
    write("sessions.json", [s for s in read("sessions.json", []) if s != session()])
    os.remove(config)
    print("Signed out", file=sys.stderr); sys.exit(0)
if args[:2] == ["cloud", "auth"]:
    if "signin_fail" in modes:
        print("Requesting verification token...", file=sys.stderr); print("could not reach LiveKit", file=sys.stderr); sys.exit(1)
    token = secrets.token_urlsafe(16)
    seen(token)
    print("Device [host]", file=sys.stderr)
    print("Requesting verification token...", file=sys.stderr)
    print("Please confirm access by visiting:\n\n   https://cloud.livekit.io/cli/claim?t=" + token + "\n", file=sys.stderr, flush=True)
    limit = time.time() + int(flag("--timeout") or "900")
    while time.time() < limit:
        if os.path.exists(os.path.join(HERE, "deny")):
            print("access denied", file=sys.stderr); sys.exit(1)
        approved = read("approve.json", None)
        if approved is not None:
            token = "sess_" + secrets.token_hex(12)
            seen(token)
            write("sessions.json", read("sessions.json", []) + [token])
            os.makedirs(os.path.dirname(config), exist_ok=True)
            with open(config, "w") as out:
                out.write("default_user: u1\nusers:\n  - id: u1\n    name: " + approved["name"] + "\n    email: " + approved["email"] + "\n    session_token: " + token + "\n")
            print("Authenticated as " + approved["email"], file=sys.stderr); sys.exit(0)
        time.sleep(0.05)
    print("session claim timed out", file=sys.stderr); sys.exit(1)
if session() is None or session() not in read("sessions.json", []):
    print("session expired (run lk cloud auth to sign in again)", file=sys.stderr); sys.exit(1)
if args[:2] == ["project", "list"]:
    print(json.dumps(read("projects.json", []))); sys.exit(0)
project = flag("--project")
keys = read("keys.json", [])
if args[:3] == ["project", "key", "list"]:
    if "list_fail" in modes:
        print("error 500", file=sys.stderr); sys.exit(1)
    print(json.dumps([{"apiKey": k["apiKey"], "description": k["description"]} for k in keys if k["project"] == project])); sys.exit(0)
if args[:3] == ["project", "key", "create"]:
    if "create_permission" in modes:
        print("permission denied \u2014 your account doesn't have access to this project or action", file=sys.stderr); sys.exit(1)
    if "create_lost_none" in modes:
        print("connection reset by peer", file=sys.stderr); sys.exit(1)
    key, secret = "API" + secrets.token_hex(6), secrets.token_urlsafe(24)
    seen(secret)
    if "create_wait_first" in modes:
        time.sleep(60)
    write("keys.json", keys + [{"apiKey": key, "description": flag("--description"), "project": project}])
    if "create_wait" in modes:
        time.sleep(60)
    if "create_lost" in modes:
        print("connection reset by peer", file=sys.stderr); sys.exit(1)
    if "create_garbage" in modes:
        print("Created API key."); sys.exit(0)
    print(json.dumps({"apiKey": key, "secret": secret})); sys.exit(0)
if args[:3] == ["project", "key", "delete"]:
    if "--yes" not in args:
        print("pass --yes to confirm without a terminal", file=sys.stderr); sys.exit(1)
    if "delete_fail" in modes:
        print("error 500", file=sys.stderr); sys.exit(1)
    if not any(k["apiKey"] == args[3] for k in keys):
        print("rpc error: code = NotFound desc = key not found", file=sys.stderr); sys.exit(1)
    write("keys.json", [k for k in keys if k["apiKey"] != args[3]])
    print(json.dumps({"apiKey": args[3], "deleted": True})); sys.exit(0)
print("unknown command", file=sys.stderr); sys.exit(2)
"""


class FakeLK:
    """The stand-in in ``folder``: ``path`` is its ``lk``; what LiveKit Cloud holds and what the
    person does are its files."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "lk.py").write_text(SCRIPT)
        self.path = folder / "lk"
        self.path.write_text(
            f'#!/bin/sh\nexec "{sys.executable}" -I -B "{folder / "lk.py"}" "$@"\n'
        )
        self.path.chmod(0o755)
        self.projects(
            [
                {
                    "id": "p_" + secrets.token_hex(4),
                    "name": "alpha_avatar_demo",
                    "url": "wss://alpha-demo.livekit.cloud",
                }
            ]
        )

    def _write(self, name: str, value: object) -> None:
        (self.folder / name).write_text(json.dumps(value))

    def _read(self, name: str, default: object) -> object:
        try:
            return json.loads((self.folder / name).read_text())
        except OSError:
            return default

    def projects(self, items: list[dict[str, str]]) -> None:
        self._write("projects.json", items)

    def modes(self, *names: str) -> None:
        self._write("modes.json", list(names))

    def approve(self, name: str = "Ada Person", email: str = "ada@example.org") -> None:
        self._write("approve.json", {"name": name, "email": email})

    def deny(self) -> None:
        (self.folder / "deny").write_text("")

    def keys(self) -> list[dict[str, str]]:
        return list(self._read("keys.json", []))  # type: ignore[arg-type]

    def add_key(self, project: str, key: str, description: str) -> None:
        self._write(
            "keys.json",
            [*self.keys(), {"apiKey": key, "description": description, "project": project}],
        )

    def sessions(self) -> list[str]:
        return list(self._read("sessions.json", []))  # type: ignore[arg-type]

    def seen(self) -> list[str]:
        """Every secret-like value handed out: tokens, sessions, keys' secrets."""
        return list(self._read("seen.json", []))  # type: ignore[arg-type]

    def calls(self) -> list[dict[str, object]]:
        try:
            lines = (self.folder / "calls.log").read_text().splitlines()
        except OSError:
            return []
        return [json.loads(line) for line in lines]

    def sign_in_session(
        self, home: Path, name: str = "Ada Person", email: str = "ada@example.org"
    ) -> str:
        """A session the stand-in knows, as a sign-in left it in ``home``."""
        token = "sess_" + secrets.token_hex(12)
        self._write("sessions.json", [*self.sessions(), token])
        config = home / ".livekit" / "cli-config.yaml"
        config.parent.mkdir(parents=True, exist_ok=True)
        config.write_text(
            f"default_user: u1\nusers:\n  - id: u1\n    name: {name}\n    email: {email}\n    session_token: {token}\n"
        )
        return token


class StandInCLI:
    """A pinned CLI that is the stand-in: available, its path the stand-in's ``lk``."""

    def __init__(self, fake: FakeLK, reason: str | None = None) -> None:
        self._fake, self._reason = fake, reason

    def unavailable(self) -> str | None:
        return self._reason

    async def path(self) -> Path:
        return self._fake.path
