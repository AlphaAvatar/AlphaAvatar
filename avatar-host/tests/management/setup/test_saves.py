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
import errno
import threading
from typing import TYPE_CHECKING

import pytest

import alphaavatar.plugins.persona.factory  # noqa: F401  # OpenCV sets its library path as it loads
from alphaavatar.agents.utils.files import atomic
from alphaavatar.host.configs import create_bundle
from alphaavatar.host.configs.files.editing import Change
from alphaavatar.host.service.management.components.configuration import ConfigurationService, files
from alphaavatar.host.service.management.components.operations import Operations, requested
from alphaavatar.host.service.management.components.setup import SetupService
from alphaavatar.host.service.management.components.setup.schemas import FormSave
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.workspace import ApplicationPaths

if TYPE_CHECKING:
    from pathlib import Path

ENVIRON = {"PYTHONDONTWRITEBYTECODE": "1", "ALPHAAVATAR_MODEL_OFFLINE": "1"}
VOICE = "profiles/alpha/plugins/foundation/voice/main"
LANGUAGE = ("voice", "stt", "init_config", "language")
KEY = "U2F2ZS1yZXF1ZXN0LUlEMA"  # 22 base64url characters


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    paths = ApplicationPaths.from_root(tmp_path / "home")
    create_bundle(paths, "alpha", avatar_id="alpha")
    return paths


def _setup(paths: ApplicationPaths, operations: Operations | None = None) -> SetupService:
    operations = operations or Operations()
    configuration = ConfigurationService(paths, operations, environ=ENVIRON)
    return SetupService(paths, operations, configuration, environ=ENVIRON)


def _file(paths: ApplicationPaths, name: str) -> Path:
    return paths.configs.root / f"{name}.yaml"


def _asked(paths: ApplicationPaths, *changes: Change, bundle: str = "alpha", **more) -> FormSave:
    """A save as a form read now asks it: over the revisions the bundle's files have."""
    return FormSave(
        files.snapshot(paths, bundle), changes, more.get("profiles", {}), more.get("reaches", ())
    )


def _edited(path: Path, old: str, new: str) -> str:
    text = path.read_text(encoding="utf-8")
    assert text.count(old) == 1, old
    path.write_text(text.replace(old, new), encoding="utf-8")
    return text.replace(old, new)


async def _saved(setup: SetupService, asked: FormSave, bundle: str = "alpha", **options):
    review = await setup.review(OWNER, bundle, asked)
    shown = FormSave(asked.revisions, asked.changes, asked.profiles, tuple(review["reaches"]))
    operation = await setup.save(OWNER, bundle, shown, **options)
    return review, await setup._operations.settled(operation)


async def test_a_hand_edited_file_saved_from_its_form_keeps_all_but_the_change(paths):
    """A file edited by hand, a comment, a model outside any list and a value the form does not
    ask, is read by the form as written; one setting saved changes its line alone, and the form
    read again has it, the rest as it was."""
    voice = _file(paths, VOICE)
    _edited(voice, "    language: null\n", "    # Mine.\n    language: null\n")
    hand = _edited(voice, "model: gpt-4o-transcribe", "model: my-own-transcriber")
    setup = _setup(paths)
    form = await setup.form(OWNER, "alpha")
    assert form["values"]["voice"]["stt"]["init_config"]["model"] == "my-own-transcriber"

    revisions = {file["name"]: file["revision"] for file in form["files"]}
    asked = FormSave(revisions, (Change(LANGUAGE, "zh"),), {})
    review, operation = await _saved(setup, asked)
    assert [file["name"] for file in review["files"]] == [VOICE]
    assert review["reaches"] == ["alpha"]

    assert operation.state == "succeeded"
    assert voice.read_text(encoding="utf-8") == hand.replace(
        "    language: null\n", "    language: zh\n"
    )
    planned = review["files"][0]
    assert operation.target == {
        "bundle": "alpha",
        "files": [
            {
                "file": VOICE,
                "base_revision": planned["base_revision"],
                "revision": planned["revision"],
            }
        ],
    }
    assert planned["revision"] == files.revision(voice.read_bytes())

    again = await setup.form(OWNER, "alpha")
    stt = again["values"]["voice"]["stt"]["init_config"]
    assert (stt["language"], stt["model"]) == ("zh", "my-own-transcriber")


async def test_a_file_changed_since_it_was_read_is_never_written_over(paths):
    """Changed after the form read it, a file refuses the save with every file as it is now,
    and keeps what was written meanwhile; read again, the same change saves over it. Changed
    after the save was checked, it fails the save, nothing written."""
    from alphaavatar.host.service.management.components.setup import saving

    asked = _asked(paths, Change(LANGUAGE, "zh"))
    meanwhile = _edited(
        _file(paths, VOICE), "    language: null\n", "    language: null  # Theirs\n"
    )
    setup = _setup(paths)
    with pytest.raises(ManagementError) as refused:
        await setup.review(OWNER, "alpha", asked)
    assert refused.value.code == "revision_conflict"
    assert refused.value.result["conflicts"] == [VOICE]
    assert refused.value.result["files"][VOICE] == files.revision(meanwhile.encode())
    assert _file(paths, VOICE).read_text(encoding="utf-8") == meanwhile

    _, operation = await _saved(setup, _asked(paths, Change(LANGUAGE, "zh")))
    assert operation.state == "succeeded"
    assert "    language: zh  # Theirs\n" in _file(paths, VOICE).read_text(encoding="utf-8")

    known = files.known_secrets(paths, ENVIRON)
    plan = saving.plan_save(
        paths, "alpha", files.snapshot(paths, "alpha"), (Change(LANGUAGE, "en"),), {}, known
    )
    late = _edited(_file(paths, VOICE), "# Theirs", "# Theirs again")
    with pytest.raises(ManagementError) as failed:
        saving.write_save(paths, plan)
    assert failed.value.code == "revision_conflict"
    assert _file(paths, VOICE).read_text(encoding="utf-8") == late


async def test_a_shared_file_is_saved_for_every_bundle_reading_it_once_they_are_shown(paths):
    """A profile two bundles name reaches both: a save showing one of them is refused, nothing
    written; showing both, it is written for both."""
    create_bundle(paths, "beta", avatar_id="beta")
    _edited(
        _file(paths, "bundles/beta"),
        "voice: beta/plugins/foundation/voice/main",
        "voice: alpha/plugins/foundation/voice/main",
    )
    setup = _setup(paths)
    asked = _asked(paths, Change(LANGUAGE, "zh"))
    review = await setup.review(OWNER, "alpha", asked)
    assert review["reaches"] == ["alpha", "beta"]

    before = _file(paths, VOICE).read_bytes()
    with pytest.raises(ManagementError) as refused:
        await setup.save(OWNER, "alpha", FormSave(asked.revisions, asked.changes, {}, ("alpha",)))
    assert refused.value.code == "impact_changed"
    assert refused.value.result["reaches"] == ["alpha", "beta"]
    assert _file(paths, VOICE).read_bytes() == before

    operation = await setup.save(
        OWNER, "alpha", FormSave(asked.revisions, asked.changes, {}, ("alpha", "beta"))
    )
    assert (await setup._operations.settled(operation)).state == "succeeded"
    assert "language: zh" in _file(paths, VOICE).read_text(encoding="utf-8")


async def test_a_save_through_a_link_writes_the_file_it_leads_to_and_the_link_stays(paths):
    """A profile name that is a link is saved in the file it leads to, by that file's name,
    reaching every bundle reading it; the link stays a link."""
    create_bundle(paths, "beta", avatar_id="beta")
    link = _file(paths, "profiles/beta/plugins/foundation/voice/main")
    link.unlink()
    link.symlink_to(_file(paths, VOICE))
    setup = _setup(paths)
    review, operation = await _saved(
        setup, _asked(paths, Change(LANGUAGE, "zh"), bundle="beta"), "beta"
    )
    assert [(f["name"], f["file"]) for f in review["files"]] == [
        ("profiles/beta/plugins/foundation/voice/main", VOICE)
    ]
    assert review["reaches"] == ["alpha", "beta"]
    assert operation.state == "succeeded"
    assert link.is_symlink() and "language: zh" in _file(paths, VOICE).read_text(encoding="utf-8")


async def test_a_profile_is_chosen_among_its_sections_and_written_as_the_reference(paths):
    """A section's profile is chosen among those its directory holds: its reference alone is
    written. One of another section's directory is refused; so is one for a section the bundle
    writes itself, until that is removed in the same save, which then writes both."""
    quiet = "alpha/plugins/foundation/voice/quiet"
    _file(paths, f"profiles/{quiet}").write_bytes(_file(paths, VOICE).read_bytes())
    bundle = _file(paths, "bundles/alpha")
    written = bundle.read_text(encoding="utf-8")
    setup = _setup(paths)

    for other in ("alpha/plugins/foundation/context/main", "alpha/plugins/foundation/voice/none"):
        with pytest.raises(ManagementError) as refused:
            await setup.review(OWNER, "alpha", _asked(paths, profiles={"voice": other}))
        assert refused.value.code == "invalid_change"

    _, operation = await _saved(setup, _asked(paths, profiles={"voice": quiet}))
    assert operation.state == "succeeded"
    assert bundle.read_text(encoding="utf-8") == written.replace(
        "voice: alpha/plugins/foundation/voice/main", f"voice: {quiet}"
    )

    # The bundle writing a section itself: chosen alone, refused; with it removed, both written.
    inline = "  tools: alpha/plugins/tools/tools/main\n"
    tools = _file(paths, "profiles/alpha/plugins/tools/tools/main").read_text(encoding="utf-8")
    body = "".join(f"  {line}\n" if line else "\n" for line in tools.splitlines())
    _edited(bundle, inline, "")
    bundle.write_text(bundle.read_text(encoding="utf-8") + f"tools:\n{body}", encoding="utf-8")
    chosen = {"tools": "alpha/plugins/tools/tools/main"}
    with pytest.raises(ManagementError) as refused:
        await setup.review(OWNER, "alpha", _asked(paths, profiles=chosen))
    assert refused.value.code == "invalid_change"
    _, operation = await _saved(
        setup, _asked(paths, Change(("tools",), remove=True), profiles=chosen)
    )
    assert operation.state == "succeeded"
    assert bundle.read_text(encoding="utf-8") == written.replace(
        "voice: alpha/plugins/foundation/voice/main", f"voice: {quiet}"
    ).replace(inline, "") + inline.lstrip().join(["  ", ""])


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (
            Change(("voice", "stt", "init_config", "api_key"), "sk-a-written-key"),
            "credential_value",
        ),
        (
            Change(("voice", "stt", "init_config", "prompt"), "say sk-stored-secret-value"),
            "credential_value",
        ),
        (Change(("voice", "stt", "init_config", "prompt"), "[redacted]"), "invalid_change"),
        (Change(("profiles", "voice"), "x"), "invalid_change"),
        (Change(("voice",), remove=True), "invalid_change"),
    ],
)
async def test_what_the_form_cannot_change_is_refused_and_nothing_written(paths, change, code):
    files.update_credentials(paths, {"OPENAI_API_KEY": "sk-stored-secret-value"}, [])
    before = {name: _file(paths, name).read_bytes() for name in files.snapshot(paths, "alpha")}
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).review(OWNER, "alpha", _asked(paths, change))
    assert refused.value.code == code
    assert "sk-a-written-key" not in refused.value.message
    assert {name: _file(paths, name).read_bytes() for name in before} == before


async def test_a_file_with_other_hard_links_is_never_parted_from_them(paths):
    voice = _file(paths, VOICE)
    other = voice.with_name("hard.yaml")
    other.hardlink_to(voice)
    before = voice.read_bytes()
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).review(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "zh")))
    assert (refused.value.code, refused.value.result["file"]) == ("config_uneditable", VOICE)
    assert voice.read_bytes() == before == other.read_bytes()


async def test_a_change_a_file_cannot_take_as_written_is_refused_and_its_text_offered(paths):
    voice = _file(paths, VOICE)
    text = voice.read_text(encoding="utf-8")
    start, end = text.index("stt:\n"), text.index("\ntts:")
    voice.write_text(text[:start] + "stt: {plugin: openai_segment}" + text[end:], encoding="utf-8")
    before = voice.read_bytes()
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).review(OWNER, "alpha", _asked(paths, Change(LANGUAGE, "zh")))
    assert refused.value.code == "config_uneditable"
    assert refused.value.result["file"] == VOICE
    assert refused.value.result["line"] == before.decode().count("\n", 0, start) + 1
    assert voice.read_bytes() == before


async def test_a_save_that_would_not_load_is_refused_at_the_line_it_would_write(paths):
    """Located in the text the save would write: three lines of prompt above put the setting at
    fault three lines lower than the file has it now."""
    path = ("voice", "stt", "init_config", "max_concurrent_requests")
    text = _file(paths, VOICE).read_text(encoding="utf-8")
    prompt = Change(("voice", "stt", "init_config", "prompt"), "one\ntwo\nthree\n")
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).review(OWNER, "alpha", _asked(paths, prompt, Change(path, "many")))
    assert refused.value.code == "config_refused"
    origins = refused.value.result["origins"]
    assert [(o["location"], o["file"]) for o in origins] == [
        (".".join(path), f"configs/{VOICE}.yaml")
    ]
    assert origins[0]["line"] == text[: text.index("max_concurrent_requests")].count("\n") + 4


async def test_a_save_whose_answer_was_lost_is_read_back_and_made_once(paths, tmp_path):
    """A save under a request ID is recorded before it is answered: read back by its ID, and
    asked again, it answers its operation, never saving a second time, though its files have
    changed since."""
    operations = Operations()
    await operations.load(tmp_path / "operations")
    setup = _setup(paths, operations)
    asked = _asked(paths, Change(LANGUAGE, "zh"), reaches=("alpha",))
    body = {
        "revisions": dict(asked.revisions),
        "changes": [{"path": list(LANGUAGE), "value": "zh"}],
    }
    request = requested(OWNER, KEY, "setup.save", body)
    first = await operations.settled(await setup.save(OWNER, "alpha", asked, request=request))
    assert first.state == "succeeded"
    written = _file(paths, VOICE).read_bytes()

    looked = operations.lookup(OWNER, KEY)
    assert (looked["found"], looked["operation"]["id"]) == ("operation", first.id)
    again = await setup.save(OWNER, "alpha", asked, request=request)
    assert again is first
    assert _file(paths, VOICE).read_bytes() == written
    await operations.aclose()


async def test_a_save_the_host_stopped_under_tells_file_by_file_what_it_wrote(
    paths, tmp_path, monkeypatch
):
    """The Host stopped as a save writes its second file: after a restart the save is
    interrupted, and its target says, by each file's revision now, the first written and the
    second not."""
    record = tmp_path / "operations"
    operations = Operations()
    await operations.load(record)
    setup = _setup(paths, operations)
    asked = _asked(paths, Change(LANGUAGE, "zh"), Change(("avatar", "timezone"), "Asia/Shanghai"))
    review = await setup.review(OWNER, "alpha", asked)
    shown = FormSave(asked.revisions, asked.changes, {}, tuple(review["reaches"]))

    real, stopped, gone = atomic.write_text_atomic, threading.Event(), threading.Event()

    def stops_at_the_second(path, text, *, durable=False):
        if not path.is_relative_to(paths.configs.root):  # The record of operations
            return real(path, text, durable=durable)
        if stopped.is_set():
            gone.wait(30)
            raise OSError(errno.EIO, "the Host was stopped")
        real(path, text, durable=durable)
        stopped.set()

    monkeypatch.setattr(atomic, "write_text_atomic", stops_at_the_second)
    operation = await setup.save(OWNER, "alpha", shown)
    await asyncio.to_thread(stopped.wait, 30)

    restarted = Operations()
    await restarted.load(record)  # As a new Host reads the record the stopped one left
    found = restarted.find(OWNER, operation.id)
    assert found.state == "interrupted"
    now = files.current_files(paths, {f["file"]: "" for f in found.target["files"]})
    told = {
        f["file"]: (
            "written"
            if now[f["file"]] == f["revision"]
            else "not written"
            if now[f["file"]] == f["base_revision"]
            else "changed"
        )
        for f in found.target["files"]
    }
    assert told == {VOICE: "written", "bundles/alpha": "not written"}

    gone.set()
    assert (await operations.settled(operation)).state == "failed"
    await operations.aclose()
    await restarted.aclose()
