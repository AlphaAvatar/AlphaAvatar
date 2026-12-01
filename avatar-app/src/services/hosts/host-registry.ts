/**
 * The Hosts saved on this device: what the App remembers of each, and the secrets it holds for
 * it. Records (name, address, confirmed identity, transport trust) go to ordinary storage;
 * the device token and the pairing device key go only to the secret store, each bound to the
 * Host identity and address it was given for.
 *
 * Every registry on the device, in every tab, shares what storage holds:
 *
 * - Each operation runs under one exclusive lock that every writer of this storage holds to
 *   write it (Web Locks across a browser's tabs; the runtime's own on iOS), and starts from
 *   what storage holds then, not from what this registry last saw: nothing else writes
 *   between its read and its write, so a late operation finds a Host another registry forgot
 *   gone, and is refused. Where no such lock can be had (a browser without Web Locks), the
 *   registry does not load: it keeps no saved Hosts rather than ones another tab can undo.
 * - A forgotten Host's ID stays listed as forgotten, so every registry refuses it by name.
 * - A secret is written under a new name each time, and the record names the one in use: a
 *   token and its device ID and scopes are switched together by one record write, and a
 *   secret no record names is never used, and is removed at the next load.
 *
 * Each operation resolves only once storage has done it. A failure says what it left behind
 * (`outcome`): nothing changed, part of it done, or unknown until the Hosts are loaded again.
 * Nothing here calls a Host: forgetting a Host is local only (it neither revokes the device on
 * the Host nor stops its Avatar), and whether a Host answers is the connection's to say (plan
 * §13.10), not this list's.
 */
import { z } from "zod";

import type { StorageLock } from "../../platform/storage/lock";
import {
  StorageError,
  type KeyValueStore,
  type SecretPersistence,
  type SecretStore,
  type StorageFailure,
  type StorageOutcome,
} from "../../platform/storage/types";
import { DeviceKey, DeviceToken, HostAddressError, normalizeHostAddress } from "../../protocol";
import { scopeSchema, type Scope } from "../../protocol";

const RECORDS = "alphaavatar.hosts";
const TOKEN = "alphaavatar.token.";
const PAIRING = "alphaavatar.pairing.";
const NAME_LIMIT = 64;
const FORGOTTEN_LIMIT = 200;

const timestamp = z.string().min(1);

/** How the App trusts the TLS server at a Host's address (plan §13.10). */
const transportTrustSchema = z.object({
  kind: z.enum(["system", "pinned", "loopback"]),
  /** The SHA-256 of the server's public key (SPKI), for `pinned` only. */
  spki: z.string().min(1).nullable(),
  confirmedAt: timestamp,
});
export type TransportTrust = z.infer<typeof transportTrustSchema>;

const identitySchema = z.object({
  hostId: z.string().min(1),
  fingerprint: z.string(),
  /** The address the identity was confirmed at. */
  address: z.string(),
  confirmedAt: timestamp,
});

const credentialSchema = z.object({
  /** Which secret holds the token: the last part of its name. */
  secret: z.string().min(1),
  hostId: z.string().min(1),
  address: z.string(),
  deviceId: z.string(),
  scopes: z.array(scopeSchema),
  persistence: z.enum(["session", "remembered"]),
  storedAt: timestamp,
});

const pairingSchema = z.object({
  secret: z.string().min(1),
  address: z.string(),
  startedAt: timestamp,
});

const recordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  address: z.string(),
  addedAt: timestamp,
  updatedAt: timestamp,
  identity: identitySchema.nullable(),
  transport: transportTrustSchema.nullable(),
  credential: credentialSchema.nullable(),
  pairing: pairingSchema.nullable(),
});
type HostRecord = z.infer<typeof recordSchema>;

const recordsSchema = z.object({
  version: z.literal(1),
  /** Changed by every write, so that a write whose result storage could not tell can be read
   * back; empty before the first. */
  revision: z.string(),
  hosts: z.array(recordSchema),
  selected: z.string().nullable(),
  /** The IDs of Hosts this device forgot, latest last. */
  forgotten: z.array(z.string()),
});
type Records = z.infer<typeof recordsSchema>;

const EMPTY: Records = { version: 1, revision: "", hosts: [], selected: null, forgotten: [] };

// Secret payloads: what each secret was given for travels with it.
const tokenSecretSchema = z.object({
  version: z.literal(1),
  token: z.string().min(1),
  hostId: z.string().min(1),
  address: z.string(),
});
const pairingSecretSchema = z.object({
  version: z.literal(1),
  deviceKey: z.string().min(1),
  requestId: z.string().min(1),
  address: z.string(),
  hostId: z.string().min(1),
  pin: z.string().min(1).nullable(),
  persistence: z.enum(["session", "remembered"]),
  expiresAt: z.number().nullable(),
});

/** Whether a secret is in the secret store, and how; `unknown` when it could not be read. */
type Presence = SecretPersistence | null | "unknown";

interface Held {
  readonly token: Presence;
  readonly pairing: Presence;
}

const NOTHING: Held = { token: null, pairing: null };

/**
 * - `unconfirmed`: no Host identity has been confirmed for it.
 * - `confirmed`: confirmed at its current address.
 * - `confirmed_elsewhere`: confirmed at an address it no longer has; to be confirmed again.
 */
export type IdentityState = "unconfirmed" | "confirmed" | "confirmed_elsewhere";

/**
 * - `none`: no device token on this device.
 * - `held`: one, usable: for the identity confirmed at the current address.
 * - `withheld`: one, kept but not used: it was given for another address or another Host
 *   identity, until the identity it was given for is confirmed at the current address.
 * - `unknown`: the record names one, but the secret store could not say whether it is there.
 */
export type TokenState = "none" | "held" | "withheld" | "unknown";

/** A saved Host as the App shows it. It holds no secret. */
export interface HostEntry {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly addedAt: string;
  readonly updatedAt: string;
  readonly identity: {
    readonly state: IdentityState;
    readonly hostId: string | null;
    readonly fingerprint: string | null;
    readonly confirmedAt: string | null;
  };
  readonly transport: TransportTrust | null;
  readonly token: {
    readonly state: TokenState;
    readonly persistence: SecretPersistence | null;
    readonly deviceId: string | null;
    readonly scopes: readonly Scope[];
    /** Which stored token this is, not the token: it changes each time one is stored, even for
     * the same device ID, so a replaced token can be told from the one before. */
    readonly credential: string | null;
  };
  /** Whether a pairing in progress keeps its device key here (step 5). */
  readonly pairing: "none" | "kept" | "unknown";
}

export interface RegistrySnapshot {
  readonly state: "idle" | "loading" | "ready" | "failed";
  readonly failure: StorageFailure | null;
  readonly hosts: readonly HostEntry[];
  readonly selectedId: string | null;
}

/**
 * - `not_ready`: the list has not been loaded.
 * - `closed`: the list was closed (the App's runtime ended): no operation is admitted.
 * - `not_found`, `forgotten`: no such Host here; `forgotten` when this device forgot it.
 * - `exists`: another saved Host has that address.
 * - `invalid`: a name or address that cannot be used.
 * - `identity_unconfirmed`: a token needs the Host identity confirmed at the current address.
 * - `target_changed`: the Host's address or pinned certificate key is no longer the one a token
 *   was asked for over (the record changed meanwhile): the token is not kept.
 * - `storage`: storage failed, or (`unavailable`) this context cannot keep saved Hosts safely;
 *   `outcome` says what was left.
 */
export type HostRegistryFailure =
  | "not_ready"
  | "closed"
  | "not_found"
  | "forgotten"
  | "exists"
  | "invalid"
  | "identity_unconfirmed"
  | "target_changed"
  | "storage";

/** The registry as the services borrow it from the App's runtime: they use it, and never load
 * or close it (the runtime does). */
export type BorrowedRegistry = Omit<HostRegistry, "load" | "close">;

export class HostRegistryError extends Error {
  override readonly name = "HostRegistryError";

  /** `outcome`, for `storage`: what the failed operation left behind. */
  constructor(
    readonly kind: HostRegistryFailure,
    message: string,
    readonly storage: StorageFailure | null = null,
    readonly outcome: StorageOutcome | null = null,
  ) {
    super(message);
  }
}

export interface HostRegistryOptions {
  readonly records: KeyValueStore;
  readonly secrets: SecretStore;
  readonly newId: () => string;
  readonly now?: () => Date;
  /** The exclusive lock every writer of this storage holds (`storageLock` gives the
   * platform's): what keeps a late write from undoing another's. */
  readonly lock: StorageLock;
}

/**
 * What one check found at one address: the Host identity that answered there and how that
 * connection was trusted. Recorded as a whole, on the record at that address, or not at all.
 */
export interface ConfirmedTarget {
  /** The address the check went to. */
  readonly address: string;
  /**
   * The saved record the check was made for (the one at `address` when it began); null when
   * none was. A check made for a record is that record's or nothing's: it never becomes a new
   * record, so a late one cannot bring back a Host forgotten meanwhile.
   */
  readonly record: string | null;
  readonly hostId: string;
  readonly fingerprint: string;
  readonly trust: { readonly kind: TransportTrust["kind"]; readonly spki: string | null };
  /** The name of a record made for it, when none is at `address`. */
  readonly name?: string;
}

export interface TokenInput {
  readonly token: DeviceToken;
  readonly deviceId: string;
  readonly scopes: readonly Scope[];
  /** The Host identity the token was given by; it must be the one confirmed at the address. */
  readonly hostId: string;
  /** The address the token was asked for at, and the certificate key that connection was
   * pinned to (null: none). The record must still have both, or the token is not kept. */
  readonly address: string;
  readonly pin: string | null;
  /** `session` unless the user chose to be remembered; where the platform keeps only one
   * way (the iOS Keychain), that one. */
  readonly persistence: SecretPersistence;
}

/**
 * A pairing request this device made and waits for, kept so that a restart can wait again: its
 * key and ID, and what it was made to (the address, the Host identity confirmed there and the
 * certificate key its connection was pinned to), with how its token is to be kept. It is kept,
 * and read back, only while the record still is that target: never taken as the current one's.
 */
export interface PairingSecret {
  readonly deviceKey: DeviceKey;
  readonly requestId: string;
  readonly address: string;
  readonly hostId: string;
  readonly pin: string | null;
  readonly persistence: SecretPersistence;
  /** When the request ends, as an instant (ms); null if not known. */
  readonly expiresAt: number | null;
}

function failureOf(error: unknown, fallback: StorageFailure): StorageFailure {
  if (error instanceof StorageError) return error.failure;
  if (error instanceof HostRegistryError && error.storage !== null) return error.storage;
  return fallback;
}

function outcomeOf(error: unknown): StorageOutcome {
  if (error instanceof StorageError || error instanceof HostRegistryError) {
    return error.outcome ?? "unchanged";
  }
  return "unknown";
}

function storageError(
  error: unknown,
  doing: string,
  outcome: StorageOutcome,
  fallback: StorageFailure = "write_failed",
): HostRegistryError {
  const left =
    outcome === "unchanged"
      ? "nothing was changed"
      : "whether it was saved is unknown until the Hosts are loaded again";
  return new HostRegistryError("storage", `${doing} failed; ${left}`, failureOf(error, fallback), outcome);
}

function tokenName(id: string, secret: string): string {
  return `${TOKEN}${id}.${secret}`;
}

function pairingName(id: string, secret: string): string {
  return `${PAIRING}${id}.${secret}`;
}

/** The names of the secrets the records refer to: every other one of ours is unused. */
function namesInUse(data: Records): Set<string> {
  const names = new Set<string>();
  for (const host of data.hosts) {
    if (host.credential !== null) names.add(tokenName(host.id, host.credential.secret));
    if (host.pairing !== null) names.add(pairingName(host.id, host.pairing.secret));
  }
  return names;
}

/** The certificate key a record pins its Host's TLS server to; null when it pins none. */
function pinnedKey(record: HostRecord): string | null {
  return record.transport?.kind === "pinned" ? record.transport.spki : null;
}

/** Whether the record still is what a request was made to: the same address, pinned certificate
 * key (or none) and Host identity confirmed there. */
function sameTarget(
  record: HostRecord,
  target: { readonly address: string; readonly hostId: string; readonly pin: string | null },
): boolean {
  return (
    record.address === target.address &&
    pinnedKey(record) === target.pin &&
    record.identity?.address === record.address &&
    record.identity.hostId === target.hostId
  );
}

function identityState(record: HostRecord): IdentityState {
  if (record.identity === null) return "unconfirmed";
  return record.identity.address === record.address ? "confirmed" : "confirmed_elsewhere";
}

/** Whether the record's token is for the identity confirmed at its current address. */
function usable(record: HostRecord): boolean {
  const { credential, identity } = record;
  return (
    credential !== null &&
    identityState(record) === "confirmed" &&
    identity?.hostId === credential.hostId &&
    credential.address === record.address
  );
}

function tokenState(record: HostRecord, presence: Presence): TokenState {
  if (record.credential === null || presence === null) return "none";
  if (presence === "unknown") return "unknown";
  return usable(record) ? "held" : "withheld";
}

function entry(record: HostRecord, held: Held): HostEntry {
  const token = tokenState(record, held.token);
  const credential = token === "none" ? null : record.credential;
  return {
    id: record.id,
    name: record.name,
    address: record.address,
    addedAt: record.addedAt,
    updatedAt: record.updatedAt,
    identity: {
      state: identityState(record),
      hostId: record.identity?.hostId ?? null,
      fingerprint: record.identity?.fingerprint ?? null,
      confirmedAt: record.identity?.confirmedAt ?? null,
    },
    transport: record.transport,
    token: {
      state: token,
      persistence: held.token === "unknown" ? null : held.token,
      deviceId: credential?.deviceId ?? null,
      scopes: credential?.scopes ?? [],
      credential: credential?.secret ?? null,
    },
    pairing:
      record.pairing === null || held.pairing === null
        ? "none"
        : held.pairing === "unknown"
          ? "unknown"
          : "kept",
  };
}

function checkName(name: string): string {
  const trimmed = name.trim();
  // Control characters would show as nothing, or move the text around.
  if (trimmed.length === 0 || trimmed.length > NAME_LIMIT || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new HostRegistryError("invalid", `A Host's name is 1 to ${NAME_LIMIT} characters`);
  }
  return trimmed;
}

function checkAddress(address: string): string {
  try {
    return normalizeHostAddress(address);
  } catch (error) {
    if (error instanceof HostAddressError) throw new HostRegistryError("invalid", error.message);
    throw error;
  }
}

function replace(data: Records, record: HostRecord): Records {
  return { ...data, hosts: data.hosts.map((host) => (host.id === record.id ? record : host)) };
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

export class HostRegistry {
  readonly #records: KeyValueStore;
  readonly #secrets: SecretStore;
  readonly #newId: () => string;
  readonly #now: () => Date;
  readonly #lock: StorageLock;

  // What storage held when last read or written, which secrets were there, and how loading went.
  #data: Records = EMPTY;
  #held = new Map<string, Held>();
  #state: RegistrySnapshot["state"] = "idle";
  #failure: StorageFailure | null = null;

  // The snapshot listeners read, and the listeners.
  #snapshot: RegistrySnapshot;

  // Closing: no operation admitted after it; those admitted, awaited.
  #closed = false;
  readonly #admitted = new Set<Promise<void>>();
  #closing: Promise<void> | null = null;
  #printed: string;
  readonly #listeners = new Set<() => void>();

  constructor(options: HostRegistryOptions) {
    this.#records = options.records;
    this.#secrets = options.secrets;
    this.#newId = options.newId;
    this.#now = options.now ?? (() => new Date());
    this.#lock = options.lock;

    this.#snapshot = this.#build();
    this.#printed = JSON.stringify(this.#snapshot);
  }

  /** For `useSyncExternalStore`: called after every change. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The current list, the same object until something changes. */
  readonly snapshot = (): RegistrySnapshot => this.#snapshot;

  toJSON(): RegistrySnapshot {
    return this.#snapshot;
  }

  // Helpers

  #build(): RegistrySnapshot {
    return {
      state: this.#state,
      failure: this.#failure,
      hosts: this.#data.hosts.map((host) => entry(host, this.#heldOf(host.id))),
      selectedId: this.#data.selected,
    };
  }

  #publish(): void {
    const next = this.#build();
    const printed = JSON.stringify(next);
    if (printed === this.#printed) return;
    this.#snapshot = next;
    this.#printed = printed;
    this.#listeners.forEach((listener) => listener());
  }

  #heldOf(id: string): Held {
    return this.#held.get(id) ?? NOTHING;
  }

  #hold(id: string, change: Partial<Held>): void {
    this.#held.set(id, { ...this.#heldOf(id), ...change });
  }

  #entry(record: HostRecord): HostEntry {
    return entry(record, this.#heldOf(record.id));
  }

  #stamp(): string {
    return this.#now().toISOString();
  }

  #find(data: Records, id: string): HostRecord {
    const found = data.hosts.find((host) => host.id === id);
    if (found !== undefined) return found;
    if (data.forgotten.includes(id)) {
      throw new HostRegistryError("forgotten", "This Host was forgotten on this device");
    }
    throw new HostRegistryError("not_found", "No such Host on this device");
  }

  #kept(persistence: SecretPersistence): SecretPersistence {
    return this.#secrets.persistences.includes(persistence)
      ? persistence
      : this.#secrets.persistences[0]!;
  }

  async #readRecords(): Promise<Records> {
    const text = await this.#records.get(RECORDS);
    if (text === null) return EMPTY;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new StorageError("corrupt", "The saved Host list cannot be read");
    }
    const checked = recordsSchema.safeParse(parsed);
    if (!checked.success) {
      throw new StorageError("corrupt", "The saved Host list is not in a known form");
    }
    return checked.data;
  }

  async #presence(name: string): Promise<Presence> {
    try {
      return await this.#secrets.persistenceOf(name);
    } catch {
      return "unknown";
    }
  }

  /** Read what storage holds now, and which of the secrets named are there. */
  async #refresh(): Promise<Records> {
    let data: Records;
    try {
      data = await this.#readRecords();
    } catch (error) {
      throw new HostRegistryError(
        "storage",
        "Reading the saved Hosts failed; nothing was changed",
        failureOf(error, "read_failed"),
        "unchanged",
      );
    }

    const held = new Map<string, Held>();
    for (const host of data.hosts) {
      held.set(host.id, {
        token: host.credential && (await this.#presence(tokenName(host.id, host.credential.secret))),
        pairing: host.pairing && (await this.#presence(pairingName(host.id, host.pairing.secret))),
      });
    }
    this.#data = data;
    this.#held = held;
    this.#publish();
    return data;
  }

  /** After a write that failed: whether it was written all the same, or not, or cannot be told. */
  async #wasWritten(revision: string, before: string): Promise<"written" | StorageOutcome> {
    try {
      const stored = await this.#readRecords();
      if (stored.revision === revision) return "written";
      return stored.revision === before ? "unchanged" : "unknown";
    } catch {
      return "unknown";
    }
  }

  /**
   * Write `next`, made from `base` (read under the same hold of the lock), as the records; then
   * it is the registry's.
   */
  async #commit(base: Records, next: Records, doing: string): Promise<void> {
    const written: Records = { ...next, revision: this.#newId() };
    try {
      await this.#records.set(RECORDS, JSON.stringify(written));
    } catch (error) {
      const outcome =
        outcomeOf(error) === "unchanged"
          ? "unchanged"
          : await this.#wasWritten(written.revision, base.revision);
      if (outcome !== "written") throw storageError(error, doing, outcome);
    }
    this.#data = written;
    this.#publish();
  }

  /** Remove a secret; after a failure, read back whether it is still there. */
  async #remove(name: string): Promise<{ readonly left: Presence; readonly error: unknown }> {
    try {
      await this.#secrets.delete(name);
      return { left: null, error: null };
    } catch (error) {
      return { left: await this.#presence(name), error };
    }
  }

  /** Remove a secret no record names, and say whether it is gone; if not, the next load
   * removes it. */
  async #discard(name: string): Promise<boolean> {
    try {
      await this.#secrets.delete(name);
      return true;
    } catch {
      return false;
    }
  }

  /** `error`, for an operation whose new secret is not used: saying so when it stays. */
  async #unused(name: string, error: HostRegistryError): Promise<HostRegistryError> {
    if (await this.#discard(name)) return error;
    return new HostRegistryError(
      error.kind,
      `${error.message}. Its new secret could not be removed: no record names it, so it is ` +
        "never used, and the next load removes it",
      error.storage,
      error.outcome,
    );
  }

  /** Run `work` holding the storage lock. A lock that cannot be had fails as `unavailable`,
   * having run nothing. */
  async #underLock<T>(work: () => Promise<T>): Promise<T> {
    let started = false;
    try {
      return await this.#lock(() => {
        started = true;
        return work();
      });
    } catch (error) {
      if (started || !(error instanceof StorageError)) throw error;
      throw new HostRegistryError("storage", error.message, error.failure, "unchanged");
    }
  }

  /** Run `work` under the storage lock: admitted until the list is closed. What was admitted
   * runs to its end, and closing waits for it. */
  #locked<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closed) {
      return Promise.reject(new HostRegistryError("closed", "The Host list was closed"));
    }
    const running = this.#underLock(work);
    const settled = running.then(
      () => undefined,
      () => undefined,
    );
    this.#admitted.add(settled);
    void settled.then(() => this.#admitted.delete(settled));
    return running;
  }

  /** Run `work` under the storage lock, from what storage holds now. */
  #run<T>(work: (data: Records) => Promise<T>): Promise<T> {
    return this.#locked(async () => {
      if (this.#state !== "ready") {
        throw new HostRegistryError("not_ready", "The Host list has not been loaded");
      }
      return work(await this.#refresh());
    });
  }

  // Loading

  /** Remove our secrets no record names: left by a failure, or by an app installed again. */
  async #sweep(data: Records, only?: string): Promise<void> {
    try {
      const inUse = namesInUse(data);
      for (const name of await this.#secrets.names()) {
        const prefixes = only === undefined ? [TOKEN, PAIRING] : [`${TOKEN}${only}.`, `${PAIRING}${only}.`];
        const ours = prefixes.some((prefix) => name.startsWith(prefix));
        if (ours && !inUse.has(name)) await this.#secrets.delete(name);
      }
    } catch {
      // A secret left over stays unused: no record names it. The next load tries again.
    }
  }

  async #load(): Promise<void> {
    this.#state = "loading";
    this.#publish();
    let data: Records;
    try {
      data = await this.#refresh();
    } catch (error) {
      this.#state = "failed";
      this.#failure = failureOf(error, "read_failed");
      this.#publish();
      throw new HostRegistryError("storage", "The saved Hosts could not be read", this.#failure, "unchanged");
    }
    await this.#sweep(data);

    this.#state = "ready";
    this.#failure = null;
    this.#publish();
  }

  /**
   * Read the saved Hosts. A token or pairing key whose secret is gone (a browser session that
   * ended, say) is no longer held; a secret no record names is removed. Without the storage
   * lock (a browser without Web Locks), it fails as `unavailable` and nothing is read.
   */
  async load(): Promise<void> {
    try {
      await this.#locked(() => this.#load());
    } catch (error) {
      if (error instanceof HostRegistryError && error.storage === "unavailable") {
        this.#state = "failed";
        this.#failure = "unavailable";
        this.#publish();
      }
      throw error;
    }
  }

  // Records
  // Records

  /**
   * Close the list, as the App's runtime ends: no operation is admitted afterwards (each fails
   * `closed`); those admitted run to their end, and this resolves once they have. Its
   * subscribers remain theirs to remove. Closing again waits for the same close.
   */
  close(): Promise<void> {
    this.#closed = true;
    this.#closing ??= Promise.all([...this.#admitted]).then(() => undefined);
    return this.#closing;
  }

  /**
   * The ID of the Host saved at `address` as storage holds it now, read under the storage lock
   * (another tab's changes included, unlike `snapshot()`); null when none is. Fails as any read
   * does: a failure is never "none".
   */
  recordAt(address: string): Promise<string | null> {
    return this.#run(async (data) => {
      const checked = checkAddress(address);
      return data.hosts.find((host) => host.address === checked)?.id ?? null;
    });
  }

  /** Save a new Host by its name and management address. */
  add(input: { readonly name: string; readonly address: string }): Promise<HostEntry> {
    return this.#run(async (data) => {
      const name = checkName(input.name);
      const address = checkAddress(input.address);
      if (data.hosts.some((host) => host.address === address)) {
        throw new HostRegistryError("exists", "A saved Host already has this address");
      }

      const now = this.#stamp();
      const record: HostRecord = {
        id: this.#newId(),
        name,
        address,
        addedAt: now,
        updatedAt: now,
        identity: null,
        transport: null,
        credential: null,
        pairing: null,
      };
      await this.#commit(data, { ...data, hosts: [...data.hosts, record] }, "Saving the Host");
      return this.#entry(record);
    });
  }

  rename(id: string, name: string): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = { ...this.#find(data, id), name: checkName(name), updatedAt: this.#stamp() };
      await this.#commit(data, replace(data, record), "Renaming the Host");
      return this.#entry(record);
    });
  }

  /**
   * Point a saved Host at another address. The identity confirmed and the token given at the
   * old address stay theirs: the token is withheld until the same Host identity is confirmed
   * at the new one (`confirmTarget`). Transport trust belongs to an address and is cleared.
   */
  changeAddress(id: string, address: string): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const changed = checkAddress(address);
      if (changed === record.address) return this.#entry(record);
      if (data.hosts.some((host) => host.id !== id && host.address === changed)) {
        throw new HostRegistryError("exists", "A saved Host already has this address");
      }

      const next = { ...record, address: changed, transport: null, updatedAt: this.#stamp() };
      await this.#commit(data, replace(data, next), "Changing the Host's address");
      return this.#entry(next);
    });
  }

  /**
   * Choose the Host the App works with, or none. With `signal`, the choice is its caller's only
   * while the signal is not aborted: checked under the storage lock, once storage is read and
   * before the choice is written, so that a choice waiting for the lock when its caller gave up
   * (the user left the pairing) is never written.
   */
  select(id: string | null, { signal }: { readonly signal?: AbortSignal } = {}): Promise<void> {
    return this.#run(async (data) => {
      if (signal?.aborted) return;
      if (id !== null) this.#find(data, id);
      if (data.selected === id) return;
      await this.#commit(data, { ...data, selected: id }, "Choosing the Host");
    });
  }

  /**
   * Forget a Host on this device: its token, pairing key, identity, trust and record, and the
   * choice of it. Its secrets go first, so a record that stays can be forgotten again; its ID
   * stays listed as forgotten. This is local: the device stays paired on the Host until revoked
   * there, and its Avatar keeps running.
   */
  forget(id: string): Promise<void> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);

      const { credential, pairing } = record;
      const secrets = [
        { field: "token", what: "token", name: credential && tokenName(id, credential.secret) },
        { field: "pairing", what: "pairing key", name: pairing && pairingName(id, pairing.secret) },
      ] as const;
      let removed: string | null = null;
      for (const { field, what, name } of secrets) {
        if (name === null) continue;
        const { left, error } = await this.#remove(name);
        this.#hold(id, field === "token" ? { token: left } : { pairing: left });
        if (left === null) {
          removed ??= what;
          continue;
        }
        this.#publish();
        const done = removed === null ? "" : ` Its ${removed} was removed.`;
        if (left === "unknown") {
          throw new HostRegistryError(
            "storage",
            `Forgetting the Host failed: whether its ${what} is still on this device is unknown.${done} It is still saved here: forget it again`,
            failureOf(error, "write_failed"),
            removed === null ? "unknown" : "partial",
          );
        }
        throw new HostRegistryError(
          "storage",
          `Forgetting the Host failed: its ${what} could not be removed.${done} It is still saved here${removed === null ? ", unchanged" : ""}: forget it again`,
          failureOf(error, "write_failed"),
          removed === null ? "unchanged" : "partial",
        );
      }
      await this.#sweep(data, id);

      const next: Records = {
        ...data,
        hosts: data.hosts.filter((host) => host.id !== id),
        selected: data.selected === id ? null : data.selected,
        forgotten: [...data.forgotten.filter((gone) => gone !== id), id].slice(-FORGOTTEN_LIMIT),
      };
      try {
        await this.#commit(data, next, "Forgetting the Host");
      } catch (error) {
        this.#publish();
        if (removed === null || !(error instanceof HostRegistryError)) throw error;
        const unknown = error.outcome === "unknown";
        throw new HostRegistryError(
          error.kind,
          unknown
            ? "The Host's token and keys were removed; whether its record was too is unknown until the Hosts are loaded again"
            : "The Host's token and keys were removed, but its record could not be: forget it again",
          error.storage,
          unknown ? "unknown" : "partial",
        );
      }
      this.#held.delete(id);
      this.#publish();
    });
  }

  // Identity and trust

  /**
   * Record what one check found at one address, under the storage lock, in one write: the Host
   * identity that answered there and how that connection was trusted.
   *
   * A check made for a saved record goes on that record only while storage still holds it at
   * that address: forgotten since, it fails `forgotten`; pointed elsewhere, `target_changed`.
   * A check made for no record goes on the record at that address now, or a new one. What a
   * check found is never put on a record pointed elsewhere, and a forgotten record never comes
   * back by it. A token given by this identity at another address follows it to this one; a
   * token of another identity stays withheld.
   */
  confirmTarget(target: ConfirmedTarget): Promise<HostEntry> {
    return this.#run(async (data) => {
      const address = checkAddress(target.address);
      const { trust } = target;
      if (target.hostId.length === 0) {
        throw new HostRegistryError("invalid", "A Host identity is not empty");
      }
      if ((trust.kind === "pinned") !== (trust.spki !== null && trust.spki.length > 0)) {
        throw new HostRegistryError("invalid", "A pinned server, and only one, has a key");
      }
      if ((trust.kind === "loopback") !== LOOPBACK.test(address)) {
        throw new HostRegistryError("invalid", "Plain HTTP is trusted on a loopback address only, and only it");
      }

      let saved: HostRecord | undefined;
      if (target.record !== null) {
        saved = this.#find(data, target.record);
        if (saved.address !== address) {
          throw new HostRegistryError("target_changed", "The saved Host was pointed at another address since it was checked");
        }
      } else {
        saved = data.hosts.find((host) => host.address === address);
      }
      const now = this.#stamp();
      const record: HostRecord = saved ?? {
        id: this.#newId(),
        name: checkName(target.name ?? address),
        address,
        addedAt: now,
        updatedAt: now,
        identity: null,
        transport: null,
        credential: null,
        pairing: null,
      };

      // A token given by this identity at another address (the record was moved) follows it.
      const id = record.id;
      let credential = record.credential;
      let moved: string | null = null;
      if (
        credential !== null &&
        credential.hostId === target.hostId &&
        credential.address !== record.address
      ) {
        const secret = await this.#tokenSecret(record);
        if (secret === null || secret.hostId !== credential.hostId) {
          credential = null;
        } else {
          const generation = this.#newId();
          moved = tokenName(id, generation);
          try {
            await this.#secrets.set(
              moved,
              JSON.stringify({ ...secret, address: record.address }),
              credential.persistence,
            );
          } catch (error) {
            const failed = storageError(error, "Moving the token to the Host's new address", "unchanged");
            throw await this.#unused(moved, failed);
          }
          credential = { ...credential, secret: generation, address: record.address };
        }
      }

      const next: HostRecord = {
        ...record,
        identity: { hostId: target.hostId, fingerprint: target.fingerprint, address, confirmedAt: now },
        transport: { kind: trust.kind, spki: trust.spki, confirmedAt: now },
        credential,
        updatedAt: now,
      };
      const hosts = data.hosts.some((host) => host.id === id)
        ? data.hosts.map((host) => (host.id === id ? next : host))
        : [...data.hosts, next];
      try {
        await this.#commit(data, { ...data, hosts }, "Saving the Host's identity and transport trust");
      } catch (error) {
        if (moved === null || outcomeOf(error) === "unknown") throw error;
        if (!(error instanceof HostRegistryError)) throw error;
        throw await this.#unused(moved, error);
      }
      if (record.credential !== null && credential?.secret !== record.credential.secret) {
        await this.#discard(tokenName(id, record.credential.secret));
      }
      if (moved !== null) this.#hold(id, { token: credential!.persistence });
      else if (credential === null) this.#hold(id, { token: null });
      this.#publish();
      return this.#entry(next);
    });
  }

  // Secrets

  async #tokenSecret(record: HostRecord): Promise<z.infer<typeof tokenSecretSchema> | null> {
    if (record.credential === null) return null;
    let text: string | null;
    try {
      text = await this.#secrets.get(tokenName(record.id, record.credential.secret));
    } catch (error) {
      throw storageError(error, "Reading the Host's token", "unchanged", "read_failed");
    }
    if (text === null) return null;
    try {
      const checked = tokenSecretSchema.safeParse(JSON.parse(text));
      return checked.success ? checked.data : null;
    } catch {
      return null;
    }
  }

  /**
   * Keep the device token a Host gave this device. Only for the identity confirmed at the
   * Host's current address: a token is never saved for an address it was not given for.
   *
   * The token goes to a new secret, which one record write then names with its device ID and
   * scopes; only after that is the token it replaced removed. Until then, the token it had and
   * its details stay in use together: a failure never leaves a mix of the two.
   */
  storeToken(id: string, input: TokenInput): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      // Checked here, under the storage lock, against the record as storage holds it now.
      if (record.address !== input.address || pinnedKey(record) !== input.pin) {
        throw new HostRegistryError(
          "target_changed",
          "The Host's address or certificate key changed since this token was asked for: it is not kept",
        );
      }
      if (identityState(record) !== "confirmed" || record.identity?.hostId !== input.hostId) {
        throw new HostRegistryError(
          "identity_unconfirmed",
          "A token is saved only for the Host identity confirmed at its current address",
        );
      }

      const persistence = this.#kept(input.persistence);
      const generation = this.#newId();
      const name = tokenName(id, generation);
      const payload = {
        version: 1,
        token: input.token.reveal(),
        hostId: input.hostId,
        address: record.address,
      };
      try {
        await this.#secrets.set(name, JSON.stringify(payload), persistence);
      } catch (error) {
        throw await this.#unused(name, storageError(error, "Saving the Host's token", "unchanged"));
      }

      const next: HostRecord = {
        ...record,
        credential: {
          secret: generation,
          hostId: input.hostId,
          address: record.address,
          deviceId: input.deviceId,
          scopes: [...input.scopes],
          persistence,
          storedAt: this.#stamp(),
        },
        updatedAt: this.#stamp(),
      };
      try {
        await this.#commit(data, replace(data, next), "Saving the Host's token");
      } catch (error) {
        if (!(error instanceof HostRegistryError)) throw error;
        // Unless the record may name it after all, the new token is never used: take it back.
        if (error.outcome !== "unknown") throw await this.#unused(name, error);
        throw new HostRegistryError(
          error.kind,
          "Saving the Host's token failed; until the Hosts are loaded again it is unknown whether " +
            "the new token or the one it had is kept, each with its own details",
          error.storage,
          "unknown",
        );
      }
      if (record.credential !== null) await this.#discard(tokenName(id, record.credential.secret));
      this.#hold(id, { token: persistence });
      this.#publish();
      return this.#entry(next);
    });
  }

  /** The Host's device token, when it is held for its current address and identity. */
  token(id: string): Promise<DeviceToken | null> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (!usable(record) || this.#heldOf(id).token === null) return null;

      const secret = await this.#tokenSecret(record);
      if (secret === null) {
        // Gone from the secret store: no longer held.
        this.#hold(id, { token: null });
        this.#publish();
        return null;
      }
      const bound = secret.hostId === record.credential?.hostId && secret.address === record.address;
      return bound ? new DeviceToken(secret.token) : null;
    });
  }

  /**
   * Drop the device token, when the Host no longer accepts it (a 401), say. Given `rejected`,
   * only if the token held is still that one: one stored since (a new pairing) is kept, and
   * the entry returned still holds it.
   */
  clearToken(id: string, rejected?: DeviceToken): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (record.credential === null) return this.#entry(record);
      if (rejected !== undefined) {
        const held = await this.#tokenSecret(record);
        if (held !== null && held.token !== rejected.reveal()) return this.#entry(record);
      }

      const { left, error } = await this.#remove(tokenName(id, record.credential.secret));
      this.#hold(id, { token: left });
      this.#publish();
      if (left !== null) {
        throw storageError(error, "Removing the Host's token", left === "unknown" ? "unknown" : "unchanged");
      }

      const next = { ...record, credential: null, updatedAt: this.#stamp() };
      try {
        await this.#commit(data, replace(data, next), "Removing the Host's token");
      } catch (error) {
        if (!(error instanceof HostRegistryError)) throw error;
        throw new HostRegistryError(
          error.kind,
          "The token was removed, but updating the Host's record failed: it may still name " +
            "the token, which is gone, so it shows none",
          error.storage,
          "partial",
        );
      }
      return this.#entry(next);
    });
  }

  /** Keep the pairing in progress for the Host's current address, kept the way its token is
   * to be (`pairing.persistence`). */
  storePairing(id: string, pairing: PairingSecret): Promise<void> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      // Under the storage lock: kept only for the target it was made to, as the record has it
      // now (an answer can come after the record was pointed elsewhere).
      if (!sameTarget(record, pairing)) {
        throw new HostRegistryError(
          "target_changed",
          "The Host's address, identity or certificate key changed since this request was made: it is not kept",
        );
      }
      const kept = this.#kept(pairing.persistence);
      const generation = this.#newId();
      const name = pairingName(id, generation);
      const payload = {
        version: 1,
        deviceKey: pairing.deviceKey.reveal(),
        requestId: pairing.requestId,
        address: pairing.address,
        hostId: pairing.hostId,
        pin: pairing.pin,
        persistence: pairing.persistence,
        expiresAt: pairing.expiresAt,
      };
      try {
        await this.#secrets.set(name, JSON.stringify(payload), kept);
      } catch (error) {
        throw await this.#unused(name, storageError(error, "Saving the pairing key", "unchanged"));
      }

      const next = {
        ...record,
        pairing: { secret: generation, address: record.address, startedAt: this.#stamp() },
      };
      try {
        await this.#commit(data, replace(data, next), "Saving the pairing key");
      } catch (error) {
        if (!(error instanceof HostRegistryError) || error.outcome === "unknown") throw error;
        throw await this.#unused(name, error);
      }
      if (record.pairing !== null) await this.#discard(pairingName(id, record.pairing.secret));
      this.#hold(id, { pairing: kept });
      this.#publish();
    });
  }

  /** The pairing in progress for the Host's current address, if one is kept. */
  /**
   * The pairing in progress, if one is kept: read back only for the target it was made to.
   * When the record is no longer that target (another address, identity or pinned key), it is
   * refused as `target_changed`: its key is never sent to what the record is now.
   */
  pairing(id: string): Promise<PairingSecret | null> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (record.pairing === null) return null;

      let text: string | null;
      try {
        text = await this.#secrets.get(pairingName(id, record.pairing.secret));
      } catch (error) {
        throw storageError(error, "Reading the pairing key", "unchanged", "read_failed");
      }
      if (text === null) return null;
      let checked: ReturnType<typeof pairingSecretSchema.safeParse>;
      try {
        checked = pairingSecretSchema.safeParse(JSON.parse(text));
      } catch {
        return null;
      }
      if (!checked.success) return null;
      if (record.pairing.address !== record.address || !sameTarget(record, checked.data)) {
        throw new HostRegistryError(
          "target_changed",
          "The Host's address, identity or certificate key changed since this request was made",
        );
      }
      const { deviceKey, requestId, address, hostId, pin, persistence, expiresAt } = checked.data;
      return { deviceKey: new DeviceKey(deviceKey), requestId, address, hostId, pin, persistence, expiresAt };
    });
  }

  clearPairing(id: string): Promise<void> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (record.pairing === null) return;

      const { left, error } = await this.#remove(pairingName(id, record.pairing.secret));
      this.#hold(id, { pairing: left });
      this.#publish();
      if (left !== null) {
        throw storageError(error, "Removing the pairing key", left === "unknown" ? "unknown" : "unchanged");
      }
      try {
        await this.#commit(data, replace(data, { ...record, pairing: null }), "Removing the pairing key");
      } catch (error) {
        if (!(error instanceof HostRegistryError)) throw error;
        throw new HostRegistryError(
          error.kind,
          "The pairing key was removed, but updating the Host's record failed: it may still " +
            "name the key, which is gone, so it shows none",
          error.storage,
          "partial",
        );
      }
    });
  }
}
