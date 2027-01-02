/**
 * Long operations this App asked a Host for (an Avatar's start or stop, a configuration check,
 * Doctor, a configuration file's text or a form saved, what a form needs installed), kept apart
 * from any page (Batch 3 log). Each is written down under the request ID made
 * for it before it is sent, with the Host's record of operations as last read, and kept until
 * what the Host says settles it: the operation it answered with followed to its end and shown, or
 * the request read back. A page left, or the App restarted, keeps it; the page shown again finds
 * it and reads it back, never asks again by itself. Leaving never cancels: the work is the
 * Host's. Kept per scope (a saved Host's entry), each naming the Host it was asked of.
 *
 * What a request asks may hold credentials (a configuration's overrides): its body is kept apart,
 * as a secret (`SecretStore`, as the Host's own credential is kept), and the App's records hold
 * only what it is (its endpoint) and the SHA-256 of the body sent, so that a body read back is
 * used only if it is that request's. The body is written before the record and removed after it;
 * one no record names is removed with the next request let go. Kept for the session alone (the
 * Host's credential is), a body gone with the session leaves the record, never a body unasked.
 */
import { z } from "zod";

import type { StorageLock } from "../../../../platform/storage/lock";
import { StorageError, type KeyValueStore, type SecretPersistence, type SecretStore } from "../../../../platform/storage/types";
import { endedOperationViewSchema, journalSchema, type EndedOperationView, type Journal } from "../../../../protocol";
import type { OperationAsk } from "../connection/host-client";

const KEY = "alphaavatar.operations";
const BODY = "alphaavatar.operation."; // + the request ID: the body it sent, sealed, as a secret

/** `body` as kept beside its record, with a `nonce` of its own: the digest the record holds
 * (`bodySha256`) is of the two, so it says nothing of a body it was not read with, a credential's
 * value among them; the record is no secret, the body is. */
export async function sealed(body: string, nonce: string, sha256: (text: string) => Promise<string>): Promise<{ readonly kept: string; readonly digest: string }> {
  return { kept: JSON.stringify({ nonce, body }), digest: await sha256(`${nonce}\n${body}`) };
}

/** The body `kept` holds, if it is the one `digest` was made of; else null. */
async function opened(kept: string, digest: string, sha256: (text: string) => Promise<string>): Promise<string | null> {
  try {
    const found = JSON.parse(kept) as { readonly nonce?: unknown; readonly body?: unknown };
    if (typeof found.nonce !== "string" || typeof found.body !== "string") return null;
    return (await sha256(`${found.nonce}\n${found.body}`)) === digest ? found.body : null;
  } catch {
    return null;
  }
}

/** How a request ended as this device lets it go (`HeldOperation.concluded`), written down
 * before it is let go: one whose letting go could not be written is let go again from this
 * alone, nothing asked of the Host, read from it or sent to it again. Its end as the Host said it
 * (kept without its result, `summary`, with what of the result its page keeps, `kept`: nothing
 * secret), a refusal's code, or why no reading can tell; `then`, what its page let it go for. */
export interface Concluded {
  readonly end:
    | { readonly step: "ended"; readonly summary: EndedOperationView; readonly kept?: unknown }
    | { readonly step: "refused"; readonly code: string }
    | { readonly step: "unknown"; readonly why: "no_reading" | "other_record" | "forgotten" | "unsendable" };
  readonly then?: string;
}

const concludedSchema = z.strictObject({
  end: z.discriminatedUnion("step", [
    z.strictObject({ step: z.literal("ended"), summary: endedOperationViewSchema, kept: z.unknown().optional() }),
    z.strictObject({ step: z.literal("refused"), code: z.string() }),
    z.strictObject({ step: z.literal("unknown"), why: z.enum(["no_reading", "other_record", "forgotten", "unsendable"]) }),
  ]),
  then: z.string().optional(),
});

export interface HeldOperation {
  /** The Host it was asked of, by its identity. */
  readonly hostId: string;
  /** The request ID made for it (22 base64url characters): sent again, it is the same request. */
  readonly key: string;
  /** What it asks for; its body is kept apart, as a secret. */
  readonly endpoint: OperationAsk["endpoint"];
  /** What its path names, for an endpoint whose path names something (a configuration file's
   * kind and name, a bundle's name): part of the request, sent with every copy of it. None
   * otherwise; a record written before any endpoint named one has none. */
  readonly params?: Readonly<Record<string, string>>;
  /** The SHA-256 of the body as sent (its JSON text, in lowercase hex). */
  readonly bodySha256: string;
  /** The Host's record of operations as read before it was asked (null: not read): sent with
   * every copy of it, and what lets a request ID the Host has no trace of prove it was never
   * accepted. */
  readonly reading: Journal | null;
  /** The operation the Host answered with, once an answer to any copy said it. */
  readonly operationId: string | null;
  /** How many copies of it were sent (each counted before it goes): one refused says what
   * became of the request only while it is its one copy. */
  readonly copies: number;
  /** When it was asked, by this device's clock: for display only. */
  readonly askedAt: number;
  /** Whose it is, where a page asks it for one task of several of the same kind (a Setup's
   * check, `setup.<its ID>`): only that task takes it up. None: the page's of its kind. */
  readonly purpose?: string;
  /** How it ended, once it is being let go here: from then on it is only let go. */
  readonly concluded?: Concluded;
}

const heldSchema = z.strictObject({
  hostId: z.string(),
  key: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  endpoint: z.enum(["avatar.start", "avatar.stop", "configs.check", "configs.write", "setup.save", "setup.install", "credentials.write", "credentials.sign_in", "credentials.sign_in_cleanup", "host.restart", "doctor.run"]),
  params: z.record(z.string(), z.string()).optional(),
  bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
  reading: journalSchema.nullable(),
  operationId: z.string().nullable(),
  copies: z.number().int().min(1),
  askedAt: z.number(),
  purpose: z.string().optional(),
  concluded: concludedSchema.optional(),
});
const storedSchema = z.strictObject({ version: z.literal(3), held: z.record(z.string(), z.array(heldSchema)) });
type Stored = z.infer<typeof storedSchema>;

/** The operations of one scope, as a page uses them. */
export interface ScopedOperations {
  list(): Promise<readonly HeldOperation[]>;
  /** Written down before it is sent: `body`, the JSON text sent, kept as a secret first, then
   * the record. A write that fails sends nothing (it throws) and leaves no body behind. */
  hold(held: HeldOperation, body: string): Promise<void>;
  /** The body `held` sent, as kept: null when it is no longer kept (a session that ended), or
   * what is kept is not that request's. */
  body(held: HeldOperation): Promise<string | null>;
  /** The operation the Host answered `key` with. */
  answered(key: string, operationId: string): Promise<void>;
  /** One more copy of `key` is about to be sent: counted first. Null when it is no longer
   * held (nothing is to be sent). */
  again(key: string): Promise<HeldOperation | null>;
  /** A copy of `key` was refused (or never left): let the request go only if that was its one
   * copy and no answer named its operation, as then nothing ran; true when let go. */
  refused(key: string): Promise<boolean>;
  /** How `key` ended, written down before it is let go (`concluded`). Rejects when it could not
   * be written; nothing else changes. */
  conclude(key: string, concluded: Concluded): Promise<void>;
  /** What became of `key` is known and shown: let it go, its record then its body (and any body
   * no record names). Rejects when it could not be (it stays held, to be let go again). */
  settle(key: string): Promise<void>;
}

export class HeldOperations {
  readonly #records: KeyValueStore;
  readonly #secrets: SecretStore;
  readonly #lock: StorageLock;
  readonly #sha256: (text: string) => Promise<string>;

  constructor({ records, secrets, lock, sha256 }: { readonly records: KeyValueStore; readonly secrets: SecretStore; readonly lock: StorageLock; readonly sha256: (text: string) => Promise<string> }) {
    this.#records = records;
    this.#secrets = secrets;
    this.#lock = lock;
    this.#sha256 = sha256;
  }

  async #read(): Promise<Stored> {
    const text = await this.#records.get(KEY);
    if (text === null) return { version: 3, held: {} };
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

  async #save(stored: Stored, scope: string, list: readonly HeldOperation[]): Promise<void> {
    const held = { ...stored.held, [scope]: [...list] };
    if (list.length === 0) delete held[scope];
    await this.#records.set(KEY, JSON.stringify({ version: 3, held }));
  }

  /** Change the scope's list under the lock, written whole. */
  #write(scope: string, change: (held: readonly HeldOperation[]) => readonly HeldOperation[]): Promise<void> {
    return this.#lock(async () => {
      const stored = await this.#read();
      const before = stored.held[scope] ?? [];
      const after = change(before);
      if (after !== before) await this.#save(stored, scope, after);
    });
  }

  /** Let `key` go, under the lock: its record, then the bodies no record names (its own, and any
   * a failure left before). */
  async #letGo(stored: Stored, scope: string, key: string): Promise<void> {
    const list = stored.held[scope] ?? [];
    if (list.some((one) => one.key === key)) await this.#save(stored, scope, list.filter((one) => one.key !== key));
    const named = new Set(Object.values((await this.#read()).held).flatMap((held) => held.map((one) => `${BODY}${one.key}`)));
    for (const name of await this.#secrets.names()) {
      if (name.startsWith(BODY) && !named.has(name)) await this.#secrets.delete(name);
    }
  }

  /** The operations of `scope` (a saved Host's entry ID), their bodies kept as `persistence`
   * (the Host's own credential's), or as the platform keeps secrets when it keeps none so. */
  scope(scope: string, persistence: SecretPersistence): ScopedOperations {
    const kept = this.#secrets.persistences.includes(persistence) ? persistence : this.#secrets.persistences[0]!;
    return {
      list: async () => (await this.#read()).held[scope] ?? [],
      hold: (held, body) =>
        this.#lock(async () => {
          // Never a record the next read would refuse: every Host's would then be unreadable.
          if (!heldSchema.safeParse(held).success) throw new StorageError("write_failed", "An operation for a Host is not in a form it can be kept in");
          await this.#secrets.set(`${BODY}${held.key}`, body, kept);
          try {
            const stored = await this.#read();
            const list = stored.held[scope] ?? [];
            if (!list.some((one) => one.key === held.key)) await this.#save(stored, scope, [...list, held]);
          } catch (error) {
            await this.#secrets.delete(`${BODY}${held.key}`).catch(() => undefined);
            throw error;
          }
        }),
      body: async (held) => {
        const kept = await this.#secrets.get(`${BODY}${held.key}`);
        return kept === null ? null : opened(kept, held.bodySha256, this.#sha256);
      },
      answered: (key, operationId) =>
        this.#write(scope, (list) =>
          list.some((one) => one.key === key && one.operationId !== operationId) ? list.map((one) => (one.key === key ? { ...one, operationId } : one)) : list,
        ),
      again: (key) =>
        this.#lock(async () => {
          const stored = await this.#read();
          const list = stored.held[scope] ?? [];
          const found = list.find((one) => one.key === key);
          if (found === undefined) return null;
          const counted = { ...found, copies: found.copies + 1 };
          await this.#save(stored, scope, list.map((one) => (one.key === key ? counted : one)));
          return counted;
        }),
      refused: (key) =>
        this.#lock(async () => {
          const stored = await this.#read();
          const found = (stored.held[scope] ?? []).find((one) => one.key === key);
          if (found === undefined || found.copies !== 1 || found.operationId !== null) return false;
          await this.#letGo(stored, scope, key);
          return true;
        }),
      conclude: (key, concluded) =>
        this.#lock(async () => {
          if (!concludedSchema.safeParse(concluded).success) throw new StorageError("write_failed", "How an operation ended is not in a form it can be kept in");
          const stored = await this.#read();
          const list = stored.held[scope] ?? [];
          if (list.some((one) => one.key === key)) await this.#save(stored, scope, list.map((one) => (one.key === key ? { ...one, concluded } : one)));
        }),
      settle: (key) => this.#lock(async () => this.#letGo(await this.#read(), scope, key)),
    };
  }
}
