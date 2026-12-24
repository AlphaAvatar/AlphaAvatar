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

import argparse
from collections import defaultdict
from pathlib import Path

SLOWEST = 10


def _events(path: Path) -> list[tuple[float, str, str]]:
    """Each line conftest.py wrote: seconds since the session began, the event, the test."""
    found = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        seconds, event, nodeid = (line.split("\t", 2) + ["", ""])[:3]
        try:
            found.append((float(seconds), event, nodeid))
        except ValueError:
            continue  # A line cut short as the run was ended.
    return found


def summary(path: Path) -> str:
    """How far a run got: its last event, the tests begun and not ended, and the test files
    whose tests took longest, each the sum of its tests' own times."""
    events = _events(path)
    if not events:
        return "No progress recorded"

    begun: dict[str, float] = {}
    took: dict[str, float] = defaultdict(float)
    ended = 0
    for seconds, event, nodeid in events:
        if event == "start":
            begun[nodeid] = seconds
        elif event == "end" and nodeid in begun:
            took[nodeid.split("::", 1)[0]] += seconds - begun.pop(nodeid)
            ended += 1
    last, closed = events[-1][0], events[-1][1:] == ("session", "ended")
    lines = [f"Ended tests: {ended}; last event at {last:.1f} s: {' '.join(events[-1][1:])}"]
    if not closed:
        lines.append("The session did not end: it was stopped")
    for nodeid, seconds in begun.items():
        lines.append(f"Begun, not ended: {nodeid} (began at {seconds:.1f} s)")
    lines.append(f"Test files by their tests' time, the {SLOWEST} longest:")
    for file, seconds in sorted(took.items(), key=lambda item: -item[1])[:SLOWEST]:
        lines.append(f"  {seconds:8.1f} s  {file}")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Summarize a pytest progress file.")
    parser.add_argument("progress", type=Path)
    print(summary(parser.parse_args().progress))


if __name__ == "__main__":
    main()
