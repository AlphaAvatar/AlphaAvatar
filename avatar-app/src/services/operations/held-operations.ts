/**
 * Long operations this App asked a Host for (an Avatar's start or stop, a configuration check,
 * Doctor), kept apart from any page (Batch 3 log). Each is written down under the request ID made
 * for it before it is sent, with the Host's record of operations as last read, and kept until
 * what the Host says settles it: the operation it answered with followed to its end and shown, or
 * the request read back. A page left, or the App restarted, keeps it; the page shown again finds
 * it and reads it back, never asks again by itself. Leaving never cancels: the work is the
 * Host's. Kept per scope (a saved Host's entry), each naming the Host it was asked of.
 */
import { z } from "zod";

import type { StorageLock } from "../../platform/storage/lock";
import { StorageError, type KeyValueStore } from "../../platform/storage/types";
import { configurationSchema, journalSchema, runDoctorSchema, stopAvatarSchema, type Journal } from "../../protocol";
import type { OperationAsk } from "../hosts/host-client";

const KEY = "alphaavatar.operations";

export interface HeldOperation {
  /** The Host it was asked of, by its identity. */
  readonly hostId: string;
  /** The request ID made for it (22 base64url characters): sent again, it is the same request. */
  readonly key: string;
  readonly ask: OperationAsk;
  /** The Host's record of operations as read before it was asked (null: not read): what lets a
   * request ID the Host has no trace of prove it was never accepted. */
  readonly reading: Journal | null;
  /** The operation the Host answered with, once an answer said it. */
  readonly operationId: string | null;
  /** When it was asked, by this device's clock: for display only. */
  readonly askedAt: number;
}

const askSchema = z.discriminatedUnion("endpoint", [
  z.strictObject({ endpoint: z.literal("avatar.start"), body: configurationSchema }),
  z.strictObject({ endpoint: z.literal("avatar.stop"), body: stopAvatarSchema }),
  z.strictObject({ endpoint: z.literal("configs.check"), body: configurationSchema }),
  z.strictObject({ endpoint: z.literal("doctor.run"), body: runDoctorSchema }),
]);
const heldSchema = z.strictObject({
  hostId: z.string(),
  key: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  ask: askSchema,
  reading: journalSchema.nullable(),
  operationId: z.string().nullable(),
  askedAt: z.number(),
});
const storedSchema = z.strictObject({ version: z.literal(1), held: z.record(z.string(), z.array(heldSchema)) });
type Stored = z.infer<typeof storedSchema>;

/** The operations of one scope, as a page uses them. */
export interface ScopedOperations {
  list(): Promise<readonly HeldOperation[]>;
  /** Written down before it is sent: a write that fails sends nothing (it throws). */
  hold(held: HeldOperation): Promise<void>;
  /** The operation the Host answered `key` with. */
  answered(key: string, operationId: string): Promise<void>;
  /** What became of `key` is known and shown: let it go. Rejects when it could not be (it stays
   * held, to be let go again). */
  settle(key: string): Promise<void>;
}

export class HeldOperations {
  readonly #records: KeyValueStore;
  readonly #lock: StorageLock;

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
      throw new StorageError("corrupt", "The operations kept for Hosts cannot be read");
    }
    const checked = storedSchema.safeParse(parsed);
    if (!checked.success) throw new StorageError("corrupt", "The operations kept for Hosts are not in a known form");
    return checked.data;
  }

  /** Change the scope's list under the lock, written whole. */
  #write(scope: string, change: (held: readonly HeldOperation[]) => readonly HeldOperation[]): Promise<void> {
    return this.#lock(async () => {
      const stored = await this.#read();
      const before = stored.held[scope] ?? [];
      const after = change(before);
      if (after === before) return;
      const held = { ...stored.held, [scope]: [...after] };
      if (after.length === 0) delete held[scope];
      await this.#records.set(KEY, JSON.stringify({ version: 1, held }));
    });
  }

  /** The operations of `scope` (a saved Host's entry ID). */
  scope(scope: string): ScopedOperations {
    return {
      list: async () => (await this.#read()).held[scope] ?? [],
      hold: (held) => this.#write(scope, (list) => (list.some((one) => one.key === held.key) ? list : [...list, held])),
      answered: (key, operationId) =>
        this.#write(scope, (list) =>
          list.some((one) => one.key === key && one.operationId !== operationId) ? list.map((one) => (one.key === key ? { ...one, operationId } : one)) : list,
        ),
      settle: (key) => this.#write(scope, (list) => (list.some((one) => one.key === key) ? list.filter((one) => one.key !== key) : list)),
    };
  }
}
