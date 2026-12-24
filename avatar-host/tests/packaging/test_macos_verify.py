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
"""packaging/macos/verify.sh with stand-ins for the Mac's commands (no Mac): ditto, shasum,
osascript (quit) and open, which starts the application as LaunchServices does, from / and in
the session's environment, never the caller's. The application stands in too: its runtime is
this checkout's Python, and opened it starts a real Host, or uses one running, and saves it as
the App window does. What this shows is the script's own: the home it finds and gives the
application (ALPHAAVATAR_HOME or the .env file ENV_FILE names, inherited, or the platform's),
what it refuses, and that cleaning removes and stops what the run made and nothing else. The
application itself is checked on macOS."""

from __future__ import annotations

import json
import os
import signal
import stat
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "packaging/macos/verify.sh"
INFO = ROOT / "packaging/macos/bundle_info.py"
TEMPLATE = ROOT / "packaging/macos/Info.plist"
NAME = "AlphaAvatar-0.7.0-test-macos-arm64.zip"
MANIFEST = "alphaavatar-macos-arm64.manifest.json"
HOST = [sys.executable, "-I", "-m", "alphaavatar.host.main", "host"]
LOOPBACK = ["--bind", "127.0.0.1", "--port", "0", "--local-port", "0"]

DITTO = f"""#!{sys.executable}
import sys, zipfile
from pathlib import Path
args = [a for a in sys.argv[1:] if a != "-k"]
assert args[0] == "-x", args
with zipfile.ZipFile(args[1]) as archive:
    for member in archive.infolist():
        path = Path(archive.extract(member, args[2]))
        if member.external_attr >> 16:
            path.chmod(member.external_attr >> 16)
"""
SHASUM = '#!/bin/sh\nshift 2\nexec sha256sum "$@"\n'
OPEN = r"""#!/bin/bash
# open [--env NAME=VALUE ...] APP: the session's environment (STAND_IN_SESSION) and the values
# given, from /.
given=()
while [[ $1 == --env ]]; do given+=("$2"); shift 2; done
session=()
while IFS= read -r line; do session+=("$line"); done < "$STAND_IN_SESSION"
cd /
env -i "${session[@]}" "${given[@]}" "$1/Contents/MacOS/AlphaAvatar" \
  < /dev/null >> "$STAND_IN_LOG/application.log" 2>&1 &
echo $! >> "$STAND_IN_LOG/applications"
"""
OSASCRIPT = r"""#!/bin/bash
[[ "$2" == 'quit app "AlphaAvatar"' ]] || exit 2
[[ -f "$STAND_IN_LOG/applications" ]] || exit 0
while read -r pid; do kill -TERM "$pid" 2> /dev/null || true; done < "$STAND_IN_LOG/applications"
"""
# The application: a Host running for its home used as it is, or one started as its own and
# stopped when it quits (Service.swift); the App window saves this computer's Host once
# (STAND_IN_RECORD=other: another's, as a broken App would). STAND_IN_QUIT=crash: it ends
# without stopping its Host, as a crash leaves it.
APPLICATION = f"""#!/bin/bash
contents="$(cd "$(dirname "$0")/.." && pwd)"
py="$contents/Resources/runtime/python/bin/python3"
[[ "${{1:-}}" != --self-check ]] || {{ echo "AlphaAvatar: bundle complete"; exit 0; }}
host() {{ "$py" -I -m alphaavatar.host.main host "$@"; }}
running() {{ host locate | "$py" -I -c 'import json,sys; r=json.load(sys.stdin)["running"]; print(r["host_id"] if r else "")'; }}
own=""
quit() {{
  [[ "${{STAND_IN_QUIT:-}}" == crash ]] && exit 1
  if [[ -n "$own" ]]; then host stop > /dev/null 2>&1 || true; wait "$own"; fi
  exit 0
}}
trap quit TERM
if [[ -z "$(running)" ]]; then
  "$py" -I -m alphaavatar.host.main host start {" ".join(LOOPBACK)} > /dev/null 2>&1 &
  own=$!
  echo "$own" >> "$STAND_IN_LOG/hosts"
fi
for _ in $(seq 1 300); do id="$(running)"; [[ -n "$id" ]] && break; sleep 0.1; done
records="$HOME/Library/Application Support/AlphaAvatar/records.json"
if [[ -n "$id" && ! -f "$records" ]]; then
  mkdir -p "$(dirname "$records")"
  [[ "${{STAND_IN_RECORD:-}}" != other ]] || id="another-host"
  "$py" -I -c 'import json,sys; hosts={{"hosts": [{{"id": "record-1", "local": True, "routes": [], "credential": None, "identity": {{"hostId": sys.argv[2]}}}}]}}; json.dump({{"alphaavatar.hosts": json.dumps(hosts)}}, open(sys.argv[1], "w"))' "$records" "$id"
fi
while true; do sleep 0.2 & wait $!; done
"""


def tool(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def build(directory: Path) -> None:
    """A build directory as build.sh leaves it: the archive (the application, its runtime's
    Python this checkout's, executables kept executable), its manifest and their sums."""
    staging = directory.parent / f"{directory.name}-staging"
    contents = staging / "AlphaAvatar.app" / "Contents"
    tool(contents / "MacOS" / "AlphaAvatar", APPLICATION)
    tool(
        contents / "Resources/runtime/python/bin/python3",
        f'#!/bin/sh\nexec {sys.executable} "$@"\n',
    )
    plist = [sys.executable, "-I", str(INFO), "plist", str(TEMPLATE), str(contents / "Info.plist")]
    values = [
        "--bundle-id",
        "ai.alphaavatar.app.dev",
        "--version",
        "0.7.0",
        "--build",
        "1765100000",
    ]
    subprocess.run([*plist, *values], check=True)
    directory.mkdir(parents=True)
    with zipfile.ZipFile(directory / NAME, "w") as archive:
        for path in sorted(staging.rglob("*")):
            archive.write(path, path.relative_to(staging))
    manifest = {
        "id": "0.7.0-test",
        "version": "0.7.0",
        "build_number": "1765100000",
        "commit": "0" * 40,
        "bundle_id": "ai.alphaavatar.app.dev",
    }
    (directory / MANIFEST).write_text(json.dumps(manifest) + "\n")
    sums = subprocess.run(
        ["sha256sum", NAME, MANIFEST], cwd=directory, capture_output=True, text=True, check=True
    )
    (directory / "SHA256SUMS").write_text(sums.stdout)


def alive(pid: int) -> bool:
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except FileNotFoundError:
        return False
    return state != "Z"


class Mac:
    """A home directory, the stand-ins, and every process the application started."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.home = root / "home"
        root.mkdir()
        self.log = root / "log"
        self.tools = root / "bin"
        self.dist = root / "dist" / "macos"
        self.home.mkdir()
        self.log.mkdir()
        for name, text in (
            ("ditto", DITTO),
            ("shasum", SHASUM),
            ("open", OPEN),
            ("osascript", OSASCRIPT),
        ):
            tool(self.tools / name, text)
        build(self.dist)
        self.session()

    @property
    def base(self) -> dict[str, str]:
        return {
            "HOME": str(self.home),
            "PATH": os.environ["PATH"],
            "PYTHONDONTWRITEBYTECODE": "1",
            "ALPHAAVATAR_MODEL_OFFLINE": "1",
            "STAND_IN_LOG": str(self.log),
        }

    def session(self, **more: str) -> None:
        """The environment the application is opened in, as a login session gives it."""
        lines = (f"{name}={value}\n" for name, value in {**self.base, **more}.items())
        (self.root / "session").write_text("".join(lines))

    def verify(self, *arguments: str, **inherited: str) -> subprocess.CompletedProcess[str]:
        environment = {
            **self.base,
            "PATH": f"{self.tools}:{os.environ['PATH']}",
            "VERIFY_STATE": str(self.root / "state"),
            "GITHUB_STEP_SUMMARY": str(self.root / "summary.md"),
            "STAND_IN_SESSION": str(self.root / "session"),
            **inherited,
        }
        return subprocess.run(
            ["bash", str(SCRIPT), *arguments],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            timeout=120,
        )

    def started(self) -> list[int]:
        """The application processes open started and the Hosts they started."""
        found = []
        for name in ("applications", "hosts"):
            if (self.log / name).exists():
                found += [int(line) for line in (self.log / name).read_text().split()]
        return found

    def files(self) -> list[Path]:
        return sorted(path for path in self.home.rglob("*") if not path.is_dir())


@pytest.fixture
def mac(tmp_path: Path):
    mac = Mac(tmp_path / "mac")
    yield mac
    for pid in mac.started():  # A failed check's leftovers, so none outlives the test
        if alive(pid):
            os.kill(pid, signal.SIGKILL)


def chosen(mac: Mac, how: str) -> tuple[Path, dict[str, str]]:
    """The home the inherited environment chooses: by ALPHAAVATAR_HOME, by the .env file
    ENV_FILE names, or none chosen (the platform's)."""
    if how == "platform":
        return mac.home / ".local/share/alphaavatar", {}
    home = mac.root / "chosen home"
    if how == "ALPHAAVATAR_HOME":
        return home, {"ALPHAAVATAR_HOME": str(home)}
    (mac.root / "host.env").write_text(f'ALPHAAVATAR_HOME="{home}"\n')
    return home, {"ENV_FILE": str(mac.root / "host.env")}


def located(mac: Mac, home: Path) -> dict | None:
    run = subprocess.run(
        [*HOST, "locate"],
        env={**mac.base, "ALPHAAVATAR_HOME": str(home)},
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(run.stdout)["running"]


@pytest.mark.parametrize("how", ["ALPHAAVATAR_HOME", "ENV_FILE"])
def test_a_host_running_for_the_home_chosen_here_is_refused_and_keeps_running(
    mac: Mac, how: str
) -> None:
    home, inherited = chosen(mac, how)
    environment = {**mac.base, "ALPHAAVATAR_HOME": str(home)}
    theirs = subprocess.Popen(
        [*HOST, "start", *LOOPBACK], env=environment, stdout=subprocess.DEVNULL
    )
    try:
        for _ in range(300):
            if (running := located(mac, home)) is not None:
                break
            time.sleep(0.1)
        assert running is not None and running["pid"] == theirs.pid

        refused = mac.verify("install", str(mac.dist), **inherited)
        cleaned = mac.verify("clean", **inherited)

        # Theirs as it was: running for its home, which keeps its data; only the application
        # this run installed is gone.
        assert refused.returncode != 0 and cleaned.returncode == 0, cleaned.stderr
        assert located(mac, home) == running and theirs.poll() is None
        assert (home / "settings").is_dir()
        assert mac.files() == [] and not list((mac.root / "state").iterdir())
        assert f"a Host runs for {home} already" in refused.stderr
    finally:
        subprocess.run([*HOST, "stop"], env=environment, capture_output=True)
        theirs.wait(timeout=60)


@pytest.mark.parametrize(
    "application",
    [{}, {"STAND_IN_QUIT": "crash"}],
    ids=["quits-as-asked", "crashes-leaving-its-host"],
)
def test_a_check_failing_midway_leaves_nothing_of_its_own(
    mac: Mac, application: dict[str, str]
) -> None:
    home, inherited = chosen(mac, "ALPHAAVATAR_HOME")
    mac.session(STAND_IN_RECORD="other", **application)  # The App saves another Host than its own

    installed = mac.verify("install", str(mac.dist), **inherited)
    failed = mac.verify("open", str(mac.dist), **inherited)
    ran = (home / "settings").is_dir() and mac.started()  # Its Host ran for that home
    cleaned = mac.verify("clean", **inherited)

    assert installed.returncode == 0 and failed.returncode != 0 and ran
    assert cleaned.returncode == 0, cleaned.stderr
    assert not [pid for pid in mac.started() if alive(pid)]
    assert not home.exists() and mac.files() == []
    assert "the App did not connect this computer's Host by itself" in failed.stderr


@pytest.mark.parametrize("how", ["platform", "ENV_FILE"])
def test_a_check_that_passes_leaves_nothing_of_its_own(mac: Mac, how: str) -> None:
    home, inherited = chosen(mac, how)

    installed = mac.verify("install", str(mac.dist), **inherited)
    opened = mac.verify("open", str(mac.dist), **inherited)
    ran = (home / "settings").is_dir()
    cleaned = mac.verify("clean", **inherited)

    assert installed.returncode == 0 and opened.returncode == 0, opened.stderr
    assert ran and cleaned.returncode == 0, cleaned.stderr
    assert not [pid for pid in mac.started() if alive(pid)]
    assert not home.exists() and mac.files() == []
    assert not list((mac.root / "state").iterdir())
    summary = (mac.root / "summary.md").read_text()
    assert f"the Host's home {home}, none there before" in summary
    assert "opened, quit and opened again" in summary
