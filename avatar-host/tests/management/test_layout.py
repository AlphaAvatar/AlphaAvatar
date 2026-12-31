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
"""An application home of the earlier layout (the Host's files directly under ``settings/``
and ``run/``, its management settings in the user's settings), moved once to
``settings/host/`` and ``run/host/`` as the Host starts: the same Host, its devices still
paired; a move cut short finished; two different files never chosen between; and a Host of the
earlier layout still running never moved from under, nor run beside. Every home is temporary."""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import json
import os
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from management_doubles import StandIn, configured

from alphaavatar.host.service.management import layout
from alphaavatar.host.service.management.config import ManagementConfig, management_config
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security import tls
from alphaavatar.host.service.management.security.identity import Documents, load_identity
from alphaavatar.host.service.management.service import HostRunning, HostService
from alphaavatar.host.workspace.schemas import ApplicationPaths

CREDENTIAL = "synthetic-device-credential-0123456789abcdefghijk"
SETTINGS = """\
# The user's settings
default_bundle: demo
management:
  port: 0
  origins:
    - https://app.example
credentials: credentials-0123456789abcdef.env
"""


@pytest.fixture
def paths(tmp_path: Path) -> ApplicationPaths:
    return ApplicationPaths.from_root(tmp_path / "home")


def earlier_home(paths: ApplicationPaths) -> dict:
    """A home as the earlier layout left it: the Host's identity, its document's sequence, a
    paired device, its own certificate, all directly in ``settings/``; its management settings
    in the user's settings; and a run file and lock a stopped Host left in ``run/``."""
    settings = paths.settings_dir
    settings.mkdir(parents=True)
    paths.settings_file.write_text(SETTINGS)
    identity = load_identity(settings)
    Documents(identity, settings).document(
        tls_spki=["k" * 43], routes=["https://host.example"], version="0", protocol="0"
    )
    served = tls.own_certificate(settings)
    device = {
        "id": "d1",
        "name": "Phone",
        "fingerprint": "AAAA-BBBB-CCCC-DDDD",
        "scopes": ["manage"],
        "credential_sha256": hashlib.sha256(CREDENTIAL.encode()).hexdigest(),
        "created_at": 0.0,
        "confirmed_at": 1.0,
        "last_seen_at": None,
    }
    (settings / "management.json").write_text(json.dumps({"version": 2, "devices": [device]}))
    paths.run_dir.mkdir(mode=0o700)
    (paths.run_dir / "host.lock").write_text("")
    (paths.run_dir / "host.json").write_text(json.dumps({"pid": 1, "socket": "/gone.sock"}))
    return {
        "host_id": identity.host_id,
        "sequence": json.loads((settings / "identity.json").read_text())["sequence"],
        "tls_spki": served.spki,
        "files": {name: (settings / name).read_bytes() for name in layout.MOVED},
    }


def host(paths: ApplicationPaths) -> HostService:
    return HostService(
        paths,
        management_config(paths),
        environ={},
        load=lambda target, overrides: configured(paths, target or "demo"),
        launch=lambda config: StandIn(),
    )


@contextlib.asynccontextmanager
async def serving(service: HostService) -> AsyncIterator[HostService]:
    import asyncio

    running = asyncio.create_task(service.run())
    while not (service.paths.host.run_dir / "host.json").exists():  # Started: it names itself
        if running.done():
            await running
        await asyncio.sleep(0.01)
    try:
        yield service
    finally:
        service.request_stop()
        await running


async def test_an_earlier_home_starts_as_the_same_host_its_devices_still_paired(paths, socket_root):
    before = earlier_home(paths)
    service = host(paths)
    assert service.config.origins == ["https://app.example"]  # Read where it was, before moving

    async with serving(service):
        assert service.host_id == before["host_id"]  # The same identity
        assert service.devices.authorize(CREDENTIAL) is not None  # The same paired device
        for name, kept in before["files"].items():
            moved = (paths.host.settings_dir / name).read_bytes()
            if name == "management.json":
                # Read in its new format (3), the same devices kept: one holding manage only,
                # so the first authorization was found open.
                read = json.loads(moved)
                stored = [
                    {key: value for key, value in device.items() if key != "last_seen_at"}
                    for device in json.loads(kept)["devices"]
                ]  # This run's, never kept
                assert read["devices"] == stored
                assert (read["version"], read["first_authorization"]) == (3, "open")
            else:
                assert moved == kept
            assert not (paths.settings_dir / name).exists()
        sequence = json.loads((paths.host.settings_dir / "identity.json").read_text())["sequence"]
        assert sequence >= before["sequence"]  # Never back: a device saw it
        assert (paths.host.run_dir / "host.json").exists()
        assert not (paths.run_dir / "host.json").exists()  # The stopped Host's names nothing

        # The earlier lock is held too, as long as this Host runs: none of that layout beside it.
        descriptor = os.open(paths.run_dir / "host.lock", os.O_RDWR)
        try:
            with pytest.raises(BlockingIOError):
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            os.close(descriptor)

    # Management settings moved to the Host's own; the user's keep the rest, comments too.
    assert "management:" not in paths.settings_file.read_text()
    assert paths.settings_file.read_text().startswith("# The user's settings\ndefault_bundle: demo")
    assert "credentials: credentials-0123456789abcdef.env" in paths.settings_file.read_text()
    assert layout.host_settings(paths)["management"] == {
        "port": 0,
        "origins": ["https://app.example"],
    }
    assert oct(paths.host.settings_file.stat().st_mode & 0o777) == "0o600"
    assert management_config(paths).origins == ["https://app.example"]

    async with serving(host(paths)) as again:  # Moved once: started again, nothing changes.
        assert again.host_id == before["host_id"]


async def test_a_linked_file_moves_as_a_link_pointing_where_it_did(paths, socket_root):
    before = earlier_home(paths)
    # The identity key kept beside the settings, linked relatively; the certificate absolutely.
    kept = paths.settings_dir / "keys"
    kept.mkdir()
    (paths.settings_dir / "identity.key").rename(kept / "identity.key")
    (paths.settings_dir / "identity.key").symlink_to("keys/identity.key")
    elsewhere = paths.root / "certificate.pem"
    (paths.settings_dir / "management.crt").rename(elsewhere)
    (paths.settings_dir / "management.crt").symlink_to(elsewhere)

    async with serving(host(paths)) as service:
        assert service.host_id == before["host_id"]  # The same identity, read through its link
    moved = paths.host.settings_dir / "identity.key"
    assert moved.is_symlink() and os.readlink(moved) == "../keys/identity.key"
    assert moved.resolve() == (kept / "identity.key").resolve()
    certificate = paths.host.settings_dir / "management.crt"
    assert certificate.is_symlink() and os.readlink(certificate) == str(elsewhere)
    assert not os.path.lexists(paths.settings_dir / "identity.key")
    assert not os.path.lexists(paths.settings_dir / "management.crt")


async def test_a_link_to_another_of_the_host_s_files_points_at_its_new_place(paths, socket_root):
    earlier_home(paths)
    settings = paths.settings_dir
    # The identity key is the TLS key: one file, linked by name, as this Host had it.
    (settings / "identity.key").unlink()
    (settings / "identity.key").symlink_to("management.key")
    expected = load_identity(settings).host_id

    async with serving(host(paths)) as service:
        assert service.host_id == expected
    assert os.readlink(paths.host.settings_dir / "identity.key") == "management.key"
    assert (paths.host.settings_dir / "identity.key").resolve() == (
        paths.host.settings_dir / "management.key"
    ).resolve()


@pytest.mark.parametrize("absolute", [True, False])
def test_a_link_through_a_linked_directory_names_the_file_the_file_system_finds(
    paths, tmp_path, absolute
):
    earlier_home(paths)
    settings = paths.settings_dir
    # `keys` links to a directory elsewhere; `keys/..` is that directory's parent, which holds
    # this Host's identity key: not the `management.key` beside the settings.
    outside = tmp_path / "outside"
    (outside / "keys").mkdir(parents=True)
    (settings / "identity.key").rename(outside / "management.key")
    (settings / "keys").symlink_to(outside / "keys")
    through = f"{settings}/keys/../management.key" if absolute else "keys/../management.key"
    (settings / "identity.key").symlink_to(through)
    expected = load_identity(settings).host_id  # As the earlier layout loads it

    layout.migrate(paths)
    moved = paths.host.settings_dir / "identity.key"
    assert moved.resolve() == (outside / "management.key").resolve()
    assert load_identity(paths.host.settings_dir).host_id == expected  # The same Host
    if absolute:
        assert os.readlink(moved) == through  # Wherever it is, it names the same file


def test_the_tls_key_linked_to_the_identity_key_is_kept_not_made_anew(paths):
    earlier_home(paths)
    settings = paths.settings_dir
    (settings / "management.key").unlink()
    (settings / "management.key").symlink_to("identity.key")
    served = tls.own_certificate(settings).spki  # As this Host served it before the move
    identity = load_identity(settings).host_id

    layout.migrate(paths)
    moved = paths.host.settings_dir
    assert os.readlink(moved / "management.key") == "identity.key"
    # Off loopback, the Host serves the same key: devices pinned to it still are.
    assert tls.own_certificate(moved).spki == served
    assert load_identity(moved).host_id == identity


def test_a_link_to_a_file_not_moved_yet_when_cut_short_is_finished(paths):
    earlier_home(paths)
    settings = paths.settings_dir
    (settings / "identity.key").unlink()
    (settings / "identity.key").symlink_to("management.key")
    paths.host.settings_dir.mkdir(parents=True)
    # Cut short: the link made in its new place, the old one not removed, its target not moved.
    (paths.host.settings_dir / "identity.key").symlink_to("management.key")

    layout.migrate(paths)
    assert not os.path.lexists(settings / "identity.key")
    assert (paths.host.settings_dir / "identity.key").resolve() == (
        paths.host.settings_dir / "management.key"
    ).resolve()


def test_a_link_moved_before_a_move_was_cut_short_is_finished(paths):
    earlier_home(paths)
    kept = paths.settings_dir / "keys"
    kept.mkdir()
    (paths.settings_dir / "identity.key").rename(kept / "identity.key")
    (paths.settings_dir / "identity.key").symlink_to("keys/identity.key")
    paths.host.settings_dir.mkdir(parents=True)
    (paths.host.settings_dir / "identity.key").symlink_to("../keys/identity.key")  # Made, then cut

    layout.migrate(paths)
    assert not os.path.lexists(paths.settings_dir / "identity.key")
    assert os.readlink(paths.host.settings_dir / "identity.key") == "../keys/identity.key"


def test_a_move_cut_short_is_finished(paths):
    earlier_home(paths)
    # Cut short: the key linked to its new place, not yet unlinked; the rest not moved; the
    # settings written to the Host's file, not yet removed from the user's.
    paths.host.settings_dir.mkdir(parents=True)
    os.link(paths.settings_dir / "identity.key", paths.host.settings_dir / "identity.key")
    paths.host.settings_file.write_text(
        "management:\n  port: 0\n  origins:\n  - https://app.example\n"
    )

    assert sorted(layout.migrate(paths)) == sorted(set(layout.MOVED) - {"identity.key"})
    assert layout.unmoved(paths) == []
    assert "management" not in paths.settings_file.read_text()


@pytest.mark.parametrize("name", layout.MOVED)
def test_a_file_in_both_places_that_differs_stops_it_and_nothing_is_overwritten(paths, name):
    before = earlier_home(paths)
    paths.host.settings_dir.mkdir(parents=True)
    (paths.host.settings_dir / name).write_bytes(b"another Host's " + name.encode())

    with pytest.raises(ManagementError) as refused:
        layout.migrate(paths)
    assert refused.value.code == "invalid_settings" and name in str(refused.value)
    assert (paths.settings_dir / name).read_bytes() == before["files"][name]
    assert (paths.host.settings_dir / name).read_bytes() == b"another Host's " + name.encode()


async def test_an_identity_still_to_move_is_never_made_anew(paths):
    earlier_home(paths)
    service = HostService(
        paths, ManagementConfig(local_port=0, bind="127.0.0.1", port=0), environ={}
    )
    with pytest.raises(ManagementError) as refused:
        await service.prepare()  # Not started: nothing moved yet.
    assert refused.value.code == "invalid_settings"
    assert not (paths.host.settings_dir / "identity.key").exists()


def test_management_settings_in_both_places_that_differ_are_refused_by_name(paths):
    earlier_home(paths)
    paths.host.settings_dir.mkdir(parents=True)
    paths.host.settings_file.write_text("management:\n  port: 9999\n")

    for read in (management_config, layout.migrate):
        with pytest.raises(ManagementError) as refused:
            read(paths)
        assert str(paths.host.settings_file) in str(refused.value)
        assert str(paths.settings_file) in str(refused.value)
    assert "management:" in paths.settings_file.read_text()  # Kept where it was
    assert "9999" in paths.host.settings_file.read_text()


def test_host_settings_holding_a_value_their_yaml_type_cannot_hold_are_refused_at_its_line(paths):
    paths.host.settings_dir.mkdir(parents=True)
    paths.host.settings_file.write_text("management:\n  since: 2026-13-01\n")
    with pytest.raises(ManagementError) as refused:
        layout.host_settings(paths)
    assert refused.value.code == "invalid_settings"
    assert "a value its YAML type cannot hold at line 2" in refused.value.message


async def test_a_host_of_the_earlier_layout_still_running_is_not_moved_from_under(
    paths, socket_root
):
    before = earlier_home(paths)
    import asyncio

    held = os.open(paths.run_dir / "host.lock", os.O_RDWR)
    fcntl.flock(held, fcntl.LOCK_EX)  # As that Host holds it, running
    try:
        with pytest.raises(HostRunning):  # Refused: never started, so never left running
            await asyncio.wait_for(host(paths).run(), 30)
    finally:
        os.close(held)

    for name, kept in before["files"].items():
        assert (paths.settings_dir / name).read_bytes() == kept  # Nothing moved
    assert not (paths.host.settings_dir / "identity.key").exists()
    assert "management:" in paths.settings_file.read_text()


def test_a_new_home_has_nothing_to_move(paths):
    assert layout.migrate(paths) == []
    assert layout.unmoved(paths) == [] and layout.host_settings(paths) == {}
    assert not paths.settings_dir.exists()
