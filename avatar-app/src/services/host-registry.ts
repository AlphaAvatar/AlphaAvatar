/**
 * The Hosts saved on this device: what the App remembers of each, and the secrets it holds for
 * it. Records (name, address, confirmed identity, transport trust) go to ordinary storage;
 * the device token and the pairing device key go only to the secret store, each bound to the
 * Host identity and address it was given for.
 *
 * Every operation runs after the one before it, so a late write cannot undo a forget, and
 * each resolves only once storage has done it: a failure rejects and leaves the registry as
 * storage has it. Nothing here calls a Host: forgetting a Host is local only (it neither
 * revokes the device on the Host nor stops its Avatar), and whether a Host answers is the
 * connection's to say (plan §13.10), not this list's.
 */
import { z } from "zod";

import { DeviceKey, DeviceToken, HostAddressError, normalizeHostAddress } from "../clients";
import {
  StorageError,
  type KeyValueStore,
  type SecretPersistence,
  type SecretStore,
  type StorageFailure,
} from "../platform/storage/types";
import { scopeSchema, type Scope } from "../protocol";

const RECORDS = "alphaavatar.hosts";
const TOKEN = "alphaavatar.token.";
const PAIRING = "alphaavatar.pairing.";
const NAME_LIMIT = 64;

const timestamp = z.string().min(1);

/** How the App trusts the TLS endpoint at a Host's address (plan §13.10). */
const transportTrustSchema = z.object({
  kind: z.enum(["system", "pinned", "loopback"]),
  /** The SHA-256 of the endpoint's public key (SPKI), for `pinned` only. */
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
  hostId: z.string().min(1),
  address: z.string(),
  deviceId: z.string(),
  scopes: z.array(scopeSchema),
  persistence: z.enum(["session", "remembered"]),
  storedAt: timestamp,
});

const pairingSchema = z.object({ address: z.string(), startedAt: timestamp });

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
  hosts: z.array(recordSchema),
  selected: z.string().nullable(),
});
type Records = z.infer<typeof recordsSchema>;

const EMPTY: Records = { version: 1, hosts: [], selected: null };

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
  requestId: z.string().nullable(),
  address: z.string(),
});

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
 */
export type TokenState = "none" | "held" | "withheld";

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
  };
  /** Whether a pairing in progress keeps its device key here (step 5). */
  readonly pairing: boolean;
}

export interface RegistrySnapshot {
  readonly state: "idle" | "loading" | "ready" | "failed";
  readonly failure: StorageFailure | null;
  readonly hosts: readonly HostEntry[];
  readonly selectedId: string | null;
}

/**
 * - `not_ready`: the list has not been loaded.
 * - `not_found`, `forgotten`: no such Host here; `forgotten` when this device forgot it.
 * - `exists`: another saved Host has that address.
 * - `invalid`: a name or address that cannot be used.
 * - `identity_unconfirmed`: a token needs the Host identity confirmed at the current address.
 * - `storage`: storage failed; nothing was changed.
 * - `incomplete`: a forget removed the Host's secrets but could not remove its record.
 */
export type HostRegistryFailure =
  | "not_ready"
  | "not_found"
  | "forgotten"
  | "exists"
  | "invalid"
  | "identity_unconfirmed"
  | "storage"
  | "incomplete";

export class HostRegistryError extends Error {
  override readonly name = "HostRegistryError";

  constructor(
    readonly kind: HostRegistryFailure,
    message: string,
    readonly storage: StorageFailure | null = null,
  ) {
    super(message);
  }
}

export interface HostRegistryOptions {
  readonly records: KeyValueStore;
  readonly secrets: SecretStore;
  readonly newId: () => string;
  readonly now?: () => Date;
}

export interface TokenInput {
  readonly token: DeviceToken;
  readonly deviceId: string;
  readonly scopes: readonly Scope[];
  /** The Host identity the token was given by; it must be the one confirmed at the address. */
  readonly hostId: string;
  /** `session` unless the user chose to be remembered; where the platform keeps only one
   * way (the iOS Keychain), that one. */
  readonly persistence: SecretPersistence;
}

export interface PairingSecret {
  readonly deviceKey: DeviceKey;
  readonly requestId: string | null;
}

function storageError(error: unknown, doing: string): HostRegistryError {
  const failure = error instanceof StorageError ? error.failure : "write_failed";
  return new HostRegistryError("storage", `${doing} failed; nothing was changed`, failure);
}

function identityState(record: HostRecord): IdentityState {
  if (record.identity === null) return "unconfirmed";
  return record.identity.address === record.address ? "confirmed" : "confirmed_elsewhere";
}

function tokenState(record: HostRecord): TokenState {
  const { credential, identity } = record;
  if (credential === null) return "none";
  const usable =
    identityState(record) === "confirmed" &&
    identity?.hostId === credential.hostId &&
    credential.address === record.address;
  return usable ? "held" : "withheld";
}

function entry(record: HostRecord): HostEntry {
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
      state: tokenState(record),
      persistence: record.credential?.persistence ?? null,
      deviceId: record.credential?.deviceId ?? null,
      scopes: record.credential?.scopes ?? [],
    },
    pairing: record.pairing !== null,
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

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

export class HostRegistry {
  readonly #records: KeyValueStore;
  readonly #secrets: SecretStore;
  readonly #newId: () => string;
  readonly #now: () => Date;

  // What storage holds, as last read or written, and how loading went.
  #data: Records = EMPTY;
  #state: RegistrySnapshot["state"] = "idle";
  #failure: StorageFailure | null = null;
  #snapshot: RegistrySnapshot;

  // Listeners, the one queue every operation runs in, and what this device forgot.
  readonly #listeners = new Set<() => void>();
  #queue: Promise<unknown> = Promise.resolve();
  readonly #forgotten = new Set<string>();

  constructor(options: HostRegistryOptions) {
    this.#records = options.records;
    this.#secrets = options.secrets;
    this.#newId = options.newId;
    this.#now = options.now ?? (() => new Date());
    this.#snapshot = this.#build();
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
      hosts: this.#data.hosts.map(entry),
      selectedId: this.#data.selected,
    };
  }

  #publish(): void {
    this.#snapshot = this.#build();
    this.#listeners.forEach((listener) => listener());
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  #record(id: string): HostRecord {
    if (this.#state !== "ready") {
      throw new HostRegistryError("not_ready", "The Host list has not been loaded");
    }
    const found = this.#data.hosts.find((host) => host.id === id);
    if (found !== undefined) return found;
    if (this.#forgotten.has(id)) {
      throw new HostRegistryError("forgotten", "This Host was forgotten on this device");
    }
    throw new HostRegistryError("not_found", "No such Host on this device");
  }

  #stamp(): string {
    return this.#now().toISOString();
  }

  #replace(record: HostRecord, data: Records = this.#data): Records {
    return { ...data, hosts: data.hosts.map((host) => (host.id === record.id ? record : host)) };
  }

  /** Write `next`, then make it the registry's: never the other way round. */
  async #save(next: Records, doing: string): Promise<void> {
    try {
      await this.#records.set(RECORDS, JSON.stringify(next));
    } catch (error) {
      throw storageError(error, doing);
    }
    this.#data = next;
    this.#publish();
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

  // Loading

  /**
   * Read the saved Hosts. A token or pairing key whose secret is gone (a browser session that
   * ended, say) is no longer held; a secret no record refers to (left by a crash, or by an app
   * removed and installed again) is removed.
   */
  load(): Promise<void> {
    return this.#serial(async () => {
      this.#state = "loading";
      this.#publish();
      let data: Records;
      try {
        data = await this.#readRecords();
        const hosts: HostRecord[] = [];
        for (const host of data.hosts) {
          const token = host.credential && (await this.#secrets.persistenceOf(TOKEN + host.id));
          const pairing = host.pairing && (await this.#secrets.persistenceOf(PAIRING + host.id));
          hosts.push({
            ...host,
            credential: token ? { ...host.credential!, persistence: token } : null,
            pairing: pairing ? host.pairing : null,
          });
        }
        data = { ...data, hosts };
      } catch (error) {
        this.#state = "failed";
        this.#failure = error instanceof StorageError ? error.failure : "read_failed";
        this.#publish();
        throw new HostRegistryError("storage", "The saved Hosts could not be read", this.#failure);
      }

      // Housekeeping: tried again at the next load when it fails.
      try {
        for (const name of await this.#secrets.names()) {
          const [prefix, field] = name.startsWith(TOKEN)
            ? [TOKEN, "credential" as const]
            : name.startsWith(PAIRING)
              ? [PAIRING, "pairing" as const]
              : [null, null];
          if (prefix === null) continue;
          const owner = data.hosts.find((host) => host.id === name.slice(prefix.length));
          if (owner === undefined || owner[field] === null) await this.#secrets.delete(name);
        }
      } catch {
        // A secret left over stays unused: nothing refers to it.
      }

      this.#data = data;
      this.#state = "ready";
      this.#failure = null;
      this.#publish();
    });
  }

  // Records

  /** Save a new Host by its name and management address. */
  add(input: { readonly name: string; readonly address: string }): Promise<HostEntry> {
    return this.#serial(async () => {
      if (this.#state !== "ready") {
        throw new HostRegistryError("not_ready", "The Host list has not been loaded");
      }
      const name = checkName(input.name);
      const address = checkAddress(input.address);
      if (this.#data.hosts.some((host) => host.address === address)) {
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
      await this.#save({ ...this.#data, hosts: [...this.#data.hosts, record] }, "Saving the Host");
      return entry(record);
    });
  }

  rename(id: string, name: string): Promise<HostEntry> {
    return this.#serial(async () => {
      const record = { ...this.#record(id), name: checkName(name), updatedAt: this.#stamp() };
      await this.#save(this.#replace(record), "Renaming the Host");
      return entry(record);
    });
  }

  /**
   * Point a saved Host at another address. The identity confirmed and the token given at the
   * old address stay theirs: the token is withheld until the same Host identity is confirmed
   * at the new one (`confirmIdentity`). Transport trust belongs to an endpoint and is cleared.
   */
  changeAddress(id: string, address: string): Promise<HostEntry> {
    return this.#serial(async () => {
      const record = this.#record(id);
      const changed = checkAddress(address);
      if (changed === record.address) return entry(record);
      if (this.#data.hosts.some((host) => host.id !== id && host.address === changed)) {
        throw new HostRegistryError("exists", "A saved Host already has this address");
      }

      const next = { ...record, address: changed, transport: null, updatedAt: this.#stamp() };
      await this.#save(this.#replace(next), "Changing the Host's address");
      return entry(next);
    });
  }

  /** Choose the Host the App works with, or none. */
  select(id: string | null): Promise<void> {
    return this.#serial(async () => {
      if (id !== null) this.#record(id);
      else if (this.#state !== "ready") {
        throw new HostRegistryError("not_ready", "The Host list has not been loaded");
      }
      if (this.#data.selected === id) return;
      await this.#save({ ...this.#data, selected: id }, "Choosing the Host");
    });
  }

  /**
   * Forget a Host on this device: its token, pairing key, identity, trust and record, and the
   * choice of it. Its secrets go first, so a record that stays can be forgotten again. This is
   * local: the device stays paired on the Host until revoked there, and its Avatar keeps running.
   */
  forget(id: string): Promise<void> {
    return this.#serial(async () => {
      const record = this.#record(id);

      let kept = record;
      try {
        await this.#secrets.delete(TOKEN + id);
        kept = { ...kept, credential: null };
        await this.#secrets.delete(PAIRING + id);
        kept = { ...kept, pairing: null };
      } catch (error) {
        if (kept !== record) {
          this.#data = this.#replace(kept);
          this.#publish();
        }
        const removed = kept.credential === null && record.credential !== null;
        throw new HostRegistryError(
          "storage",
          removed
            ? "Forgetting the Host failed: it is still saved here, without its token"
            : "Forgetting the Host failed: it is still saved here",
          error instanceof StorageError ? error.failure : "write_failed",
        );
      }

      const next: Records = {
        ...this.#data,
        hosts: this.#data.hosts.filter((host) => host.id !== id),
        selected: this.#data.selected === id ? null : this.#data.selected,
      };
      try {
        await this.#records.set(RECORDS, JSON.stringify(next));
      } catch (error) {
        // Its secrets are gone; its record stays, to be forgotten again.
        this.#data = this.#replace(kept);
        this.#publish();
        throw new HostRegistryError(
          "incomplete",
          "The Host's token and keys were removed, but its record could not be: forget it again",
          error instanceof StorageError ? error.failure : "write_failed",
        );
      }
      this.#forgotten.add(id);
      this.#data = next;
      this.#publish();
    });
  }

  // Identity and trust

  /**
   * Record the Host identity confirmed at the Host's current address, over a trusted transport
   * (the connection's check, step 4). A token given by this identity at another address
   * follows it to this one; a token of another identity stays withheld.
   */
  confirmIdentity(
    id: string,
    identity: { readonly hostId: string; readonly fingerprint: string },
  ): Promise<HostEntry> {
    return this.#serial(async () => {
      const record = this.#record(id);
      if (identity.hostId.length === 0) {
        throw new HostRegistryError("invalid", "A Host identity is not empty");
      }

      let credential = record.credential;
      if (
        credential !== null &&
        credential.hostId === identity.hostId &&
        credential.address !== record.address
      ) {
        const secret = await this.#tokenSecret(record);
        if (secret === null) {
          credential = null;
        } else {
          try {
            await this.#secrets.set(
              TOKEN + id,
              JSON.stringify({ ...secret, address: record.address }),
              credential.persistence,
            );
          } catch (error) {
            throw storageError(error, "Moving the token to the Host's new address");
          }
          credential = { ...credential, address: record.address };
        }
      }

      const next: HostRecord = {
        ...record,
        identity: { ...identity, address: record.address, confirmedAt: this.#stamp() },
        credential,
        updatedAt: this.#stamp(),
      };
      await this.#save(this.#replace(next), "Saving the Host's identity");
      return entry(next);
    });
  }

  /** Record how the TLS endpoint at the Host's current address is trusted, or clear it. */
  setTransportTrust(
    id: string,
    trust: { readonly kind: TransportTrust["kind"]; readonly spki: string | null } | null,
  ): Promise<HostEntry> {
    return this.#serial(async () => {
      const record = this.#record(id);
      if (trust !== null) {
        if ((trust.kind === "pinned") !== (trust.spki !== null && trust.spki.length > 0)) {
          throw new HostRegistryError("invalid", "A pinned endpoint, and only one, has a key");
        }
        if (trust.kind === "loopback" && !LOOPBACK.test(record.address)) {
          throw new HostRegistryError("invalid", "Plain HTTP is trusted on a loopback address only");
        }
      }

      const next: HostRecord = {
        ...record,
        transport: trust === null ? null : { ...trust, confirmedAt: this.#stamp() },
        updatedAt: this.#stamp(),
      };
      await this.#save(this.#replace(next), "Saving the Host's transport trust");
      return entry(next);
    });
  }

  // Secrets

  async #tokenSecret(record: HostRecord): Promise<z.infer<typeof tokenSecretSchema> | null> {
    let text: string | null;
    try {
      text = await this.#secrets.get(TOKEN + record.id);
    } catch (error) {
      throw storageError(error, "Reading the Host's token");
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
   */
  storeToken(id: string, input: TokenInput): Promise<HostEntry> {
    return this.#serial(async () => {
      const record = this.#record(id);
      if (identityState(record) !== "confirmed" || record.identity?.hostId !== input.hostId) {
        throw new HostRegistryError(
          "identity_unconfirmed",
          "A token is saved only for the Host identity confirmed at its current address",
        );
      }

      const persistence = this.#secrets.persistences.includes(input.persistence)
        ? input.persistence
        : this.#secrets.persistences[0]!;
      const payload = {
        version: 1,
        token: input.token.reveal(),
        hostId: input.hostId,
        address: record.address,
      };
      try {
        await this.#secrets.set(TOKEN + id, JSON.stringify(payload), persistence);
      } catch (error) {
        throw storageError(error, "Saving the Host's token");
      }

      const next: HostRecord = {
        ...record,
        credential: {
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
        await this.#save(this.#replace(next), "Saving the Host's token");
      } catch (error) {
        // The record does not name it: the token is not kept. One it replaced is gone too.
        await this.#secrets.delete(TOKEN + id).catch(() => undefined);
        if (record.credential === null) throw error;
        this.#data = this.#replace({ ...record, credential: null });
        this.#publish();
        throw new HostRegistryError(
          "storage",
          "Saving the Host's token failed; the token it replaced was removed as well",
          error instanceof HostRegistryError ? error.storage : "write_failed",
        );
      }
      return entry(next);
    });
  }

  /** The Host's device token, when it is held for its current address and identity. */
  token(id: string): Promise<DeviceToken | null> {
    return this.#serial(async () => {
      const record = this.#record(id);
      if (tokenState(record) !== "held") return null;

      const secret = await this.#tokenSecret(record);
      if (secret === null) {
        // Gone from the secret store: no longer held.
        this.#data = this.#replace({ ...record, credential: null });
        this.#publish();
        return null;
      }
      const bound = secret.hostId === record.credential?.hostId && secret.address === record.address;
      return bound ? new DeviceToken(secret.token) : null;
    });
  }

  /** Drop the device token, when the Host no longer accepts it (a 401), say. */
  clearToken(id: string): Promise<HostEntry> {
    return this.#serial(async () => {
      const record = this.#record(id);
      try {
        await this.#secrets.delete(TOKEN + id);
      } catch (error) {
        throw storageError(error, "Removing the Host's token");
      }
      // The secret is gone, whether or not the record follows: show that.
      const next = { ...record, credential: null, updatedAt: this.#stamp() };
      this.#data = this.#replace(next);
      this.#publish();
      try {
        await this.#records.set(RECORDS, JSON.stringify(this.#data));
      } catch (error) {
        throw new HostRegistryError(
          "incomplete",
          "The token was removed; its record could not be updated, which the next load does",
          error instanceof StorageError ? error.failure : "write_failed",
        );
      }
      return entry(next);
    });
  }

  /** Keep the key a pairing in progress was made with, for the Host's current address. */
  storePairing(id: string, pairing: PairingSecret, persistence: SecretPersistence): Promise<void> {
    return this.#serial(async () => {
      const record = this.#record(id);
      const kept = this.#secrets.persistences.includes(persistence)
        ? persistence
        : this.#secrets.persistences[0]!;
      const payload = {
        version: 1,
        deviceKey: pairing.deviceKey.reveal(),
        requestId: pairing.requestId,
        address: record.address,
      };
      try {
        await this.#secrets.set(PAIRING + id, JSON.stringify(payload), kept);
      } catch (error) {
        throw storageError(error, "Saving the pairing key");
      }

      const next = { ...record, pairing: { address: record.address, startedAt: this.#stamp() } };
      try {
        await this.#save(this.#replace(next), "Saving the pairing key");
      } catch (error) {
        await this.#secrets.delete(PAIRING + id).catch(() => undefined);
        throw error;
      }
    });
  }

  /** The pairing in progress for the Host's current address, if one is kept. */
  pairing(id: string): Promise<PairingSecret | null> {
    return this.#serial(async () => {
      const record = this.#record(id);
      if (record.pairing === null || record.pairing.address !== record.address) return null;

      let text: string | null;
      try {
        text = await this.#secrets.get(PAIRING + id);
      } catch (error) {
        throw storageError(error, "Reading the pairing key");
      }
      if (text === null) return null;
      try {
        const checked = pairingSecretSchema.safeParse(JSON.parse(text));
        if (!checked.success || checked.data.address !== record.address) return null;
        return {
          deviceKey: new DeviceKey(checked.data.deviceKey),
          requestId: checked.data.requestId,
        };
      } catch {
        return null;
      }
    });
  }

  clearPairing(id: string): Promise<void> {
    return this.#serial(async () => {
      const record = this.#record(id);
      try {
        await this.#secrets.delete(PAIRING + id);
      } catch (error) {
        throw storageError(error, "Removing the pairing key");
      }
      await this.#save(this.#replace({ ...record, pairing: null }), "Removing the pairing key");
    });
  }
}
