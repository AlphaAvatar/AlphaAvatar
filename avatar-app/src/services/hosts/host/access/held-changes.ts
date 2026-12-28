/**
 * Changes sent to a Host whose outcome is not known yet, kept apart from any page (log §75): an
 * approval or a rejection, an invitation, a revocation, a change of remote access (log §110). Each is written down before it is sent and
 * kept until what the Host says settles it: its answer, or a reading that proves what became of
 * it. A page left, or the App restarted, keeps it; a page shown again finds it, checks the original
 * change and makes no other meanwhile. Still being sent in this runtime, a page shown again waits
 * for the same answer (`running`). Kept per scope (a saved Host's entry; this computer's Host in
 * the desktop application's own window), each naming the Host it was sent to.
 *
 * Sent again (a revocation, the same one), a refusal of that attempt says nothing of the first,
 * whose outcome is still not known: only its being done lets it go. And a Host's result known is
 * not yet the record let go: one that could not be let go is said so (`settled: false`), to be
 * let go again (`settle`), never sent again.
 */
import { z } from "zod";

import type { StorageLock } from "../../../../platform/storage/lock";
import { StorageError, type KeyValueStore } from "../../../../platform/storage/types";
import { pairingRequestSchema, remoteAccessSchema, type PairingRequest, type RemoteAccess } from "../../../../protocol";
import type { Change } from "./ports";

const KEY = "alphaavatar.access";

export type HeldChange =
  | { readonly kind: "approve" | "reject"; readonly hostId: string; readonly request: PairingRequest }
  /** `before`: the code generation it replaces, as the page saw it (null: none): the Host makes it
   * only while that is still its current code. Made, it is kept until its page has read what
   * became of it (`settle`). */
  | { readonly kind: "invite"; readonly hostId: string; readonly operation: string; readonly before: string | null }
  | { readonly kind: "revoke"; readonly hostId: string; readonly deviceId: string }
  /** The access remote access allows, whole (`access`, its part `what` the one changed), over
   * the setting's revision `baseRevision`, under this App's `requestId`: read back by it
   * (`remote.setting`), never sent again. */
  | { readonly kind: "remote"; readonly hostId: string; readonly requestId: string; readonly access: RemoteAccess; readonly what: AccessPart; readonly baseRevision: number };

/** A part of what remote access allows: devices on the Host's network, from outside it, through
 * its relay service. */
export type AccessPart = keyof RemoteAccess;

const heldSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["approve", "reject"]), hostId: z.string(), request: pairingRequestSchema }),
  z.strictObject({ kind: z.literal("invite"), hostId: z.string(), operation: z.string(), before: z.string().nullable() }),
  z.strictObject({ kind: z.literal("revoke"), hostId: z.string(), deviceId: z.string() }),
  z.strictObject({
    kind: z.literal("remote"),
    hostId: z.string(),
    requestId: z.string(),
    access: remoteAccessSchema,
    what: z.enum(["nearby", "outside", "relay"]),
    baseRevision: z.number().int().nonnegative(),
  }),
]);
const storedSchema = z.strictObject({ version: z.literal(2), held: z.record(z.string(), z.array(heldSchema)) });
type Stored = z.infer<typeof storedSchema>;

/** The store as version 1 wrote it, before devices on the network and the relay (KD-63, log
 * §117): a change of remote access had one switch, `enabled`, which is from outside. Read as
 * version 2 (that part alone, the others off, as the Host reads its own setting of then), its
 * request ID and base revision kept, so it is read back as before; written as version 2 with the
 * next change. Any other change is as version 2 has it. */
const heldBeforeSchema = z.union([
  heldSchema,
  z.strictObject({ kind: z.literal("remote"), hostId: z.string(), requestId: z.string(), enabled: z.boolean(), baseRevision: z.number().int().nonnegative() }),
]);
const storedBeforeSchema = z.strictObject({ version: z.literal(1), held: z.record(z.string(), z.array(heldBeforeSchema)) });

function upgraded(before: z.infer<typeof storedBeforeSchema>): Stored {
  const held: Record<string, HeldChange[]> = {};
  for (const [scope, changes] of Object.entries(before.held)) {
    held[scope] = changes.map((one) =>
      "enabled" in one ? { kind: "remote", hostId: one.hostId, requestId: one.requestId, access: { nearby: false, outside: one.enabled, relay: false }, what: "outside", baseRevision: one.baseRevision } : one,
    );
  }
  return { version: 2, held };
}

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
    case "remote":
      return `remote:${change.hostId}:${change.requestId}`;
  }
}

/** Whether `held` stops `change` being sent: one decision at a time on a Host, and one change of
 * its remote access (another waits until what became of the first is read). Invitations do not
 * stop one another: the Host makes one only while the code it replaces is still current, so one
 * arriving late never ends a newer one. The same device's revocation is sent again (the Host
 * revokes once however often it is asked). */
function blocks(held: HeldChange, change: HeldChange): boolean {
  if (held.hostId !== change.hostId) return false;
  const decision = (one: HeldChange) => one.kind === "approve" || one.kind === "reject";
  return (decision(held) && decision(change)) || (held.kind === "remote" && change.kind === "remote");
}

/** A held change sent: its `outcome`; `resent`: it was held already (its first outcome not known:
 * a refusal of this attempt says nothing of that one); `settled`: let go (false: its outcome says
 * nothing yet, or letting it go failed and is to be done again). */
export interface Sent<T> {
  readonly outcome: Change<T>;
  readonly resent: boolean;
  readonly settled: boolean;
}

/** The changes of one scope, as a page uses them. */
export interface ScopedChanges {
  list(): Promise<readonly HeldChange[]>;
  /** The answer still coming for `change`, sent by this runtime (an earlier page's); "held":
   * it was not sent after all. */
  running(change: HeldChange): Promise<Sent<unknown> | "held"> | null;
  /** Write `change` down, then send it (`send`). First sent, it is let go once its answer is
   * known (done, or refused: nothing was done); sent again, only once done. "held": another
   * change stops it, and nothing was sent. A write that fails sends nothing (it throws). */
  send<T>(change: HeldChange, send: () => Promise<Change<T>>): Promise<Sent<T> | "held">;
  /** What became of `change` is known now (a reading proved it): let it go. Rejects when it
   * could not be (it stays held, to be let go again). */
  settle(change: HeldChange): Promise<void>;
}

export class HeldChanges {
  readonly #records: KeyValueStore;
  readonly #lock: StorageLock;
  /** Answers still coming, by scope and change. */
  readonly #running = new Map<string, Promise<Sent<unknown> | "held">>();

  constructor({ records, lock }: { readonly records: KeyValueStore; readonly lock: StorageLock }) {
    this.#records = records;
    this.#lock = lock;
  }

  async #read(): Promise<Stored> {
    const text = await this.#records.get(KEY);
    if (text === null) return { version: 2, held: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new StorageError("corrupt", "The changes kept for Hosts cannot be read");
    }
    const checked = storedSchema.safeParse(parsed);
    if (checked.success) return checked.data;
    const before = storedBeforeSchema.safeParse(parsed);
    if (before.success) return upgraded(before.data);
    throw new StorageError("corrupt", "The changes kept for Hosts are not in a known form");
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
      await this.#records.set(KEY, JSON.stringify({ version: 2, held }));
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
      send: <T>(change: HeldChange, send: () => Promise<Change<T>>): Promise<Sent<T> | "held"> => {
        const key = running(change);
        if (this.#running.has(key)) return Promise.resolve("held");
        const sent = (async (): Promise<Sent<T> | "held"> => {
          const admitted = await this.#write(scope, (held) => {
            if (held.some((one) => blocks(one, change) && keyOf(one) !== keyOf(change))) return { result: "held" as const };
            if (held.some((one) => keyOf(one) === keyOf(change))) return { result: change.kind === "revoke" ? ("again" as const) : ("held" as const) };
            return { held: [...held, change], result: "first" as const };
          });
          if (admitted === "held") return "held";
          const resent = admitted === "again";
          const outcome = await send().catch((): Change<T> => ({ outcome: "unknown" }));
          // First sent and known (done, refused, nothing sent): let go. Sent again: only done
          // says what the first did. Not known: kept, to be checked. An invitation made: kept,
          // its page letting it go once a reading after its answer says what became of it.
          const known = (resent ? outcome.outcome === "done" : outcome.outcome !== "unknown") && !(change.kind === "invite" && outcome.outcome === "done");
          const settled = known && (await settle(change).then(() => true, () => false));
          return { outcome, resent, settled };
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
