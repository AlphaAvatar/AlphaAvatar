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

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from unittest import mock

import pytest
from config_samples import CONFIG, SECRETS, write

from alphaavatar.host.configs.credentials.needs import default_credentials
from alphaavatar.host.configs.diagnosis.checks import ConfigCheck
from alphaavatar.host.service.management.components.operations.operations import Progress
from alphaavatar.host.service.management.components.operations.schemas import Operation


@pytest.fixture
def isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, home: Path) -> Path:
    """A home and working directory of the test's own: no credential a part reads by default in
    the environment, only those the sample's files interpolate (fictional)."""
    monkeypatch.chdir(tmp_path)
    with mock.patch.dict(os.environ):
        for name in default_credentials():
            os.environ.pop(name, None)
        os.environ.update({key: value for key, value in SECRETS.items() if key.isupper()})
        os.environ.pop("OPENAI_API_KEY")
        yield tmp_path


def _run(config: Path, *, credentials: bool) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    heard: list[dict[str, Any]] = []
    answer = ConfigCheck(str(config), [], report=heard.append, credentials=credentials).run()
    return answer, heard


def test_each_check_is_reported_as_it_changes_in_order_its_total_once_the_parts_are_known(
    isolated: Path, sandbox: list[str]
) -> None:
    config = write(isolated / "avatar.json", CONFIG)
    answer, heard = _run(config, credentials=True)

    # The credentials no part's variable holds: their check alone fails, named by variable.
    checks = {item["id"]: item for item in answer["checks"]}
    missing = checks["credentials"]
    assert missing["state"] == "failed" and missing["reason"] == "missing_credentials"
    assert missing["remedy"] == "credentials" and "OPENAI_API_KEY" in missing["locations"]
    assert all(item["state"] == "passed" for key, item in checks.items() if key != "credentials")
    assert answer["valid"] is False and answer["error"]["type"] == "MissingCredentials"

    # Given them, every check passes, each reported as it changed, numbered in order.
    with mock.patch.dict(os.environ, dict.fromkeys(missing["locations"], "fictional-0042")):
        answer, heard = _run(config, credentials=True)
    assert answer["valid"] is True and sandbox == []
    ids = [item["id"] for item in answer["checks"]]
    assert ids[:3] == ["configuration", "storage", "part:host.rtc.backend"]
    assert ids[-2:] == ["models", "credentials"]
    assert {"part:loop.plugin", "part:memory.plugin", "part:tools.mcp.plugin"} <= set(ids)
    sequences = [line["check"]["sequence"] for line in heard if "check" in line]
    assert sequences == list(range(1, len(sequences) + 1))

    # The total once the configuration loaded and its parts are known, never before.
    total = next(index for index, line in enumerate(heard) if "checks" in line)
    assert heard[total] == {"checks": {"total": len(ids)}}
    before = [line["check"] for line in heard[:total]]
    assert {item["id"] for item in before} == {"configuration"}
    assert before[-1]["state"] == "passed"

    # Each part as its module names it; what passing shows: validation, never a service reached.
    memory = next(item for item in answer["checks"] if item["id"] == "part:memory.plugin")
    assert memory["shown"]["title"] == {"en": "Memory", "zh": "记忆"}
    assert memory["depends"] == ["configuration"]
    assert {item["kind"] for item in answer["checks"]} == {"validation"}
    # Each one's last state is the one it was last reported at.
    last = {line["check"]["id"]: line["check"] for line in heard if "check" in line}
    assert last == {item["id"]: item for item in answer["checks"]}


def test_without_credentials_asked_config_check_keeps_its_scope(
    isolated: Path, sandbox: list[str]
) -> None:
    config = write(isolated / "avatar.json", CONFIG)
    answer, _ = _run(config, credentials=False)
    assert answer["valid"] is True
    assert "credentials" not in {item["id"] for item in answer["checks"]}


def test_a_configuration_that_does_not_load_stops_at_its_first_check_with_no_total(
    isolated: Path, sandbox: list[str]
) -> None:
    config = write(isolated / "avatar.json", {**CONFIG, "not_a_section": {}})
    answer, heard = _run(config, credentials=True)
    assert [item["id"] for item in answer["checks"]] == ["configuration"]
    failed = answer["checks"][0]
    assert failed["state"] == "failed" and failed["remedy"] == "settings"
    assert failed["locations"] == ["not_a_section"]
    assert not any("checks" in line for line in heard)
    assert answer["valid"] is False

    # An implementation no installed package serves is refused as the configuration loads.
    config = write(isolated / "avatar.json", {**CONFIG, "character": {"plugin": "not-installed"}})
    answer, _ = _run(config, credentials=True)
    assert [(item["id"], item["remedy"], item["locations"]) for item in answer["checks"]] == [
        ("configuration", "install", ["character.plugin"])
    ]


def test_a_part_whose_packages_are_missing_fails_alone_and_what_depends_on_it_is_not_run(
    isolated: Path, sandbox: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from alphaavatar.host.configs.diagnosis import checks

    found = checks.missing_for

    def missing(needs: Any) -> Any:
        # Memory's own packages missing, as an extra never installed: the rest as they are.
        held = found(needs)
        return held | {
            need: ["not installed"] for need in needs if need.location == "memory.plugin"
        }

    monkeypatch.setattr(checks, "missing_for", missing)
    config = write(isolated / "avatar.json", CONFIG)
    answer, _ = _run(config, credentials=True)
    by_id = {item["id"]: item for item in answer["checks"]}
    part = by_id["part:memory.plugin"]
    assert part["state"] == "failed" and part["reason"] == "not_installed"
    assert part["remedy"] == "install" and part["locations"] == ["memory.plugin"]
    assert by_id["part:loop.plugin"]["state"] == "passed"
    # Credentials depend on every part: one missing packages reads nothing known.
    assert (
        by_id["credentials"]["state"] == "skipped" and by_id["credentials"]["reason"] == "blocked"
    )
    # Never valid with a check failed, though every check made as a whole passed: the part's
    # failure is the answer's.
    assert answer["valid"] is False and answer["error"]["type"] == "MissingCapabilities"


def test_the_answer_says_the_first_failure_of_a_whole_check_before_a_parts(
    isolated: Path, sandbox: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from alphaavatar.host.configs.diagnosis import capabilities, checks

    found = checks.missing_for
    monkeypatch.setattr(
        checks,
        "missing_for",
        lambda needs: found(needs)
        | {need: ["not installed"] for need in needs if need.location == "memory.plugin"},
    )

    def refused(config: Any) -> None:
        raise LookupError("models refused")

    monkeypatch.setattr(capabilities, "check_capabilities", refused)
    answer, _ = _run(write(isolated / "avatar.json", CONFIG), credentials=False)
    # As `config check` says it: the models' failure, though a part failed before it.
    assert answer["valid"] is False and answer["error"]["type"] == "LookupError"


def test_the_report_mode_prints_one_json_line_per_change_then_the_answer(isolated: Path) -> None:
    config = write(isolated / "avatar.json", CONFIG)
    environ = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}
    command = [sys.executable, "-B", "-m", "alphaavatar.host.main", "config", "check", str(config)]
    finished = subprocess.run(
        [*command, "--report"], env=environ, capture_output=True, text=True, timeout=300
    )
    lines = [json.loads(line) for line in finished.stdout.splitlines()]
    assert finished.returncode == (0 if lines[-1]["result"]["valid"] else 2)
    assert all(("check" in line) or ("checks" in line) for line in lines[:-1])
    ids = [item["id"] for item in lines[-1]["result"]["checks"]]
    assert ids[0] == "configuration" and "credentials" not in ids

    # The credentials it needs checked too only where asked.
    asked = subprocess.run(
        [*command, "--report", "--credentials"],
        env=environ,
        capture_output=True,
        text=True,
        timeout=300,
    )
    answer = json.loads(asked.stdout.splitlines()[-1])["result"]
    assert [item["id"] for item in answer["checks"]][-1] == "credentials"

    # One output at a time: lines and a JSON answer are not asked together.
    both = subprocess.run(
        [*command, "--json", "--report"], env=environ, capture_output=True, text=True, timeout=300
    )
    assert both.returncode == 2 and "not allowed with argument" in both.stderr

    # `--json` answers as it did: no checks in it.
    plain = subprocess.run(
        [*command, "--json"], env=environ, capture_output=True, text=True, timeout=300
    )
    assert "checks" not in json.loads(plain.stdout)


def test_an_operation_keeps_each_check_once_by_id_its_newest_state_and_hides_them_when_ended() -> (
    None
):
    operation = Operation("op1", "config.check", {}, cancellable=False)

    def change(**values: Any) -> None:
        for name, value in values.items():
            setattr(operation, name, value)
        operation.revision += 1

    progress = Progress(operation, change)
    item = {"id": "configuration", "state": "running", "sequence": 2}
    progress.check(item)
    progress.checks_total(3)
    progress.check({"id": "storage", "state": "waiting", "sequence": 3})
    progress.check({**item, "state": "passed", "sequence": 4})
    # A report older than the state it has is not taken: nothing goes back.
    progress.check({**item, "state": "running", "sequence": 1})
    assert operation.checks == {
        "total": 3,
        "sequence": 4,
        "items": [
            {**item, "state": "passed", "sequence": 4},
            {"id": "storage", "state": "waiting", "sequence": 3},
        ],
    }
    assert operation.to_dict()["checks"] == operation.checks
    assert "checks" not in operation.summary() and "result" not in operation.summary()

    from alphaavatar.host.service.management.components.operations.enums import OperationState

    operation.state = OperationState.SUCCEEDED
    assert operation.to_dict()["checks"] is None  # Ended: what it ended with is its result's


def test_each_service_the_parts_reach_is_reached_apart_any_not_reached_needs_attention_its_secret_never_shown(
    isolated: Path, sandbox: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from alphaavatar.host.configs.diagnosis import reach

    secret = "wss://family-0123.livekit.cloud"
    monkeypatch.setenv("LIVEKIT_URL", secret)
    monkeypatch.setenv("LIVEKIT_API_KEY", "fictional-key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "fictional-secret")
    reached: list[str] = []

    unverifiable: list[str] = []

    def reached_or_not(url: str) -> None:
        reached.append(url)
        if url in unverifiable:
            raise reach.Unverifiable("its proxy asks for credentials, which this check never sends")
        if url == secret:
            raise reach.Unreachable("it did not answer in time")

    monkeypatch.setattr(reach, "reach", reached_or_not)
    config = write(isolated / "avatar.json", CONFIG)
    answer = ConfigCheck(str(config), [], reach=True).run()
    services = [item for item in answer["checks"] if item["scope"] == "service"]
    assert services and {item["kind"] for item in services} == {"reachability"}
    by_reader = {item["id"]: item for item in services}

    # The session backend's server, by its credential: reached, never named; its repair there.
    session = by_reader["service:host.rtc.backend"]
    assert session["state"] == "failed" and session["reason"] == "unreachable"
    assert session["remedy"] == "credentials" and session["shown"]["title"]["en"] == "LiveKit"
    assert secret not in json.dumps(answer) and "family-0123" not in json.dumps(answer)
    # A provider's own address, once whatever reads it, by those reading it.
    providers = [item for item in services if item["id"] != "service:host.rtc.backend"]
    assert all(item["state"] == "passed" and item["locations"] for item in providers)
    assert len(reached) == len(set(reached)) == len(services)
    # a7c08e6e review: not reached, the check needs attention, as a part's failing does; why,
    # on its item and in the answer's error, with the service's name.
    assert answer["valid"] is False
    assert "did not answer in time" in session["detail"]
    assert answer["error"]["diagnostic"].endswith("LiveKit: it did not answer in time")
    assert "network" in answer["error"]["action"]

    # Whether one is reached not to be told here: not passed either, and nothing in the
    # configuration repairs that, its address a credential or not.
    unverifiable.append(secret)
    answer = ConfigCheck(str(config), [], reach=True).run()
    told = {item["id"]: item for item in answer["checks"] if item["scope"] == "service"}
    unread = [item for item in told.values() if item["state"] != "passed"]
    assert [(item["id"], item["reason"], item["remedy"]) for item in unread] == [
        ("service:host.rtc.backend", "unverifiable", None)
    ]
    assert answer["valid"] is False

    # What the parts reach not read: never taken for none to reach.
    def unknown(_config: object) -> list[object]:
        raise RuntimeError("an implementation could not say")

    monkeypatch.setattr(reach, "services", unknown)
    answer = ConfigCheck(str(config), [], reach=True).run()
    told = {item["id"]: item for item in answer["checks"] if item["scope"] == "service"}
    assert told["services"]["state"] == "failed" and answer["valid"] is False

    # Not asked, nothing is reached.
    reached.clear()
    assert "service" not in {item["scope"] for item in ConfigCheck(str(config), []).run()["checks"]}
    assert reached == []


def test_33403078_review_a_parts_check_kept_from_an_earlier_one_is_not_run_and_stands_as_passed(
    isolated: Path, sandbox: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from alphaavatar.host.configs.diagnosis import checks

    run: list[str] = []
    part = checks._part
    monkeypatch.setattr(checks, "_part", lambda config, at: (run.append(at), part(config, at))[1])
    config = write(isolated / "avatar.json", CONFIG)
    needed = ConfigCheck(str(config), [], credentials=True).run()
    (missing,) = [item for item in needed["checks"] if item["id"] == "credentials"]
    run.clear()
    with mock.patch.dict(os.environ, dict.fromkeys(missing["locations"], "fictional-0042")):
        answer = ConfigCheck(str(config), [], credentials=True, keep=["part:memory.plugin"]).run()
    by_id = {item["id"]: item for item in answer["checks"]}
    assert by_id["part:memory.plugin"]["state"] == "skipped"
    assert by_id["part:memory.plugin"]["reason"] == "unchanged"
    assert "memory.plugin" not in run and "loop.plugin" in run
    # What waits for every part is run: the kept one stands for its own.
    assert by_id["credentials"]["state"] == "passed" and answer["valid"] is True
