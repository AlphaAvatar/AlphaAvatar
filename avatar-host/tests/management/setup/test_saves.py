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
import dataclasses
import errno
import json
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
from alphaavatar.host.service.management.components.sign_in import CHANGES
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.access import OWNER
from alphaavatar.host.workspace.schemas import ApplicationPaths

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
    configuration = ConfigurationService(paths, operations, environ=ENVIRON, changes=CHANGES)
    return SetupService(paths, operations, configuration, environ=ENVIRON)


def _file(paths: ApplicationPaths, name: str) -> Path:
    return paths.configs.root / f"{name}.yaml"


def _asked(paths: ApplicationPaths, *changes: Change, bundle: str = "alpha", **more) -> FormSave:
    """A save as a form read now asks it: over the revisions the bundle's files have, and each
    profile it chooses at the revision the form offers it at."""
    chosen = more.get("profiles", {})
    offered = files.profile_revisions(paths)
    revisions = files.snapshot(paths, bundle) | {
        f"profiles/{name}": offered[f"profiles/{name}"]
        for name in chosen.values()
        if f"profiles/{name}" in offered
    }
    return FormSave(revisions, changes, chosen, more.get("reaches", ()))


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


async def test_a_save_through_a_link_in_its_directory_writes_where_it_leads_and_no_further(paths):
    """A profile name that is a link within its directory is saved in the file it leads to, by
    that file's name, reaching every bundle reading it; the link stays a link. One leading out of
    its directory, into another group's, is refused before anything is read: nothing written."""
    create_bundle(paths, "beta", avatar_id="beta")
    near = _file(paths, VOICE).with_name("near.yaml")
    near.symlink_to("main.yaml")
    voice = "voice: beta/plugins/foundation/voice/main"
    _edited(_file(paths, "bundles/beta"), voice, "voice: alpha/plugins/foundation/voice/near")
    setup = _setup(paths)
    asked = _asked(paths, Change(LANGUAGE, "zh"), bundle="beta")
    review, operation = await _saved(setup, asked, "beta")
    assert [(f["name"], f["file"]) for f in review["files"]] == [
        ("profiles/alpha/plugins/foundation/voice/near", VOICE)
    ]
    assert (review["reaches"], operation.state) == (["alpha", "beta"], "succeeded")
    assert near.is_symlink() and "language: zh" in _file(paths, VOICE).read_text(encoding="utf-8")

    create_bundle(paths, "gamma", avatar_id="gamma")
    across = _file(paths, "profiles/gamma/plugins/foundation/voice/main")
    across.unlink()
    across.symlink_to(_file(paths, VOICE))
    before = _file(paths, VOICE).read_bytes()
    with pytest.raises(ManagementError) as refused:
        await setup.review(OWNER, "gamma", _asked(paths, Change(LANGUAGE, "en"), bundle="gamma"))
    assert (refused.value.code, refused.value.result["file"]) == (
        "config_uneditable",
        "profiles/gamma/plugins/foundation/voice/main",
    )
    assert _file(paths, VOICE).read_bytes() == before


async def test_two_files_of_a_save_that_are_one_file_refuse_it_whole(paths):
    """The voice and the context profiles, the second a link to the first: one file the save
    would write twice, by two names. Refused before either is read: nothing written."""
    context = _file(paths, "profiles/alpha/plugins/foundation/context/main")
    context.unlink()
    context.symlink_to(_file(paths, VOICE))
    before = _file(paths, VOICE).read_bytes()
    asked = _asked(paths, Change(LANGUAGE, "zh"), Change(("context", "init_config", "x"), 1))
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).review(OWNER, "alpha", asked)
    assert refused.value.code == "config_uneditable"
    assert "is the file" in refused.value.message
    assert _file(paths, VOICE).read_bytes() == before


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


async def test_a_profile_chosen_is_saved_only_at_the_revision_the_form_read_it_at(paths):
    """A profile chosen is bound to the revision the form read it at, as a file written is:
    changed since, or chosen with no revision given, it refuses the save, nothing written (the
    bundle, the profile, any other file); as it was read, it is chosen."""
    quiet = "alpha/plugins/foundation/voice/quiet"
    profile = _file(paths, f"profiles/{quiet}")
    profile.write_bytes(_file(paths, VOICE).read_bytes())
    chosen = {"voice": quiet}
    setup = _setup(paths)

    def state():
        return {path: path.read_bytes() for path in paths.configs.root.rglob("*.yaml")}

    async def refused(asked: FormSave) -> ManagementError:
        before = state()
        for call in (setup.review, setup.save):
            with pytest.raises(ManagementError) as refusal:
                await call(OWNER, "alpha", asked)
            assert state() == before
        return refusal.value

    # Changed after the form read it, before the save is planned.
    asked = _asked(paths, profiles=chosen, reaches=("alpha",))
    profile.write_bytes(profile.read_bytes() + b"# edited since the form read it\n")
    refusal = await refused(asked)
    assert (refusal.code, refusal.result["conflicts"]) == (
        "revision_conflict",
        [f"profiles/{quiet}"],
    )

    # Chosen with no revision given.
    asked = _asked(paths, profiles=chosen, reaches=("alpha",))
    given = {name: base for name, base in asked.revisions.items() if name != f"profiles/{quiet}"}
    refusal = await refused(FormSave(given, (), chosen, ("alpha",)))
    assert refusal.code == "invalid_change" and f"profiles/{quiet}" in refusal.message

    # As it was read: chosen.
    _, operation = await _saved(setup, _asked(paths, profiles=chosen))
    assert operation.state == "succeeded"
    assert f"voice: {quiet}" in _file(paths, "bundles/alpha").read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (
            Change(("voice", "stt", "init_config", "api_key"), "sk-a-written-key"),
            "credential_value",
        ),
        # Escaped, as OmegaConf reads it, the text reads no variable: it is the value itself.
        (
            Change(("voice", "stt", "init_config", "api_key"), r"\${sk-a-written-key}"),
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


async def test_a_save_is_written_only_while_what_decided_it_holds(paths):
    """Checked, a save is written only while what decided it holds, each checked again under the
    configuration's lock: the bundle's reference switched since, the profile it chooses changed,
    a link it writes through led elsewhere, a bundle come to read what it writes. Each refuses
    it, and nothing is written: neither the old target nor the new."""
    from alphaavatar.host.service.management.components.setup import saving

    known = files.known_secrets(paths, ENVIRON)
    quiet = "alpha/plugins/foundation/voice/quiet"
    _file(paths, f"profiles/{quiet}").write_bytes(_file(paths, VOICE).read_bytes())
    _file(paths, VOICE).with_name("near.yaml").symlink_to("main.yaml")
    bundle = _file(paths, "bundles/alpha")
    named = "voice: alpha/plugins/foundation/voice/main"

    def plan(*changes, profiles=None):
        given = _asked(paths, profiles=profiles or {}).revisions
        return saving.plan_save(paths, "alpha", given, changes, profiles or {}, known)

    def state():
        names = ("bundles/alpha", VOICE, f"profiles/{quiet}")
        return {name: _file(paths, name).read_bytes() for name in names}

    # The bundle's reference switched since: the save would write the profile it no longer reads.
    checked = plan(Change(LANGUAGE, "zh"))
    _edited(bundle, named, f"voice: {quiet}")
    before = state()
    with pytest.raises(ManagementError) as refused:
        saving.write_save(paths, checked)
    assert (refused.value.code, state()) == ("revision_conflict", before)
    _edited(bundle, f"voice: {quiet}", named)

    # The profile it chooses changed since it was checked.
    checked = plan(profiles={"voice": quiet})
    _file(paths, f"profiles/{quiet}").write_text("stt:\n  plugin: openai_segment\n")
    before = state()
    with pytest.raises(ManagementError) as refused:
        saving.write_save(paths, checked)
    assert (refused.value.code, refused.value.result["conflicts"]) == (
        "revision_conflict",
        [f"profiles/{quiet}"],
    )
    assert state() == before
    _file(paths, f"profiles/{quiet}").write_bytes(_file(paths, VOICE).read_bytes())

    # A link it writes through led elsewhere, within its directory still.
    _edited(bundle, named, "voice: alpha/plugins/foundation/voice/near")
    checked = plan(Change(LANGUAGE, "zh"))
    near = _file(paths, VOICE).with_name("near.yaml")
    near.unlink()
    near.symlink_to("quiet.yaml")
    before = state()
    with pytest.raises(ManagementError) as refused:
        saving.write_save(paths, checked)
    assert (refused.value.code, state()) == ("revision_conflict", before)
    _edited(bundle, "voice: alpha/plugins/foundation/voice/near", named)

    # A bundle come to read what it writes: it reaches one its caller never saw.
    checked = plan(Change(LANGUAGE, "zh"))
    create_bundle(paths, "beta", avatar_id="beta")
    _edited(_file(paths, "bundles/beta"), "voice: beta/plugins/foundation/voice/main", named)
    before = state()
    with pytest.raises(ManagementError) as refused:
        saving.write_save(paths, checked)
    assert (refused.value.code, refused.value.result["reaches"]) == (
        "impact_changed",
        ["alpha", "beta"],
    )
    assert state() == before


@pytest.mark.parametrize("kind", ["setup.save", "config.write"])
async def test_a_write_the_host_closes_under_ends_as_what_it_did(
    paths, tmp_path, monkeypatch, kind
):
    """The Host closing as a write is under way: its operation waits for it and ends as what it
    did, never canceled while the file goes on changing; read again after a restart, the same."""
    record = tmp_path / "operations"
    operations = Operations()
    await operations.load(record)
    real, begun, go = atomic.write_text_atomic, threading.Event(), threading.Event()

    def held(path, text, *, durable=False):
        if path.is_relative_to(paths.configs.root):  # Not the record of operations
            begun.set()
            go.wait(30)
        real(path, text, durable=durable)

    monkeypatch.setattr(atomic, "write_text_atomic", held)
    name = VOICE.removeprefix("profiles/")
    if kind == "setup.save":
        asked = _asked(paths, Change(LANGUAGE, "zh"), reaches=("alpha",))
        operation = await _setup(paths, operations).save(OWNER, "alpha", asked)
    else:
        configuration = ConfigurationService(paths, operations, environ=ENVIRON, changes=CHANGES)
        read = files.read_config(
            "profiles", name, *files.config_text(paths, "profiles", name), [], ()
        )
        text, base = read["text"] + "# Saved\n", read["revision"]
        operation = await configuration.write(OWNER, "profiles", name, text, base)
    await asyncio.to_thread(begun.wait, 30)

    closing = asyncio.ensure_future(operations.aclose())  # The Host stopping
    await asyncio.sleep(0.3)
    assert not operation.terminal  # Waiting for its write, not canceled
    go.set()
    await closing
    written = files.revision(_file(paths, VOICE).read_bytes())
    planned = (
        operation.target["files"][0]["revision"]
        if kind == "setup.save"
        else operation.target["revision"]
    )
    assert (operation.state, written) == ("succeeded", planned)

    restarted = Operations()
    await restarted.load(record)
    assert restarted.find(OWNER, operation.id).state == "succeeded"
    await restarted.aclose()


async def test_a_request_id_is_its_target_s_too_after_a_restart_as_before(paths, tmp_path):
    """The same request ID and body for another file is another request: refused, nothing
    written there; the same request again answers its operation. Both so after a restart."""
    record = tmp_path / "operations"

    async def service():
        operations = Operations()
        await operations.load(record)
        return operations, ConfigurationService(paths, operations, environ=ENVIRON, changes=CHANGES)

    operations, configuration = await service()
    name, other = VOICE.removeprefix("profiles/"), "alpha/plugins/foundation/loop/main"
    read = files.read_config("profiles", name, *files.config_text(paths, "profiles", name), [], ())
    body = {"text": read["text"] + "# Mine\n", "base_revision": read["revision"]}

    def asked(target):
        params = {"kind": "profiles", "name": target}
        return requested(OWNER, KEY, "configs.write", body, None, params)

    first = await configuration.write(OWNER, "profiles", name, *body.values(), request=asked(name))
    await operations.settled(first)
    loop = _file(paths, f"profiles/{other}").read_bytes()
    for _ in range(2):
        with pytest.raises(ManagementError) as refused:
            await configuration.write(
                OWNER, "profiles", other, *body.values(), request=asked(other)
            )
        assert refused.value.code == "request_conflict"
        again = await configuration.write(
            OWNER, "profiles", name, *body.values(), request=asked(name)
        )
        assert again.id == first.id
        assert _file(paths, f"profiles/{other}").read_bytes() == loop
        await operations.aclose()
        operations, configuration = await service()  # The Host restarted
    await operations.aclose()


@pytest.mark.parametrize(
    ("change", "code"),
    [
        # A header of any name: MCP declares a server's headers credentials, whole.
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {"url": "https://mcp.invalid/", "headers": {"X-Custom": "a-new-literal-key-0042"}},
            ),
            "credential_value",
        ),
        # Escaped, as OmegaConf reads it, the text reads no variable: it is the value itself.
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {
                    "url": "https://mcp.invalid/",
                    "headers": {"X-Any": r"\${a-new-literal-key-0042}"},
                },
            ),
            "credential_value",
        ),
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {"url": "https://mcp.invalid/", "headers": {"X-Custom": "<TOKEN>"}},
            ),
            None,
        ),
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {"url": "https://mcp.invalid/", "headers": {"X-Custom": "${oc.env:TOKEN}"}},
            ),
            None,
        ),
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {"url": "https://mcp.invalid/", "headers": {"Authorization": "Bearer <TOKEN>"}},
            ),
            None,
        ),
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {"url": "https://mcp.invalid/", "headers": {"X-Custom": "Basic ${oc.env:TOKEN}"}},
            ),
            None,
        ),
        # An escaped backslash, then an interpolation, which reads its variable.
        (
            Change(
                ("tools", "mcp", "servers", "docs"),
                {"url": "https://mcp.invalid/", "headers": {"X-Custom": r"\\${oc.env:TOKEN}"}},
            ),
            None,
        ),
        # A task's server of one's own and its key's variable, as its module declares them.
        (
            Change(
                ("tools", "mcp", "vdb_config", "embedding", "extra", "base_url"),
                "http://127.0.0.1:8000/v1",
            ),
            None,
        ),
        (
            Change(("tools", "mcp", "vdb_config", "embedding", "extra", "api_key_env"), "MY_KEY"),
            None,
        ),
        # A backend's own setting, which no module declares, says nothing of its texts.
        (
            Change(("tools", "mcp", "vdb_config", "embedding", "extra", "note"), "a text"),
            "invalid_change",
        ),
    ],
    ids=[
        "a header's value",
        "a header's escaped text",
        "a header naming its credential",
        "a header interpolating its credential",
        "a header naming its credential after its scheme",
        "a header interpolating its credential after its scheme",
        "a header interpolating its credential after an escaped backslash",
        "a task's server of one's own",
        "a task's server key's variable",
        "a backend's own text",
    ],
)
async def test_what_a_text_s_module_declares_decides_whether_it_is_written(
    paths, change, code, caplog
):
    files.update_credentials(paths, {"TOKEN": "a-stored-token-0042"}, [])
    tools = "profiles/alpha/plugins/tools/tools/main"
    before = _file(paths, tools).read_bytes()
    setup = _setup(paths)
    if code is None:
        review = await setup.review(OWNER, "alpha", _asked(paths, change))
        assert [f["name"] for f in review["files"]] == [tools]
        assert "a-stored-token-0042" not in f"{review}{caplog.text}"
        return
    with pytest.raises(ManagementError) as refused:
        await setup.review(OWNER, "alpha", _asked(paths, change))
    assert refused.value.code == code
    answer = f"{refused.value.message}{refused.value.result}{caplog.text}"
    assert "a-new-literal-key-0042" not in answer and "a-stored-token-0042" not in answer
    assert _file(paths, tools).read_bytes() == before


async def test_6fa4c7b1_review_an_mcp_server_s_address_is_saved_beside_its_credential_kept(
    paths, caplog
):
    """An MCP server's address, saved from its form where its header's credential is written in
    the same file (masked in the form, so its text is not edited): that line alone changed, the
    credential kept as written and never answered; the form read again masks it still. Its
    header sent back as the form showed it is refused, nothing written."""
    tools = _file(paths, "profiles/alpha/plugins/tools/tools/main")
    secret = "session-0042-inline-not-a-key"
    server = (
        "  servers:\n    docs:\n      url: https://wrong.invalid/mcp\n      headers:\n"
        f'        X-Session: "{secret}"\n'
    )
    written = _edited(tools, "  servers: {}\n", server)
    setup = _setup(paths)
    form = await setup.form(OWNER, "alpha")
    docs = form["values"]["tools"]["mcp"]["servers"]["docs"]
    assert (docs["url"], docs["headers"]) == (
        "https://wrong.invalid/mcp",
        {"X-Session": "[redacted]"},
    )

    url = ("tools", "mcp", "servers", "docs", "url")
    asked = _asked(paths, Change(url, "https://right.invalid/mcp"))
    review, operation = await _saved(setup, asked)
    assert operation.state == "succeeded"
    assert [line["text"] for line in review["files"][0]["removed"]] == [
        "      url: https://wrong.invalid/mcp"
    ]
    after = written.replace("https://wrong.invalid/mcp", "https://right.invalid/mcp")
    assert tools.read_text(encoding="utf-8") == after
    again = await setup.form(OWNER, "alpha")
    assert again["values"]["tools"]["mcp"]["servers"]["docs"]["headers"] == {
        "X-Session": "[redacted]"
    }
    answered = f"{form}{review}{operation.target}{operation.result}{again}{caplog.text}"
    assert secret not in answered

    masked = Change(("tools", "mcp", "servers", "docs", "headers", "X-Session"), "[redacted]")
    with pytest.raises(ManagementError) as refused:
        await setup.review(OWNER, "alpha", _asked(paths, masked))
    assert refused.value.code == "invalid_change"
    assert tools.read_text(encoding="utf-8") == after


async def test_a_part_no_installed_package_serves_takes_no_text_of_its_own_settings(paths):
    """Its implementation not installed here, a part declares nothing of its settings: a text
    for them is refused, nothing written; its selection itself is changed as any setting."""
    _edited(_file(paths, VOICE), "plugin: openai\n", "plugin: elsewhere\n")
    before = _file(paths, VOICE).read_bytes()
    with pytest.raises(ManagementError) as refused:
        await _setup(paths).review(
            OWNER, "alpha", _asked(paths, Change(("voice", "tts", "init_config", "voice"), "ash"))
        )
    assert refused.value.code == "invalid_change"
    assert _file(paths, VOICE).read_bytes() == before


async def test_a_value_saved_as_it_is_written_writes_nothing(paths):
    """A change to the value already written: nothing to write, the file as it is, its quoting
    and comments too."""
    _edited(_file(paths, VOICE), "    language: null\n", "    language: 'en'  # Mine\n")
    before = _file(paths, VOICE).read_bytes()
    review, operation = await _saved(_setup(paths), _asked(paths, Change(LANGUAGE, "en")))
    assert (review["files"], operation.state) == ([], "succeeded")
    assert _file(paths, VOICE).read_bytes() == before


async def test_a_file_holding_an_alias_inside_what_it_names_is_refused_at_once(paths):
    """A recursive alias: refused before any walk of it, whether a change sets or removes a key
    under it, in a bounded time; nothing written."""
    voice = _file(paths, VOICE)
    voice.write_text(voice.read_text(encoding="utf-8") + "loop_of: &self\n  again: *self\n")
    before = voice.read_bytes()
    setup = _setup(paths)
    for change in (Change(LANGUAGE, "zh"), Change(("voice", "loop_of", "again"), remove=True)):
        with pytest.raises(ManagementError) as refused:
            await asyncio.wait_for(setup.review(OWNER, "alpha", _asked(paths, change)), 30)
        assert (refused.value.code, refused.value.result["file"]) == ("config_uneditable", VOICE)
    assert voice.read_bytes() == before


async def test_a_review_shows_the_lines_a_source_chosen_removes_from_the_bundle_comments_among_them(
    paths,
):
    """33403078 review: a section the bundle writes itself, a profile chosen in its place, is
    reviewed with the lines its save removes there as written, a comment among them; the
    save's own answer lists none."""
    bundle = _file(paths, "bundles/alpha")
    _edited(bundle, "  status: alpha/plugins/perception/status/main\n", "")
    written = bundle.read_text(encoding="utf-8")
    bundle.write_text(
        written + "status:\n  # Studio's own status.\n  plugin: default\n", encoding="utf-8"
    )
    chosen = {"status": "alpha/plugins/perception/status/main"}
    asked = _asked(paths, Change(("status",), remove=True), profiles=chosen)
    review = await _setup(paths).review(OWNER, "alpha", asked)

    (file,) = [one for one in review["files"] if one["name"] == "bundles/alpha"]
    lines = len(written.splitlines())
    assert file["removed"] == [
        {"line": lines + 1, "text": "status:"},
        {"line": lines + 2, "text": "  # Studio's own status."},
        {"line": lines + 3, "text": "  plugin: default"},
    ]


async def test_a_review_masks_what_the_modules_declare_a_credential_whatever_it_is_called(paths):
    """a7c08e6e review: a header of an MCP server the bundle writes itself, its module declaring
    every header a credential's, is masked in the lines a profile chosen removes, whatever it is
    called and though no credential this Host knows holds it; its line, key and URL stay."""
    bundle = _file(paths, "bundles/alpha")
    _edited(bundle, "  tools: alpha/plugins/tools/tools/main\n", "")
    written = bundle.read_text(encoding="utf-8")
    secret = "session-0042-not-a-known-key"
    bundle.write_text(
        written
        + "tools:\n  mcp:\n    plugin: default\n    servers:\n      docs:\n"
        + "        url: https://mcp.invalid/\n        headers:\n"
        + f'          X-Session: "{secret}"\n',
        encoding="utf-8",
    )
    chosen = {"tools": "alpha/plugins/tools/tools/main"}
    asked = _asked(paths, Change(("tools",), remove=True), profiles=chosen)
    review = await asyncio.wait_for(_setup(paths).review(OWNER, "alpha", asked), 60)

    (file,) = [one for one in review["files"] if one["name"] == "bundles/alpha"]
    assert secret not in json.dumps(review)
    lines = len(written.splitlines())
    assert [line["line"] for line in file["removed"]] == list(range(lines + 1, lines + 9))
    assert file["removed"][5]["text"] == "        url: https://mcp.invalid/"
    assert file["removed"][7]["text"].startswith("          X-Session: ")


def test_the_lines_a_save_removes_mask_each_credential_as_a_file_is_shown(tmp_path):
    from alphaavatar.host.service.management.components.setup import saving
    from alphaavatar.host.service.management.components.setup.schemas import PlannedFile

    before = "a:\n  token: |\n    sk-a\n    sk-b\n  # Holds sk-known-value too.\nb: 1\n"
    planned = PlannedFile(
        "bundles/alpha", "bundles/alpha", tmp_path, tmp_path, "r1", "r2", "b: 1\n", (), before
    )
    nothing = dataclasses.replace(planned, hidden_base=(), hidden_text=())
    removed = saving.removed_lines(nothing, ["sk-known-value"])
    # Each line by its number as written, a credential over several lines masked in place.
    assert [line.line for line in removed] == [1, 2, 3, 4, 5]
    assert not any("sk-a" in line.text or "sk-known-value" in line.text for line in removed)
    assert removed[0].text == "a:" and removed[1].text.startswith("  token: ")
    assert removed[4].text.startswith("  # Holds")

    # a7c08e6e re-review: where nothing says which texts may be credentials, none is shown.
    unread = "a:\n  region: eu-west\n  note: plain words\nb: 1\n"
    removed = saving.removed_lines(dataclasses.replace(planned, base_text=unread), [])
    assert [line.text for line in removed] == [
        "a:",
        "  region: '[redacted]'",
        "  note: '[redacted]'",
    ]
