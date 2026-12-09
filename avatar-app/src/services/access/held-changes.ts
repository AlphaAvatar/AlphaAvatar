/**
 * Changes sent to a Host whose outcome is not known yet, kept apart from any page (log §75): an
 * approval or a rejection, an invitation, a revocation. Each is written down before it is sent and
 * kept until what the Host says settles it: its answer, or a reading that proves what became of
 * it. A page left, or the App restarted, keeps it; a page shown again finds it, checks the original
 * change and makes no other meanwhile. Still being sent in this runtime, a page shown again waits
 * for the same answer (`running`). Kept per scope (a saved Host's entry; this computer's Host in
 * the desktop application's own window), each naming the Host it was sent to.
 */
import { z } from "zod";

import type { StorageLock } from "../../platform/storage/lock";
import { StorageError, type KeyValueStore } from "../../platform/storage/types";
import { pairingRequestSchema, type PairingRequest } from "../../protocol";
import type { Change } from "./ports";

const KEY = "alphaavatar.access";

export type HeldChange =
  | { readonly kind: "approve" | "reject"; readonly hostId: string; readonly request: PairingRequest }
  /** `before`: the code generation the Host had before it (none read: null). */
  | { readonly kind: "invite"; readonly hostId: string; readonly operation: string; readonly before: string | null }
  | { readonly kind: "revoke"; readonly hostId: string; readonly deviceId: string };

const heldSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["approve", "reject"]), hostId: z.string(), request: pairingRequestSchema }),
  z.strictObject({ kind: z.literal("invite"), hostId: z.string(), operation: z.string(), before: z.string().nullable() }),
  z.strictObject({ kind: z.literal("revoke"), hostId: z.string(), deviceId: z.string() }),
]);
const storedSchema = z.strictObject({ version: z.literal(1), held: z.record(z.string(), z.array(heldSchema)) });
type Stored = z.infer<typeof storedSchema>;

/** One change, by what it is about: a decision of a request, an invitation, a device. */
export function keyOf(change: HeldChange): string {
  switch (change.kind) {
    case "approve":
    case "reject":
      return `decision:${change.hostId}:${change.request.id}`;
    case "invite":
      return `invite:${change.hostId}:${change.operation}`;
    case "revoke":
      return `revoke:${change.hostId}:${change.deviceId}`;
  }
}

/** Whether `held` stops `change` being sent: one decision at a time on a Host, and one invitation
 * (until it is settled, a new one could be ended by the first arriving late). The same device's
 * revocation is sent again (the Host revokes once however often it is asked). */
function blocks(held: HeldChange, change: HeldChange): boolean {
  if (held.hostId !== change.hostId) return false;
  const decision = (one: HeldChange) => one.kind === "approve" || one.kind === "reject";
  if (decision(held) && decision(change)) return true;
  return held.kind === "invite" && change.kind === "invite";
}

/** The changes of one scope, as a page uses them. */
export interface ScopedChanges {
  list(): Promise<readonly HeldChange[]>;
  /** The answer still coming for `change`, sent by this runtime (an earlier page's); "held":
   * it was not sent after all. */
  running(change: HeldChange): Promise<Change<unknown> | "held"> | null;
  /** Write `change` down, then send it (`send`); let it go once its answer is known (done, or
   * refused: nothing was done), keep it when not. "held": another change stops it, and nothing
   * was sent. A write that fails sends nothing (it throws). */
  send<T>(change: HeldChange, send: () => Promise<Change<T>>): Promise<Change<T> | "held">;
  /** What became of `change` is known now (a reading proved it): let it go. */
  settle(change: HeldChange): Promise<void>;
}

export class HeldChanges {
  readonly #records: KeyValueStore;
  readonly #lock: StorageLock;
  /** Answers still coming, by scope and change. */
  readonly #running = new Map<string, Promise<Change<unknown> | "held">>();

  constructor({ records, lock }: { readonly records: KeyValueStore; readonly lock: StorageLock }) {
    this.#records = records;
    this.#lock = lock;
  }

  async #read(): Promise<Stored> {
    const text = await this.#records.get(KEY);
    if (text === null) return { version: 1, held: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new StorageError("corrupt", "The changes kept for Hosts cannot be read");
    }
    const checked = storedSchema.safeParse(parsed);
    if (!checked.success) throw new StorageError("corrupt", "The changes kept for Hosts are not in a known form");
    return checked.data;
  }

  /** Change the scope's list under the lock: `change` answers its result, with the new list
   * (`held`) to write, or without one to leave it as it is. */
  #write<T>(scope: string, change: (held: readonly HeldChange[]) => { readonly held: readonly HeldChange[]; readonly result: T } | { readonly result: T }): Promise<T> {
    return this.#lock(async () => {
      const stored = await this.#read();
      const made = change(stored.held[scope] ?? []);
      if (!("held" in made)) return made.result;
      const held = { ...stored.held, [scope]: [...made.held] };
      if (made.held.length === 0) delete held[scope];
      await this.#records.set(KEY, JSON.stringify({ version: 1, held }));
      return made.result;
    });
  }

  /** The changes of `scope` (a saved Host's entry ID; `owner` for this computer's Host). */
  scope(scope: string): ScopedChanges {
    const running = (change: HeldChange) => `${scope}|${keyOf(change)}`;
    const settle = (change: HeldChange) =>
      this.#write(scope, (held) => {
        const left = held.filter((one) => keyOf(one) !== keyOf(change));
        return left.length === held.length ? { result: undefined } : { held: left, result: undefined };
      });
    return {
      list: async () => (await this.#read()).held[scope] ?? [],
      running: (change) => this.#running.get(running(change)) ?? null,
      settle,
      send: <T>(change: HeldChange, send: () => Promise<Change<T>>): Promise<Change<T> | "held"> => {
        const key = running(change);
        if (this.#running.has(key)) return Promise.resolve("held");
        const sent = (async (): Promise<Change<T> | "held"> => {
          const admitted = await this.#write(scope, (held) => {
            if (held.some((one) => blocks(one, change) && keyOf(one) !== keyOf(change))) return { result: false };
            if (held.some((one) => keyOf(one) === keyOf(change))) return change.kind === "revoke" ? { result: true } : { result: false };
            return { held: [...held, change], result: true };
          });
          if (!admitted) return "held";
          const outcome = await send().catch((): Change<T> => ({ outcome: "unknown" }));
          // Known (done, refused, nothing sent): let go. Not known: kept, to be checked.
          if (outcome.outcome !== "unknown") await settle(change).catch(() => undefined);
          return outcome;
        })();
        this.#running.set(key, sent);
        void sent.then(
          () => this.#running.delete(key),
          () => this.#running.delete(key),
        );
        return sent;
      },
    };
  }
}
