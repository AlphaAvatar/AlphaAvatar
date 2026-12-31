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
"""Credentials filled by signing in to LiveKit Cloud on the Host (``credentials.sign_in``),
against a stand-in of its CLI and of LiveKit Cloud (``fake_lk``): one operation binds the
sign-in, the choice of project and the write, read and chosen by who asked for it alone; its
recovery written before each step that reaches the service; the server, key and secret written in
one commit, the key kept and only the temporary session signed out; canceled or failed, only the
key it made and did not keep deleted; and whatever a stopped Host or a failed cleanup left, cleaned
up as the Host starts or as asked, or let go only as the person decides."""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path

import pytest
from fake_lk import FakeLK, StandInCLI

# Imported first, as reading where each credential comes from imports them: their import sets
# variables (Qt's, the library path) the environment guard would otherwise see a test change.
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.host.configs.credentials.sources import stored_credentials
from alphaavatar.host.service.management.components.configuration import ConfigurationService, files
from alphaavatar.host.service.management.components.operations import Operations, requested
from alphaavatar.host.service.management.components.sign_in import CHANGES, SignInService
from alphaavatar.host.service.management.components.sign_in.records import (
    SignInRecord,
    SignInRecords,
)
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.enums import PrincipalKind, Scope
from alphaavatar.host.service.management.security.schemas import Principal
from alphaavatar.host.service.sessions.livekit.cloud import LiveKitCloud
from alphaavatar.host.workspace.schemas import ApplicationPaths

FILLS = {"url": "LIVEKIT_URL", "api_key": "LIVEKIT_API_KEY", "api_secret": "LIVEKIT_API_SECRET"}
DEVICE = Principal(PrincipalKind.DEVICE, device_id="d1", scopes=(Scope.MANAGE,))
OTHER = Principal(PrincipalKind.DEVICE, device_id="d2", scopes=(Scope.MANAGE,))
KEYS = iter(f"{index:022d}" for index in range(10_000))  # Request IDs: 22 characters each


class Host:
    """A Host's sign-in, its operations and credentials, over a stand-in CLI."""

    def __init__(self, root: Path, *, sign_in_timeout: float = 30, choose_timeout: float = 30):
        self.paths = ApplicationPaths.from_root(root / "home")
        self.fake = FakeLK(root / "lk")
        self.operations = Operations()
        self.configuration = ConfigurationService(
            self.paths, self.operations, environ={}, changes=CHANGES
        )
        method = LiveKitCloud(cli=StandInCLI(self.fake), sign_in_timeout=sign_in_timeout)  # type: ignore[arg-type]
        self.sign_in = SignInService(
            self.paths, self.operations, environ={}, methods=[method], choose_timeout=choose_timeout
        )
        self.records = SignInRecords(self.paths.host.sign_in_dir)

    def again(self) -> SignInService:
        """The same home's sign-in as a Host started again finds it."""
        method = LiveKitCloud(cli=StandInCLI(self.fake))  # type: ignore[arg-type]
        self.operations = Operations()
        return SignInService(self.paths, self.operations, environ={}, methods=[method])

    async def start(self, principal: Principal = DEVICE):
        request = requested(principal, next(KEYS), "credentials.sign_in", {"method": "lk"})
        return await self.sign_in.start(principal, "livekit_cloud", request=request)

    async def phase(self, operation, *phases: str) -> None:
        for _ in range(600):
            if operation.phase in phases or operation.terminal:
                return
            await asyncio.sleep(0.02)
        raise AssertionError(f"never reached {phases}: {operation.phase}")

    async def ended(self, operation):
        return await asyncio.wait_for(self.operations.settled(operation), 60)

    def kept(self) -> list[str]:
        return self.records.listed()

    def journal(self, operation) -> str:
        return json.dumps(operation.stored()) + json.dumps(operation.to_dict())


@pytest.fixture
def host(tmp_path: Path) -> Host:
    return Host(tmp_path)


def secrets_out(host: Host, *texts: str) -> None:
    """No secret the stand-in handed out (link token, session, key secret) in any of ``texts``,
    nor in the Host's records."""
    kept = b"".join(path.read_bytes() for path in host.paths.root.rglob("*.json") if path.is_file())
    for value in host.fake.seen():
        assert all(value not in text for text in texts)
        assert value.encode() not in kept


async def signed_in(host: Host, operation) -> dict:
    """The sign-in approved in the browser, its projects then listed."""
    await host.phase(operation, "signing_in")
    host.fake.approve()
    await host.phase(operation, "choosing")
    return host.sign_in.step(DEVICE, operation.id)


async def test_signed_in_on_the_host_chosen_on_the_device_kept_in_one_commit_and_signed_out(
    host, monkeypatch
):
    written: list[str] = []
    write = SignInRecords.write

    def kept(records: SignInRecords, record) -> None:
        write(records, record)
        written.append(json.dumps(record.to_dict()))  # What each write puts on the disk

    monkeypatch.setattr(SignInRecords, "write", kept)
    old = host.fake.keys()
    host.fake.add_key("p_old", "APIold", "Demo")  # Another project's key, the person's own
    files.update_credentials(host.paths, {"LIVEKIT_URL": "wss://old.example", "OTHER_KEY": "x"}, [])
    operation = await host.start()
    assert operation.kind == "credentials.sign_in" and operation.target == {
        "method": "livekit_cloud",
        "set": sorted(FILLS.values()),
    }
    await host.phase(operation, "signing_in")

    # The page to approve it at, for who asked for it alone; never in the operation's record.
    step = host.sign_in.step(DEVICE, operation.id)
    assert step["link"].startswith("https://cloud.livekit.io/cli/claim?t=")
    with pytest.raises(ManagementError) as refused:
        host.sign_in.step(OTHER, operation.id)
    assert refused.value.code == "forbidden"
    assert step["link"] not in host.journal(operation)
    assert host.kept() == [operation.id]  # Its recovery written before it signed in

    # Approved on the device: who signed in and the projects, with what the Host holds now.
    host.fake.approve()
    await host.phase(operation, "choosing")
    step = host.sign_in.step(DEVICE, operation.id)
    assert step["link"] is None and step["account"] == {
        "name": "Ada Person",
        "email": "ada@example.org",
    }
    project = step["projects"][0]
    assert (
        project["name"] == "alpha_avatar_demo"
        and project["url"] == "wss://alpha-demo.livekit.cloud"
    )
    assert {"name": "LIVEKIT_URL", "source": "stored", "stored": True} in step["existing"]
    assert {"name": "LIVEKIT_API_KEY", "source": None, "stored": False} in step["existing"]
    with pytest.raises(ManagementError) as refused:
        host.sign_in.choose(DEVICE, operation.id, "p_not_listed")
    assert refused.value.code == "invalid_request"

    chosen = host.sign_in.choose(DEVICE, operation.id, project["id"])
    assert chosen["chosen"] == project["id"]
    assert host.sign_in.choose(DEVICE, operation.id, project["id"])["chosen"] == project["id"]
    ended = await host.ended(operation)
    assert ended.state == "succeeded", ended.error
    assert ended.result == {
        "project": {"name": "alpha_avatar_demo", "url": "wss://alpha-demo.livekit.cloud"},
        "set": sorted(FILLS.values()),
        "cleanup": {"key": "kept", "session": "confirmed", "home": "confirmed"},
    }

    # The three written together, over what was there; another credential kept.
    made = [key for key in host.fake.keys() if key["apiKey"] != "APIold"]
    assert len(made) == 1 and made[0]["description"] == f"AlphaAvatar Host · {operation.id}"
    stored = stored_credentials(host.paths)
    assert stored["LIVEKIT_URL"] == "wss://alpha-demo.livekit.cloud"
    assert stored["LIVEKIT_API_KEY"] == made[0]["apiKey"] and stored["LIVEKIT_API_SECRET"]
    assert stored["OTHER_KEY"] == "x"
    assert {key["apiKey"] for key in host.fake.keys()} == {made[0]["apiKey"], "APIold", *old}

    # Signed out, its home and record gone; it never ran outside its home nor read the Host's.
    assert host.fake.sessions() == [] and host.kept() == []
    for call in host.fake.calls():
        assert call["home"] == str(host.records.home(operation.id))
        assert not any(name.startswith("LIVEKIT_") for name in call["env"])
    assert [call["args"][:3] for call in host.fake.calls()][1:3] == [
        ["project", "list", "--json"],
        ["project", "key", "create"],
    ]
    assert sum(call["args"][:3] == ["project", "key", "create"] for call in host.fake.calls()) == 1
    after = host.sign_in.step(DEVICE, operation.id)
    assert after["account"] is None and after["projects"] is None and after["link"] is None
    secrets_out(host, host.journal(ended), json.dumps(after), *written)
    assert len(written) >= 3  # Before signing in, before creating, once kept: each without one


async def test_a_sign_in_is_asked_once_with_its_request_and_refused_where_it_cannot_run(host):
    operation = await host.start()
    request = operation.request
    assert await host.sign_in.start(DEVICE, "livekit_cloud", request=request) is operation
    with pytest.raises(ManagementError) as refused:
        await host.start()  # Another change of the Host's credentials runs
    assert refused.value.code == "operation_in_progress"
    with pytest.raises(ManagementError) as refused:
        await host.configuration.write_credentials(DEVICE, {"A_KEY": "v"}, [])
    assert refused.value.code == "operation_in_progress"
    host.operations.cancel(DEVICE, operation.id)
    await host.ended(operation)

    request = requested(DEVICE, next(KEYS), "credentials.sign_in", {"method": "another"})
    with pytest.raises(ManagementError) as refused:
        await host.sign_in.start(DEVICE, "another", request=request)
    assert refused.value.code == "sign_in_unavailable"
    with pytest.raises(ManagementError) as refused:
        await host.sign_in.start(DEVICE, "livekit_cloud", request=None)
    assert refused.value.code == "invalid_request"

    unavailable = LiveKitCloud(cli=StandInCLI(host.fake, reason="no build here"))  # type: ignore[arg-type]
    service = SignInService(host.paths, host.operations, environ={}, methods=[unavailable])
    assert (await service.methods(DEVICE))["methods"] == [
        {
            "method": "livekit_cloud",
            "name": "LiveKit Cloud",
            "fills": FILLS,
            "key_kind": "personal",
            "version": "3.0.2",
            "available": False,
            "reason": "no build here",
        }
    ]
    request = requested(DEVICE, next(KEYS), "credentials.sign_in", {})
    with pytest.raises(ManagementError) as refused:
        await service.start(DEVICE, "livekit_cloud", request=request)
    assert refused.value.code == "sign_in_unavailable"


@pytest.mark.parametrize(
    ("make", "code", "said"),
    [
        (lambda fake: fake.deny(), "sign_in_denied", "declined"),
        (lambda fake: fake.modes("signin_fail"), "sign_in_failed", "did not complete"),
        (lambda fake: fake.projects([]), "no_projects", "no project"),
    ],
)
async def test_a_sign_in_declined_failed_or_with_no_project_ends_so_signed_out(
    host, make, code, said
):
    make(host.fake)
    operation = await host.start()
    if code == "no_projects":
        await host.phase(operation, "signing_in")
        host.fake.approve()
    ended = await host.ended(operation)
    assert (
        ended.state == "failed" and ended.error["code"] == code and said in ended.error["message"]
    )
    assert ended.result["cleanup"]["key"] == "not_needed"
    assert host.fake.sessions() == [] and host.kept() == [] and host.fake.keys() == []


async def test_a_sign_in_not_approved_or_a_project_not_chosen_in_time_expires_signed_out(tmp_path):
    host = Host(tmp_path / "a", sign_in_timeout=1)
    ended = await host.ended(await host.start())
    assert ended.error["code"] == "sign_in_expired" and host.kept() == []

    host = Host(tmp_path / "b", choose_timeout=0.3)
    operation = await host.start()
    await signed_in(host, operation)
    ended = await host.ended(operation)
    assert (
        ended.error["code"] == "sign_in_expired"
        and "No project was chosen" in ended.error["message"]
    )
    assert host.fake.sessions() == [] and host.fake.keys() == [] and host.kept() == []


async def test_a_choice_is_one_of_those_listed_made_once_by_who_asked(host):
    operation = await host.start()
    await host.phase(operation, "signing_in")
    with pytest.raises(ManagementError) as refused:
        host.sign_in.choose(DEVICE, operation.id, "p_any")  # Before the projects are listed
    assert refused.value.code == "sign_in_not_choosing"
    host.fake.projects(
        [
            {"id": "p1", "name": "one", "url": "wss://one.livekit.cloud"},
            {"id": "p2", "name": "two", "url": "wss://two.livekit.cloud"},
            {"id": "p3", "name": "no server", "url": ""},
        ]
    )
    host.fake.approve()
    await host.phase(operation, "choosing")
    assert [p["id"] for p in host.sign_in.step(DEVICE, operation.id)["projects"]] == ["p1", "p2"]
    with pytest.raises(ManagementError) as refused:
        host.sign_in.choose(OTHER, operation.id, "p1")
    assert refused.value.code == "forbidden"
    host.sign_in.choose(DEVICE, operation.id, "p2")
    with pytest.raises(ManagementError) as refused:
        host.sign_in.choose(DEVICE, operation.id, "p1")
    assert refused.value.code == "sign_in_chosen"
    ended = await host.ended(operation)
    assert ended.result["project"]["name"] == "two"
    with pytest.raises(ManagementError) as refused:
        host.sign_in.choose(DEVICE, operation.id, "p2")
    assert refused.value.code == "operation_ended"


async def test_a_key_refused_by_the_project_is_not_made_and_the_session_signed_out(host):
    host.fake.modes("create_permission")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    # Refused as the CLI words it itself: not made, nothing to delete; signed out.
    assert (
        ended.error["code"] == "permission_denied"
        and ended.result["cleanup"]["key"] == "not_needed"
    )
    assert host.fake.keys() == [] and host.fake.sessions() == [] and host.kept() == []


@pytest.mark.parametrize("mode", ["create_lost", "create_garbage"])
async def test_a_key_whose_answer_was_lost_is_found_by_its_mark_deleted_never_made_again(
    host, mode
):
    host.fake.modes(mode)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.error["code"] == "key_unknown" and "deleted" in ended.error["message"]
    assert ended.result["cleanup"] == {
        "key": "confirmed",
        "session": "confirmed",
        "home": "confirmed",
    }
    assert host.fake.keys() == [] and stored_credentials(host.paths) == {}
    assert sum(call["args"][:3] == ["project", "key", "create"] for call in host.fake.calls()) == 1


async def test_a_key_not_known_whose_list_cannot_be_read_is_kept_its_session_held_then_cleaned(
    host,
):
    """Review of 154e78a3 (H2): a key not known is kept to look for again with what can reach
    it: its session held, not signed out, so a later cleanup can still find and delete it."""
    host.fake.modes("create_lost", "list_fail")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.error["code"] == "key_unknown" and "looked for again" in ended.error["message"]
    assert ended.result["cleanup"] == {"key": "unknown", "session": "held", "home": "kept"}
    pending = (await host.sign_in.methods(DEVICE))["pending"]
    assert pending == [
        {
            "operation": operation.id,
            "readable": True,
            "method": "livekit_cloud",
            "project": "alpha_avatar_demo",
            "left": {"key": "unknown", "session": "held"},
        }
    ]
    assert len(host.fake.keys()) == 1 and len(host.fake.sessions()) == 1

    # Its list read again: found by its mark, confirmed unsaved, deleted; then signed out.
    host.fake.modes()
    cleanup = await host.sign_in.clean_up(
        DEVICE, [], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    assert done.result["cleanups"] == [
        {
            "operation": operation.id,
            "readable": True,
            "project": "alpha_avatar_demo",
            "key": "confirmed",
            "session": "confirmed",
            "home": "removed",
        }
    ]
    assert host.fake.keys() == [] and host.fake.sessions() == [] and host.kept() == []


async def test_a_key_not_known_let_go_signs_its_held_session_out_and_says_it_forgotten(host):
    host.fake.modes("create_lost", "list_fail")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    await host.ended(operation)

    cleanup = await host.sign_in.clean_up(
        DEVICE, [operation.id], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    # The key let go, never confirmed; the session no longer needed for it, signed out.
    assert done.result["cleanups"][0]["key"] == "forgotten"
    assert done.result["cleanups"][0]["session"] == "confirmed"
    assert host.fake.sessions() == [] and host.kept() == [] and len(host.fake.keys()) == 1


async def test_a_key_the_host_cannot_keep_is_deleted_and_the_credentials_left_as_they_were(
    host, monkeypatch
):
    files.update_credentials(host.paths, {"LIVEKIT_API_KEY": "APIbefore"}, [])

    def full(*_):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(files, "update_credentials", full)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.error["code"] == "credentials_unsaved"
    assert ended.result["cleanup"] == {
        "key": "confirmed",
        "session": "confirmed",
        "home": "confirmed",
    }
    assert host.fake.keys() == [] and stored_credentials(host.paths) == {
        "LIVEKIT_API_KEY": "APIbefore"
    }


@pytest.mark.parametrize("failure", [OSError(5, "Input/output error"), RuntimeError("late")])
async def test_a_write_failing_after_its_commit_is_kept_as_the_credentials_hold_it(
    host, monkeypatch, failure
):
    """Review of 33f674ef: the credentials written, then the write failing (after its commit):
    the key is what they hold, so it is kept, never deleted; a write's own failure ends the
    sign-in as saved, any other failure as it is, its key kept all the same."""
    write = files.update_credentials

    def committed_then_failed(*given):
        write(*given)
        raise failure

    monkeypatch.setattr(files, "update_credentials", committed_then_failed)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    if isinstance(failure, OSError):
        assert ended.state == "succeeded" and ended.result["cleanup"]["key"] == "kept"
    else:
        assert ended.state == "failed"
    made = host.fake.keys()
    assert len(made) == 1 and stored_credentials(host.paths)["LIVEKIT_API_KEY"] == made[0]["apiKey"]
    assert host.fake.sessions() == [] and host.kept() == []


async def test_a_cancel_while_its_credentials_are_written_ends_it_as_the_write_did(
    host, monkeypatch
):
    """Review of 33f674ef: a cancel arriving while the credentials are written lets the write
    end, and the sign-in ends as it did (``to_its_end``): saved, its key kept, never deleted."""
    write, began, release = files.update_credentials, threading.Event(), threading.Event()

    def slow(*given):
        began.set()
        release.wait(30)
        write(*given)

    monkeypatch.setattr(files, "update_credentials", slow)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    await asyncio.to_thread(began.wait, 30)
    host.operations.cancel(DEVICE, operation.id)
    release.set()
    ended = await host.ended(operation)
    assert ended.state == "succeeded" and ended.result["cleanup"]["key"] == "kept"
    made = host.fake.keys()
    assert len(made) == 1 and stored_credentials(host.paths)["LIVEKIT_API_KEY"] == made[0]["apiKey"]
    assert host.fake.sessions() == [] and host.kept() == []


async def test_kept_but_not_signed_out_is_said_and_signed_out_again_later(host):
    host.fake.modes("revoke_fail")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.state == "succeeded" and ended.result["cleanup"] == {
        "key": "kept",
        "session": "unknown",
        "home": "kept",
    }
    assert len(host.fake.sessions()) == 1 and host.kept() == [operation.id]
    assert (await host.sign_in.methods(DEVICE))["pending"][0]["left"] == {
        "key": "kept",
        "session": "unknown",
    }

    host.fake.modes()
    cleanup = await host.sign_in.clean_up(
        DEVICE, [], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    assert done.result["cleanups"] == [
        {
            "operation": operation.id,
            "readable": True,
            "project": "alpha_avatar_demo",
            "key": "kept",
            "session": "confirmed",
            "home": "removed",
        }
    ]
    assert host.fake.sessions() == [] and host.kept() == [] and len(host.fake.keys()) == 1


@pytest.mark.parametrize("at", ["signing_in", "choosing"])
async def test_canceled_while_waiting_for_the_person_ends_its_cli_and_signs_out(host, at):
    operation = await host.start()
    if at == "choosing":
        await signed_in(host, operation)
    else:
        await host.phase(operation, "signing_in")
    host.operations.cancel(DEVICE, operation.id)
    ended = await host.ended(operation)
    assert ended.state == "canceled" and ended.result["cleanup"]["key"] == "not_needed"
    assert host.fake.sessions() == [] and host.kept() == [] and host.fake.keys() == []


async def test_nothing_is_signed_in_or_made_where_its_recovery_cannot_be_written_first(
    host, monkeypatch
):
    original = SignInRecords.write

    def failing(self, record):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(SignInRecords, "write", failing)
    ended = await host.ended(await host.start())
    assert ended.error["code"] == "recovery_unsaved" and host.fake.calls() == []

    # Written before the sign-in, not before the key: signed in, no key made, signed out.
    writes = 0

    def second_fails(self, record):
        nonlocal writes
        writes += 1
        if record.mark is not None:
            raise OSError(28, "No space left on device")
        return original(self, record)

    monkeypatch.setattr(SignInRecords, "write", second_fails)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.error["code"] == "recovery_unsaved" and host.fake.keys() == []
    assert host.fake.sessions() == [] and not any(
        call["args"][:3] == ["project", "key", "create"] for call in host.fake.calls()
    )


async def test_what_a_stopped_host_left_is_cleaned_up_as_it_starts_its_own_key_alone(host):
    project = host.fake._read("projects.json", [])[0]["id"]  # noqa: SLF001

    def left(operation: str, *, committed_key: str | None = None) -> None:
        """A sign-in the Host stopped under, its key made under its mark."""
        mark = f"AlphaAvatar Host · {operation}"
        record = SignInRecord(
            operation,
            "livekit_cloud",
            dict(FILLS),
            project={"id": project, "name": "demo"},
            mark=mark,
        )
        host.records.write(record)
        home = host.records.make_home(operation)
        host.fake.sign_in_session(home)
        host.fake.add_key(project, committed_key or "APImade" + operation[:4], mark)

    left("a" * 16)  # Made, its secret lost with the process: never kept
    files.update_credentials(host.paths, {"LIVEKIT_API_KEY": "APIkept0000"}, [])
    left("b" * 16, committed_key="APIkept0000")  # Written before it stopped: kept
    host.fake.add_key(project, "APIother", "The person's own")

    service = host.again()
    await service.load()
    cleanup = host.operations.running("credentials.sign_in_cleanup")
    assert cleanup is not None
    done = await asyncio.wait_for(host.operations.settled(cleanup), 60)
    assert done.result["cleanups"] == [
        {
            "operation": "a" * 16,
            "readable": True,
            "project": "demo",
            "key": "confirmed",
            "session": "confirmed",
            "home": "removed",
        },
        {
            "operation": "b" * 16,
            "readable": True,
            "project": "demo",
            "key": "kept",
            "session": "confirmed",
            "home": "removed",
        },
    ]
    assert {key["apiKey"] for key in host.fake.keys()} == {"APIkept0000", "APIother"}
    assert host.fake.sessions() == [] and host.kept() == []


async def test_a_record_that_cannot_be_read_or_a_home_gone_is_said_kept_and_let_go_only_as_asked(
    host,
):
    operation = "c" * 16
    (host.paths.host.sign_in_dir).mkdir(parents=True)
    (host.paths.host.sign_in_dir / f"{operation}.json").write_text("{not json")
    gone = "d" * 16
    host.records.write(SignInRecord(gone, "livekit_cloud", dict(FILLS)))  # Its home removed by hand

    pending = (await host.sign_in.methods(DEVICE))["pending"]
    assert {"operation": operation, "readable": False, "method": None} in pending
    cleanup = await host.sign_in.clean_up(
        DEVICE, [], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    found = {item["operation"]: item for item in done.result["cleanups"]}
    assert found[operation]["readable"] is False and "not readable" in found[operation]["problem"]
    assert found[gone]["session"] == "unreadable" and found[gone]["home"] == "kept"
    assert sorted(host.kept()) == [operation, gone]  # Never taken for cleaned up

    cleanup = await host.sign_in.clean_up(
        DEVICE, [operation, gone], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    found = {item["operation"]: item for item in done.result["cleanups"]}
    assert found[operation] == {"operation": operation, "readable": False, "forgotten": True}
    assert found[gone]["session"] == "forgotten" and host.kept() == []


"""Review of 154e78a3: what cannot be read or is not known is never taken for none"""


def blinded(monkeypatch) -> dict[str, bool]:
    """The stored credentials made unreadable to the sign-in while ``switch["blind"]`` (for one
    reading only where ``switch["once"]``)."""
    from alphaavatar.host.configs.credentials import sources

    real, switch = sources.stored_credentials, {"blind": False, "once": False}

    def reading(paths):
        if switch["blind"]:
            switch["blind"] = not switch["once"]
            raise OSError(5, "Input/output error")
        return real(paths)

    monkeypatch.setattr(sources, "stored_credentials", reading)
    return switch


async def cleaned(host: Host) -> list[dict]:
    cleanup = await host.sign_in.clean_up(
        DEVICE, [], request=requested(DEVICE, next(KEYS), "c", {})
    )
    return (await host.ended(cleanup)).result["cleanups"]


async def test_committed_then_failing_with_the_credentials_unreadable_deletes_no_key(
    host, monkeypatch
):
    """H1, after its commit: the write fails and the credentials cannot be read, so whether the
    key was saved is not known: never deleted, its record (key, mark) and its session kept to
    finish; read again, it is found saved: kept, then signed out."""
    switch, write = blinded(monkeypatch), files.update_credentials

    def committed_then_failed(*given):
        write(*given)
        switch["blind"] = True
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(files, "update_credentials", committed_then_failed)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.state == "failed" and ended.error["code"] == "credentials_unknown"
    assert ended.result["cleanup"] == {"key": "unknown", "session": "held", "home": "kept"}
    made = host.fake.keys()
    assert len(made) == 1 and stored_credentials(host.paths)["LIVEKIT_API_KEY"] == made[0]["apiKey"]
    record = host.records.read(operation.id)
    assert record is not None and record.key == made[0]["apiKey"] and not record.committed
    assert len(host.fake.sessions()) == 1

    switch["blind"] = False
    assert await cleaned(host) == [
        {
            "operation": operation.id,
            "readable": True,
            "project": "alpha_avatar_demo",
            "key": "kept",
            "session": "confirmed",
            "home": "removed",
        }
    ]
    assert host.fake.keys() == made and host.fake.sessions() == [] and host.kept() == []


async def test_a_write_failing_with_the_credentials_unreadable_keeps_the_key_until_read(
    host, monkeypatch
):
    """H1, at once: nothing written, the credentials not readable as it ends: its key is never
    deleted on that; read again and confirmed unsaved, it is deleted, then signed out."""
    switch = blinded(monkeypatch)

    def full(*_):
        switch["blind"] = True
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(files, "update_credentials", full)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.error["code"] == "credentials_unknown"
    assert ended.result["cleanup"] == {"key": "unknown", "session": "held", "home": "kept"}
    assert len(host.fake.keys()) == 1

    switch["blind"] = False
    found = await cleaned(host)
    assert found[0]["key"] == "confirmed" and found[0]["session"] == "confirmed"
    assert host.fake.keys() == [] and host.fake.sessions() == [] and host.kept() == []


async def test_a_stopped_host_whose_credentials_cannot_be_read_deletes_no_key_as_it_starts(
    host, monkeypatch
):
    """H1, as the Host starts: a key written before the Host stopped, its record not yet saying
    so, the credentials not readable: never deleted; readable again, found saved and kept."""
    project = host.fake._read("projects.json", [])[0]["id"]  # noqa: SLF001
    operation, mark = "e" * 16, f"AlphaAvatar Host · {'e' * 16}"
    host.records.write(
        SignInRecord(
            operation,
            "livekit_cloud",
            dict(FILLS),
            project={"id": project, "name": "demo"},
            mark=mark,
            key="APIsaved0000",
        )
    )
    host.fake.sign_in_session(host.records.make_home(operation))
    host.fake.add_key(project, "APIsaved0000", mark)
    files.update_credentials(host.paths, {"LIVEKIT_API_KEY": "APIsaved0000"}, [])
    switch = blinded(monkeypatch)
    switch["blind"] = True

    service = host.again()
    await service.load()
    done = await asyncio.wait_for(
        host.operations.settled(host.operations.running("credentials.sign_in_cleanup")), 60
    )
    assert done.result["cleanups"][0] | {"operation": None} == {
        "operation": None,
        "readable": True,
        "project": "demo",
        "key": "unknown",
        "session": "held",
        "home": "kept",
    }
    assert [key["apiKey"] for key in host.fake.keys()] == ["APIsaved0000"]

    switch["blind"] = False
    host.sign_in = service
    found = await cleaned(host)
    assert found[0]["key"] == "kept" and found[0]["session"] == "confirmed"
    assert [key["apiKey"] for key in host.fake.keys()] == ["APIsaved0000"] and host.kept() == []


async def test_a_cancel_while_its_key_is_made_keeps_its_record_and_finds_that_key(host):
    """H2: the project and mark held before the key is asked; canceled while it is made (its
    CLI ended), the key is not taken for none: looked for by its mark, confirmed unsaved and
    deleted, then signed out."""
    host.fake.modes("create_wait")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    for _ in range(600):
        if host.fake.keys():
            break
        await asyncio.sleep(0.02)
    record = host.records.read(operation.id)
    assert record is not None and record.mark == f"AlphaAvatar Host · {operation.id}"
    host.operations.cancel(DEVICE, operation.id)
    ended = await host.ended(operation)
    assert ended.state == "canceled"
    assert ended.result["cleanup"] == {
        "key": "confirmed",
        "session": "confirmed",
        "home": "confirmed",
    }
    assert host.fake.keys() == [] and host.fake.sessions() == [] and host.kept() == []


async def test_a_cancel_before_its_key_is_listed_keeps_it_pending_never_not_needed(
    host, monkeypatch
):
    """H2: canceled while the key is asked, none listed yet: whether one was made stays not
    known (never "nothing to clean up"), its record and session kept; looked for again later,
    none is there: confirmed, signed out."""
    monkeypatch.setattr("alphaavatar.host.service.sessions.livekit.cloud.session.LIST_GAP", 0.05)
    host.fake.modes("create_wait_first")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    for _ in range(600):
        if any(call["args"][:3] == ["project", "key", "create"] for call in host.fake.calls()):
            break
        await asyncio.sleep(0.02)
    host.operations.cancel(DEVICE, operation.id)
    ended = await host.ended(operation)
    assert ended.state == "canceled"
    assert ended.result["cleanup"] == {"key": "unknown", "session": "held", "home": "kept"}
    assert host.kept() == [operation.id] and len(host.fake.sessions()) == 1

    # Looked for again, none listed: still not known (review of 2e350a83), until let go.
    host.fake.modes()
    found = await cleaned(host)
    assert found[0]["key"] == "unknown" and found[0]["session"] == "held"
    assert host.kept() == [operation.id] and len(host.fake.sessions()) == 1
    cleanup = await host.sign_in.clean_up(
        DEVICE, [operation.id], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    assert done.result["cleanups"][0]["key"] == "forgotten"
    assert host.fake.keys() == [] and host.fake.sessions() == [] and host.kept() == []


def unreadable_session(host: Host, operation: str, *, token: str | None = None) -> None:
    """The session file of ``operation``'s home, made not readable as YAML: holding its token
    in a form the CLI still reads (``token``), or none it can."""
    config = host.records.home(operation) / ".livekit" / "cli-config.yaml"
    config.write_text(f"users:\n\tsession_token: {token}\n" if token else "users: [unclosed\n")


async def test_a_session_file_that_cannot_be_read_is_never_taken_for_signed_out(host):
    """H3: its home's session file not readable, the sign-out still tried; the CLI unable too,
    the home (what holds the session) and record are kept and said, never removed; let go only
    as the person asks, and then said let go, not signed out."""
    operation = await host.start()
    await signed_in(host, operation)
    unreadable_session(host, operation.id)
    host.operations.cancel(DEVICE, operation.id)
    ended = await host.ended(operation)
    assert ended.result["cleanup"] == {"key": "not_needed", "session": "unreadable", "home": "kept"}
    assert host.kept() == [operation.id] and host.records.home(operation.id).is_dir()
    assert len(host.fake.sessions()) == 1
    assert (
        sum(
            call["args"][:2] == ["cloud", "auth"] and "--revoke" in call["args"]
            for call in host.fake.calls()
        )
        == 1
    )

    found = await cleaned(host)
    assert found[0]["session"] == "unreadable" and host.kept() == [operation.id]
    cleanup = await host.sign_in.clean_up(
        DEVICE, [operation.id], request=requested(DEVICE, next(KEYS), "c", {})
    )
    done = await host.ended(cleanup)
    assert done.result["cleanups"][0]["session"] == "forgotten" and host.kept() == []


async def test_a_session_file_only_the_cli_can_read_is_signed_out_and_confirmed(host):
    operation = await host.start()
    await signed_in(host, operation)
    unreadable_session(host, operation.id, token=host.fake.sessions()[0])
    host.operations.cancel(DEVICE, operation.id)
    ended = await host.ended(operation)
    assert ended.result["cleanup"] == {
        "key": "not_needed",
        "session": "confirmed",
        "home": "confirmed",
    }
    assert host.fake.sessions() == [] and host.kept() == []


async def test_a_record_whose_cleanup_this_host_does_not_read_is_said_unreadable(host):
    operation = "f" * 16
    record = SignInRecord(operation, "livekit_cloud", dict(FILLS)).to_dict()
    host.paths.host.sign_in_dir.mkdir(parents=True)
    (host.paths.host.sign_in_dir / f"{operation}.json").write_text(
        json.dumps(record | {"cleanup": {"session": "gone_somewhere"}})
    )
    assert (await host.sign_in.methods(DEVICE))["pending"] == [
        {"operation": operation, "readable": False, "method": None}
    ]


async def test_committed_then_failing_read_again_before_it_ends_ends_saved(host, monkeypatch):
    """H1: the credentials unreadable as the write failed, readable again as the sign-in ends:
    the key found as they hold it, so it ends saved, kept, signed out."""
    switch, write = blinded(monkeypatch), files.update_credentials

    def committed_then_failed(*given):
        write(*given)
        switch["blind"], switch["once"] = True, True
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(files, "update_credentials", committed_then_failed)
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.state == "succeeded", ended.error
    assert ended.result["cleanup"] == {"key": "kept", "session": "confirmed", "home": "confirmed"}
    assert len(host.fake.keys()) == 1 and host.fake.sessions() == [] and host.kept() == []


async def test_a_sign_out_the_cli_claims_with_its_session_still_there_is_not_confirmed(host):
    """H3: signed out only once its home holds no session, whatever the CLI says."""
    host.fake.modes("revoke_lies")
    operation = await host.start()
    await signed_in(host, operation)
    host.operations.cancel(DEVICE, operation.id)
    ended = await host.ended(operation)
    assert ended.result["cleanup"] == {"key": "not_needed", "session": "unknown", "home": "kept"}
    assert host.kept() == [operation.id] and len(host.fake.sessions()) == 1


@pytest.mark.parametrize("saved", [True, False])
async def test_a_key_named_by_its_record_whose_list_cannot_be_read_is_kept_only_as_saved(
    host, saved
):
    """H1, as the Host starts: its key named by its record, the project's keys not readable: kept
    where the credentials hold it; otherwise not known, kept to look for, never taken for kept."""
    project = host.fake._read("projects.json", [])[0]["id"]  # noqa: SLF001
    operation, mark = "9" * 16, f"AlphaAvatar Host · {'9' * 16}"
    host.records.write(
        SignInRecord(
            operation,
            "livekit_cloud",
            dict(FILLS),
            project={"id": project, "name": "demo"},
            mark=mark,
            key="APInamed0000",
        )
    )
    host.fake.sign_in_session(host.records.make_home(operation))
    host.fake.add_key(project, "APInamed0000", mark)
    if saved:
        files.update_credentials(host.paths, {"LIVEKIT_API_KEY": "APInamed0000"}, [])
    host.fake.modes("list_fail")
    found = await cleaned(host)
    assert found[0]["key"] == ("kept" if saved else "unknown")
    assert host.kept() == ([] if saved else [operation])
    assert [key["apiKey"] for key in host.fake.keys()] == ["APInamed0000"]


"""Review of 2e350a83: a key whose answer was lost, and the session it needs"""


async def test_a_key_whose_answer_was_lost_and_no_list_shows_stays_not_known_however_looked_for(
    host, monkeypatch
):
    """P2-1: the answer of a create lost, no list showing a key: none listed proves nothing, at
    once, as asked again, or as the Host starts again; its session held all along; let go only
    as the person asks, then signed out."""
    monkeypatch.setattr("alphaavatar.host.service.sessions.livekit.cloud.session.LIST_GAP", 0.05)
    host.fake.modes("create_lost_none")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    ended = await host.ended(operation)
    assert ended.error["code"] == "key_unknown"
    assert ended.result["cleanup"] == {"key": "unknown", "session": "held", "home": "kept"}

    host.fake.modes()
    for _ in range(2):  # Asked again, twice
        found = await cleaned(host)
        assert (found[0]["key"], found[0]["session"], found[0]["home"]) == (
            "unknown",
            "held",
            "kept",
        )
    service = host.again()  # The Host started again
    await service.load()
    done = await asyncio.wait_for(
        host.operations.settled(host.operations.running("credentials.sign_in_cleanup")), 60
    )
    assert (done.result["cleanups"][0]["key"], done.result["cleanups"][0]["session"]) == (
        "unknown",
        "held",
    )
    assert host.kept() == [operation.id] and len(host.fake.sessions()) == 1
    assert not any("--revoke" in call["args"] for call in host.fake.calls())

    host.sign_in = service
    cleanup = await service.clean_up(
        DEVICE, [operation.id], request=requested(DEVICE, next(KEYS), "c", {})
    )
    let_go = await host.ended(cleanup)
    assert let_go.result["cleanups"][0]["key"] == "forgotten"
    assert let_go.result["cleanups"][0]["session"] == "confirmed"
    assert host.fake.sessions() == [] and host.kept() == []


async def test_a_key_not_known_keeps_its_session_while_its_home_cannot_be_read_for_a_moment(
    host, monkeypatch
):
    """P2-1: its key not known, its session file unreadable for a moment: never signed out on
    that (only that session can look for the key); readable again, still held, until the key
    is settled or let go."""
    monkeypatch.setattr("alphaavatar.host.service.sessions.livekit.cloud.session.LIST_GAP", 0.05)
    host.fake.modes("create_lost_none")
    operation = await host.start()
    step = await signed_in(host, operation)
    host.sign_in.choose(DEVICE, operation.id, step["projects"][0]["id"])
    await host.ended(operation)
    config = host.records.home(operation.id) / ".livekit" / "cli-config.yaml"
    held = config.read_text()

    host.fake.modes()
    config.write_text("users: [unclosed\n")  # Not readable for a moment
    found = await cleaned(host)
    assert found[0]["session"] == "held" and found[0]["key"] == "unknown"
    assert not any("--revoke" in call["args"] for call in host.fake.calls())
    assert len(host.fake.sessions()) == 1 and host.kept() == [operation.id]

    config.write_text(held)
    found = await cleaned(host)
    assert found[0]["session"] == "held" and len(host.fake.sessions()) == 1


@pytest.mark.parametrize("known", [True, False])
async def test_none_listed_confirms_a_key_only_where_its_answer_gave_its_id(host, known):
    """P2-1: as the Host starts, its key listed no longer: gone where its answer gave its ID (as
    a deletion is confirmed); not known where its answer was lost."""
    project = host.fake._read("projects.json", [])[0]["id"]  # noqa: SLF001
    operation, mark = "7" * 16, f"AlphaAvatar Host · {'7' * 16}"
    host.records.write(
        SignInRecord(
            operation,
            "livekit_cloud",
            dict(FILLS),
            project={"id": project, "name": "demo"},
            mark=mark,
            key="APIgone00000" if known else None,
        )
    )
    host.fake.sign_in_session(host.records.make_home(operation))
    found = await cleaned(host)
    assert found[0]["key"] == ("confirmed" if known else "unknown")
    assert host.kept() == ([] if known else [operation])


async def test_a_key_listed_no_longer_that_the_credentials_hold_is_kept_never_said_gone(host):
    """P2-1: a key whose ID its answer gave, listed no longer but held by the Host's saved
    credentials: kept as they hold it, never said deleted."""
    project = host.fake._read("projects.json", [])[0]["id"]  # noqa: SLF001
    operation, mark = "8" * 16, f"AlphaAvatar Host · {'8' * 16}"
    host.records.write(
        SignInRecord(
            operation,
            "livekit_cloud",
            dict(FILLS),
            project={"id": project, "name": "demo"},
            mark=mark,
            key="APIheld00000",
        )
    )
    host.fake.sign_in_session(host.records.make_home(operation))
    files.update_credentials(host.paths, {"LIVEKIT_API_KEY": "APIheld00000"}, [])
    found = await cleaned(host)
    assert found[0]["key"] == "kept"
    assert stored_credentials(host.paths)["LIVEKIT_API_KEY"] == "APIheld00000"
