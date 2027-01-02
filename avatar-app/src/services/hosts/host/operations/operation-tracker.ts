/**
 * A long operation a page asks of a Host and takes up again (Batch 3), through `HostOperations`,
 * so the rules of what this App asked hold here as everywhere. Each page names what it tracks
 * (`changeOf`: the change a held request is, or none of its own); the Avatar's start and stop,
 * and Setup's saves, file writes and installations, are each one of these.
 *
 * - **Shown again, read back.** The page shown again, or the App restarted, takes up the newest
 *   request of its own this App asked of the Host and has not let go: followed when its operation
 *   is known, read back by its request ID otherwise. Nothing is asked anew by itself.
 * - **Not known is not known.** A request sent and unanswered is never taken for one that did not
 *   run, and never asked again under another request ID: it is read back (`check`), and sent
 *   again, the same request, only once the Host's record proves it was never accepted.
 * - **Leaving cancels nothing.** Leaving the page (`leave`) stops the waiting; the work is the
 *   Host's. A request is let go (`done`) only once its end was shown, or once no reading can tell
 *   what became of it (`unknown`, `final`): letting it go then decides nothing of its outcome.
 * - **Nothing new over what is held.** While this device cannot read what it keeps, or keeps a
 *   request of the page's not let go, nothing new is asked: what is kept is read back first.
 * - **Letting go is this device's own.** Letting a request go once its end was shown writes only
 *   this device's record (`settling` while it is written): how it ended first, beside the request
 *   (`HeldOperation.concluded`, with what the page let it go for), then the request let go. One
 *   whose letting go could not be written keeps the end it had (`storage`, `finishing`) and is
 *   written again on its own; shown again, or after a restart, it is taken up from what this
 *   device wrote of its end: nothing is asked of the Host, read from it or sent to it again.
 */
import { HostError, type EndedOperationView, type Journal, type OperationView } from "../../../../protocol";
import type { OperationAsk } from "../connection/host-client";
import type { Concluded, HeldOperation } from "./held-operations";
import { ended, type Asked, type HostOperations } from "./host-operations";

/** Why what was asked is not known: no answer came; or it was read back and nothing proves
 * either way (`no_reading`, `other_record`, `forgotten`); or it could not be read now; or it
 * could not be sent again (its body no longer kept). */
export type NotKnown = "no_answer" | "no_reading" | "other_record" | "forgotten" | "unreadable" | "unsendable";

/** Not known for good: no later reading can tell (or, `unsendable`, nothing can be sent). Such a
 * request can be let go once shown, whether it ran staying unknown; the others are read back. */
const FINAL: ReadonlySet<NotKnown> = new Set(["no_reading", "other_record", "forgotten", "unsendable"]);

/** Its end as the Host says it (`operation`), or kept without its result (`summary`, with what
 * of the result its page keeps, `kept`, where it was taken up from this device's record).
 * `settling`: being let go here (this device's record of it written). */
type Ended<Change extends string> = { readonly step: "ended"; readonly change: Change; readonly operation: OperationView | null; readonly summary: EndedOperationView | null; readonly kept?: unknown; readonly settling?: true };
/** Refused, nothing run: the Host's code and what it says of it (`details`); `unsaved`: this
 * device could not write it down, so nothing was sent; `never_accepted`: read back, the Host's
 * record proves it never arrived, and it is not sent again (a tracker that never resends). */
type Refused<Change extends string> = { readonly step: "refused"; readonly change: Change; readonly code: string; readonly details: unknown; readonly settling?: true };
/** Not known; `final`: no reading can tell, so it can be let go (`done`), else only read back. */
type Unknown<Change extends string> = { readonly step: "unknown"; readonly change: Change; readonly why: NotKnown; readonly final: boolean; readonly settling?: true };

/** What can be let go once shown: an end, a refusal, or what no reading can tell any longer. */
export type Finished<Change extends string> = Ended<Change> | Refused<Change> | Unknown<Change>;

export type TrackedState<Change extends string> =
  /** Nothing asked from here is waiting. */
  | { readonly step: "idle" }
  /** What was asked before is being read back, or the request is being sent. */
  | { readonly step: "reading" | "sending"; readonly change: Change }
  /** The Host accepted it: followed until it ends. `stale`: the last reading of it failed, so it
   * is followed no longer (tracking interrupted) until it is read back. */
  | { readonly step: "accepted"; readonly change: Change; readonly operation: OperationView; readonly stale: boolean }
  | Finished<Change>
  /** What this device keeps could not be read or written (`change`: of the request it holds,
   * null before it read any; `ended`: how it ended, where it had been read ended): kept as it
   * is, nothing new asked until `check` reads it. `finishing`: the end shown whose letting go
   * could not be written (or was taken up from this device's record of it); only that is written
   * again, for what the page let it go for (`then`). */
  | { readonly step: "storage"; readonly change: Change | null; readonly ended?: EndedOperationView["state"]; readonly finishing?: Finished<Change>; readonly then?: string };

/** How what was asked ended, as the Host says it: whole (`operation`), or as it keeps it without
 * its result (`summary`), which says the same end; null while it has not ended. */
export function endedAs(state: TrackedState<string>): EndedOperationView["state"] | null {
  if (state.step === "storage" && state.finishing !== undefined) return endedAs(state.finishing);
  if (state.step !== "ended") return null;
  return state.operation?.state ?? state.summary?.state ?? null;
}

const IDLE = { step: "idle" } as const;

/** What no page leaving ends: this device's own letting go, once begun, goes on to its end. */
const LASTING = new AbortController().signal;

/** Whether `state` can be let go: an end, a refusal, or what no reading can tell any longer. */
function lettable<Change extends string>(state: TrackedState<Change>): state is Finished<Change> {
  return state.step === "ended" || state.step === "refused" || (state.step === "unknown" && state.final);
}

/** An operation as the Host keeps it once ended without its result. */
function summaryOf(operation: OperationView): EndedOperationView {
  const { created_at, ended_at, error, id, key, kind, requested_by, state } = operation;
  return { created_at, ended_at, error, id, key, kind, requested_by, state };
}

/** The end `concluded` says, as shown before it was let go. */
function concludedEnd<Change extends string>(change: Change, concluded: Concluded): Finished<Change> {
  const end = concluded.end;
  if (end.step === "refused") return { step: "refused", change, code: end.code, details: null };
  if (end.step === "unknown") return { step: "unknown", change, why: end.why, final: true };
  return { step: "ended", change, operation: null, summary: end.summary, ...(end.kept === undefined ? {} : { kept: end.kept }) };
}

/** The Host keeps that operation whole no longer (`not_found`): it is read back by request ID. */
function forgotten(error: unknown): boolean {
  return error instanceof HostError && error.detail.code === "not_found";
}

export class OperationTracker<Change extends string> {
  readonly #operations: HostOperations;
  readonly #hostId: () => string | null;
  readonly #changeOf: (held: HeldOperation) => Change | null;
  readonly #ended: () => void;
  readonly #resend: boolean;
  readonly #keep: ((operation: OperationView) => unknown) | null;
  readonly #listeners = new Set<() => void>();
  #state: TrackedState<Change> = IDLE;
  #held: HeldOperation | null = null;
  #leaving = new AbortController();
  #queue: Promise<void> = Promise.resolve();

  /** `hostId`: the identity of the Host its connection verified (null while not known);
   * `changeOf`: the change a held request is of the page's (null: another's); `ended`: what the
   * Host's operation changed is to be read again (once one ended); `resend`: false where a
   * request proved never accepted is not sent again (`refused`, `never_accepted`), what it asks
   * being the person's to ask anew; `keep`: what of an ended operation's result its page needs to
   * let it go, written down with how it ended (nothing secret: no credential's value). */
  constructor(
    operations: HostOperations,
    {
      hostId,
      changeOf,
      ended: onEnded,
      resend = true,
      keep,
    }: { readonly hostId: () => string | null; readonly changeOf: (held: HeldOperation) => Change | null; readonly ended: () => void; readonly resend?: boolean; readonly keep?: (operation: OperationView) => unknown },
  ) {
    this.#operations = operations;
    this.#hostId = hostId;
    this.#changeOf = changeOf;
    this.#ended = onEnded;
    this.#resend = resend;
    this.#keep = keep ?? null;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): TrackedState<Change> => this.#state;

  /** The request held now (null: none), as it was written down: what the page shows it asked. */
  held(): HeldOperation | null {
    return this.#held;
  }

  #set(state: TrackedState<Change>): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** One step at a time, in order, each deciding from the state it finds (a second press finds
   * the first's result); each waits only while the page is shown as when it was asked, except
   * this device's own letting go (`lasting`), which goes on once asked whether the page is left
   * or not. A step that fails on what this device keeps leaves it kept, said so, nothing new
   * asked. */
  #run(work: (signal: AbortSignal) => Promise<void>, lasting = false): Promise<void> {
    const signal = lasting ? LASTING : this.#leaving.signal;
    const run = this.#queue.then(async () => {
      if (signal.aborted) return; // Left before its turn
      try {
        await work(signal);
      } catch {
        if (signal.aborted) return; // Left: the waiting stops, nothing else
        const state = this.#state;
        const ended = endedAs(state);
        this.#set({ step: "storage", change: "change" in state ? state.change : null, ...(ended === null ? {} : { ended }) });
      }
    });
    this.#queue = run;
    return run;
  }

  #unknown(change: Change, why: NotKnown): void {
    this.#set({ step: "unknown", change, why, final: FINAL.has(why) });
  }

  #end(change: Change, operation: OperationView | null, summary: EndedOperationView | null): void {
    this.#set({ step: "ended", change, operation, summary });
    this.#ended();
  }

  /** Follow `operation` to its end; a failed reading leaves it accepted, marked stale, and one the
   * Host keeps whole no longer is read back by its request ID. */
  async #follow(change: Change, operation: OperationView, signal: AbortSignal): Promise<void> {
    this.#set({ step: "accepted", change, operation, stale: false });
    let current = operation;
    try {
      current = await this.#operations.follow(
        operation,
        (seen) => {
          current = seen; // The latest seen, kept if a later reading fails
          this.#set({ step: "accepted", change, operation: seen, stale: false });
        },
        signal,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      if (forgotten(error) && this.#held !== null) return this.#byKey(this.#held, change, signal);
      this.#set({ step: "accepted", change, operation: current, stale: true });
      return;
    }
    this.#end(change, current, null);
  }

  async #answered(change: Change, asked: Asked, signal: AbortSignal): Promise<void> {
    switch (asked.kind) {
      case "accepted":
        this.#held = asked.held;
        return this.#follow(change, asked.operation, signal);
      case "ended":
        return this.#end(change, null, asked.ended);
      case "refused":
        this.#held = null; // Let go: nothing ran
        this.#set({ step: "refused", change, code: asked.code, details: asked.details });
        return;
      case "unknown":
        this.#held = asked.held;
        return this.#unknown(change, "no_answer");
      case "unsendable":
        return this.#unknown(change, "unsendable");
    }
  }

  /** Read `held` back by its request ID: its operation followed, its end, sent again once proved
   * never accepted (the same request), else not known. */
  async #byKey(held: HeldOperation, change: Change, signal: AbortSignal): Promise<void> {
    let found;
    try {
      found = await this.#operations.recover(held, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      return this.#unknown(change, "unreadable");
    }
    switch (found.kind) {
      case "operation":
        return this.#follow(change, found.operation, signal);
      case "ended":
        return this.#end(change, null, found.ended);
      case "never_accepted":
        // Kept (`#held`) until its refusal is shown and let go.
        if (!this.#resend) return this.#set({ step: "refused", change, code: "never_accepted", details: null });
        this.#set({ step: "sending", change });
        return this.#answered(change, await this.#operations.resend(held, signal), signal);
      case "not_known":
        return this.#unknown(change, found.why);
    }
  }

  /** Read `held` back: by its operation when known (followed, or its end), by its request ID when
   * not, or when the Host keeps that operation whole no longer. One being let go when it was left
   * (`concluded`) is not read: only its letting go is written again. */
  async #recover(held: HeldOperation, change: Change, signal: AbortSignal): Promise<void> {
    this.#held = held;
    if (held.concluded !== undefined) {
      const end = concludedEnd(change, held.concluded);
      const ended = endedAs(end);
      const then = held.concluded.then;
      return this.#set({ step: "storage", change, ...(ended === null ? {} : { ended }), finishing: end, ...(then === undefined ? {} : { then }) });
    }
    this.#set({ step: "reading", change });
    if (held.operationId === null) return this.#byKey(held, change, signal);
    let operation;
    try {
      operation = await this.#operations.operation(held.operationId, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (forgotten(error)) return this.#byKey(held, change, signal);
      return this.#unknown(change, "unreadable");
    }
    return ended(operation) ? this.#end(change, operation, null) : this.#follow(change, operation, signal);
  }

  /** The newest request of the page's this App asked of this Host and has not let go (null: none). */
  async #newestHeld(): Promise<HeldOperation | null> {
    const host = this.#hostId();
    const held = (await this.#operations.held()).filter((one) => this.#changeOf(one) !== null && (host === null || one.hostId === host));
    return held.sort((a, b) => b.askedAt - a.askedAt)[0] ?? null;
  }

  /** Take up what is held, if anything: read back (else nothing is waiting). */
  async #takeUp(signal: AbortSignal): Promise<void> {
    const held = await this.#newestHeld();
    if (held === null) return this.#set(IDLE);
    return this.#recover(held, this.#changeOf(held)!, signal);
  }

  /** The page is shown: take up the newest request of its own asked from here and not let go. */
  start(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    void this.#run((signal) => this.#takeUp(signal));
  }

  /** The page left: stop waiting, nothing else. */
  leave(): void {
    this.#leaving.abort();
  }

  /** Ask the Host for `ask`, the change `change`: written down first, then sent once, against the
   * Host's record as read now. Anything of the page's still held is read back instead: nothing new
   * is asked over it. `ask` is made only then, from what the page holds at that moment; `purpose`
   * is written down with it, whose task it is (`HeldOperation.purpose`). */
  ask(change: Change, ask: () => OperationAsk, purpose?: string): Promise<void> {
    return this.#run(async (signal) => {
      const hostId = this.#hostId();
      if (hostId === null || this.#state.step !== "idle") return;
      const held = await this.#newestHeld();
      if (held !== null) return this.#recover(held, this.#changeOf(held)!, signal);
      this.#set({ step: "sending", change });
      let reading: Journal | null = null;
      try {
        reading = (await this.#operations.read(signal)).journal;
      } catch (error) {
        if (signal.aborted) throw error; // No reading: what is asked can still be read back, not proved
      }
      let asked: Asked;
      try {
        asked = await this.#operations.ask(hostId, ask(), reading, signal, purpose);
      } catch (error) {
        if (signal.aborted) throw error;
        this.#set({ step: "refused", change, code: "unsaved", details: null }); // Not written down: nothing sent
        return;
      }
      await this.#answered(change, asked, signal);
    });
  }

  /** Read again what is not known, not read, or could not be followed: by its operation, else by
   * its request ID; never asked anew. What this device keeps unreadable is read again first. */
  check(): Promise<void> {
    return this.#run(async (signal) => {
      const state = this.#state;
      const held = this.#held;
      if (state.step === "storage" && state.finishing !== undefined) return this.#settle(state.finishing, state.then);
      if (state.step === "storage") return held === null ? this.#takeUp(signal) : this.#recover(held, this.#changeOf(held)!, signal);
      if ((state.step !== "accepted" && state.step !== "unknown") || held === null) return;
      return this.#recover(held, state.change, signal);
    });
  }

  /** Ask the operation followed to stop, as the person asked, beside the following (never after
   * it, which waits for its end): it may still end otherwise, and is followed to whatever end it
   * reaches. False when the Host could not be asked (it says nothing of the operation). */
  async cancel(): Promise<boolean> {
    const state = this.#state;
    if (state.step !== "accepted" || !state.operation.cancellable) return false;
    try {
      await this.#operations.cancel(state.operation.id, this.#leaving.signal);
      return true;
    } catch {
      return false;
    }
  }

  /** How `end` ended, as written down before it is let go (null: nothing to write: an end the
   * Host said nothing of). */
  #conclusionOf(end: Finished<Change>, then: string | undefined): Concluded | null {
    const next = then === undefined ? {} : { then };
    if (end.step === "refused") return { end: { step: "refused", code: end.code }, ...next };
    if (end.step === "unknown") return end.why === "no_answer" || end.why === "unreadable" ? null : { end: { step: "unknown", why: end.why }, ...next };
    const summary = end.summary ?? (end.operation === null ? null : summaryOf(end.operation));
    if (summary === null) return null;
    const kept = end.operation !== null && this.#keep !== null ? this.#keep(end.operation) : end.kept;
    return { end: { step: "ended", summary, ...(kept === undefined ? {} : { kept }) }, ...next };
  }

  /** How `shown` ended written down beside its request (once), for `then`; not written, kept with
   * the end it had (`storage`, `finishing`). False then. */
  async #conclude(shown: Finished<Change>, then: string | undefined): Promise<boolean> {
    const held = this.#held;
    if (held === null || held.concluded !== undefined) return true;
    const concluded = this.#conclusionOf(shown, then);
    if (concluded === null) return true;
    try {
      await this.#operations.conclude(held, concluded);
    } catch {
      this.#kept(shown, then);
      return false;
    }
    this.#held = { ...held, concluded };
    return true;
  }

  /** `end` kept as it was, its letting go not written (`storage`, `finishing`), for `then`. */
  #kept(end: Finished<Change>, then: string | undefined): void {
    const ended = endedAs(end);
    this.#set({ step: "storage", change: end.change, ...(ended === null ? {} : { ended }), finishing: end, ...(then === undefined ? {} : { then }) });
  }

  /** `shown` let go here, for `then`: how it ended written down, then the request let go
   * (`settling` meanwhile); either not written, kept with the end it had (`storage`,
   * `finishing`), written again on its own. */
  async #settle(shown: Finished<Change>, then: string | undefined): Promise<void> {
    const { settling: _, ...end } = shown;
    const held = this.#held;
    if (held !== null) {
      this.#set({ ...end, settling: true });
      if (!(await this.#conclude(end, then))) return;
      try {
        await this.#operations.settle(held);
      } catch {
        this.#kept(end, then);
        return;
      }
    }
    this.#held = null;
    this.#set(IDLE);
    this.#ended();
  }

  /** What is shown to be let go now, and what for: the end shown, or the one kept whose letting
   * go could not be written (for what it was let go for then). */
  #shown(then: string | undefined): { readonly shown: Finished<Change>; readonly then: string | undefined } | null {
    const state = this.#state;
    if (state.step === "storage") return state.finishing === undefined ? null : { shown: state.finishing, then: state.then ?? then };
    return lettable(state) ? { shown: state, then } : null;
  }

  /** How the end shown ended written down beside its request, before the page lets it go (for
   * `then`, what it lets it go for) and does what it must of its own first: from then on, shown
   * again or after a restart, it is only let go. False where it could not be written (kept,
   * said so). */
  conclude(then?: string): Promise<boolean> {
    let written = true;
    return this.#run(async () => {
      const found = this.#shown(then);
      if (found !== null) written = await this.#conclude(found.shown, found.then);
    }, true).then(() => written);
  }

  /** Its end was shown, or that no reading can tell what it did: let the request go, nothing
   * waiting, for `then` (what the page lets it go for). Not let go (this device could not write
   * it): kept, said so, and let go again here (this device's record alone). */
  done(then?: string): Promise<void> {
    return this.#run(async () => {
      const found = this.#shown(then);
      if (found !== null) await this.#settle(found.shown, found.then);
    }, true);
  }
}
