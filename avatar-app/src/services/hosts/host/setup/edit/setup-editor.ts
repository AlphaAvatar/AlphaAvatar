/**
 * Editing a saved bundle in Setup (Batch 3 Setup unit C): its form as the Host reads it, the
 * person's draft over it, the draft checked (`review`), then saved, or what it needs installed,
 * each a long operation asked through `OperationTracker`, so the rules of what this App asked
 * hold here too.
 *
 * - **The draft is kept apart.** Every change is written to this device's drafts first (as a
 *   secret); a page left or the App restarted finds it again, over the form it was made over.
 *   Saved, it goes; discarded, it goes and nothing is sent.
 * - **The latest file decides.** A save is made over the revisions the draft was made over: a
 *   file saved since refuses it, and the form is read again, the draft merged over it (`rebase`):
 *   overlapping changes are the person's to decide, then checked again. A form read with a
 *   draft over other revisions is merged the same way.
 * - **Checked before it is sent.** A save is asked only after the draft's check answered, with
 *   the bundles it reaches as that check showed them; a save reaching another is refused by the
 *   Host. What the draft needs installed is shown apart from model weights, and installed only
 *   when the person asks, beside what runs, never saving the draft.
 * - **Saved is not running.** No save restarts the Avatar; its page says whether what runs read
 *   a file saved since.
 */
import { HostError, type InstallPlan, type InstallStage, type OperationView, type SaveReview, type SetupForm, type SetupParts } from "../../../../../protocol";
import type { OperationAsk } from "../../connection/host-client";
import type { HeldOperation } from "../../operations/held-operations";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostEntry } from "../../../host-registry";
import type { AppServices } from "../../../../runtime";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import { chooseProfile, decide, decideProfile, empty, newDraft, rebase, replacing, revert, saveOf, setValue, stale, type Draft } from "./draft";
import type { ScopedDrafts } from "./drafts";
import type { Path } from "./form-model";

export type SetupChange = "save" | "install";

/** What an installation installs: a bundle's parts alone (a first Setup's first stage), or with
 * the packages for the local inference of the capabilities on (`whole`). */
export type { InstallStage };

/** The form as last read: being read, read, or why not (`code`: the Host's, `details` what it
 * says of it, such as a refused configuration's settings at fault; `unreachable`: no answer). */
export type FormRead =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly form: SetupForm; readonly at: number }
  | { readonly state: "failed"; readonly code: string; readonly details: unknown; readonly message: string };

/** The draft's check: none asked, under way, its answer, or refused (`code`, `details`). */
export type ReviewState =
  | { readonly state: "none" }
  | { readonly state: "checking" }
  | { readonly state: "checked"; readonly review: SaveReview; readonly draft: Draft }
  | { readonly state: "refused"; readonly code: string; readonly details: unknown; readonly message: string };

/** What installing for the draft would do at a stage, read before it is asked: none read, being
 * read, read (`plan`, over the draft as it then was), or refused (`code`, `message`: such as a
 * Host that installs nothing). */
export type PlanRead =
  | { readonly state: "none" }
  | { readonly state: "planning"; readonly stage: InstallStage }
  | { readonly state: "planned"; readonly stage: InstallStage; readonly plan: InstallPlan; readonly draft: Draft }
  | { readonly state: "refused"; readonly stage: InstallStage; readonly code: string; readonly message: string; readonly draft: Draft };

/** What this device keeps of the draft: as written, or what failed (nothing is lost: the page
 * says so, and the draft shown is the one in memory). */
export type DraftKept = "kept" | "unreadable" | "unwritable";

export interface SetupEditorState {
  readonly form: FormRead;
  /** Null until the form and any draft kept are read. */
  readonly draft: Draft | null;
  readonly kept: DraftKept;
  readonly review: ReviewState;
  /** The save or installation asked from here, as the Host answers it. */
  readonly asked: TrackedState<SetupChange>;
  /** What each part can select here, whether this Host's Setup installs packages, and the
   * environment it runs (null: not read). */
  readonly parts: SetupParts | null;
  readonly plan: PlanRead;
}

const ENDPOINTS: Partial<Record<OperationAsk["endpoint"], SetupChange>> = { "setup.save": "save", "setup.install": "install" };

/** The Host's refusal of a call, as the page says it: its code and what it says of it. */
function refusalOf(error: unknown): { readonly code: string; readonly details: unknown; readonly message: string } {
  if (error instanceof HostError) return { code: error.detail.code ?? error.kind, details: error.detail.details ?? null, message: error.message };
  return { code: "unreachable", details: null, message: error instanceof Error ? error.message : String(error) };
}

export class SetupEditor {
  readonly #port: OperationsPort;
  readonly #drafts: ScopedDrafts;
  readonly #tracker: OperationTracker<SetupChange>;
  readonly #bundle: string;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: SetupEditorState;
  #leaving = new AbortController();

  /** `bundle` of the Host `hostId` names, read over `port`; what it asks kept by `operations`;
   * its draft by `drafts`; `ended`: what a save or installation changed is to be read again. */
  constructor({
    port,
    operations,
    drafts,
    bundle,
    hostId,
    ended,
    now = Date.now,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly drafts: ScopedDrafts;
    readonly bundle: string;
    readonly hostId: () => string | null;
    readonly ended: () => void;
    readonly now?: () => number;
  }) {
    this.#port = port;
    this.#drafts = drafts;
    this.#bundle = bundle;
    this.#now = now;
    const changeOf = (held: HeldOperation) => (held.params?.["name"] === bundle ? (ENDPOINTS[held.endpoint] ?? null) : null);
    this.#tracker = new OperationTracker(operations, { hostId, changeOf, ended: () => this.#ended(ended) });
    this.#state = { form: { state: "reading" }, draft: null, kept: "kept", review: { state: "none" }, asked: this.#tracker.snapshot(), parts: null, plan: { state: "none" } };
    this.#tracker.subscribe(() => {
      const asked = this.#tracker.snapshot();
      // An installation refused as the Host stopped or restarted: the plan read before it is no
      // longer the latest (what is installed, the room there is), so it is read again first.
      const stale = asked.step === "refused" && asked.change === "install" && asked.code === "host_stopping";
      this.#set(stale ? { asked, plan: { state: "none" } } : { asked });
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): SetupEditorState => this.#state;

  get bundle(): string {
    return this.#bundle;
  }

  #set(change: Partial<SetupEditorState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** A save or installation ended: the form read again, and a save that succeeded lets its draft
   * go (what it saved is the file now), whether the Host told its end whole or as it keeps it. */
  #ended(ended: () => void): void {
    ended();
    const asked = this.#tracker.snapshot();
    if (asked.step !== "ended") return;
    const saved = asked.change === "save" && endedAs(asked) === "succeeded";
    void (async () => {
      if (saved) await this.#saved();
      await this.read();
    })();
  }

  async #saved(): Promise<void> {
    try {
      await this.#drafts.remove(this.#bundle);
    } catch {
      this.#set({ kept: "unwritable" });
      return;
    }
    this.#set({ draft: null, review: { state: "none" } });
  }

  /** Keep `draft` (shown at once; written to this device's drafts, or said not to be). A draft
   * that changes nothing is let go rather than kept. */
  async #keep(draft: Draft): Promise<void> {
    this.#set({ draft, review: { state: "none" } });
    try {
      if (empty(draft)) await this.#drafts.remove(this.#bundle);
      else await this.#drafts.put(draft);
      this.#set({ kept: "kept" });
    } catch {
      this.#set({ kept: "unwritable" });
    }
  }

  /** The page is shown: what was asked from here taken up, the draft kept read, the form read. */
  open(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    this.#tracker.start();
    void this.read();
  }

  /** The page left: the waiting stops; nothing asked is canceled, the draft stays kept. */
  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
  }

  /** Read the form (and what the parts can select) again; a kept draft over other revisions is
   * merged over it (`rebase`). */
  async read(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ form: { state: "reading" } });
    let form: SetupForm;
    let parts: SetupParts | null = this.#state.parts;
    try {
      [form, parts] = await Promise.all([
        this.#port.operate((client, own) => client.setupForm(this.#bundle, { signal: own }), signal),
        this.#port.operate((client, own) => client.setupParts({ signal: own }), signal).catch(() => parts),
      ]);
    } catch (error) {
      if (signal.aborted) return;
      this.#set({ form: { state: "failed", ...refusalOf(error) }, parts });
      return;
    }
    if (signal.aborted) return;
    let draft = this.#state.draft;
    let kept: DraftKept = this.#state.kept;
    if (draft === null) {
      try {
        draft = await this.#drafts.get(this.#bundle);
      } catch {
        kept = "unreadable";
      }
    }
    this.#set({ form: { state: "read", form, at: this.#now() }, parts, kept });
    if (draft === null) {
      this.#set({ draft: newDraft(form, this.#now()) });
      return;
    }
    if (!stale(draft, form)) {
      this.#set({ draft });
      return;
    }
    await this.#keep(rebase(draft, form, this.#now()));
  }

  #form(): SetupForm | null {
    const read = this.#state.form;
    return read.state === "read" ? read.form : null;
  }

  /** Change the draft, unless a save asked from here is under way or not known: what it sent is
   * the draft, which is let go once it is saved. */
  #change(edit: (draft: Draft, form: SetupForm) => Draft): void {
    const form = this.#form();
    const draft = this.#state.draft;
    const asked = this.#state.asked;
    if (form === null || draft === null) return;
    if (asked.step !== "idle" && asked.step !== "ended" && asked.step !== "refused" && asked.change === "save") return;
    void this.#keep(edit(draft, form));
  }

  /** Set `path` to `value` in the draft (set back to what the form read, nothing changes there). */
  set(path: Path, value: unknown): void {
    this.#change((draft, form) => setValue(draft, form, path, value, this.#now()));
  }

  /** Remove `path`'s key in the draft: its default is read. */
  unset(path: Path): void {
    this.#change((draft, form) => setValue(draft, form, path, null, this.#now(), true));
  }

  /** Undo the draft's change at `path`. */
  revert(path: Path): void {
    this.#change((draft) => revert(draft, path, this.#now()));
  }

  /** Choose the profile `name` for `section` (null: none). */
  choose(section: string, name: string | null): void {
    this.#change((draft, form) => chooseProfile(draft, form, section, name, this.#now()));
  }

  /** Decide a conflict at `path`: the draft's value, or the file's. */
  decide(path: Path, keep: "mine" | "theirs"): void {
    this.#change((draft, form) => decide(draft, form, path, keep, this.#now()));
  }

  /** Undo every change of the draft to `section`'s settings, as the person chose to choose its
   * source again (a change of its own left to decide stays: it is decided first). */
  revertSection(section: string): void {
    this.#change((draft) => draft.changes.filter((change) => change.path[0] === section).reduce((left, change) => revert(left, change.path, this.#now()), draft));
  }

  /** Decide the profile conflict of `section`. */
  decideProfile(section: string, keep: "mine" | "theirs"): void {
    this.#change((draft, form) => decideProfile(draft, form, section, keep, this.#now()));
  }

  /** Discard the draft: nothing is sent, the saved configuration unchanged. */
  async discard(): Promise<void> {
    const form = this.#form();
    try {
      await this.#drafts.remove(this.#bundle);
    } catch {
      this.#set({ kept: "unwritable" });
      return;
    }
    this.#set({ draft: form === null ? null : newDraft(form, this.#now()), review: { state: "none" }, kept: "kept" });
  }

  /** Check the draft as a save would be (nothing saved). A file saved since: the form read again,
   * the draft merged over it, for the person to check again. */
  async check(): Promise<void> {
    const draft = this.#state.draft;
    const signal = this.#leaving.signal;
    if (draft === null || empty(draft) || draft.conflicts.length > 0 || draft.profileConflicts.length > 0) return;
    this.#set({ review: { state: "checking" } });
    try {
      const review = await this.#port.operate((client, own) => client.reviewSetup(this.#bundle, saveOf(draft), { signal: own }), signal);
      if (!signal.aborted) this.#set({ review: { state: "checked", review, draft } });
    } catch (error) {
      if (signal.aborted) return;
      const refused = refusalOf(error);
      this.#set({ review: { state: "refused", ...refused } });
      if (refused.code !== "revision_conflict") return;
      // Read again, the draft merged over it; the refusal said beside what is left to decide.
      await this.read();
      if (!signal.aborted) this.#set({ review: { state: "refused", ...refused } });
    }
  }

  /** Save the draft as its check answered it: the same draft, the bundles that check showed it
   * reaches; where a profile chosen removes what the bundle writes for its section, only once
   * the person confirmed it (`replacing`). Asked once, written down first; what became of it is
   * the Host's to say. */
  save({ replacing: confirmed = false }: { readonly replacing?: boolean } = {}): Promise<void> {
    const review = this.#state.review;
    if (review.state !== "checked" || review.draft !== this.#state.draft) return Promise.resolve();
    if (!confirmed && review.draft.profiles.some((profile) => replacing(review.draft, profile))) return Promise.resolve();
    const body = saveOf(review.draft, review.review.reaches);
    return this.#tracker.ask("save", () => ({ endpoint: "setup.save", params: { name: this.#bundle }, body }));
  }

  /** Read what installing for the draft would do at `stage` (a draft with no change: for the
   * saved settings, as a hand-edited file selected a part not installed), nothing installed: its
   * packages and download, the room it needs and has, what refuses it. */
  async plan(stage: InstallStage = "whole"): Promise<void> {
    const draft = this.#state.draft;
    const signal = this.#leaving.signal;
    if (draft === null) return;
    this.#set({ plan: { state: "planning", stage } });
    try {
      const plan = await this.#port.operate((client, own) => client.setupPlan(this.#bundle, { ...saveOf(draft), stage }, { signal: own }), signal);
      if (!signal.aborted) this.#set({ plan: { state: "planned", stage, plan, draft } });
    } catch (error) {
      const { code, message } = refusalOf(error);
      if (!signal.aborted) this.#set({ plan: { state: "refused", stage, code, message, draft } });
    }
  }

  /** Install what the draft needs at the stage its plan was read for and this Host lacks (never
   * saving it), only as that plan, read for this draft, says, the person having reviewed it:
   * asked once, written down first; cancelable, a cancellation the Host's to carry out. */
  install(): Promise<void> {
    const draft = this.#state.draft;
    const plan = this.#state.plan;
    if (draft === null || plan.state !== "planned" || plan.draft !== draft) return Promise.resolve();
    const body = { ...saveOf(draft), stage: plan.stage };
    return this.#tracker.ask("install", () => ({ endpoint: "setup.install", params: { name: this.#bundle }, body }));
  }

  /** Ask the installation followed to stop. */
  cancel(): Promise<boolean> {
    return this.#tracker.cancel();
  }

  /** Read again what was asked and is not known, or not followed: never asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** What was asked was shown, or no reading can tell what it did: let it go (stop tracking:
   * neither canceled nor taken to have failed), then the form read again before anything new.
   * True only once both are done; false where either is not (the request still held on this
   * device, or the form not read), which is shown where it stands, to be done again. */
  async done(): Promise<boolean> {
    await this.#tracker.done();
    if (this.#tracker.snapshot().step !== "idle") return false;
    await this.read();
    return this.#state.form.state === "read";
  }
}

/** The operation a tracked state is following or ended with (null: none known). */
export function operationOf(asked: TrackedState<SetupChange>): OperationView | null {
  return asked.step === "accepted" || asked.step === "ended" ? asked.operation : null;
}

/** The editor of `bundle` of a saved Host: over its own connection, what it asks kept under its
 * entry, its draft too (each as its credential is kept). */
export function setupEditor(entry: HostEntry, bundle: string, { connections, hostOperations, drafts }: Pick<AppServices, "connections" | "hostOperations" | "drafts">): SetupEditor {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const persistence = entry.credential.persistence ?? "remembered";
  return new SetupEditor({
    port,
    operations: hostOperations(port, entry.id, persistence),
    drafts: drafts.scope(entry.id, persistence),
    bundle,
    hostId: () => entry.identity.hostId,
    ended: () => supervisor().refresh(),
  });
}
