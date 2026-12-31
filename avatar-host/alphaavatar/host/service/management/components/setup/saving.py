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

import os
from typing import TYPE_CHECKING, Any

from alphaavatar.host.configs.files.editing import Change, UneditableError, edit_text
from alphaavatar.host.configs.files.names import (
    PROFILE,
    bundle_path,
    check_bundle_name,
    check_profile_place,
    profile_path,
)
from alphaavatar.host.configs.files.reading import (
    ConfigFileError,
    ConfigReferenceError,
    parse_document,
)

from ...errors import ManagementError
from ..configuration.files import current_files, revision
from .schemas import PlannedFile, RemovedLine, SavePlan

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence
    from pathlib import Path

    from alphaavatar.host.workspace.schemas import ApplicationPaths


def _refused(name: str, problem: str, line: int | None = None, path: Sequence[str] = ()) -> Any:
    """A save its file cannot take as written: the file, by its name in the home, so that its
    text can be opened instead; why, the line where known and the change's path; never a line of
    the file."""
    where = "" if line is None else f" (line {line})"
    return ManagementError(
        "config_uneditable",
        f"{name}{where}: {problem}; edit its text instead",
        result={"file": name, "line": line, "problem": problem, "path": list(path) or None},
    )


def _conflict(paths: ApplicationPaths, revisions: Mapping[str, str], names: list[str]) -> Any:
    """A save over a revision a file no longer has: those files, and every file the form read
    as it is now (a revision, or ``missing``, ``outside``), for the form to be read again."""
    now = current_files(paths, revisions)
    return ManagementError(
        "revision_conflict",
        f"Changed since it was read: {', '.join(names)}",
        result={"conflicts": names, "files": now},
    )


def _leaves(value: Any, keys: tuple[str, ...]) -> list[tuple[tuple[str, ...], str]]:
    """Each text ``value`` holds, by the keys leading to it."""
    if isinstance(value, dict):
        return [found for key, item in value.items() for found in _leaves(item, (*keys, key))]
    if isinstance(value, list):
        return [found for item in value for found in _leaves(item, keys)]
    return [(keys, value)] if isinstance(value, str) else []


def _checked_value(change: Change, known: Sequence[str]) -> None:
    """Refuse a value the form showed masked, sent back as shown (it would replace what is
    written), and a credential's value, which is stored as one, never written in a file."""
    from alphaavatar.host.configs.view import HIDDEN, REDACTED, holds_credential

    for keys, text in _leaves(change.value, tuple(change.path)):
        where = ".".join(keys)
        if REDACTED in text or HIDDEN in text:
            raise ManagementError("invalid_change", f"{where}: a masked value cannot be saved")
        if holds_credential(keys[-1], text) or any(secret in text for secret in known):
            raise ManagementError(
                "credential_value",
                f"{where}: a credential's value is stored as a credential and named here, never "
                "written in the file",
                result={"path": list(keys)},
            )


def _document(name: str, path: Path, data: bytes) -> dict[str, Any]:
    """A file's document as loading reads it (``parse_document``): a mapping, or refused as one
    a save cannot be written into."""
    try:
        document = parse_document(path, data.decode("utf-8"))
    except UnicodeDecodeError:
        raise _refused(name, "it is not UTF-8 text") from None
    except ConfigFileError as error:
        raise _refused(name, f"it {error.problem}", error.line) from None
    if document is None:
        return {}
    if not isinstance(document, dict):
        raise _refused(name, "it holds no mapping")
    return document


def _selections(
    profiles: Mapping[str, str | None], paths: ApplicationPaths
) -> tuple[list[Change], list[tuple[str, Path]]]:
    """The bundle's changes a choice of profiles makes: ``profiles.<section>`` set to each
    chosen, or removed for none; and each profile chosen, by its name and file as named, whose
    revision the save is checked against. A section's profile is chosen among those its
    directory holds (``<group>/<layer>/<section>/<name>``), as Setup offers them, its file really
    there (``check_profile_place``), as loading reads one."""
    from alphaavatar.host.configs.loading.composing import profile_section, profile_sections

    changes, chosen = [], []
    for section, name in profiles.items():
        if section not in profile_sections():
            raise ManagementError("invalid_change", f"{section}: no profile fills it")
        if name is None:
            changes.append(Change(("profiles", section), remove=True))
            continue
        if not PROFILE.fullmatch(name) or profile_section(name) != section:
            raise ManagementError(
                "invalid_change",
                f"profiles.{section}: {name!r} is not in {section}'s directory "
                f"(<group>/<layer>/{section}/<name>)",
            )
        try:
            path = check_profile_place(paths, name, f"profiles.{section}")
        except ConfigReferenceError as error:
            raise ManagementError("invalid_change", str(error)) from None
        if not path.is_file():
            raise ManagementError("invalid_change", f"profiles.{section}: no profile {name!r}")
        changes.append(Change(("profiles", section), name))
        chosen.append((f"profiles/{name}", path))
    return changes, chosen


def _grouped(
    document: dict[str, Any],
    changes: Sequence[Change],
    profiles: Mapping[str, str | None],
    known: Sequence[str],
) -> dict[str, list[Change]]:
    """Each change by the file holding its section, as the form names the file: the profile the
    bundle's ``profiles`` places there, its path within it from the section down; else the
    bundle. A section whose profile this save chooses takes none of its settings' changes but
    the removal of what the bundle writes there, which choosing a profile for it needs."""
    references = document.get("profiles") or {}
    if not isinstance(references, dict):
        raise ManagementError("invalid_change", "The bundle's profiles hold no mapping")

    own = "bundle"
    grouped: dict[str, list[Change]] = {}
    for change in changes:
        path = tuple(change.path)
        if change.remove and change.value is not None:
            raise ManagementError("invalid_change", f"{'.'.join(path)}: removed, given a value")
        if not change.remove:
            _checked_value(change, known)
        section = path[0]
        if section == "profiles":
            raise ManagementError(
                "invalid_change", "A section's profile is chosen in profiles, not as a setting"
            )
        if section in profiles:
            if path != (section,) or not change.remove or section not in document:
                raise ManagementError(
                    "invalid_change",
                    f"{section}: its profile is chosen in this save; change its settings in "
                    "another",
                )
            grouped.setdefault(own, []).append(Change(path, remove=True))
        elif isinstance(name := references.get(section), str):
            if len(path) == 1:
                raise ManagementError(
                    "invalid_change",
                    f"{section}: the profile {name!r} holds it; change its settings, or choose "
                    "another profile",
                )
            change_in = Change(path[1:], change.value, change.remove)
            grouped.setdefault(f"profiles/{name}", []).append(change_in)
        else:
            grouped.setdefault(own, []).append(Change(path, change.value, change.remove))

    for section, name in profiles.items():
        inline = section in document
        removed = any(tuple(c.path) == (section,) and c.remove for c in changes)
        if name is not None and inline and not removed:
            raise ManagementError(
                "invalid_change",
                f"{section}: the bundle writes it itself; remove {section} in the same save to "
                "choose a profile for it",
            )
    return grouped


def _impact(
    paths: ApplicationPaths, named: Sequence[tuple[str, Path]]
) -> tuple[dict[str, tuple[str, tuple[str, ...]]], tuple[str, ...], tuple[str, ...]]:
    """Whom writing these files (each by the form's name and its path as named) reaches, as the
    bundles of the home read their files now: each file as written (a link's target, by its
    name in the home) with the bundles reading it; every one of those bundles; and the bundles
    whose files cannot be read, so whether they read one is not known."""
    from alphaavatar.host.configs.loading.origins import references, sharing

    unread: list[str] = []
    found = references(paths, unread)
    files, reaches = {}, {}
    for name, path in named:
        shared = sharing(paths, path, found)
        file = name if shared["link"] is None else shared["link"]["target"]
        files[name] = (file, tuple(shared["bundles"]))
        reaches.update(dict.fromkeys(shared["bundles"]))
    return files, tuple(sorted(reaches)), tuple(unread)


def _revision_of(path: Path) -> str | None:
    try:
        return revision(path.read_bytes())
    except OSError:
        return None


def plan_save(
    paths: ApplicationPaths,
    bundle: str,
    revisions: Mapping[str, str],
    changes: Sequence[Change],
    profiles: Mapping[str, str | None],
    known: Sequence[str],
) -> SavePlan:
    """What saving a bundle's form writes: each change in the file holding its section, as the
    bundle composes it (``_grouped``), and the choice of profiles in the bundle (``_selections``),
    each file over the revision the form read it at (``revisions``, by the form's names), and each
    profile chosen at the one the form offered it at, written where it is, through a link within
    its directory, so that what shares it goes on sharing it; with whom it reaches (``_impact``).
    Only the changes are made (``edit_text``); a file they leave as it is is not written. What
    decides the save, the bundle, each file it writes and each profile it chooses, by its
    revision so confirmed and where its name leads, is kept for the write to check again
    (``watched``).

    Refused, nothing read past the refusal: two of its files that are one file
    (``config_uneditable``); a profile leading out of its own directory; a file it writes or a
    profile it chooses changed since it was read (``revision_conflict``, with every file as it is
    now), or given no revision (``invalid_change``); a change the form cannot make
    (``invalid_change``); a credential's value, as the keys it is written under say
    (``credential_value``; what the modules declare is checked once the configuration is loaded,
    ``check_declared``); and a change a file cannot take as written (``config_uneditable``, its
    text to be edited instead). Reads files; call it off the event loop."""
    from ..configuration.files import config_bytes

    own = f"bundles/{bundle}"
    try:
        named = bundle_path(paths, check_bundle_name(bundle))
    except ConfigReferenceError as error:
        raise ManagementError("invalid_name", str(error)) from None
    held = config_bytes(paths, "bundles", bundle)  # Refused outside its directory, or missing
    if revisions.get(own) != revision(held):
        raise _conflict(paths, revisions, [own])
    document = _document(own, named, held)

    grouped = _grouped(document, changes, profiles, known)
    selected, chosen = _selections(profiles, paths)
    if selected:
        grouped.setdefault("bundle", []).extend(selected)

    # Each file as named, and where it really is: two of them one file refuse the save first.
    places = {
        own if key == "bundle" else key: named
        if key == "bundle"
        else profile_path(paths, key.removeprefix("profiles/"))
        for key in grouped
    }
    seen: dict[Path, str] = {}
    for name, path in places.items():
        if (other := seen.setdefault(path.resolve(), name)) != name:
            raise _refused(name, f"it is the file {other} is, which one save writes once")

    planned, conflicts, watched = [], [], [(own, named, named.resolve(), revision(held))]
    for name, path in chosen:  # Each chosen as the form read it, as each file written is
        if (base := revisions.get(name)) is None:
            raise ManagementError(
                "invalid_change", f"{name}: the revision it was read at is not given"
            )
        real = path.resolve()
        if _revision_of(real) != base:
            conflicts.append(name)
        else:
            watched.append((name, path, real, base))

    for name in sorted(places, key=lambda name: name == own):  # The bundle last
        key, path = "bundle" if name == own else name, places[name]
        if name != own:
            try:
                check_profile_place(paths, name.removeprefix("profiles/"), name)
            except ConfigReferenceError:
                raise _refused(name, "it leads out of its directory by a link, so it is not saved")
        if (base := revisions.get(name)) is None:
            raise ManagementError(
                "invalid_change", f"{name}: the revision it was read at is not given"
            )
        real = path.resolve()
        try:
            data = held if name == own else real.read_bytes()
            links = os.stat(real).st_nlink
        except OSError:
            raise ManagementError("unreadable", f"{name} cannot be read") from None
        if revision(data) != base:
            conflicts.append(name)
            continue
        if links > 1:
            raise _refused(name, "it has other hard links, which a save would part from it")

        if name != own:
            _document(name, real, data)  # Refused as loading would refuse reading it
            watched.append((name, path, real, base))
        text = data.decode("utf-8")
        try:
            written = edit_text(text, grouped[key])
        except UneditableError as error:
            path_of = next((c.path for c in grouped[key] if c.path), ())
            raise _refused(name, error.problem, error.line, path_of) from None
        if written != text:
            planned.append((name, path, real, base, text, written))
    if conflicts:
        raise _conflict(paths, revisions, conflicts)

    impact, reaches, unread = _impact(paths, [(name, path) for name, path, *_ in planned])
    # Each profile it writes by the section the bundle places it at: its keys are that section's.
    placed = document.get("profiles") or {}
    sections = {f"profiles/{name}": section for section, name in placed.items()}
    files = tuple(
        PlannedFile(
            name,
            impact[name][0],
            path,
            real,
            base,
            revision(written.encode("utf-8")),
            written,
            impact[name][1],
            base_text=text,
            section=sections.get(name),
        )
        for name, path, real, base, text, written in planned
    )
    return SavePlan(bundle, files, reaches, unread, watched=tuple(watched))


def removed_lines(planned: PlannedFile, known: Sequence[str]) -> tuple[RemovedLine, ...]:
    """The lines of ``planned``'s file as written that its save removes or replaces, a setting's
    and a comment's alike, each credential masked: where the modules declare one, or cannot say
    there is none, in each text (``planned.hidden_base``, ``hidden_text``; not read, every text),
    and as the file's text is shown (``known``: the credential values this Host knows of);
    compared over the masked texts, each line where it is written."""
    from difflib import SequenceMatcher

    from alphaavatar.host.configs.view import masked_credentials

    def masked(text: str, hidden: tuple[tuple[int, int], ...] | None) -> list[str]:
        at = None if hidden is None else set(hidden)
        return masked_credentials(text, known, keep_lines=True, hidden=at).splitlines()

    before = masked(planned.base_text, planned.hidden_base)
    after = masked(planned.text, planned.hidden_text)
    removed = []
    matcher = SequenceMatcher(None, before, after, autojunk=False)
    for kind, start, end, _, _ in matcher.get_opcodes():
        if kind in ("delete", "replace"):
            removed += [RemovedLine(line + 1, before[line]) for line in range(start, end)]
    return tuple(removed)


def changed_texts(changes: Sequence[Change]) -> list[tuple[tuple[str, ...], str]]:
    """Each text a save writes, by the keys leading to it in the configuration."""
    return [
        found
        for change in changes
        if not change.remove
        for found in _leaves(change.value, tuple(change.path))
    ]


def check_declared(changes: Sequence[Change], declared: Sequence[str]) -> None:
    """Refuse a text the modules declare to be a credential's, or cannot say is not one, once
    the configuration is loaded: ``declared``, what each changed text's setting is
    (``tools.setup.describe``), in the order ``changed_texts`` gives them. Under a setting marked
    as holding credentials (``secret``), only a text naming one (``names_credential``) is written:
    the credential itself is stored as one. In an untyped mapping (``untyped``) or a part no
    installed package serves (``unknown``), which say nothing of their texts, a text is refused
    (``invalid_change``) unless it names a credential: its file is to be edited as text."""
    from alphaavatar.host.configs.view import names_credential

    for (keys, text), kind in zip(changed_texts(changes), declared, strict=True):
        where = ".".join(keys)
        if names_credential(text) or kind == "plain":
            continue
        if kind == "secret":
            raise ManagementError(
                "credential_value",
                f"{where}: its module declares it a credential's; store the credential and "
                "name it here",
                result={"path": list(keys)},
            )
        raise ManagementError(
            "invalid_change",
            f"{where}: whether this text is a credential cannot be told here ({kind} setting); "
            "edit the file's text instead",
            result={"path": list(keys)},
        )


def write_save(paths: ApplicationPaths, plan: SavePlan) -> dict[str, Any]:
    """Write a save's files, under the home's configuration lock, only while what decided it
    holds (nothing written otherwise): every file it watched still where its name led
    (``revision_conflict``) and at its revision (``revision_conflict``), and the bundles reaching
    what it writes still those it was checked with (``impact_changed``); each file replaced whole
    and flushed to the disk, the bundle last. A file that cannot be written ends it
    (``config_unwritable``), with the files written before it. Blocks: call it off the event
    loop."""
    from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

    with locked_directory(paths.configs.root):
        moved = [name for name, path, real, _ in plan.watched if path.resolve() != real]
        changed = [name for name, _, real, was in plan.watched if _revision_of(real) != was]
        if moved or changed:
            names = [*dict.fromkeys([*moved, *changed])]
            raise ManagementError(
                "revision_conflict",
                f"Changed since the save was checked: {', '.join(names)}",
                result={"conflicts": names},
            )
        _, reaches, unread = _impact(paths, [(f.name, f.named) for f in plan.files])
        if (reaches, unread) != (plan.reaches, plan.unread):
            raise ManagementError(
                "impact_changed",
                "The bundles the save reaches changed since it was checked: review it again",
                result={"reaches": list(reaches), "unread_bundles": list(unread)},
            )
        written = []
        for planned in plan.files:
            try:
                write_text_atomic(planned.path, planned.text, durable=True)
            except OSError as error:
                raise ManagementError(
                    "config_unwritable",
                    f"{planned.file} could not be written ({error.strerror or 'error'})",
                    result={"written": written},
                ) from None
            written.append(
                {"file": planned.file, "revision": planned.revision, "bundles": [*planned.bundles]}
            )
    return {"bundle": plan.bundle, "files": written}
