/**
 * Starting and stopping a Host's Avatar from its page (Batch 3): each a long operation asked
 * through `HostOperations`, so the rules of what this App asked hold here as everywhere:
 *
 * - **Shown again, read back.** The page shown again, or the App restarted, takes up the newest
 *   start or stop this App asked of the Host and has not let go: followed when its operation is
 *   known, read back by its request ID otherwise. Nothing is asked anew by itself.
 * - **Not known is not known.** A request sent and unanswered is never taken for one that did not
 *   run, and never asked again under another request ID: it is read back (`check`), and sent
 *   again, the same request, only once the Host's record proves it was never accepted.
 * - **Leaving cancels nothing.** Leaving the page (`leave`) stops the waiting; the work is the
 *   Host's. A start or stop is let go (`done`) only once its end was shown.
 */
import { HostError, type EndedOperationView, type Journal, type OperationView } from "../../protocol";
import type { BorrowedSupervisor } from "../connection/connection-supervisor";
import type { OperationAsk } from "../hosts/host-client";
import type { HostEntry } from "../hosts/host-registry";
import type { AppServices } from "../runtime";
import type { HeldOperation } from "./held-operations";
import { ended, type Asked, type HostOperations, type OperationsPort } from "./host-operations";

export type AvatarChange = "start" | "stop";

/** Why what was asked is not known: no answer came; or it was read back and nothing proves
 * either way (`no_reading`, `other_record`, `forgotten`); or it could not be read now. */
export type NotKnown = "no_answer" | "no_reading" | "other_record" | "forgotten" | "unreadable" | "unsendable";

/** Not known for good: no later reading can tell (or, `unsendable`, nothing can be sent). Such a
 * request can be let go once shown, whether it ran staying unknown; the others are read back. */
export const SETTLED_UNKNOWN: ReadonlySet<NotKnown> = new Set(["no_reading", "other_record", "forgotten", "unsendable"]);

export type AvatarControlState =
  /** Nothing asked from here is waiting: the page shows the Avatar as its connection reads it. */
  | { readonly step: "idle" }
  /** What was asked before is being read back, or the request is being sent. */
  | { readonly step: "reading" | "sending"; readonly change: AvatarChange }
  /** The Host accepted it: followed until it ends. `stale`: the last reading of it failed. */
  | { readonly step: "accepted"; readonly change: AvatarChange; readonly operation: OperationView; readonly stale: boolean }
  /** Its end as the Host says it (`operation`), or kept without its result (`summary`). */
  | { readonly step: "ended"; readonly change: AvatarChange; readonly operation: OperationView | null; readonly summary: EndedOperationView | null }
  /** Refused, nothing run: the Host's code (`avatar_running`, `forbidden`, …), or `unsaved`: this
   * device could not write it down, so nothing was sent. */
  | { readonly step: "refused"; readonly change: AvatarChange; readonly code: string }
  | { readonly step: "unknown"; readonly change: AvatarChange; readonly why: NotKnown };

const IDLE: AvatarControlState = { step: "idle" };
const ENDPOINTS: Record<OperationAsk["endpoint"], AvatarChange | null> = {
  "avatar.start": "start",
  "avatar.stop": "stop",
  "configs.check": null,
  "doctor.run": null,
};

/** A Host's supervisor as the operations' port, looked up at each use (the App just started, it
 * may not be made yet): the Host as it is now, verified as its saved entry. */
export function supervisorPort(supervisor: () => Pick<BorrowedSupervisor, "operate">): OperationsPort {
  return { operate: (work, signal) => supervisor().operate(work, { signal }) };
}

export class HostAvatar {
  readonly #operations: HostOperations;
  readonly #hostId: () => string | null;
  readonly #refresh: () => void;
  readonly #listeners = new Set<() => void>();
  #state: AvatarControlState = IDLE;
  #held: HeldOperation | null = null;
  #leaving = new AbortController();
  #queue: Promise<void> = Promise.resolve();

  /** `hostId`: the identity of the Host its connection verified (null while not known); `refresh`:
   * read the Avatar again (once a start or stop ended). */
  constructor(operations: HostOperations, { hostId, refresh }: { readonly hostId: () => string | null; readonly refresh: () => void }) {
    this.#operations = operations;
    this.#hostId = hostId;
    this.#refresh = refresh;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): AvatarControlState => this.#state;

  #set(state: AvatarControlState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** One step at a time, in order, each deciding from the state it finds (a second press finds
   * the first's result); each waits only while the page is shown as when it was asked. */
  #run(work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const signal = this.#leaving.signal;
    const run = this.#queue.then(async () => {
      if (signal.aborted) return; // Left before its turn
      try {
        await work(signal);
      } catch (error) {
        if (!signal.aborted) throw error; // Left: the waiting stops, nothing else
      }
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Follow `operation` to its end; a failed reading leaves it accepted, marked stale. */
  async #follow(change: AvatarChange, operation: OperationView, signal: AbortSignal): Promise<void> {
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
      this.#set({ step: "accepted", change, operation: current, stale: true });
      return;
    }
    this.#set({ step: "ended", change, operation: current, summary: null });
    this.#refresh();
  }

  async #answered(change: AvatarChange, asked: Asked, signal: AbortSignal): Promise<void> {
    switch (asked.kind) {
      case "accepted":
        this.#held = asked.held;
        return this.#follow(change, asked.operation, signal);
      case "ended":
        this.#set({ step: "ended", change, operation: null, summary: asked.ended });
        this.#refresh();
        return;
      case "refused":
        this.#held = null; // Let go: nothing ran
        this.#set({ step: "refused", change, code: asked.code });
        return;
      case "unknown":
        this.#held = asked.held;
        this.#set({ step: "unknown", change, why: "no_answer" });
        return;
      case "unsendable":
        this.#set({ step: "unknown", change, why: "unsendable" });
        return;
    }
  }

  /** Read `held` back: its operation followed, its end, sent again once proved never accepted
   * (the same request), else not known. */
  async #recover(held: HeldOperation, change: AvatarChange, signal: AbortSignal): Promise<void> {
    this.#held = held;
    this.#set({ step: "reading", change });
    if (held.operationId !== null) {
      // Its operation known: follow it, read back only if it is no longer kept whole.
      try {
        return await this.#followKnown(change, held, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        if (!(error instanceof HostError && error.detail.code === "not_found")) {
          this.#set({ step: "unknown", change, why: "unreadable" });
          return;
        }
      }
    }
    let found;
    try {
      found = await this.#operations.recover(held, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      this.#set({ step: "unknown", change, why: "unreadable" });
      return;
    }
    switch (found.kind) {
      case "operation":
        return this.#follow(change, found.operation, signal);
      case "ended":
        this.#set({ step: "ended", change, operation: null, summary: found.ended });
        this.#refresh();
        return;
      case "never_accepted":
        this.#set({ step: "sending", change });
        return this.#answered(change, await this.#operations.resend(held, signal), signal);
      case "not_known":
        this.#set({ step: "unknown", change, why: found.why });
        return;
    }
  }

  async #followKnown(change: AvatarChange, held: HeldOperation, signal: AbortSignal): Promise<void> {
    const operation = await this.#operations.operation(held.operationId!, signal);
    if (ended(operation)) {
      this.#set({ step: "ended", change, operation, summary: null });
      this.#refresh();
      return;
    }
    return this.#follow(change, operation, signal);
  }

  /** The page is shown: take up the newest start or stop asked from here and not let go. */
  start(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    void this.#run(async (signal) => {
      const host = this.#hostId();
      const held = (await this.#operations.held())
        .filter((one) => ENDPOINTS[one.endpoint] !== null && (host === null || one.hostId === host))
        .sort((a, b) => b.askedAt - a.askedAt)[0];
      if (held === undefined) return;
      await this.#recover(held, ENDPOINTS[held.endpoint]!, signal);
    });
  }

  /** The page left: stop waiting, nothing else. */
  leave(): void {
    this.#leaving.abort();
  }

  /** Ask the Host to start the Avatar on `target` (a bundle, as read when reviewed) or to stop the
   * run `run` (the one shown): written down first, then sent once, against the Host's record as
   * read now. */
  ask(change: AvatarChange, { target = null, run = null }: { readonly target?: string | null; readonly run?: string | null } = {}): Promise<void> {
    return this.#run(async (signal) => {
      const hostId = this.#hostId();
      if (hostId === null || this.#state.step !== "idle") return;
      this.#set({ step: "sending", change });
      let reading: Journal | null = null;
      try {
        reading = (await this.#operations.read(signal)).journal;
      } catch (error) {
        if (signal.aborted) throw error; // No reading: what is asked can still be read back, not proved
      }
      const ask: OperationAsk = change === "start" ? { endpoint: "avatar.start", body: { target, overrides: [] } } : { endpoint: "avatar.stop", body: { run } };
      let asked: Asked;
      try {
        asked = await this.#operations.ask(hostId, ask, reading, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        this.#set({ step: "refused", change, code: "unsaved" }); // Not written down: nothing sent
        return;
      }
      await this.#answered(change, asked, signal);
    });
  }

  /** Read back what is not known, or follow again what could not be read: never asked anew. */
  check(): Promise<void> {
    return this.#run(async (signal) => {
      const state = this.#state;
      if (state.step === "accepted") return this.#follow(state.change, state.operation, signal);
      if (state.step !== "unknown" || this.#held === null) return;
      await this.#recover(this.#held, state.change, signal);
    });
  }

  /** Its end was shown, or that no reading can tell what it did: let the request go, the page back
   * to the Avatar as read. */
  async done(): Promise<void> {
    const state = this.#state;
    if (state.step !== "ended" && state.step !== "refused" && !(state.step === "unknown" && SETTLED_UNKNOWN.has(state.why))) return;
    try {
      if (this.#held !== null) await this.#operations.settle(this.#held);
    } catch {
      // Still kept here: shown ended again next time, never asked again.
    }
    this.#held = null;
    this.#set(IDLE);
    this.#refresh();
  }
}

/** The Avatar control of a saved Host's page: over its own connection, what it asks kept under
 * its entry (its bodies as its credential is kept). */
export function avatarControl(entry: HostEntry, { connections, hostOperations }: Pick<AppServices, "connections" | "hostOperations">): HostAvatar {
  const supervisor = () => connections.of(entry.id);
  const operations = hostOperations(supervisorPort(supervisor), entry.id, entry.credential.persistence ?? "remembered");
  return new HostAvatar(operations, { hostId: () => entry.identity.hostId, refresh: () => supervisor().refresh() });
}
