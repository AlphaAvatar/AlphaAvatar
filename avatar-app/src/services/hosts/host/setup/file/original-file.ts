/**
 * A configuration file's own text in Setup (`GET` and `PUT /api/configs/{kind}/{name}`): the
 * advanced way to edit what the form cannot, or what the Host refused to save from it. Read as
 * the Host shows it, credentials masked; editable only where the Host says the text shown is the
 * file's (`editable`): one holding a credential's value, masked, is never saved from here, nor is
 * a text built from it. Saved as an operation (`config.write`) over the revision it was read at,
 * through `OperationTracker`: written down first, taken up again after a restart, never sent again
 * blindly; a file saved meanwhile refuses it, its text to be read again.
 *
 * - **An edit keeps what it was made over.** The text edited holds the file as it was read when
 *   the editing began (`base`), and is saved over that revision alone: never over a newer one,
 *   which would put the old text in place of what was saved since.
 * - **Saved meanwhile, merged.** Read again with an edit over an older revision, the edit is
 *   merged with what was saved since, line by line over the text both began from (`merge3`):
 *   lines only one side changed are taken, then shown for the person to check before saving
 *   (`merged`); lines both changed otherwise are each the person's to decide (`merge`), and
 *   nothing is saved until every one is.
 * - **Compared with each reading.** Every reading of the file sets what the edit is compared
 *   with: the same revision again keeps what was decided so far; another is merged anew; the
 *   edit's own revision back again, or a text no longer shown as it is, leaves nothing compared,
 *   the edit kept as it is.
 * - **Kept until saved or let go.** The text edited is kept on this device (as a secret, as a
 *   draft is) whenever it changes: the page left or the App restarted finds it again, over the
 *   file it was made over, merged with the file as it is read then. Saved or discarded, it goes.
 * - **Ended as the Host says.** Whether the Host tells the write's end whole or as it keeps it
 *   without its result, a text saved is let go here; any other end keeps it, to be saved again.
 */
import { HostError, type ConfigText } from "../../../../../protocol";
import type { ScopedEdits } from "../edit/drafts";
import type { HeldOperation } from "../../operations/held-operations";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostEntry } from "../../../host-registry";
import type { AppServices } from "../../../../runtime";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import { conflictsOf, merge3, mergedText, type MergeChunk } from "./merge";

export type FileKind = ConfigText["kind"];

/** A file's text and its revision, as the Host showed it. */
export interface FileText {
  readonly revision: string;
  readonly text: string;
}

/** The text edited here, over the file as it was when the editing began (`base`). */
export interface TextEdit {
  readonly text: string;
  readonly base: FileText;
}

/** The edit against the file saved since (`theirs`): the merged text by stretches, and how each
 * overlap is decided so far, in order (null: not yet). */
export interface TextMerge {
  readonly theirs: FileText;
  readonly chunks: readonly MergeChunk[];
  readonly choices: readonly ("mine" | "theirs" | null)[];
}

/** The file as last read: being read, read, or why not (`config_not_yaml`'s line and revision
 * in `details`; `unreachable`: no answer). */
export type TextRead =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly file: ConfigText; readonly at: number }
  | { readonly state: "failed"; readonly code: string; readonly details: unknown; readonly message: string };

export interface OriginalFileState {
  readonly read: TextRead;
  /** The text as edited, over what it was made over (null: not edited). */
  readonly edited: TextEdit | null;
  /** What this device keeps of the edit: as written, or what failed (the edit shown is the one in
   * memory, never lost while the page is open). */
  readonly kept: "kept" | "unreadable" | "unwritable";
  /** Overlaps with the file saved since, left to decide (null: none). Nothing is saved meanwhile. */
  readonly merge: TextMerge | null;
  /** Whether the edit now holds what was saved since too: to be checked before it is saved. */
  readonly merged: boolean;
  readonly asked: TrackedState<"write">;
}

/** A configuration file's name in the home (`configs/profiles/a/b/c.yaml`, as a check locates a
 * setting) as the API names it: its kind and name; null for another path. */
export function fileNamed(file: string): { readonly kind: FileKind; readonly name: string } | null {
  const found = /^(?:configs\/)?(bundles|profiles)\/(.+?)(?:\.ya?ml)?$/.exec(file);
  return found === null ? null : { kind: found[1] as FileKind, name: found[2]! };
}

export class OriginalFile {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<"write">;
  readonly #kind: FileKind;
  readonly #name: string;
  readonly #edits: ScopedEdits;
  /** Whether the edit kept on this device was read back (once, as the page first reads the file). */
  #restored = false;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: OriginalFileState;
  #leaving = new AbortController();

  constructor({
    port,
    operations,
    kind,
    name,
    edits,
    hostId,
    ended,
    now = Date.now,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly kind: FileKind;
    readonly name: string;
    readonly edits: ScopedEdits;
    readonly hostId: () => string | null;
    readonly ended: () => void;
    readonly now?: () => number;
  }) {
    this.#port = port;
    this.#kind = kind;
    this.#name = name;
    this.#edits = edits;
    this.#now = now;
    const changeOf = (held: HeldOperation) => (held.endpoint === "configs.write" && held.params?.["kind"] === kind && held.params?.["name"] === name ? "write" : null);
    this.#tracker = new OperationTracker<"write">(operations, {
      hostId,
      changeOf,
      ended: () => {
        ended();
        const asked = this.#tracker.snapshot();
        if (endedAs(asked) === "succeeded") this.#set({ edited: null, merge: null, merged: false });
        if (asked.step === "ended") void this.read();
      },
    });
    this.#state = { read: { state: "reading" }, edited: null, kept: "kept", merge: null, merged: false, asked: this.#tracker.snapshot() };
    this.#tracker.subscribe(() => this.#set({ asked: this.#tracker.snapshot() }));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): OriginalFileState => this.#state;

  #set(change: Partial<OriginalFileState>): void {
    const before = this.#state.edited;
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
    if ("edited" in change && change.edited !== before) void this.#keep(change.edited ?? null);
  }

  /** The edit, as it is now, kept on this device (null: none kept). */
  async #keep(edit: TextEdit | null): Promise<void> {
    try {
      await this.#edits.put(`${this.#kind}/${this.#name}`, edit);
      if (this.#state.kept === "unwritable") this.#set({ kept: "kept" });
    } catch {
      this.#set({ kept: "unwritable" });
    }
  }

  /** The edit kept on this device, read back once, before the file first read is merged under
   * it; one there is already on the page stays. */
  async #restore(): Promise<void> {
    if (this.#restored) return;
    this.#restored = true;
    let edit: TextEdit | null;
    try {
      edit = await this.#edits.get(`${this.#kind}/${this.#name}`);
    } catch {
      this.#set({ kept: "unreadable" });
      return;
    }
    if (edit !== null && this.#state.edited === null) {
      this.#state = { ...this.#state, edited: edit };
      for (const listener of this.#listeners) listener();
    }
  }

  /** The page is shown: a write asked from here taken up, the file read. */
  open(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    this.#tracker.start();
    void this.read();
  }

  /** The page left: the waiting stops, nothing canceled. */
  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
  }

  /** Read the file as the Host shows it now. */
  async read(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ read: { state: "reading" } });
    try {
      const file = await this.#port.operate((client, own) => client.readConfig(this.#kind, this.#name, { signal: own }), signal);
      if (signal.aborted) return;
      await this.#restore();
      this.#set({ read: { state: "read", file, at: this.#now() } });
      this.#over(file);
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof HostError;
      this.#set({
        read: {
          state: "failed",
          code: known ? (error.detail.code ?? error.kind) : "unreachable",
          details: known ? (error.detail.details ?? null) : null,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  /** The file as read now (`file`) under the edit: an edit over an older revision merged with
   * what was saved since, the overlaps decided so far kept while it is the same revision; the
   * file at the edit's own revision, or no longer editable (its text masked), merged with
   * nothing: an overlap read before let go, the edit kept (not saved while masked). */
  #over(file: ConfigText): void {
    const edited = this.#state.edited;
    if (edited === null || edited.base.revision === file.revision || !file.editable) {
      if (this.#state.merge !== null) this.#set({ merge: null });
      return;
    }
    if (this.#state.merge?.theirs.revision === file.revision) return;
    const theirs = { revision: file.revision, text: file.text };
    const chunks = merge3(edited.base.text, edited.text, file.text);
    const overlaps = conflictsOf(chunks).length;
    if (overlaps > 0) {
      this.#set({ merge: { theirs, chunks, choices: new Array<null>(overlaps).fill(null) }, merged: false });
      return;
    }
    this.#settled(mergedText(chunks, [])!, theirs);
  }

  /** The edit, now over `theirs`, as merged: let go if it is `theirs` already. */
  #settled(text: string, theirs: FileText): void {
    this.#set({ edited: text === theirs.text ? null : { text, base: theirs }, merge: null, merged: text !== theirs.text });
  }

  /** The text as edited (back to what it was made over: not edited). */
  edit(text: string): void {
    const read = this.#state.read;
    if (this.#state.merge !== null) return;
    const base = this.#state.edited?.base ?? (read.state === "read" ? { revision: read.file.revision, text: read.file.text } : null);
    if (base === null) return;
    this.#set({ edited: text === base.text ? null : { text, base }, merged: false });
  }

  /** Decide the overlap `index` (in order): the edit's lines, or those saved since. Every one
   * decided, the edit is the text merged, over the file saved since. */
  decide(index: number, keep: "mine" | "theirs"): void {
    const merge = this.#state.merge;
    if (merge === null || index < 0 || index >= merge.choices.length) return;
    const choices = merge.choices.map((choice, at) => (at === index ? keep : choice));
    const text = mergedText(merge.chunks, choices);
    if (text === null) this.#set({ merge: { ...merge, choices } });
    else this.#settled(text, merge.theirs);
  }

  /** Let the edit go: nothing is saved, the file stays as it is. */
  discard(): void {
    this.#set({ edited: null, merge: null, merged: false });
  }

  /** Save the text edited, over the revision it was made over: only a file the Host says is shown
   * as it is, with no overlap left to decide. */
  save(): Promise<void> {
    const read = this.#state.read;
    const edited = this.#state.edited;
    if (read.state !== "read" || !read.file.editable || edited === null || this.#state.merge !== null) return Promise.resolve();
    const body = { text: edited.text, base_revision: edited.base.revision };
    return this.#tracker.ask("write", () => ({ endpoint: "configs.write", params: { kind: this.#kind, name: this.#name }, body }));
  }

  /** Read again a write not known, or not followed: never asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** The write's end was shown, or no reading can tell: let it go, the file read again. */
  /** The write's end was shown: let it go, then the file read again. True only once both are
   * done; false where either is not (still held here, or the file not read), said where it stands. */
  async done(): Promise<boolean> {
    await this.#tracker.done();
    if (this.#tracker.snapshot().step !== "idle") return false;
    await this.read();
    return this.#state.read.state === "read";
  }
}

/** A saved Host's file `kind`/`name`: over its own connection, a write kept under its entry. */
export function originalFile(entry: HostEntry, kind: FileKind, name: string, { connections, hostOperations, drafts }: Pick<AppServices, "connections" | "hostOperations" | "drafts">): OriginalFile {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const persistence = entry.credential.persistence ?? "remembered";
  const operations = hostOperations(port, entry.id, persistence);
  const edits = drafts.edits(entry.id, persistence);
  return new OriginalFile({ port, operations, kind, name, edits, hostId: () => entry.identity.hostId, ended: () => supervisor().refresh() });
}
