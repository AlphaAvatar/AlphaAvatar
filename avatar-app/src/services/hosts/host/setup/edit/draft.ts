/**
 * A bundle's edit on this device before it is sent (Setup's draft): only what the person set,
 * each over the value the form read where it was set, and the profiles chosen, over the files'
 * revisions as that form read them. Nothing else of the files is in it, so a save writes these
 * alone: comments, settings the form does not show, older settings and every untouched line stay
 * as they are, the Host writing each change where its key is.
 *
 * - **Its own revisions.** A save is made over the revisions the draft was made over: a file
 *   saved since refuses it (`revision_conflict`), never overwritten by the draft.
 * - **Merged, never over the latest.** Read again after such a refusal (`rebase`), a change whose
 *   setting is still as the draft read it is kept; one the file now holds already is dropped; one
 *   whose setting changed otherwise is the person's to decide (`Conflict`): theirs, or the draft's,
 *   then checked again. The file's own new changes, being in the file, stay whatever is decided.
 * - **Masked is never compared or sent.** A value the Host masks cannot be told changed or not:
 *   where either side is masked, it is the person's to decide; a masked value is never a change.
 * - **Shown is not written.** Where the Host left out a value it refuses and shows its default,
 *   setting that default is a change: the file holds the refused value until it is written.
 * - **A section's source changes alone.** Choosing a profile for a section is saved before its
 *   settings are edited again (the Host refuses both in one save): the section's settings are
 *   not edited while the choice waits, saved or decided after a newer reading, and a section
 *   with changes of its own is not switched. A choice left to decide is the person's: never let
 *   go but as they decide it. Where the bundle writes the section itself, the choice removes what
 *   it writes there, its lines and their comments, which the person confirms before the save
 *   (`replacing`).
 * - **A save lets go of what it sent.** One setting checked and saved alone (`onlyAt`) leaves
 *   every other change kept; a save that succeeded lets go of what it sent alone (`unsaved`).
 */
import type { SaveForm, SetupForm } from "../../../../../protocol";
import { keyOf, locationOf, masked, same, valueAt, type Path } from "./form-model";

export interface DraftChange {
  readonly path: Path;
  /** What it is set to (`remove`: its key removed, its default read). */
  readonly value: unknown;
  readonly remove: boolean;
  /** The value the form read where it was set: what a newer reading is compared with. */
  readonly base: unknown;
}

export interface DraftProfile {
  readonly section: string;
  /** The profile chosen, by its name in the home without `profiles/` (null: none, the bundle
   * writing the section itself). */
  readonly name: string | null;
  /** The revision the form offered it at (null for none chosen). */
  readonly revision: string | null;
  /** The file the section was written in as the form read it: what a newer reading is compared
   * with. */
  readonly base: string;
}

/** A setting whose value the files changed, as the draft changed it too: the person's to decide. */
export interface Conflict {
  readonly path: Path;
  readonly mine: DraftChange;
  /** As the latest reading has it. */
  readonly theirs: unknown;
}

/** A section's profile the files changed, as the draft chose another. */
export interface ProfileConflict {
  readonly section: string;
  readonly mine: DraftProfile;
  /** The file it is written in now. */
  readonly theirs: string;
}

export interface Draft {
  readonly bundle: string;
  /** Each file's revision as the form the draft is over read it, by the form's names. */
  readonly revisions: Readonly<Record<string, string>>;
  readonly changes: readonly DraftChange[];
  readonly profiles: readonly DraftProfile[];
  /** What a newer reading left to decide; nothing is sent while any is left. */
  readonly conflicts: readonly Conflict[];
  readonly profileConflicts: readonly ProfileConflict[];
  /** When it last changed, by this device's clock: for display only. */
  readonly at: number;
}

/** A draft over `form` with nothing changed yet. */
export function newDraft(form: SetupForm, at: number): Draft {
  return { bundle: form.bundle, revisions: revisionsOf(form), changes: [], profiles: [], conflicts: [], profileConflicts: [], at };
}

/** Each file's revision as `form` read it. */
export function revisionsOf(form: Pick<SetupForm, "files">): Readonly<Record<string, string>> {
  return Object.fromEntries(form.files.map((file) => [file.name, file.revision]));
}

/** The value `form` read at `path`: a model's provider, model and a value Setup asks as its
 * `models` say them (the values may mask what a mapping no model types holds), else `values`. */
export function formValue(form: Pick<SetupForm, "models" | "values">, path: Path): unknown {
  for (const model of form.models) {
    const key = keyOf(model.path);
    if (model.kind === "setting" || model.kind === "server") {
      if (keyOf(path) === key) return model.value;
    } else if (keyOf(path.slice(0, -1)) === key) {
      const last = path[path.length - 1];
      if (last === "provider") return model.provider;
      if (last === "model") return model.model;
    }
  }
  return valueAt(form.values, path);
}

/** The change `draft` holds at `path` (null: none). */
export function changeAt(draft: Draft, path: Path): DraftChange | null {
  return draft.changes.find((change) => keyOf(change.path) === keyOf(path)) ?? null;
}

/** The value shown at `path`: as the draft sets it, else as `form` read it (`undefined` where
 * the draft removes its key, its default read). */
export function shownValue(draft: Draft, form: SetupForm, path: Path): unknown {
  const change = changeAt(draft, path);
  if (change === null) return formValue(form, path);
  return change.remove ? undefined : change.value;
}

function withChanges(draft: Draft, changes: readonly DraftChange[], at: number): Draft {
  return { ...draft, changes, at };
}

/** Whether `form` left out a value it refuses at, above or under `path` (`refused`): what it
 * shows there is its default, not what the file holds. */
function refusedAt(form: Pick<SetupForm, "refused">, path: Path): boolean {
  const at = locationOf(path);
  return form.refused.some((problem) => problem.location === at || at.startsWith(`${problem.location}.`) || problem.location.startsWith(`${at}.`));
}

/** The profile chosen in `draft` for `section`, waiting to be saved or, after a newer reading,
 * decided (null: none). */
export function switching(draft: Draft, section: string): DraftProfile | null {
  return draft.profiles.find((profile) => profile.section === section) ?? undecided(draft, section);
}

/** The profile chosen in `draft` for `section` a newer reading left to decide (null: none). */
export function undecided(draft: Draft, section: string): DraftProfile | null {
  return draft.profileConflicts.find((conflict) => conflict.section === section)?.mine ?? null;
}

/** Whether `draft` changes a setting of `section`. */
export function changedIn(draft: Draft, section: string): boolean {
  return draft.changes.some((change) => change.path[0] === section) || draft.conflicts.some((conflict) => conflict.path[0] === section);
}

/** Whether choosing `profile` removes what the bundle writes for its section: a profile chosen
 * where the bundle wrote the section itself as the form read it. */
export function replacing(draft: Pick<Draft, "bundle">, profile: DraftProfile): boolean {
  return profile.name !== null && profile.base === `bundles/${draft.bundle}`;
}

/** `draft` without what it holds at `path`: its change, and any it left to decide there. */
function without(draft: Draft, path: Path): Draft {
  return { ...draft, changes: draft.changes.filter((change) => keyOf(change.path) !== keyOf(path)), conflicts: draft.conflicts.filter((conflict) => keyOf(conflict.path) !== keyOf(path)) };
}

/** `draft` with `path` set to `value` (or its key removed, `remove`), over what `form` read
 * there, in place of what it held there (a change left to decide among it: the value set now
 * decides it); set back to that, nothing is changed there, unless what was read there is a
 * default shown in place of a value refused. A masked value is never a change. A section whose
 * profile is chosen and not yet saved is not edited. */
export function setValue(draft: Draft, form: SetupForm, path: Path, value: unknown, at: number, remove = false): Draft {
  if (switching(draft, path[0] ?? "") !== null) return draft;
  const others = without(draft, path);
  const base = formValue(form, path);
  if (!remove && (masked(value) || (same(value, base) && !refusedAt(form, path)))) return withChanges(others, others.changes, at);
  return withChanges(others, [...others.changes, { path, value: remove ? null : value, remove, base }], at);
}

/** `draft` without its change at `path`, nor any it left to decide there. */
export function revert(draft: Draft, path: Path, at: number): Draft {
  const others = without(draft, path);
  return withChanges(others, others.changes, at);
}

/** `change` over what `form` read at its setting: kept where that is still as the change read it;
 * none where the form holds it already; else, or where either side is masked (whether it changed
 * cannot be told), left to decide. */
function merged(change: DraftChange, form: SetupForm): { readonly change: DraftChange } | { readonly conflict: Conflict } | null {
  const theirs = formValue(form, change.path);
  const told = !masked(theirs) && !masked(change.base);
  if (told && same(theirs, change.base)) return { change };
  if (told && !change.remove && same(theirs, change.value)) return null; // Already as the draft sets it
  return { conflict: { path: change.path, mine: change, theirs } };
}

/** `draft` with its change at `location` alone (none: no change there), over its revisions: what
 * a check or a save of that one setting asks, every other change of it kept apart. */
export function onlyAt(draft: Draft, location: string): Draft {
  return { ...draft, changes: draft.changes.filter((change) => locationOf(change.path) === location), profiles: [], conflicts: [], profileConflicts: [] };
}

/** `draft` with the person's input `kept` at `location` (null: none) in place of what it holds
 * there, its change or one left to decide: the setting as an earlier draft held it, merged over
 * what `form` read now (kept, dropped as the form holds it, or left to decide, as a newer reading
 * merges any change); every other change as it is. */
export function putBack(draft: Draft, form: SetupForm, location: string, kept: DraftChange | null, at: number): Draft {
  const changes = draft.changes.filter((change) => locationOf(change.path) !== location);
  const conflicts = draft.conflicts.filter((conflict) => locationOf(conflict.path) !== location);
  const back = kept === null ? null : merged(kept, form);
  return { ...draft, changes: back !== null && "change" in back ? [...changes, back.change] : changes, conflicts: back !== null && "conflict" in back ? [...conflicts, back.conflict] : conflicts, at };
}

/** `draft` once `sent`, a save of it, succeeded: each change it sent, as the draft still holds it,
 * and each profile it chose let go; every other change kept, to be merged over what the save
 * wrote (`rebase`), never taken for saved. */
export function unsaved(draft: Draft, sent: SaveForm, at: number): Draft {
  const changes = sent.changes ?? [];
  const chosen = sent.profiles ?? {};
  const wrote = (change: DraftChange) => changes.some((one) => keyOf(one.path) === keyOf(change.path) && (one.remove === true ? change.remove : !change.remove && same(one.value, change.value)));
  const chose = (profile: DraftProfile) => Object.hasOwn(chosen, profile.section) && chosen[profile.section] === profile.name;
  return { ...draft, changes: draft.changes.filter((change) => !wrote(change)), profiles: draft.profiles.filter((profile) => !chose(profile)), at };
}

/** `draft` with the profile `name` (null: none) chosen for `section`, at the revision `form`
 * offered it; the section's current file chosen again, nothing is chosen. A section with changes
 * of its own in the draft is not switched: they are saved or undone first; nor is one whose
 * choice is left to decide: that is decided first. */
export function chooseProfile(draft: Draft, form: SetupForm, section: string, name: string | null, at: number): Draft {
  if (changedIn(draft, section) || undecided(draft, section) !== null) return draft;
  const others = draft.profiles.filter((profile) => profile.section !== section);
  const base = form.sections.find((one) => one.section === section)?.file ?? "";
  if (name !== null && base === `profiles/${name}`) return { ...draft, profiles: others, at };
  const revision = name === null ? null : (form.profiles.find((profile) => profile.name === `profiles/${name}`)?.revision ?? null);
  return { ...draft, profiles: [...others, { section, name, revision, base }], at };
}

/** Whether the draft changes nothing. */
export function empty(draft: Draft): boolean {
  return draft.changes.length === 0 && draft.profiles.length === 0 && draft.conflicts.length === 0 && draft.profileConflicts.length === 0;
}

/** What a review or a save of `draft` asks: over the revisions the draft is over, each chosen
 * profile's as the form offered it among them; its changes alone, and the removal of what the
 * bundle writes for each section a profile replaces (`replacing`); `reaches`, the bundles shown
 * as reached (a save's, as its review answered them). */
export function saveOf(draft: Draft, reaches: readonly string[] = []): SaveForm {
  const revisions: Record<string, string> = { ...draft.revisions };
  for (const profile of draft.profiles) {
    if (profile.name !== null && profile.revision !== null) revisions[`profiles/${profile.name}`] = profile.revision;
  }
  const removed = draft.profiles.filter((profile) => replacing(draft, profile)).map((profile) => ({ path: [profile.section], remove: true }));
  return {
    revisions,
    changes: [...draft.changes.map((change) => (change.remove ? { path: [...change.path], remove: true } : { path: [...change.path], value: change.value })), ...removed],
    profiles: Object.fromEntries(draft.profiles.map((profile) => [profile.section, profile.name])),
    reaches: [...reaches],
  };
}

/** The revision `form` offers the profile `name` at (null: not offered, or not readable). */
function offeredAt(form: Pick<SetupForm, "profiles">, name: string): string | null {
  return form.profiles.find((one) => one.name === `profiles/${name}`)?.revision ?? null;
}

/** Whether `draft` is over other files than `form` read: a file's revision, or a chosen
 * profile's, changed since. */
export function stale(draft: Draft, form: SetupForm): boolean {
  if (!same(draft.revisions, revisionsOf(form))) return true;
  return draft.profiles.some((profile) => profile.name !== null && profile.revision !== offeredAt(form, profile.name));
}

/** `draft` over `form`, read again after its files changed: each change whose setting is still
 * as the draft read it kept, now over the new revisions; one the files now hold already dropped;
 * any other left to decide (`conflicts`), as is a profile chosen where the section's file
 * changed, or chosen and changed itself since (its choice made again, at what it is now, or
 * not). Where either side is masked, whether it changed cannot be told: left to decide. What
 * was left to decide before is checked again the same way, against what the files hold now:
 * never shown or decided over a value read earlier. */
export function rebase(draft: Draft, form: SetupForm, at: number): Draft {
  const changes: DraftChange[] = [];
  const conflicts: Conflict[] = [];
  for (const change of [...draft.changes, ...draft.conflicts.map((conflict) => conflict.mine)]) {
    const kept = merged(change, form);
    if (kept === null) continue;
    if ("change" in kept) changes.push(kept.change);
    else conflicts.push(kept.conflict);
  }
  const profiles: DraftProfile[] = [];
  const profileConflicts: ProfileConflict[] = [];
  for (const profile of [...draft.profiles, ...draft.profileConflicts.map((conflict) => conflict.mine)]) {
    const now = form.sections.find((one) => one.section === profile.section)?.file ?? "";
    const changed = profile.name !== null && profile.revision !== offeredAt(form, profile.name);
    if (now === profile.base && !changed) profiles.push(profile);
    else if (profile.name !== null && now === `profiles/${profile.name}`) continue;
    else profileConflicts.push({ section: profile.section, mine: profile, theirs: now });
  }
  return { ...draft, revisions: revisionsOf(form), changes, profiles, conflicts, profileConflicts, at };
}

/** `draft` with the conflict at `path` decided: the draft's value kept, over what the latest
 * form read (`mine`), or the file's (`theirs`: the change dropped). */
export function decide(draft: Draft, form: SetupForm, path: Path, keep: "mine" | "theirs", at: number): Draft {
  const conflict = draft.conflicts.find((one) => keyOf(one.path) === keyOf(path));
  if (conflict === undefined) return draft;
  const conflicts = draft.conflicts.filter((one) => one !== conflict);
  if (keep === "theirs") return { ...draft, conflicts, at };
  const base = formValue(form, path);
  return { ...draft, conflicts, changes: [...draft.changes, { ...conflict.mine, base }], at };
}

/** `draft` with the profile conflict of `section` decided: the draft's choice kept, over the
 * section as the latest form writes it (`mine`), or the file's (`theirs`). Kept only where it
 * can be chosen again (no change of the section's in the way): else left to decide, unchanged. */
export function decideProfile(draft: Draft, form: SetupForm, section: string, keep: "mine" | "theirs", at: number): Draft {
  const conflict = draft.profileConflicts.find((one) => one.section === section);
  if (conflict === undefined) return draft;
  const profileConflicts = draft.profileConflicts.filter((one) => one !== conflict);
  if (keep === "theirs") return { ...draft, profileConflicts, at };
  if (changedIn(draft, section)) return draft;
  return chooseProfile({ ...draft, profileConflicts }, form, section, conflict.mine.name, at);
}
