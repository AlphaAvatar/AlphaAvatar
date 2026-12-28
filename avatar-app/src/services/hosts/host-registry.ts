/**
 * The Hosts saved on this device: what the App remembers of each, and the credential it holds
 * for it. Records (name, routes and how each was trusted, the Host's identity, the credential's
 * stage) go to ordinary storage; the credential itself, with what its pairing request needs,
 * goes only to the secret store.
 *
 * A record is a Host identity (`host_id` and its identity key), reached by routes that can
 * change (log §46): the credential is bound to the identity, never to a route. It goes to a
 * Host only once that Host proved the identity on the connection it is sent over (services/
 * hosts/verify.ts); another identity key at an address is another Host, and never gets it.
 *
 * Routes are management URLs: those given on this device (entered, or the invitation route a
 * pairing went over: `manual`), kept until changed here; and those the Host's latest verified
 * document lists (`host`), dropped once a later one no longer lists them. Each has the trust of
 * its own last connection: a key the Host's latest document no longer lists unpins it. Which
 * route was taken first on each kind of network is kept too (`preferred`), to try it first.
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
 *   credential and its stage are switched together by one record write, and a secret no record
 *   names is never used, and is removed at the next load.
 *
 * The credential is made by this device and kept here before any request carries it (pairing
 * v2): its stage says how far its pairing went (`unsent`, `sent`, `approved`, `confirmed`,
 * `leaving`), so that a restart continues it rather than starting over, and nothing is lost
 * between keeping it and the Host's answer. Each operation resolves only once storage has done
 * it; a failure says what it left behind (`outcome`). Nothing here calls a Host.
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
import type { NetworkKind } from "../../platform/network";
import { DeviceCredential, HostAddressError, normalizeHostAddress } from "../../protocol";
import { scopeSchema, type Scope } from "../../protocol";
import { plainLoopback, type PreferredNetwork } from "./host/connection/routes";

const RECORDS = "alphaavatar.hosts";
const CREDENTIAL = "alphaavatar.credential.";
// An earlier build's secrets (a token a Host gave, a pairing key): removed when found.
const EARLIER = ["alphaavatar.token.", "alphaavatar.pairing."];
const NAME_LIMIT = 64;
const FORGOTTEN_LIMIT = 200;
const ROUTE_LIMIT = 8;

const timestamp = z.string().min(1);
const stageSchema = z.enum(["unsent", "sent", "approved", "confirmed", "leaving"]);

/** How the App trusts the TLS server at a Host's address. */
const transportTrustSchema = z.object({
  kind: z.enum(["system", "pinned", "loopback"]),
  /** For `pinned`: the pins of the TLS keys the Host's latest valid document lists. */
  pins: z.array(z.string().min(1)),
  confirmedAt: timestamp,
});
const identitySchema = z.object({
  hostId: z.string().min(1),
  identityKey: z.string().min(1),
  fingerprint: z.string(),
  /** The highest document sequence seen: a lower one is an old document replayed. */
  sequence: z.number().int().nonnegative(),
  confirmedAt: timestamp,
});
const credentialSchema = z.object({
  /** Which secret holds it: the last part of its name. */
  secret: z.string().min(1),
  /** The identity it was made for, and only goes to. */
  hostId: z.string().min(1),
  identityKey: z.string().min(1),
  stage: stageSchema,
  requestId: z.string().min(1),
  /** Once approved. */
  deviceId: z.string().nullable(),
  scopes: z.array(scopeSchema),
  persistence: z.enum(["session", "remembered"]),
  /** When its request ends, if still undecided (ms); null once approved, or not known. */
  expiresAt: z.number().nullable(),
  storedAt: timestamp,
});
const routeSchema = z.object({
  /** A management URL, as `normalizeHostAddress` gives it. */
  address: z.string().min(1),
  /** `manual`: given on this device, kept until changed here. `host`: the Host's latest
   * verified document lists it; dropped once a later one does not. */
  source: z.enum(["manual", "host"]),
  /** How a connection over it was trusted when it last proved the identity; null before, and
   * once the key it was held to is no longer one the Host's latest document lists. */
  trust: transportTrustSchema.nullable(),
});
const networkSchema = z.enum(["wifi", "wired", "cellular", "unknown"]);
const recordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Those given here first. None when the Host's latest document withdrew every route of its
   * and none was given here: the Host is reached again once one is (`addRoute`, pairing). */
  routes: z.array(routeSchema).max(ROUTE_LIMIT),
  /** The route taken on each kind of network, last time: tried first there. */
  preferred: z.partialRecord(networkSchema, z.string()),
  addedAt: timestamp,
  updatedAt: timestamp,
  identity: identitySchema.nullable(),
  credential: credentialSchema.nullable(),
  /** This computer's Host, as the desktop application reaches it: over its link to the Host's
   * local socket (this user's own), with no route and no credential. Its identity is checked by
   * its signed document like any other's. */
  local: z.boolean().default(false),
  /** Disconnected on this device by the person (Figma C40): nothing connects to it, checks or
   * operations, until they connect it again. Its record, credential and the Host's grant stay. */
  disconnected: z.boolean().default(false),
  /** Whether this device connects to the Host through its relay service (KD-63): the person's
   * choice here, for this Host only; until then never (a record from before it, too). The
   * Host offering a relay (its document listing a relay's route) allows nothing on its own. */
  relayAllowed: z.boolean().default(false),
  /** When this device's relay choice was last changed here (`allowRelay`, or a pairing asked
   * through the relay); null when never (a record from before it, too). */
  relayChangedAt: timestamp.nullable().default(null),
  /** The routes the latest signed document this device verified lists (those this App can
   * reach), and when this device verified that document (KD-63 N2): a fact of the document's,
   * apart from how each route was saved here (`source`). Null before any (a record from before
   * it, too): no evidence either way. */
  documented: z.object({ routes: z.array(z.string()), at: timestamp }).nullable().default(null),
});
type HostRecord = z.infer<typeof recordSchema>;
type Route = z.infer<typeof routeSchema>;
const recordsSchema = z.object({
  version: z.literal(3),
  /** Changed by every write, so that a write whose result storage could not tell can be read
   * back; empty before the first. */
  revision: z.string(),
  hosts: z.array(recordSchema),
  selected: z.string().nullable(),
  /** The IDs of Hosts this device forgot, latest last. */
  forgotten: z.array(z.string()),
});
type Records = z.infer<typeof recordsSchema>;
const EMPTY: Records = { version: 3, revision: "", hosts: [], selected: null, forgotten: [] };

// The list as the build before routes kept it (version 2: one address per Host, and how it was
// trusted): read as that address, a route given here, so that no pairing is lost.
const earlierSchema = recordsSchema.extend({
  version: z.literal(2),
  hosts: z.array(
    recordSchema
      .omit({ routes: true, preferred: true })
      .extend({ address: z.string().min(1), transport: transportTrustSchema.nullable() }),
  ),
});

function upgraded(earlier: z.infer<typeof earlierSchema>): Records {
  const hosts = earlier.hosts.map(({ address, transport, ...host }) => ({
    ...host,
    routes: [{ address, source: "manual" as const, trust: transport }],
    preferred: {},
  }));
  return { ...earlier, version: 3, hosts };
}

// The secret: the credential, and what its pairing request is made of, with whom it is for.
const credentialSecretSchema = z.object({
  version: z.literal(2),
  credential: z.string().min(1),
  hostId: z.string().min(1),
  identityKey: z.string().min(1),
  requestId: z.string().min(1),
  // How the request is made: with an invitation's code, or as a first device's on the Host's
  // own computer, without one (`code` empty).
  kind: z.enum(["invitation", "local"]).default("invitation"),
  code: z.string(),
  // The invitation's code generation; none entered by hand, or for a local request.
  generation: z.string().nullable().default(null),
  deviceName: z.string(),
});

export type PairingKind = "invitation" | "local";

/** This computer's Host's identity, as its signed document over the desktop application's local
 * link shows it (`saveLocal`). */
export interface LocalIdentity {
  readonly hostId: string;
  readonly identityKey: string;
  readonly fingerprint: string;
  readonly sequence: number;
}

/** Whether a secret is in the secret store, and how; `unknown` when it could not be read. */
type Presence = SecretPersistence | null | "unknown";

/** A change made here whose saving could not be told (Figma LC09; C41's record): `connect`,
 * `disconnect`, or `forget` (the record's removal). Known until storage is read again, which says
 * what is so; checked by reading it (`reread`), never made again. */
export type Unsettled = "connect" | "disconnect" | "forget";

interface Held {
  readonly credential: Presence;
  readonly unsettled: Unsettled | null;
}

const NOTHING: Held = { credential: null, unsettled: null };

export type TransportTrust = z.infer<typeof transportTrustSchema>;
export type CredentialStage = z.infer<typeof stageSchema>;
export type HostRoute = Readonly<Route>;

/** - `unconfirmed`: no Host identity was checked for it. - `confirmed`: one was, and it is
 * this record's: every connection is checked by it again. */
export type IdentityState = "unconfirmed" | "confirmed";

/**
 * - `none`: no credential on this device.
 * - `pairing`: one, its pairing not finished (`stage`): not used for anything else.
 * - `held`: one, confirmed: the device's access to the Host.
 * - `unknown`: the record names one, but the secret store could not say whether it is there.
 */
export type CredentialState = "none" | "pairing" | "held" | "unknown";

/** A saved Host as the App shows it. It holds no secret. */
export interface HostEntry {
  readonly id: string;
  readonly name: string;
  /** The address shown for it: its first route given here, else its first; null with none. */
  readonly address: string | null;
  /** Every route to it, those given here first. */
  readonly routes: readonly HostRoute[];
  /** The route taken on each kind of network, last time: tried first there. */
  readonly preferred: Readonly<Partial<Record<PreferredNetwork, string>>>;
  readonly addedAt: string;
  readonly updatedAt: string;
  /** This computer's Host, reached by the desktop application's local link (no route, no
   * credential); see `saveLocal`. */
  readonly local: boolean;
  /** Disconnected here by the person: not connected to until connected again (`setConnected`). */
  readonly disconnected: boolean;
  /** Whether this device may connect to it through its relay service (`allowRelay`): never
   * until the person allows it here, whatever the Host offers. */
  readonly relayAllowed: boolean;
  /** When that choice was last saved on this device (ISO); null when never made here. */
  readonly relayChangedAt: string | null;
  /** The routes the latest signed document verified here lists, and when it was verified (ISO);
   * null when no document was verified here yet. Whether a route is listed is this; how it was
   * saved here (`HostRoute.source`) is another fact. */
  readonly documented: { readonly routes: readonly string[]; readonly at: string } | null;
  /** A change of it made here whose saving could not be told, until storage is read again. */
  readonly unsettled: Unsettled | null;
  readonly identity: {
    readonly state: IdentityState;
    readonly hostId: string | null;
    readonly identityKey: string | null;
    readonly fingerprint: string | null;
    readonly sequence: number;
    readonly confirmedAt: string | null;
  };
  readonly credential: {
    readonly state: CredentialState;
    readonly stage: CredentialStage | null;
    readonly persistence: SecretPersistence | null;
    readonly requestId: string | null;
    readonly deviceId: string | null;
    readonly scopes: readonly Scope[];
    readonly expiresAt: number | null;
    /** Which stored credential this is, not the credential: it changes each time one is
     * stored, so a replaced one can be told from the one before. */
    readonly generation: string | null;
  };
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
 * - `exists`: another saved Host has that address as a route given here.
 * - `invalid`: a name, address, identity or trust that cannot be used.
 * - `identity_changed`: another identity than the record's: another Host, never given its
 *   credential.
 * - `replayed`: a document older than one already seen from this Host.
 * - `target_changed`: the record no longer has the route the check went over.
 * - `paired`: the Host already has a credential here, confirmed or past approval: a new
 *   pairing would lose track of a device the Host authorized.
 * - `superseded`: the credential is no longer the one an operation was for.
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
  | "identity_changed"
  | "replayed"
  | "target_changed"
  | "paired"
  | "superseded"
  | "storage";

/** The registry as the services borrow it from the App's runtime: they use it, and never load
 * or close it (the runtime does). */
export type BorrowedRegistry = Omit<HostRegistry, "load" | "close">;

/** A save-mode move that stood (Figma O46, O47): the Host as it is now, and whether the copy
 * kept the earlier way was removed (`incomplete`: it stays, unused, until `settleMove`). */
export interface MovedCredential {
  readonly entry: HostEntry;
  readonly cleanup: "done" | "incomplete";
  /** How the copy the record names is kept (its commit mark); null with none. Whether that copy
   * is there is `entry.credential.state` (`unknown`: the store could not say). */
  readonly named: SecretPersistence | null;
}

export class HostRegistryError extends Error {
  override readonly name = "HostRegistryError";

  /** `outcome`, for `storage`: what the failed operation left behind. `stage`, for a forget: where
   * it stopped, removing the credential or the record (the credential then removed, if any). */
  constructor(
    readonly kind: HostRegistryFailure,
    message: string,
    readonly storage: StorageFailure | null = null,
    readonly outcome: StorageOutcome | null = null,
    readonly stage: "credential" | "record" | null = null,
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

/** The Host identity one check verified over one route, and how that connection was trusted. */
export interface ConfirmedIdentity {
  /** The route the check went over. */
  readonly address: string;
  /** Whether that route was given on this device (entered, or an invitation's): one new to the
   * record is kept as given here; else as the Host's. */
  readonly manual: boolean;
  /**
   * The saved record the check was made for (the one at `address`, or of this identity, when
   * it began); null when none was. A check made for a record is that record's or nothing's: it
   * never becomes a new record, so a late one cannot bring back a Host forgotten meanwhile.
   */
  readonly record: string | null;
  readonly identity: {
    readonly hostId: string;
    readonly identityKey: string;
    readonly fingerprint: string;
    /** The verified document's sequence. */
    readonly sequence: number;
  };
  readonly trust: { readonly kind: TransportTrust["kind"]; readonly pins: readonly string[] };
  /** What the verified document lists: the Host's routes, and the TLS keys it vouches for. */
  readonly listed: { readonly routes: readonly string[]; readonly tlsSpki: readonly string[] };
  /** The network the route was taken on: the one tried first there from now on. */
  readonly network?: NetworkKind | null;
  /** The name of a record made for it, when none is found. */
  readonly name?: string;
  /** Pairing only: the person chose to connect through the Host's relay for it (KD-63), so its
   * record allows the relay from now on (`relayAllowed`), withdrawn only by them. Never
   * withdraws one already allowed. */
  readonly relay?: boolean;
}

/** A pairing as this device begins it: the credential it made, kept before any request goes. */
export interface PairingInput {
  readonly requestId: string;
  readonly credential: DeviceCredential;
  readonly kind: PairingKind;
  readonly code: string;
  /** The invitation's code generation; none (absent) entered by hand, or for a local request. */
  readonly generation?: string | null;
  readonly deviceName: string;
  readonly scopes: readonly Scope[];
  /** `session` unless the user chose to be remembered; where the platform keeps only one way
   * (the iOS Keychain), that one. */
  readonly persistence: SecretPersistence;
  readonly expiresAt: number | null;
}

/** A credential, as the one service that sends it reads it. */
export interface HeldCredential {
  readonly credential: DeviceCredential;
  readonly hostId: string;
  readonly identityKey: string;
  readonly stage: CredentialStage;
  readonly requestId: string;
  readonly kind: PairingKind;
  readonly code: string;
  readonly generation: string | null;
  readonly deviceName: string;
  readonly deviceId: string | null;
  readonly scopes: readonly Scope[];
  readonly persistence: SecretPersistence;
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

function credentialName(id: string, secret: string): string {
  return `${CREDENTIAL}${id}.${secret}`;
}

/** The names of the secrets the records refer to: every other one of ours is unused. */
function namesInUse(data: Records): Set<string> {
  const names = new Set<string>();
  for (const host of data.hosts) {
    if (host.credential !== null) names.add(credentialName(host.id, host.credential.secret));
  }
  return names;
}

function credentialState(record: HostRecord, presence: Presence): CredentialState {
  if (record.credential === null || presence === null) return "none";
  if (presence === "unknown") return "unknown";
  return record.credential.stage === "confirmed" ? "held" : "pairing";
}

/** Whether `host` has `address` as a route given on this device. */
function given(host: HostRecord, address: string): boolean {
  return host.routes.some((route) => route.source === "manual" && route.address === address);
}

/** Routes given here first, at most `ROUTE_LIMIT`. */
function ordered(routes: readonly Route[]): Route[] {
  return [...routes.filter((route) => route.source === "manual"), ...routes.filter((route) => route.source === "host")].slice(0, ROUTE_LIMIT);
}

function entry(record: HostRecord, held: Held): HostEntry {
  const state = credentialState(record, held.credential);
  const credential = state === "none" ? null : record.credential;
  return {
    id: record.id,
    name: record.name,
    address: (record.routes.find((route) => route.source === "manual") ?? record.routes[0])?.address ?? null,
    routes: record.routes,
    preferred: record.preferred,
    addedAt: record.addedAt,
    updatedAt: record.updatedAt,
    local: record.local,
    disconnected: record.disconnected,
    relayAllowed: record.relayAllowed,
    relayChangedAt: record.relayChangedAt,
    documented: record.documented,
    unsettled: held.unsettled,
    identity: {
      state: record.identity === null ? "unconfirmed" : "confirmed",
      hostId: record.identity?.hostId ?? null,
      identityKey: record.identity?.identityKey ?? null,
      fingerprint: record.identity?.fingerprint ?? null,
      sequence: record.identity?.sequence ?? 0,
      confirmedAt: record.identity?.confirmedAt ?? null,
    },
    credential: {
      state,
      stage: credential?.stage ?? null,
      persistence: held.credential === "unknown" ? null : held.credential,
      requestId: credential?.requestId ?? null,
      deviceId: credential?.deviceId ?? null,
      scopes: credential?.scopes ?? [],
      expiresAt: credential?.expiresAt ?? null,
      generation: credential?.secret ?? null,
    },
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

/** The routes a verified document lists that this App can reach, as their addresses are kept. */
function reachable(listed: ConfirmedIdentity["listed"]): string[] {
  const hosts: string[] = [];
  for (const route of listed.routes) {
    try {
      hosts.push(checkAddress(route));
    } catch {
      // Not one this App can reach: not kept.
    }
  }
  return hosts;
}

/** What a record says of the latest verified document, the one listing `routes` at `sequence`:
 * the same as before while it is the same document, else these routes, verified `now`. */
function documentedOf(saved: HostRecord | undefined, sameSequence: boolean, routes: readonly string[], now: string): HostRecord["documented"] {
  const before = saved?.documented ?? null;
  if (before !== null && sameSequence && JSON.stringify(before.routes) === JSON.stringify(routes)) return before;
  return { routes: [...routes], at: now };
}

/** `routes` as a verified document lists the Host's (`listed`): those given here kept, the
 * Host's it no longer lists dropped (its last too: the Host withdrew it), those it lists added,
 * and a key it no longer vouches for unpinned from every route. */
function listedOn(routes: readonly Route[], listed: ConfirmedIdentity["listed"]): Route[] {
  const keys = new Set(listed.tlsSpki);
  const vouched = (found: TransportTrust | null): TransportTrust | null => {
    if (found?.kind !== "pinned") return found;
    if (!keys.has(found.pins[0]!)) return null;
    const pins = found.pins.filter((pin) => keys.has(pin));
    return pins.length === found.pins.length ? found : { ...found, pins };
  };
  const hosts = reachable(listed);
  const kept: Route[] = routes
    .filter((route) => route.source === "manual" || hosts.includes(route.address))
    .map((route) => ({ ...route, trust: vouched(route.trust) }));
  for (const route of hosts) {
    if (!kept.some((known) => known.address === route)) kept.push({ address: route, source: "host", trust: null });
  }
  return kept;
}

function replace(data: Records, record: HostRecord): Records {
  return { ...data, hosts: data.hosts.map((host) => (host.id === record.id ? record : host)) };
}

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
    // An earlier build's list (version 1: tokens a Host gave, bound to addresses) is no
    // longer of use: its Hosts dropped every such device. It reads as none; the load removes
    // its secrets, and the next write replaces it.
    if (typeof parsed === "object" && parsed !== null && (parsed as { version?: unknown }).version === 1) return EMPTY;
    const earlier = earlierSchema.safeParse(parsed);
    if (earlier.success) return upgraded(earlier.data);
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
      // What storage holds now says what is so: no change of it is unsettled any more.
      held.set(host.id, {
        credential: host.credential && (await this.#presence(credentialName(host.id, host.credential.secret))),
        unsettled: null,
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
        const prefixes = only === undefined ? [CREDENTIAL, ...EARLIER] : [`${CREDENTIAL}${only}.`];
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
   * Read the saved Hosts. A credential whose secret is gone (a browser session that ended, say)
   * is no longer held; a secret no record names is removed, an earlier build's too. Without the storage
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
   * The ID of the Host saved with `address` as a route given here, as storage holds it now,
   * read under the storage lock (another tab's changes included, unlike `snapshot()`); null when
   * none is. A route only a Host's document lists names no Host: the identity that answers
   * there says which. Fails as any read does: a failure is never "none".
   */
  recordAt(address: string): Promise<string | null> {
    return this.#run(async (data) => {
      const checked = checkAddress(address);
      return data.hosts.find((host) => given(host, checked))?.id ?? null;
    });
  }

  /** The record of the Host identity `hostId`, as storage holds it now, or none. */
  recordOf(hostId: string): Promise<string | null> {
    return this.#run(async (data) => data.hosts.find((host) => host.identity?.hostId === hostId)?.id ?? null);
  }

  /** Save a new Host by its name and management address (a route given here). */
  add(input: { readonly name: string; readonly address: string }): Promise<HostEntry> {
    return this.#run(async (data) => {
      const name = checkName(input.name);
      const address = checkAddress(input.address);
      if (data.hosts.some((host) => given(host, address))) {
        throw new HostRegistryError("exists", "A saved Host already has this address");
      }

      const now = this.#stamp();
      const record: HostRecord = {
        id: this.#newId(),
        name,
        routes: [{ address, source: "manual", trust: null }],
        preferred: {},
        addedAt: now,
        updatedAt: now,
        identity: null,
        credential: null,
        local: false,
        disconnected: false,
        relayAllowed: false,
        relayChangedAt: null,
        documented: null,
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
   * Give a saved Host another route here (one its document lists is kept as given here from
   * now on). Its identity and credential stay its own: they are the Host's, not a route's, and
   * the credential goes over the route only once the Host there proves that identity, on that
   * connection; its trust is that connection's, set when it does.
   */
  addRoute(id: string, address: string): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const added = checkAddress(address);
      if (data.hosts.some((host) => host.id !== id && given(host, added))) {
        throw new HostRegistryError("exists", "A saved Host already has this address");
      }
      const known = record.routes.find((route) => route.address === added);
      if (known?.source === "manual") return this.#entry(record);
      if (known === undefined && record.routes.length >= ROUTE_LIMIT) {
        throw new HostRegistryError("invalid", `A Host has at most ${ROUTE_LIMIT} routes`);
      }

      const routes =
        known === undefined
          ? [...record.routes, { address: added, source: "manual" as const, trust: null }]
          : record.routes.map((route) => (route.address === added ? { ...route, source: "manual" as const } : route));
      const next = { ...record, routes: ordered(routes), updatedAt: this.#stamp() };
      await this.#commit(data, replace(data, next), "Adding a route to the Host");
      return this.#entry(next);
    });
  }

  /** Remove a route of a saved Host: never its last (`invalid`). One its document lists comes
   * back with the next document that still lists it. */
  removeRoute(id: string, address: string): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const removed = checkAddress(address);
      if (!record.routes.some((route) => route.address === removed)) return this.#entry(record);
      if (record.routes.length === 1) throw new HostRegistryError("invalid", "A saved Host keeps one route at least");

      const preferred = Object.fromEntries(Object.entries(record.preferred).filter(([, route]) => route !== removed));
      const routes = record.routes.filter((route) => route.address !== removed);
      const next = { ...record, routes, preferred, updatedAt: this.#stamp() };
      await this.#commit(data, replace(data, next), "Removing a route of the Host");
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
   * Forget a Host on this device: its credential, identity, trust and record, and the choice of
   * it. Its credential goes first, so a record that stays can be forgotten again; its ID stays
   * listed as forgotten. This is local: the device stays paired on the Host until revoked there
   * (or revoked by this device before, by pairing's leaving), and its Avatar keeps running.
   */
  forget(id: string): Promise<void> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (record.credential !== null) {
        const { left, error } = await this.#remove(credentialName(id, record.credential.secret));
        this.#hold(id, { credential: left });
        if (left !== null) {
          this.#publish();
          throw new HostRegistryError(
            "storage",
            left === "unknown"
              ? "Forgetting the Host failed: whether its credential is still on this device is unknown. It is still saved here: forget it again"
              : "Forgetting the Host failed: its credential could not be removed. It is still saved here, unchanged: forget it again",
            failureOf(error, "write_failed"),
            left === "unknown" ? "unknown" : "unchanged",
            "credential",
          );
        }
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
        // Whether the record went cannot be told: so it stays, said unsettled, until read again.
        if (error instanceof HostRegistryError && error.outcome === "unknown") this.#hold(id, { unsettled: "forget" });
        this.#publish();
        if (!(error instanceof HostRegistryError)) throw error;
        // With no credential, only the record was to go: what it left is the commit's outcome.
        if (record.credential === null) throw new HostRegistryError(error.kind, error.message, error.storage, error.outcome, "record");
        const unknown = error.outcome === "unknown";
        throw new HostRegistryError(
          error.kind,
          unknown
            ? "The Host's credential was removed; whether its record was too is unknown until the Hosts are loaded again"
            : "The Host's credential was removed, but its record could not be: forget it again",
          error.storage,
          unknown ? "unknown" : "partial",
          "record",
        );
      }
      this.#held.delete(id);
      this.#publish();
    });
  }

  // Identity and trust

  /**
   * The record a verified identity goes on, as it would be with it, from what storage holds now;
   * not written. A check made for a record goes on that record only while storage still holds it
   * with the route checked over (forgotten since: `forgotten`; the route gone: `target_changed`);
   * one made for none goes on the record of that identity, wherever it was reached, or the one
   * with that route given here and no identity, or a new one. Another identity key than a
   * record's is another Host (`identity_changed`); an older document than one seen, a replay
   * (`replayed`).
   *
   * With it go: the trust of the route checked over; the routes and keys the document lists, as
   * the Host's (a route of its it no longer lists dropped, the last one too, and the one checked
   * over unless given here; a key it no longer lists unpinned from every route); and the route,
   * as the one to try first on the network it was taken on.
   */
  #placed(data: Records, target: ConfirmedIdentity): { readonly record: HostRecord; readonly known: boolean; readonly changed: boolean } {
    const address = checkAddress(target.address);
    const { identity, trust, listed } = target;
    if (identity.hostId.length === 0 || identity.identityKey.length === 0) {
      throw new HostRegistryError("invalid", "A Host identity is not empty");
    }
    if ((trust.kind === "pinned") !== trust.pins.length > 0) {
      throw new HostRegistryError("invalid", "A pinned server, and only one, has keys");
    }
    if ((trust.kind === "loopback") !== plainLoopback(address)) {
      throw new HostRegistryError("invalid", "Plain HTTP is trusted on a loopback address only, and only it");
    }

    let saved: HostRecord | undefined;
    if (target.record !== null) {
      saved = this.#find(data, target.record);
      if (!saved.routes.some((route) => route.address === address)) {
        throw new HostRegistryError("target_changed", "The saved Host no longer has the route it was checked over");
      }
    } else {
      saved = data.hosts.find((host) => host.identity?.hostId === identity.hostId);
      if (saved === undefined) {
        const there = data.hosts.find((host) => given(host, address));
        if (there?.identity != null) {
          throw new HostRegistryError("identity_changed", "Another Host is saved at this address");
        }
        saved = there;
      }
    }
    if (saved?.identity != null && saved.identity.identityKey !== identity.identityKey) {
      throw new HostRegistryError("identity_changed", "This is not the Host saved here: its identity key is another");
    }
    if (saved?.local === true) {
      // Reached on this computer by its own link: no route and no pairing go on it.
      throw new HostRegistryError("exists", "This computer's Host is saved already: AlphaAvatar on this computer reaches it without pairing");
    }
    if (saved?.identity != null && identity.sequence < saved.identity.sequence) {
      throw new HostRegistryError("replayed", "The Host's document is older than one already seen");
    }
    if (target.manual && data.hosts.some((host) => host.id !== saved?.id && given(host, address))) {
      throw new HostRegistryError("exists", "A saved Host already has this address");
    }

    const now = this.#stamp();
    const base: HostRecord = saved ?? {
      id: this.#newId(),
      name: checkName(target.name ?? address),
      routes: [],
      preferred: {},
      addedAt: now,
      updatedAt: now,
      identity: null,
      credential: null,
      local: false,
      disconnected: false,
      relayAllowed: false,
      relayChangedAt: null,
      documented: null,
    };

    let routes = listedOn(base.routes, listed);
    // The route checked over, trusted as it was just now: given here, kept as such.
    const found = { kind: trust.kind, pins: [...trust.pins] };
    const at = routes.findIndex((route) => route.address === address);
    const before = at < 0 ? null : routes[at]!;
    const same = before?.trust?.kind === found.kind && JSON.stringify(before.trust.pins) === JSON.stringify(found.pins);
    const reached: Route = {
      address,
      source: target.manual || before?.source === "manual" ? "manual" : "host",
      trust: same ? before!.trust : { ...found, confirmedAt: now },
    };
    // One of the Host's it no longer lists is gone, even its last: the Host withdrew it.
    if (before !== null) routes[at] = reached;
    else if (target.manual) routes.push(reached);
    routes = ordered(routes);

    const preferred: HostRecord["preferred"] = Object.fromEntries(
      Object.entries(base.preferred).filter(([, route]) => routes.some((known) => known.address === route)),
    );
    const network = target.network ?? null;
    if (network !== null && network !== "none" && routes.some((route) => route.address === address)) {
      preferred[network] = address;
    }
    const sameIdentity =
      saved?.identity != null && saved.identity.sequence === identity.sequence && saved.identity.fingerprint === identity.fingerprint;
    const confirmed = sameIdentity ? saved!.identity : { ...identity, confirmedAt: now };
    const documented = documentedOf(saved, sameIdentity, reachable(listed), now);

    const changed =
      saved === undefined ||
      !sameIdentity ||
      documented !== saved.documented ||
      JSON.stringify([routes, preferred]) !== JSON.stringify([base.routes, base.preferred]);
    const record: HostRecord = changed ? { ...base, routes, preferred, identity: confirmed, documented, updatedAt: now } : base;
    return { record, known: saved !== undefined, changed };
  }

  /**
   * Record a Host identity verified over a route and how that connection was trusted, under
   * the storage lock, in one write (none when nothing changed): see `#placed`. Its credential,
   * the identity's, stays with it whatever the route.
   */
  confirmIdentity(target: ConfirmedIdentity): Promise<HostEntry> {
    return this.#run(async (data) => {
      const { record, known, changed } = this.#placed(data, target);
      if (!changed) return this.#entry(record);
      const hosts = known ? data.hosts.map((host) => (host.id === record.id ? record : host)) : [...data.hosts, record];
      await this.#commit(data, { ...data, hosts }, "Saving the Host's identity and transport trust");
      return this.#entry(record);
    });
  }

  /**
   * Follow a document the saved Host's identity signed, verified by its caller where no saved
   * route reached it (its relay service's copy, or an address announced on this network: log
   * §117), in one write (none when it says nothing new): its sequence, and the routes and keys
   * it lists as `#placed` takes them; no route is trusted by it, and none is preferred. Another
   * identity is refused (`identity_changed`), an older document too (`replayed`); this
   * computer's Host has no routes to follow (`invalid`).
   */
  followDocument(target: { readonly record: string; readonly identity: { readonly identityKey: string; readonly sequence: number }; readonly listed: ConfirmedIdentity["listed"] }): Promise<HostEntry> {
    return this.#run(async (data) => {
      const saved = this.#find(data, target.record);
      if (saved.local) throw new HostRegistryError("invalid", "This computer's Host is reached by its own link, not by routes");
      if (saved.identity === null || saved.identity.identityKey !== target.identity.identityKey) {
        throw new HostRegistryError("identity_changed", "This is not the Host saved here: its identity key is another");
      }
      if (target.identity.sequence < saved.identity.sequence) throw new HostRegistryError("replayed", "The Host's document is older than one already seen");

      const routes = ordered(listedOn(saved.routes, target.listed));
      const preferred: HostRecord["preferred"] = Object.fromEntries(Object.entries(saved.preferred).filter(([, route]) => routes.some((known) => known.address === route)));
      const newer = target.identity.sequence > saved.identity.sequence;
      const now = this.#stamp();
      const documented = documentedOf(saved, !newer, reachable(target.listed), now);
      if (!newer && documented === saved.documented && JSON.stringify([routes, preferred]) === JSON.stringify([saved.routes, saved.preferred])) return this.#entry(saved);
      const identity = newer ? { ...saved.identity, sequence: target.identity.sequence, confirmedAt: now } : saved.identity;
      const next: HostRecord = { ...saved, routes, preferred, identity, documented, updatedAt: now };
      await this.#commit(data, replace(data, next), "Following the Host's routes");
      return this.#entry(next);
    });
  }

  /**
   * Allow this device to connect to the Host through its relay service, or withdraw that
   * (`allowed`): this device's choice for this Host only, kept across restarts. Nothing is sent
   * to the Host: its own relay setting is its owner's, never changed from here.
   */
  allowRelay(id: string, allowed: boolean): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (record.local) throw new HostRegistryError("invalid", "This computer's Host is reached by its own link, not through a relay");
      if (record.relayAllowed === allowed) return this.#entry(record);
      const now = this.#stamp();
      const next = { ...record, relayAllowed: allowed, relayChangedAt: now, updatedAt: now };
      await this.#commit(data, replace(data, next), allowed ? "Allowing the relay" : "Withdrawing the relay");
      return this.#entry(next);
    });
  }

  /**
   * Save this computer's Host as the desktop application found it over its local link: its
   * identity, as its signed document there shows it. Saved once: a later document only raises the
   * sequence seen. Another identity than the one saved (another Host runs on this computer now)
   * is not taken (`identity_changed`): the user decides, nothing is connected to it. A record of
   * that identity saved before by pairing becomes this computer's, its routes and credential
   * kept, unused while it is. Chosen only when no Host is: the user's choice is never changed.
   */
  saveLocal(found: { readonly name: string; readonly identity: LocalIdentity }): Promise<HostEntry> {
    return this.#run(async (data) => {
      const { hostId, identityKey, fingerprint, sequence } = found.identity;
      if (hostId.length === 0 || identityKey.length === 0 || !Number.isInteger(sequence) || sequence < 0) {
        throw new HostRegistryError("invalid", "A Host identity is not empty");
      }
      // The one saved as this computer's, else one of that identity saved by pairing.
      const saved = data.hosts.find((host) => host.local) ?? data.hosts.find((host) => host.identity?.hostId === hostId);
      if (saved?.identity != null && saved.identity.identityKey !== identityKey) {
        throw new HostRegistryError("identity_changed", "Another Host runs on this computer than the one saved");
      }
      if (saved?.identity != null && sequence < saved.identity.sequence) {
        throw new HostRegistryError("replayed", "The Host's document is older than one already seen");
      }

      const now = this.#stamp();
      const identity = { hostId, identityKey, fingerprint, sequence, confirmedAt: now };
      if (saved !== undefined) {
        const newer = saved.identity === null || sequence > saved.identity.sequence;
        if (saved.local && !newer) return this.#entry(saved);
        const record: HostRecord = { ...saved, local: true, identity: newer ? identity : saved.identity, updatedAt: now };
        await this.#commit(data, { ...data, hosts: data.hosts.map((host) => (host.id === record.id ? record : host)) }, "Saving this computer's Host");
        return this.#entry(record);
      }
      const record: HostRecord = {
        id: this.#newId(),
        name: checkName(found.name),
        routes: [],
        preferred: {},
        addedAt: now,
        updatedAt: now,
        identity,
        credential: null,
        local: true,
        disconnected: false,
        relayAllowed: false,
        relayChangedAt: null,
        documented: null,
      };
      const selected = data.selected ?? record.id;
      await this.#commit(data, { ...data, hosts: [...data.hosts, record], selected }, "Saving this computer's Host");
      return this.#entry(record);
    });
  }

  /**
   * Replace this computer's Host saved (the one of identity key `replacing`) by the one the user
   * reviewed (`found`), in one write: the record saved stays until its replacement is written.
   * Refused, nothing written (`superseded`), when the record saved is no longer the one being
   * replaced, or when `signal` was aborted before the write (the Host running changed meanwhile:
   * the user reviews it again). A record of the reviewed identity saved before by pairing becomes
   * this computer's, its routes and credential kept, unused while it is. The other Hosts and the
   * user's choice stay: the new record is chosen only where the one replaced was, or none was.
   * The record replaced is forgotten on this device, its credential (if it had one, from an
   * earlier pairing) removed once the write is done; nothing changes on either Host.
   */
  replaceLocal(found: { readonly name: string; readonly identity: LocalIdentity }, replacing: string, { signal }: { readonly signal?: AbortSignal } = {}): Promise<HostEntry> {
    return this.#run(async (data) => {
      const { hostId, identityKey, fingerprint, sequence } = found.identity;
      if (hostId.length === 0 || identityKey.length === 0 || !Number.isInteger(sequence) || sequence < 0) {
        throw new HostRegistryError("invalid", "A Host identity is not empty");
      }
      const old = data.hosts.find((host) => host.local);
      if (old?.identity == null || old.identity.identityKey !== replacing) {
        throw new HostRegistryError("superseded", "The Host saved for this computer is not the one being replaced");
      }
      if (signal?.aborted) throw new HostRegistryError("superseded", "Another Host runs on this computer than the one reviewed");
      if (identityKey === replacing) return this.#entry(old); // It is the one saved: nothing to replace

      const paired = data.hosts.find((host) => !host.local && host.identity?.hostId === hostId);
      if (paired?.identity != null && paired.identity.identityKey !== identityKey) {
        throw new HostRegistryError("identity_changed", "Another Host is saved under this Host's ID");
      }
      const now = this.#stamp();
      const identity = { hostId, identityKey, fingerprint, sequence, confirmedAt: now };
      const record: HostRecord =
        paired !== undefined
          ? { ...paired, local: true, identity: paired.identity === null || sequence > paired.identity.sequence ? identity : paired.identity, updatedAt: now }
          : { id: this.#newId(), name: checkName(found.name), routes: [], preferred: {}, addedAt: now, updatedAt: now, identity, credential: null, local: true, disconnected: false, relayAllowed: false, relayChangedAt: null, documented: null };
      const kept = data.hosts.filter((host) => host.id !== old.id);
      const next: Records = {
        ...data,
        hosts: paired !== undefined ? kept.map((host) => (host.id === record.id ? record : host)) : [...kept, record],
        selected: data.selected === old.id || data.selected === null ? record.id : data.selected,
        forgotten: [...data.forgotten.filter((gone) => gone !== old.id), old.id].slice(-FORGOTTEN_LIMIT),
      };
      await this.#commit(data, next, "Replacing this computer's Host");
      if (old.credential !== null) await this.#sweep(next, old.id);
      this.#held.delete(old.id);
      this.#publish();
      return this.#entry(record);
    });
  }

  /** Read the saved Hosts again from storage: after a write whose outcome was not known, what
   * was written, if anything, is what this shows. */
  reread(): Promise<void> {
    return this.#run(async () => undefined);
  }

  // Credentials

  async #secretOf(record: HostRecord): Promise<z.infer<typeof credentialSecretSchema> | null> {
    if (record.credential === null) return null;
    let text: string | null;
    try {
      text = await this.#secrets.get(credentialName(record.id, record.credential.secret));
    } catch (error) {
      throw storageError(error, "Reading the Host's credential", "unchanged", "read_failed");
    }
    if (text === null) return null;
    try {
      const checked = credentialSecretSchema.safeParse(JSON.parse(text));
      return checked.success ? checked.data : null;
    } catch {
      return null;
    }
  }

  /**
   * Begin a pairing: the identity verified at the address (as `confirmIdentity`) and the
   * credential this device made, with what its request is made of, kept together before any
   * request carries it. The credential goes to a new secret, which the record then names, at
   * stage `unsent`. A credential past approval (`approved`, `confirmed`, `leaving`) is never
   * replaced (`paired`): the Host authorized that device, and only leaving or forgetting ends it.
   */
  beginPairing(target: ConfirmedIdentity, input: PairingInput): Promise<HostEntry> {
    return this.#run(async (data) => {
      const { record, known } = this.#placed(data, target);
      const current = record.credential;
      if (current !== null && current.stage !== "unsent" && current.stage !== "sent") {
        throw new HostRegistryError("paired", "This Host is already paired on this device");
      }

      const persistence = this.#kept(input.persistence);
      const generation = this.#newId();
      const name = credentialName(record.id, generation);
      const { hostId, identityKey } = target.identity;
      const payload = {
        version: 2,
        credential: input.credential.reveal(),
        hostId,
        identityKey,
        requestId: input.requestId,
        kind: input.kind,
        code: input.code,
        generation: input.generation ?? null,
        deviceName: input.deviceName,
      };
      try {
        await this.#secrets.set(name, JSON.stringify(payload), persistence);
      } catch (error) {
        throw await this.#unused(name, storageError(error, "Keeping the pairing's credential", "unchanged"));
      }

      const now = this.#stamp();
      const next: HostRecord = {
        ...record,
        // Pairing is asking to connect: a Host disconnected here is connected again.
        disconnected: false,
        relayAllowed: record.relayAllowed || target.relay === true,
        // Saved now only when this pairing allowed it: one already allowed keeps its time.
        relayChangedAt: target.relay === true && !record.relayAllowed ? now : record.relayChangedAt,
        credential: {
          secret: generation,
          hostId,
          identityKey,
          stage: "unsent",
          requestId: input.requestId,
          deviceId: null,
          scopes: [...input.scopes],
          persistence,
          expiresAt: input.expiresAt,
          storedAt: now,
        },
        updatedAt: now,
      };
      const hosts = known ? data.hosts.map((host) => (host.id === next.id ? next : host)) : [...data.hosts, next];
      try {
        await this.#commit(data, { ...data, hosts }, "Keeping the pairing's credential");
      } catch (error) {
        if (!(error instanceof HostRegistryError)) throw error;
        // Unless the record may name it after all, the new credential is never used: take it back.
        if (error.outcome !== "unknown") throw await this.#unused(name, error);
        throw new HostRegistryError(
          error.kind,
          "Keeping the pairing's credential failed; whether it is kept is unknown until the Hosts are loaded again: nothing was sent",
          error.storage,
          "unknown",
        );
      }
      if (current !== null) await this.#discard(credentialName(next.id, current.secret));
      this.#hold(next.id, { credential: persistence });
      this.#publish();
      return this.#entry(next);
    });
  }

  /**
   * The Host's credential, with what its pairing needs, for the one service that sends it: only
   * for the identity it was made for, which must still be the record's (`identity_changed`
   * otherwise: never another Host's). Null when none is held.
   */
  credential(id: string): Promise<HeldCredential | null> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const kept = record.credential;
      if (kept === null || this.#heldOf(id).credential === null) return null;
      if (record.identity === null || record.identity.identityKey !== kept.identityKey) {
        throw new HostRegistryError("identity_changed", "The credential is another identity's than this Host's");
      }

      const secret = await this.#secretOf(record);
      if (secret === null) {
        // Gone from the secret store: no longer held.
        this.#hold(id, { credential: null });
        this.#publish();
        return null;
      }
      if (secret.identityKey !== kept.identityKey || secret.requestId !== kept.requestId) return null;
      return {
        credential: new DeviceCredential(secret.credential),
        hostId: kept.hostId,
        identityKey: kept.identityKey,
        stage: kept.stage,
        requestId: kept.requestId,
        kind: secret.kind,
        code: secret.code,
        generation: secret.generation,
        deviceName: secret.deviceName,
        deviceId: kept.deviceId,
        scopes: kept.scopes,
        persistence: kept.persistence,
        expiresAt: kept.expiresAt,
      };
    });
  }

  /**
   * Move the pairing of request `requestId` to `stage` (with the device ID and scopes an
   * approval gives): only while that credential is still the one kept (`superseded`
   * otherwise). Nothing is written when nothing changes.
   */
  advance(
    id: string,
    requestId: string,
    change: { readonly stage: CredentialStage; readonly deviceId?: string | null; readonly scopes?: readonly Scope[] },
  ): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const kept = record.credential;
      if (kept === null || kept.requestId !== requestId) {
        throw new HostRegistryError("superseded", "The pairing is no longer the one kept here");
      }

      const credential = {
        ...kept,
        stage: change.stage,
        deviceId: change.deviceId === undefined ? kept.deviceId : change.deviceId,
        scopes: change.scopes === undefined ? kept.scopes : [...change.scopes],
        expiresAt: change.stage === "approved" || change.stage === "confirmed" ? null : kept.expiresAt,
      };
      if (JSON.stringify(credential) === JSON.stringify(kept)) return this.#entry(record);
      const next = { ...record, credential, updatedAt: this.#stamp() };
      await this.#commit(data, replace(data, next), "Saving the pairing's progress");
      return this.#entry(next);
    });
  }

  /**
   * Drop the credential: the Host refused it (a 401), or its pairing ended. Given `requestId`,
   * only if the credential kept is still that one: one kept since (a new pairing) stays, and the
   * entry returned still holds it.
   */
  clearCredential(id: string, requestId?: string): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const kept = record.credential;
      if (kept === null) return this.#entry(record);
      if (requestId !== undefined && kept.requestId !== requestId) return this.#entry(record);

      const { left, error } = await this.#remove(credentialName(id, kept.secret));
      this.#hold(id, { credential: left });
      this.#publish();
      if (left !== null) {
        throw storageError(error, "Removing the Host's credential", left === "unknown" ? "unknown" : "unchanged");
      }
      const next = { ...record, credential: null, updatedAt: this.#stamp() };
      try {
        await this.#commit(data, replace(data, next), "Removing the Host's credential");
      } catch (error) {
        if (!(error instanceof HostRegistryError)) throw error;
        throw new HostRegistryError(
          error.kind,
          "The credential was removed, but updating the Host's record failed: it may still name the credential, which is gone, so it shows none",
          error.storage,
          "partial",
        );
      }
      return this.#entry(next);
    });
  }

  // Save mode and connection

  /** The copies of `id`'s credential no record names (a move's earlier or new one), removed;
   * whether none is left (unreadable, it cannot be told: incomplete). */
  async #settled(data: Records, id: string): Promise<"done" | "incomplete"> {
    await this.#sweep(data, id);
    try {
      const inUse = namesInUse(data);
      const prefix = `${CREDENTIAL}${id}.`;
      return (await this.#secrets.names()).some((name) => name.startsWith(prefix) && !inUse.has(name)) ? "incomplete" : "done";
    } catch {
      return "incomplete";
    }
  }

  /**
   * Move the Host's credential, with its pairing's request, to be kept `persistence` (the Web:
   * this tab's session, or remembered in this browser), in this origin's store only (Figma
   * O42–O47): it is written under a new name kept that way and read back; then the record names
   * it (the commit, whose revision marks it); then the copy kept the earlier way is removed.
   * Until the commit the earlier copy is the one used: a write or read-back that fails changes
   * nothing (`unchanged`; the new copy taken back, or removed by the next load). A commit whose
   * outcome cannot be told is `unknown`: both copies stay, and `settleMove` reads which one the
   * record names. Nothing is sent to the Host, and no new pairing is made.
   */
  moveCredential(id: string, persistence: SecretPersistence): Promise<MovedCredential> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      const kept = record.credential;
      if (kept === null || this.#heldOf(id).credential === null) throw new HostRegistryError("not_found", "This Host's credential is not kept on this device");
      if (!this.#secrets.persistences.includes(persistence)) throw new HostRegistryError("invalid", "This platform keeps secrets one way only");
      if (kept.persistence === persistence && this.#heldOf(id).credential === persistence) return { entry: this.#entry(record), cleanup: await this.#settled(data, id), named: persistence };

      const earlier = credentialName(id, kept.secret);
      let text: string | null;
      try {
        text = await this.#secrets.get(earlier);
      } catch (error) {
        throw storageError(error, "Reading the Host's credential to move it", "unchanged", "read_failed");
      }
      if (text === null) throw new HostRegistryError("not_found", "This Host's credential is not kept on this device");

      const generation = this.#newId();
      const name = credentialName(id, generation);
      try {
        await this.#secrets.set(name, text, persistence);
      } catch (error) {
        throw await this.#unused(name, storageError(error, "Writing the moved credential", "unchanged"));
      }
      // Read back: only a copy that is there, as written and kept the way asked, replaces it.
      let back: { readonly text: string | null; readonly kept: SecretPersistence | null };
      try {
        back = { text: await this.#secrets.get(name), kept: await this.#secrets.persistenceOf(name) };
      } catch (error) {
        throw await this.#unused(name, storageError(error, "Reading back the moved credential", "unchanged", "read_failed"));
      }
      if (back.text !== text || back.kept !== persistence) {
        throw await this.#unused(name, new HostRegistryError("storage", "The moved credential did not read back as written; nothing was changed", "write_failed", "unchanged"));
      }

      const next: HostRecord = { ...record, credential: { ...kept, secret: generation, persistence }, updatedAt: this.#stamp() };
      try {
        await this.#commit(data, replace(data, next), "Moving the Host's credential");
      } catch (error) {
        if (!(error instanceof HostRegistryError)) throw error;
        if (error.outcome !== "unknown") throw await this.#unused(name, error);
        throw new HostRegistryError(
          error.kind,
          "Whether the credential was moved is unknown: both copies are kept until the Host's record is read again",
          error.storage,
          "unknown",
        );
      }
      this.#hold(id, { credential: persistence });
      this.#publish();
      const cleanup = (await this.#discard(earlier)) ? await this.#settled(replace(data, next), id) : "incomplete";
      return { entry: this.#entry(next), cleanup, named: persistence };
    });
  }

  /**
   * Settle a move whose outcome was not known, or whose earlier copy stayed: the record, read
   * again, names the copy in use (the commit's mark); every other copy of the Host's credential is
   * removed. Nothing is moved again, and nothing is sent to the Host.
   */
  settleMove(id: string): Promise<MovedCredential> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      return { entry: this.#entry(record), cleanup: await this.#settled(data, id), named: record.credential?.persistence ?? null };
    });
  }

  /**
   * Disconnect the Host on this device, or connect it again (Figma C40): only this device's
   * connection to it, kept across restarts. Its record, credential and the Host's grant stay;
   * nothing is sent to the Host, and its Avatar is not stopped.
   */
  setConnected(id: string, connected: boolean): Promise<HostEntry> {
    return this.#run(async (data) => {
      const record = this.#find(data, id);
      if (record.disconnected === !connected) return this.#entry(record);
      const next = { ...record, disconnected: !connected, updatedAt: this.#stamp() };
      try {
        await this.#commit(data, replace(data, next), connected ? "Connecting the Host" : "Disconnecting the Host");
      } catch (error) {
        // Not known whether it was saved: said unsettled for this Host, wherever it is shown,
        // until storage is read again (Figma LC09); never written again by that.
        if (error instanceof HostRegistryError && error.outcome === "unknown") {
          this.#hold(id, { unsettled: connected ? "connect" : "disconnect" });
          this.#publish();
        }
        throw error;
      }
      return this.#entry(next);
    });
  }
}
