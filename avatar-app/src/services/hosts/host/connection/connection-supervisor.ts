/**
 * Supervision of the connection to one Host (its own, in a connection pool; or the one chosen in
 * the registry): which of its routes reaches
 * it, whether to trust it, whether to send it this device's credential, and what it then says,
 * checked again and again for as long as the App is in use (plan §13.10, §13.14 step 4).
 *
 * Every check runs in order and stops at the first thing that fails:
 *
 * 1–2. A route (log §46): the one taken in this generation, else every route of the Host,
 *    probed (services/hosts/host/connection/routes.ts: a local network's first, the others 250 ms later or at
 *    once when it failed on this network, each within its time), and the first that proves the
 *    identity taken. Over each route's own connection, with nothing secret: `GET /hello`, the
 *    Host's release version and protocol revision, which must be this App's; then
 *    `GET /api/host/identity`, the Host's document, signed by the recorded identity key, valid
 *    now, no older than one seen, and over a pinned connection listing the TLS key it
 *    presented (log §42.2). A certificate nothing vouches for is observed (native only): a Host
 *    that changed its TLS key is followed when its identity signs a document listing the new
 *    one. No route proving it, the most telling failure is shown: a version not this App's
 *    keeps the credential, never sent; offline with no route on this device, nothing is tried
 *    until the network changes. The document's sequence, routes and keys are recorded, with
 *    the route taken, tried first on this kind of network next time.
 * 3. Only then is the credential read from the registry, and only a confirmed one is used:
 *    a fresh challenge the identity signs, bound to this connection, then at once
 *    `GET /api/host/status` (the Host, its Avatar, its operations, when it started) and, when
 *    due, `GET /api/configs`.
 *
 * So every authenticated request follows, in the same check, a proof of the identity over the
 * connection it goes on. A route that fails is given up: the next check probes them all. One
 * that proved the identity and then failed (its challenge, a read, not the Host's own refusal)
 * is tried after every other on this network from then on, and, with others to try, soon: a
 * route that keeps proving itself and failing never keeps another from being tried.
 *
 * Ownership. Supervising one Host is one generation: its `AbortController`, its one timer, its
 * one check in flight, its route probes. Stopping, choosing another Host, a change of the Host's
 * record, a change of the device's network and the App going to the background end the
 * generation: its requests and probes are aborted, its timer cleared, its route given up, and
 * whatever it still receives is dropped. Checks never overlap: `refresh` during one runs
 * another after it.
 *
 * Cadence. Each 1 s while the Avatar or an operation is between states, each 5 s otherwise,
 * slowing to 30 s while nothing changes; after a failure, backoff from 1 s to 60 s with
 * jitter; each 60 s (identity only) while waiting for the user: an identity not shown, no
 * credential, a credential refused. Nothing runs in the background.
 *
 * Routes (KD-63, log §117). A relay's route is tried only where this device allows it for this
 * Host (`HostEntry.relayAllowed`): never on the Host's word alone. Every saved route failing, it
 * looks for where the Host is now, nothing secret sent before its identity proves itself there:
 * the Host's document as its relay service keeps it (this device allowing the relay; read again
 * no sooner than `documentEvery`), and Hosts announced on this network claiming its host_id
 * (watched for `nearbyFor` after each failure, each address tried once per network, its identity
 * proved there by its document and a fresh challenge). What a verified document lists is
 * recorded as the Host's routes, which the next check probes; the announcement and the relay
 * prove nothing on their own. Over a relay's route, its direct routes are probed again, after
 * `directFirst`, then later each time one fails (to `directMax`); one that proves the identity is
 * taken at the next check, its requests from then on going over it (those under way finish where
 * they are, none is sent again). Taken back and failing within `directHold`, the wait doubles, so
 * that a route coming and going never makes the connection flap.
 *
 * It only reads, and records what the Host's identity signed. It never sends a start, stop,
 * save or any other change, so reconnecting or another route never replays one, and stopping
 * supervision, switching Hosts or networks stops nothing on a Host.
 */
import type { PlatformCrypto } from "../../../../platform/crypto";
import { systemClock, type AppActivity, type Clock } from "../../../../platform/environment";
import type { HttpTransport } from "../../../../platform/http";
import { unchangingNetwork, type DeviceNetwork, type NetworkKind } from "../../../../platform/network";
import { HostError, fingerprintOf, relayRoute, type ConfigList, type HostStatus, type Versions } from "../../../../protocol";
import { DEFAULT_TIMEOUTS, HostClient, relayDocument, type Timeouts } from "./host-client";
import { HostRegistryError, type BorrowedRegistry, type HeldCredential, type HostEntry } from "../../host-registry";
import { THIS_COMPUTER } from "../../add/this-computer/local-host";
import type { BorrowedNearby } from "../../add/nearby/nearby";
import { reachLocal, reachRoute, recordReached, type RouteReached } from "./reach";
import { RouteProber, RoutesFailed, mostTelling, routeFailed, routeKind, type Taken } from "./routes";
import { IdentityError, prove, verifyDocument, type Expected } from "./verify";
import {
  EMPTY_VIEW,
  NOT_THIS_PROTOCOL,
  NO_CHECKS,
  NO_LINK,
  compatibilityOf,
  changedIdentity,
  current,
  hostFacts,
  lastSeen,
  transitional,
  transportOf,
  unreadable,
  unverified,
  verifiedIdentity,
  versionProblem,
  type AuthorizationValue,
  type Checks,
  type CompatibilityValue,
  type ConnectionView,
  type Link,
  type Observed,
  type TransportValue,
} from "./connection-view";

export interface SupervisorTiming {
  /** Between checks while the Avatar or an operation is between states. */
  readonly transitional: number;
  /** Between checks when stable, growing by half each time nothing changed, up to `stableMax`. */
  readonly stable: number;
  readonly stableMax: number;
  /** After the first failure in a row, doubling with each, up to `backoffMax`; jittered. */
  readonly backoffBase: number;
  readonly backoffMax: number;
  /** Between identity checks while waiting for the user. */
  readonly waiting: number;
  /** How old the configuration list may get before it is read again. */
  readonly configsEvery: number;
  /** Every route failing: the relay service's copy of the Host's document read again no sooner
   * than this, and Hosts on this network watched this long after the last failure. */
  readonly documentEvery: number;
  readonly nearbyFor: number;
  /** An address announced for the Host and not reached there (no answer, its document not read)
   * is tried again after `candidateRetry`, doubling up to `candidateMax`. */
  readonly candidateRetry: number;
  readonly candidateMax: number;
  /** Over a relay's route: its direct routes probed again after `directFirst`, doubling with each
   * failure up to `directMax`; one taken back and failing within `directHold` doubles it too. */
  readonly directFirst: number;
  readonly directMax: number;
  readonly directHold: number;
}

export const DEFAULT_TIMING: SupervisorTiming = {
  transitional: 1_000,
  stable: 5_000,
  stableMax: 30_000,
  backoffBase: 1_000,
  backoffMax: 60_000,
  waiting: 60_000,
  configsEvery: 60_000,
  documentEvery: 300_000,
  nearbyFor: 120_000,
  candidateRetry: 5_000,
  candidateMax: 60_000,
  directFirst: 30_000,
  directMax: 600_000,
  directHold: 120_000,
};

const ALWAYS_ACTIVE: AppActivity = { active: () => true, subscribe: () => () => undefined };

/** Supervision as screens borrow it from the App's runtime: they read and refresh it, and
 * never start or stop it (the runtime does). */
export type BorrowedSupervisor = Omit<ConnectionSupervisor, "start" | "stop">;

/** One route tried (`reachOver`): reached or not (the failure's kind), on which network, and
 * whether the network changed meanwhile. */
export interface ReachedOver {
  readonly network: NetworkKind;
  readonly changed: boolean;
  readonly reached: boolean;
  readonly problem: string | null;
}

export interface ConnectionSupervisorOptions {
  readonly registry: BorrowedRegistry;
  /** The saved Host it supervises, whichever is chosen (a connection pool's, one per Host);
   * unset, the registry's chosen one, following each choice. */
  readonly entryId?: string;
  /** The desktop application's link to this computer's Host, for a Host saved as this
   * computer's (`HostEntry.local`); null elsewhere, where such a Host is unsupported. */
  readonly localHost?: HttpTransport | null;
  /** The Host transport, borrowed from the App's runtime; null where the platform has none. */
  readonly transport: HttpTransport | null;
  /** The platform's cryptography: null where it has none, and then nothing is sent. */
  readonly crypto: PlatformCrypto | null;
  /** `bytes` random bytes, base64url: each challenge's nonce. */
  readonly newKey: (bytes: number) => string;
  readonly clock?: Clock;
  readonly activity?: AppActivity;
  /** The device's network: each change probes the routes again. */
  readonly network?: DeviceNetwork;
  /** The route prober, borrowed from the App's runtime (shared with pairing); one of its own,
   * on `network`, when none is given. */
  readonly routes?: RouteProber;
  /** Hosts announced on this network, borrowed from the App's runtime: watched while every route
   * of the Host fails; none where the platform finds none. */
  readonly nearby?: BorrowedNearby | null;
  /** In [0, 1): spreads the retries of many Apps apart. */
  readonly random?: () => number;
  readonly timing?: Partial<SupervisorTiming>;
  readonly timeouts?: Partial<Timeouts>;
}

/** What of the chosen Host's record a connection depends on: when it changes, so does the
 * connection. */
function targetKey(entry: HostEntry): string {
  // Not the document's sequence, nor the route preferred: recording them changes nothing of the
  // connection. Its routes, and the key each is held to, do.
  return JSON.stringify([
    entry.id,
    entry.local,
    entry.disconnected,
    entry.identity.state,
    entry.identity.identityKey,
    entry.credential.state,
    entry.credential.stage,
    entry.credential.generation,
    entry.relayAllowed,
    entry.routes.map((route) => [route.address, route.trust?.kind ?? null, route.trust?.pins[0] ?? null]),
  ]);
}

/** An address announced for a Host, as its candidate state is kept: the Host, the network it was
 * announced on (its epoch), the address. */
function candidateKey(hostId: string, epoch: number, address: string): string {
  return `${hostId} ${epoch} ${address}`;
}

/** Whether `error` is a relay this platform cannot take (a browser, an older system). */
function relayUnsupported(error: unknown): boolean {
  return error instanceof HostError && error.detail.code === "relay_unsupported";
}

/** The relay route `entry` lists, where this device allows it for that Host; else none. */
function relayOf(entry: HostEntry) {
  if (!entry.relayAllowed) return null;
  for (const route of entry.routes) {
    const relay = relayRoute(route.address);
    if (relay !== null) return relay;
  }
  return null;
}

/** The key a connection over `entry`'s route `address` is held to: the first it lists. */
function pinOf(entry: HostEntry, address: string): string | null {
  const trust = entry.routes.find((route) => route.address === address)?.trust;
  return trust?.kind === "pinned" ? (trust.pins[0] ?? null) : null;
}

function authorization(
  state: AuthorizationValue["state"],
  entry: HostEntry,
  more: Partial<AuthorizationValue> = {},
): AuthorizationValue {
  return { state, scopes: entry.credential.scopes, because: null, cleanup: null, storage: null, ...more };
}

/** Authorization when the credential is not sent `because` of what the check found. */
function notSent(entry: HostEntry, because: AuthorizationValue["because"]): AuthorizationValue {
  if (entry.local) return authorization("withheld", entry, { because });
  if (entry.credential.state === "none") return authorization("unpaired", entry);
  if (entry.credential.state === "pairing") return authorization("pairing", entry);
  return authorization("withheld", entry, { because });
}

function reachable(now: number, failures: number): Link {
  return {
    state: "reachable",
    reason: null,
    detail: null,
    checkedAt: now,
    lastReachableAt: now,
    failures,
    nextCheckAt: null,
  };
}

/** What a failed authenticated read says, most telling first: a version refused before the
 * credential was even looked at, a refused credential, a missing scope, an answer not this protocol's,
 * then no answer. */
function rank(error: unknown): number {
  const kind = error instanceof HostError ? error.kind : null;
  if (kind === "version_mismatch") return 0;
  if (kind === "unauthorized") return 1;
  if (kind === "forbidden") return 2;
  return kind !== null && NOT_THIS_PROTOCOL.has(kind) ? 3 : 4;
}

/** A credential the Host refused, by the pairing request it was made for. */
interface Rejection {
  readonly requestId: string;
  cleanup: AuthorizationValue["cleanup"];
}

export class ConnectionSupervisor {
  readonly #registry: BorrowedRegistry;
  readonly #target: string | null;
  readonly #transport: HttpTransport | null;
  readonly #local: HttpTransport | null;
  readonly #crypto: PlatformCrypto | null;
  readonly #newKey: (bytes: number) => string;
  readonly #clock: Clock;
  readonly #activity: AppActivity;
  readonly #network: DeviceNetwork;
  readonly #routes: RouteProber;
  readonly #nearby: BorrowedNearby | null;
  readonly #random: () => number;
  readonly #timing: SupervisorTiming;
  readonly #timeouts: Partial<Timeouts> | undefined;

  // The view, and who listens to it.
  #view: ConnectionView = EMPTY_VIEW;
  #checks: Checks = NO_CHECKS;
  readonly #listeners = new Set<() => void>();

  // Whether it supervises, and the chosen Host as the registry has it.
  #started = false;
  #unsubscribe: (() => void)[] = [];
  #entry: HostEntry | null = null;
  #key: string | null = null;

  // The route taken: every check goes over it until one fails, a generation ends, or the
  // network changes; then every route is probed again.
  #route: string | null = null;

  // The current generation, and all it owns: requests, a timer, a check in flight.
  #generation = 0;
  #controller: AbortController | null = null;
  #timer: unknown = null;
  #cycle: Promise<void> | null = null;
  #again = false;
  #reads = true;
  // Routes whose authenticated reads were answered as this protocol never answers (a proxy, say):
  // no read goes over them again until a refresh or a new generation. Another route's are its own.
  readonly #withheld = new Set<string>();
  #failing = false;
  #stableDelay: number;
  #configsDue = true;
  #configsAt: number | null = null;

  // Checks failed in a row: reset only by a check that ends without a failure, not by its
  // first answer alone, so a Host whose reads keep failing is asked less and less often.
  #failures = 0;

  // Per Host, beyond a generation: when it last started, a credential it refused, and an answer
  // to an authenticated read that was not this protocol's, until that read is answered as it.
  readonly #starts = new Map<string, { readonly hostId: string; readonly startedAt: string }>();
  readonly #rejected = new Map<string, Rejection>();
  readonly #incompatible = new Map<string, Observed<CompatibilityValue>>();

  // Every route failing (log §117): when the relay's copy of the document was last read; the
  // watch of this network, until when. The addresses announced for the Host, by Host, network
  // epoch and address (`#candidateKey`): another identity there is final on that network; one
  // not reached is tried again after its backoff (`#candidateTimer`); those being tried.
  #documentAt: number | null = null;
  #watch: (() => void) | null = null;
  #watchTimer: unknown = null;
  readonly #candidates = new Map<string, { readonly mismatch: boolean; readonly failures: number; readonly retryAt: number }>();
  readonly #trying = new Set<string>();
  #candidateTimer: unknown = null;

  // Over a relay's route: when its direct routes are probed again, the wait after the next
  // failure, and since when a direct one was taken back from it.
  #directAt: number | null = null;
  #directDelay: number;
  #directSince: number | null = null;

  constructor(options: ConnectionSupervisorOptions) {
    this.#registry = options.registry;
    this.#target = options.entryId ?? null;
    this.#transport = options.transport;
    this.#local = options.localHost ?? null;
    this.#crypto = options.crypto;
    this.#newKey = options.newKey;
    this.#clock = options.clock ?? systemClock;
    this.#activity = options.activity ?? ALWAYS_ACTIVE;
    this.#network = options.network ?? unchangingNetwork();
    this.#routes = options.routes ?? new RouteProber({ network: this.#network, clock: this.#clock });
    this.#nearby = options.nearby ?? null;
    this.#random = options.random ?? Math.random;
    this.#timing = { ...DEFAULT_TIMING, ...options.timing };
    this.#timeouts = options.timeouts;
    this.#stableDelay = this.#timing.stable;
    this.#directDelay = this.#timing.directFirst;
  }

  /** For `useSyncExternalStore`: called after every change. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The current view, the same object until something changes. */
  readonly snapshot = (): ConnectionView => this.#view;

  toJSON(): ConnectionView {
    return this.#view;
  }

  // Helpers

  #update(change: Partial<ConnectionView>): void {
    // The checks counted across every view this supervisor shows (a Host switched included).
    this.#view = { ...this.#view, ...change, checks: this.#checks };
    this.#listeners.forEach((listener) => listener());
  }

  /** Every fact read so far, as no longer current. */
  #staled(): Partial<ConnectionView> {
    const view = this.#view;
    return {
      transport: lastSeen(view.transport),
      identity: lastSeen(view.identity),
      compatibility: lastSeen(view.compatibility),
      authorization: lastSeen(view.authorization),
      host: lastSeen(view.host),
      avatar: lastSeen(view.avatar),
      configs: lastSeen(view.configs),
    };
  }

  #link(change: Partial<Link>): Link {
    return { ...this.#view.link, ...change };
  }

  #backoff(failures: number): number {
    const ceiling = Math.min(this.#timing.backoffMax, this.#timing.backoffBase * 2 ** (failures - 1));
    return Math.round(ceiling / 2 + (this.#random() * ceiling) / 2);
  }

  // Generations

  /** Stop watching this network for the Host (`#watchNearby`). */
  #unwatch(): void {
    if (this.#watchTimer !== null) this.#clock.clearTimeout(this.#watchTimer);
    this.#watchTimer = null;
    if (this.#candidateTimer !== null) this.#clock.clearTimeout(this.#candidateTimer);
    this.#candidateTimer = null;
    const watch = this.#watch;
    this.#watch = null;
    watch?.();
  }

  /** End the current generation: abort its requests, clear its timer, stop watching this
   * network, drop what it still gets. */
  #end(): void {
    this.#generation += 1;
    this.#controller?.abort();
    this.#controller = null;
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#cycle = null;
    this.#again = false;
    this.#unwatch();
  }

  #schedule(delay: number | null): void {
    if (delay === null) {
      this.#update({ link: this.#link({ nextCheckAt: null }) });
      return;
    }
    const generation = this.#generation;
    this.#timer = this.#clock.setTimeout(() => {
      if (generation !== this.#generation) return;
      this.#timer = null;
      this.#runCycle();
    }, delay);
    this.#update({ link: this.#link({ nextCheckAt: this.#clock.now() + delay }) });
  }

  #cycleDone(generation: number, delay: number | null, ended: NonNullable<Checks["ended"]>): void {
    if (generation !== this.#generation) return;
    this.#cycle = null;
    this.#checks = { begun: this.#checks.begun, ended };
    if (!this.#failing) this.#failures = 0;
    this.#update({ checking: false, link: this.#link({ failures: this.#failures }) });
    if (this.#again) {
      this.#again = false;
      this.#runCycle();
      return;
    }
    this.#schedule(delay);
  }

  #runCycle(): void {
    if (this.#cycle !== null) {
      this.#again = true;
      return;
    }
    const entry = this.#entry;
    const controller = this.#controller;
    if (entry === null || controller === null) return;

    const generation = this.#generation;
    this.#failing = false;
    const round = { number: this.#checks.begun + 1, from: this.#clock.now() };
    this.#checks = { begun: round.number, ended: this.#checks.ended };
    this.#update({ checking: true, link: this.#link({ nextCheckAt: null }) });
    this.#cycle = this.#check(entry, generation, controller.signal).then(
      (delay) => this.#cycleDone(generation, delay, round),
      // Not a failure of the Host's (those are handled): try again later, as after one.
      () => {
        this.#failing = true;
        this.#failures += 1;
        this.#cycleDone(generation, this.#backoff(this.#failures), round);
      },
    );
  }

  #begin(): void {
    this.#end();
    this.#controller = new AbortController();
    this.#reads = true;
    this.#withheld.clear();
    this.#stableDelay = this.#timing.stable;
    this.#configsDue = true;
    this.#update({ supervision: "active" });
    this.#runCycle();
  }

  /** Follow its Host (its own, or the registry's chosen one) and the App's activity. */
  readonly #retarget = (): void => {
    if (!this.#started) return;
    const snapshot = this.#registry.snapshot();
    const ready = snapshot.state === "ready";
    const wanted = this.#target ?? snapshot.selectedId;
    const entry = (ready && snapshot.hosts.find((host) => host.id === wanted)) || null;
    const key = entry === null ? null : targetKey(entry);
    const switched = entry?.id !== this.#entry?.id;
    const changed = key !== this.#key;
    this.#entry = entry;
    this.#key = key;
    if (switched || changed) this.#route = null;

    if (entry === null) {
      if (switched || this.#view.supervision !== "idle") {
        this.#end();
        this.#update({ ...EMPTY_VIEW, supervision: "idle" });
      }
      return;
    }

    if (entry.disconnected) {
      // Disconnected here: nothing goes to it, now or on its own (foreground, network, restart),
      // until it is connected again. What was seen stays, said as last seen.
      this.#route = null;
      if (switched || this.#view.supervision !== "disconnected" || this.#controller !== null) {
        this.#end();
        this.#failures = 0;
        this.#update(switched ? { ...EMPTY_VIEW, supervision: "disconnected", entryId: entry.id, address: entry.address } : { ...this.#staled(), supervision: "disconnected", checking: false });
      }
      return;
    }

    const active = this.#activity.active();
    if (switched) {
      this.#end();
      this.#failures = 0;
      this.#update({ ...EMPTY_VIEW, supervision: "paused", entryId: entry.id, address: entry.address });
    } else if (changed) {
      // The same Host, its record changed (its routes or keys, an identity, a credential): what
      // was seen was seen under the old one.
      this.#end();
      this.#update({ ...this.#staled(), checking: false });
    }

    if (!active) {
      // Back in the foreground, the routes are probed again.
      this.#route = null;
      if (this.#view.supervision !== "paused" || this.#controller !== null) {
        this.#end();
        this.#update({ ...this.#staled(), supervision: "paused", checking: false });
      }
      return;
    }
    if (switched || changed || this.#view.supervision !== "active") this.#begin();
  };

  /** The device's network changed: what was found over the old one ends with it, and the routes
   * are probed again. Nothing on the Host changes. */
  readonly #networkChanged = (): void => {
    if (!this.#started) return;
    this.#route = null;
    this.#directAt = null;
    this.#directSince = null;
    this.#directDelay = this.#timing.directFirst;
    this.#documentAt = null;
    this.#candidates.clear();
    if (this.#entry === null || this.#view.supervision !== "active") return;
    this.#end();
    this.#update({ ...this.#staled(), checking: false });
    this.#begin();
  };

  // Checks

  /** An authenticated read over the route `over` answered as this protocol never answers: the
   * credential is not sent over that route again until a check (asked for, or a new
   * generation's) finds it answered as it; another route reads as before. */
  #incompatibleAt(entry: HostEntry, value: CompatibilityValue, now: number, over: string | null): number {
    const found = current(value, now);
    if (over !== null) this.#withheld.add(over);
    else this.#reads = false;
    this.#incompatible.set(entry.id, found);
    this.#update({
      ...this.#staled(),
      compatibility: found,
      authorization: current(notSent(entry, "compatibility"), now),
    });
    return this.#timing.waiting;
  }

  /** The Host's version is not this App's, or cannot be read: the credential is kept and not sent,
   * and only `/hello` is asked again, so that an upgraded Host is found by itself. */
  #versions(entry: HostEntry, value: CompatibilityValue, now: number): number {
    this.#update({
      ...this.#staled(),
      link: reachable(now, this.#failures),
      compatibility: current(value, now),
      authorization: current(notSent(entry, "compatibility"), now),
    });
    return this.#timing.waiting;
  }

  /** A request that got no answer from the Host, or one not this protocol's. */
  #failed(entry: HostEntry, error: unknown, during: "identity" | "status" | "configs"): number | null {
    const now = this.#clock.now();
    const kind = error instanceof HostError ? error.kind : "unreachable";
    // What failed over the route taken gives it up: the next check probes every route.
    const over = this.#route;
    this.#route = null;

    // No version readable, or another (a Host changed since its /hello: refused before anything
    // ran, the credential unread).
    const versions = versionProblem(error);
    if (versions !== null) return this.#versions(entry, versions, now);
    if (NOT_THIS_PROTOCOL.has(kind)) {
      const value = unreadable(during);
      this.#update({ link: reachable(now, this.#failures) });
      if (during !== "identity") return this.#incompatibleAt(entry, value, now, over);
      this.#update({ ...this.#staled(), compatibility: current(value, now) });
      return this.#timing.waiting;
    }
    if (kind === "redirected") {
      // Not a failure to retry: the address itself, for the user to change.
      const detail = (error as HostError).message;
      this.#update({ ...this.#staled(), link: this.#link({ state: "redirected", reason: null, detail, checkedAt: now }) });
      return this.#timing.waiting;
    }
    if (kind === "untrusted") {
      // The address answers with a certificate neither the system trusts nor one the Host's
      // identity lists, as far as this platform can see: nothing it says is evidence, and
      // nothing is sent. Not a failure to retry.
      const shown = (error as HostError).detail.spki ?? null;
      this.#update({
        ...this.#staled(),
        link: { ...reachable(now, this.#failures), detail: null },
        transport: current({ state: "untrusted", key: shown, listed: null }, now),
        identity: current(unverified(entry, "transport"), now),
        authorization: current(notSent(entry, "transport"), now),
      });
      return this.#timing.waiting;
    }

    // A failure to retry, with backoff. One the Host or something before it answered (a server
    // error, a proxy refusing while the Host restarts, at /hello too) leaves it reachable.
    this.#failing = true;
    this.#failures += 1;
    const failures = this.#failures;
    const answered = error instanceof HostError && error.detail.status !== undefined;
    const link: Link =
      kind === "host_stopping"
        ? this.#link({ state: "stopping", reason: null, detail: null })
        : kind === "server" || answered
          ? this.#link({ state: "reachable", reason: "server", detail: null, lastReachableAt: now })
          : this.#link({
              state: "unreachable",
              reason: kind === "timeout" ? "timeout" : "network",
              detail: null,
            });
    this.#update({ ...this.#staled(), link: { ...link, checkedAt: now, failures } });
    return this.#backoff(failures);
  }

  /** Remove the credential the Host refused, and only that one; say what removing it did. */
  async #clear(entryId: string, requestId: string): Promise<void> {
    let cleanup: AuthorizationValue["cleanup"];
    try {
      const after = await this.#registry.clearCredential(entryId, requestId);
      cleanup = after.credential.state === "none" ? "cleared" : "superseded";
    } catch (error) {
      cleanup = error instanceof HostRegistryError ? (error.outcome ?? "unchanged") : "unknown";
    }

    const rejected = this.#rejected.get(entryId);
    if (rejected?.requestId !== requestId) return;
    if (cleanup === "superseded") {
      // Another credential was kept meanwhile, which began a new generation that reads with it.
      this.#rejected.delete(entryId);
      return;
    }
    rejected.cleanup = cleanup;
    const shown = this.#view.authorization;
    const showing = shown.freshness !== "unknown" && shown.value.state === "rejected";
    if (this.#entry?.id === entryId && showing) {
      this.#update({ authorization: { ...shown, value: { ...shown.value, cleanup } } });
    }
  }

  /** A 401: the credential is refused (the device was revoked on the Host). No authenticated
   * request follows it with that credential, and it is removed. */
  #unauthorized(entry: HostEntry, requestId: string): number {
    this.#reads = false;
    this.#rejected.set(entry.id, { requestId, cleanup: null });
    this.#update({
      ...this.#staled(),
      authorization: current(authorization("rejected", entry), this.#clock.now()),
    });
    void this.#clear(entry.id, requestId);
    return this.#timing.waiting;
  }

  /** Give up the route taken at `address` (on network `epoch`): tried after every other there,
   * and, with others to try, the next check at the backoff. */
  #givenUp(entry: HostEntry, address: string, epoch: number, delay: number | null): number | null {
    this.#routes.demote(address, epoch);
    this.#route = null;
    if (!entry.routes.some((route) => route.address !== address)) return delay;
    if (!this.#failing) {
      this.#failing = true;
      this.#failures += 1;
    }
    return Math.min(delay ?? Number.POSITIVE_INFINITY, this.#backoff(this.#failures));
  }

  /** The route taken at `address` (on network `epoch`) proved the identity, then failed with
   * `error` (`delay`: the next check's, as the failure has it). One that says something of the
   * route is tried after every other on that network; with others to try, the next check comes
   * at the backoff, not the wait for the user. */
  #routeFailed(entry: HostEntry, address: string, epoch: number, error: unknown, delay: number | null): number | null {
    return routeFailed(error) ? this.#givenUp(entry, address, epoch, delay) : delay;
  }

  /** No route proved the identity: the most telling failure shown, from its route. None tried
   * (offline with no route of this device, or a Host with no route at all): nothing is, until
   * the network or the saved Host changes. */
  #unreached(entry: HostEntry, error: unknown): number | null {
    if (!(error instanceof RoutesFailed)) return this.#identityFailed(entry, error);
    this.#route = null;
    const failure = mostTelling(error.failures);
    const now = this.#clock.now();
    // Nothing tried: no route at all; only a relay's this device has not allowed (waiting for
    // the person, never "offline": where this platform has no relay, said so); or offline.
    // Every route tried a relay's this platform cannot take: said so.
    const relayed = error.withheld.length > 0 && error.network !== "none";
    const unsupported = (failure === null && relayed && this.#transport?.seesKeys !== true) || (failure !== null && error.failures.every((one) => one.kind === "relay" && relayUnsupported(one.error)));
    if (failure === null || unsupported) {
      const reason = entry.routes.length === 0 ? "no_route" : unsupported ? "relay_unsupported" : relayed ? "relay_only" : "offline";
      const link = this.#link({ state: "unreachable", reason, detail: null, checkedAt: now });
      this.#update({ ...this.#staled(), link });
      return this.#timing.waiting;
    }
    this.#update({ address: failure.address, route: { address: failure.address, kind: failure.kind, network: error.network } });
    return this.#identityFailed(entry, failure.error);
  }

  /** What answered did not show the recorded identity: nothing is sent to it. */
  #identityFailed(entry: HostEntry, error: unknown, observedHostId: string | null = null): number | null {
    if (!(error instanceof IdentityError)) return this.#failed(entry, error, "identity");
    const now = this.#clock.now();
    const identity = error.problem === "identity" ? changedIdentity(entry, observedHostId) : unverified(entry, error.problem);
    this.#update({
      ...this.#staled(),
      link: reachable(now, this.#failures),
      identity: current(identity, now),
      authorization: current(notSent(entry, "identity"), now),
    });
    return this.#timing.waiting;
  }

  /**
   * The authenticated reads that failed, at once: the most telling decides. A 426 (the version
   * refused before the credential was looked at) first; a 401 from either stops it whatever
   * the other did (a timeout, say); a 403 next; then an answer not this protocol's; then none.
   */
  #refused(
    failed: readonly { readonly error: unknown; readonly during: "status" | "configs" }[],
    entry: HostEntry,
    held: HeldCredential,
  ): number | null {
    const { error, during } = [...failed].sort((a, b) => rank(a.error) - rank(b.error))[0]!;
    const kind = error instanceof HostError ? error.kind : null;
    if (kind === "unauthorized") return this.#unauthorized(entry, held.requestId);
    if (kind === "forbidden") {
      this.#reads = false;
      this.#update({
        ...this.#staled(),
        authorization: current(authorization("insufficient", entry), this.#clock.now()),
      });
      return this.#timing.waiting;
    }
    return this.#failed(entry, error, during);
  }

  /** What the status and configuration answers say; the next check's delay. */
  #read(
    entry: HostEntry,
    versions: Versions,
    status: HostStatus,
    configs: ConfigList | null,
    now: number,
  ): number {
    const view = this.#view;
    if (status.host_id !== entry.identity.hostId) {
      // Not the Host whose identity signed the challenge: nothing more is sent to it.
      this.#update({
        ...this.#staled(),
        identity: current(changedIdentity(entry, status.host_id), now),
        authorization: current(notSent(entry, "identity"), now),
      });
      return this.#timing.waiting;
    }
    // Answered as this protocol's: what was found not to be, at the reads answered now, no
    // longer holds.
    const known = this.#incompatible.get(entry.id);
    const where = known?.freshness === "unknown" ? null : known?.value.where;
    if (where === "status" || (where === "configs" && configs !== null)) this.#incompatible.delete(entry.id);
    const still = this.#incompatible.get(entry.id);

    // The same Host, started again: what it said before its restart no longer holds.
    const before = this.#starts.get(entry.id);
    const restarted =
      before !== undefined &&
      before.hostId === status.host_id &&
      before.startedAt !== status.started_at;
    this.#starts.set(entry.id, { hostId: status.host_id, startedAt: status.started_at });
    const restarts = restarted ? { count: view.restarts.count + 1, lastAt: now } : view.restarts;

    const previous = view.avatar.freshness === "unknown" ? null : view.avatar.value;
    const runChanged = previous?.run?.id !== status.avatar.run?.id;
    if (restarted || runChanged || previous?.restart_required !== status.avatar.restart_required) {
      this.#configsDue = true;
    }
    if (configs !== null && !restarted) {
      this.#configsDue = false;
      this.#configsAt = now;
    }

    const host = hostFacts(status);
    const unchanged =
      view.host.freshness !== "unknown" &&
      JSON.stringify(view.host.value) === JSON.stringify(host) &&
      JSON.stringify(previous) === JSON.stringify(status.avatar);
    this.#update({
      compatibility: still === undefined ? current(compatibilityOf(versions), now) : lastSeen(still),
      host: current(host, now),
      avatar: current(status.avatar, now),
      configs: configs === null || restarted ? lastSeen(view.configs) : current(configs, now),
      authorization: current(authorization(entry.local ? "owner" : "authorized", entry), now),
      restarts,
    });

    if (this.#configsDue) return 0;
    if (transitional(status)) {
      this.#stableDelay = this.#timing.stable;
      return this.#timing.transitional;
    }
    this.#stableDelay = unchanged
      ? Math.min(this.#timing.stableMax, Math.round(this.#stableDelay * 1.5))
      : this.#timing.stable;
    return this.#stableDelay;
  }

  /** Refuse, nothing sent, a request through `entryId`'s relay once this device no longer allows
   * it: read as it is now, right before each request goes (a probe's too), never as it was when
   * the routes were chosen. */
  #relayStill(entryId: string): void {
    const now = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
    if (now?.relayAllowed !== true) throw new HostError("forbidden", "This device does not connect to this Host through its relay", { code: "relay_not_allowed" });
  }

  /** A client for `entry`'s route `address`: through its relay, each request asking first whether
   * this device still allows it (`#relayStill`). */
  #client(entry: HostEntry, address: string): HostClient {
    const client = new HostClient({ baseUrl: address, transport: this.#transport!, timeouts: this.#timeouts, pin: pinOf(entry, address) });
    return routeKind(address) === "relay" ? client.guarded(() => this.#relayStill(entry.id)) : client;
  }

  /** Over a relay's route, its direct routes probed again once due (`directFirst`, doubling with
   * each failure up to `directMax`): the first that proves the identity, or null (none due, none
   * there, or none proved it). Nothing secret goes: what is then sent over it is the check's. */
  async #direct(entry: HostEntry, attempt: (address: string, signal: AbortSignal) => Promise<RouteReached>, signal: AbortSignal): Promise<Taken<RouteReached> | null> {
    const now = this.#clock.now();
    const direct = entry.routes.map((route) => route.address).filter((address) => routeKind(address) !== "relay");
    if (direct.length === 0 || this.#directAt === null || now < this.#directAt) return null;
    const network = this.#routes.network;
    const preferred = network === "none" ? null : (entry.preferred[network] ?? null);
    try {
      const found = await this.#routes.probe(direct, attempt, { preferred, signal });
      this.#directAt = null;
      this.#directSince = this.#clock.now();
      return found;
    } catch (error) {
      if (signal.aborted) throw error;
      this.#directDelay = Math.min(this.#timing.directMax, this.#directDelay * 2);
      this.#directAt = this.#clock.now() + this.#directDelay;
      return null;
    }
  }

  /** The route `taken` (of `kind`) served a check: over a relay's, its direct routes are due
   * again after the wait (doubled when a direct one taken back from it failed within
   * `directHold`); over a direct one that served `directHold`, the wait is back to its first. */
  #served(kind: Taken<unknown>["kind"]): void {
    const now = this.#clock.now();
    if (kind === "relay") {
      if (this.#directSince !== null && now - this.#directSince < this.#timing.directHold) {
        this.#directDelay = Math.min(this.#timing.directMax, this.#directDelay * 2);
      }
      this.#directSince = null;
      this.#directAt ??= now + this.#directDelay;
      return;
    }
    this.#directAt = null;
    if (this.#directSince !== null && now - this.#directSince >= this.#timing.directHold) {
      this.#directSince = null;
      this.#directDelay = this.#timing.directFirst;
    }
  }

  /** A route that reaches `entry` and proves its identity: the one taken, else every route
   * probed, the one preferred on this network first (services/hosts/host/connection/routes.ts); a relay's only
   * where this device allows it. For a check (`checking`), over a relay's route its direct ones
   * are probed again once due (`#direct`), and one that proves the identity taken instead. */
  async #probe(entry: HostEntry, expected: Expected, signal: AbortSignal, { checking = false }: { readonly checking?: boolean } = {}): Promise<Taken<RouteReached>> {
    const crypto = this.#crypto!;
    // A certificate nothing vouches for (another key than the one held to, say) is observed
    // (native), for a Host whose identity is known: what it says counts only once signed. A
    // relay's route is planned where this device allowed it when the probe began; each of its
    // requests asks again as it goes (`#client`).
    const observe = expected.identityKey !== null;
    const attempt = (address: string, probing: AbortSignal) => reachRoute(this.#client(entry, address), expected, crypto, () => this.#clock.now(), { observe, signal: probing });
    const relay = entry.relayAllowed;

    const taken = this.#route;
    if (taken !== null && entry.routes.some((route) => route.address === taken)) {
      if (checking && routeKind(taken) === "relay") {
        const direct = await this.#direct(entry, attempt, signal);
        if (direct !== null) return direct;
      }
      try {
        return await this.#routes.probe([taken], attempt, { signal, relay });
      } catch (error) {
        if (signal.aborted) throw error;
        this.#route = null; // Given up: every route, at once.
      }
    }
    const network = this.#routes.network;
    const preferred = network === "none" ? null : (entry.preferred[network] ?? null);
    return this.#routes.probe(entry.routes.map((route) => route.address), attempt, { preferred, signal, relay });
  }

  // Recovery

  /** The Host's document as its relay service keeps it (this device allowing its relay), read
   * no sooner than `documentEvery` after the last, verified by the saved identity, and what it
   * lists recorded as the Host's routes: the registry's change begins a check over them. A
   * failure changes nothing; it is read again later. */
  async #documentFromRelay(entry: HostEntry, generation: number, signal: AbortSignal): Promise<void> {
    const relay = relayOf(entry);
    const { identityKey } = entry.identity;
    const now = this.#clock.now();
    if (relay === null || identityKey === null || (this.#documentAt !== null && now - this.#documentAt < this.#timing.documentEvery)) return;
    this.#documentAt = now;
    try {
      this.#relayStill(entry.id); // As it is now, right before the read goes
      const answer = await relayDocument(this.#transport!, relay, this.#timeouts?.identity ?? DEFAULT_TIMEOUTS.identity, { signal });
      const { document } = await verifyDocument(answer, { identityKey, sequence: entry.identity.sequence }, this.#crypto!, this.#clock.now());
      if (generation !== this.#generation) return;
      await this.#registry.followDocument({ record: entry.id, identity: { identityKey, sequence: document.sequence }, listed: { routes: document.routes, tlsSpki: document.tls_spki } });
    } catch {
      // Kept as it was: none kept there, not this Host's, or not reached.
    }
  }

  /** An address announced on this network claiming the Host's host_id: its identity proved
   * there (its version, its document signed by the saved identity and no older than one seen, a
   * fresh challenge over that very connection), nothing secret sent; then what its document
   * lists recorded as the Host's routes, and the Host checked again over them. Another identity
   * answering there is final on this network; not reached (no answer, its document not read),
   * it is tried again after its backoff. A try canceled, or begun on another network, keeps
   * nothing. */
  async #tryCandidate(entry: HostEntry, address: string, key: string, epoch: number, generation: number, signal: AbortSignal): Promise<void> {
    const { identityKey, hostId } = entry.identity;
    if (identityKey === null || hostId === null) return;
    const stale = () => generation !== this.#generation || signal.aborted;
    const client = new HostClient({ baseUrl: address, transport: this.#transport!, timeouts: this.#timeouts, pin: null });
    try {
      const expected = { identityKey, sequence: entry.identity.sequence };
      const { reached } = await reachRoute(client, expected, this.#crypto!, () => this.#clock.now(), { observe: true, signal });
      await prove(reached.sending, { identityKey, hostId }, this.#crypto!, this.#newKey(32), { signal });
      if (stale()) return;
      const { document } = reached.verified;
      await this.#registry.followDocument({ record: entry.id, identity: { identityKey, sequence: document.sequence }, listed: { routes: document.routes, tlsSpki: document.tls_spki } });
    } catch (error) {
      this.#trying.delete(key);
      if (signal.aborted || this.#routes.current.epoch !== epoch) return;
      const mismatch = (error instanceof IdentityError && error.problem === "identity") || (error instanceof HostRegistryError && error.kind === "identity_changed");
      const failures = (this.#candidates.get(key)?.failures ?? 0) + 1;
      const wait = Math.min(this.#timing.candidateMax, this.#timing.candidateRetry * 2 ** (failures - 1));
      this.#candidates.set(key, { mismatch, failures, retryAt: this.#clock.now() + wait });
      // No longer being tried: its own backoff is waited for now (`#nearbyChanged` passes over
      // the candidates being tried), whatever the ordinary check's cadence.
      if (!mismatch && !stale()) this.#nearbyChanged(entry, generation);
      return;
    } finally {
      this.#trying.delete(key); // However it ended (a stale try too)
    }
    this.#candidates.delete(key);
    if (!stale()) this.refresh();
  }

  /** What this network announces changed, or a candidate's backoff ended: each address claiming
   * the Host's host_id, found, neither another identity's on this network nor waiting for its
   * backoff, is tried (`#tryCandidate`); the next backoff to end is waited for. */
  #nearbyChanged(entry: HostEntry, generation: number): void {
    const state = this.#nearby?.snapshot();
    const controller = this.#controller;
    const hostId = entry.identity.hostId;
    if (state?.step !== "browsing" || controller === null || generation !== this.#generation || hostId === null || this.#watch === null) return;
    const { epoch } = this.#routes.current;
    const now = this.#clock.now();
    let soonest = Number.POSITIVE_INFINITY;
    for (const found of state.found) {
      if (found.hostId !== hostId || found.address === null || found.resolution !== "resolved") continue;
      const key = candidateKey(hostId, epoch, found.address);
      const known = this.#candidates.get(key);
      if (this.#trying.has(key) || known?.mismatch === true) continue;
      if (known !== undefined && now < known.retryAt) {
        soonest = Math.min(soonest, known.retryAt);
        continue;
      }
      this.#trying.add(key);
      void this.#tryCandidate(entry, found.address, key, epoch, generation, controller.signal);
    }

    if (this.#candidateTimer !== null) this.#clock.clearTimeout(this.#candidateTimer);
    this.#candidateTimer = null;
    if (soonest === Number.POSITIVE_INFINITY) return;
    this.#candidateTimer = this.#clock.setTimeout(() => {
      this.#candidateTimer = null;
      this.#nearbyChanged(entry, generation);
    }, soonest - now);
  }

  /** Watch this network for the Host, `nearbyFor` from now (from the last failure, each one
   * extending it), until a check reaches it or the generation ends. */
  #watchNearby(entry: HostEntry, generation: number): void {
    const nearby = this.#nearby;
    if (nearby === null || nearby.snapshot().step === "unsupported" || entry.identity.hostId === null) return;
    if (this.#watchTimer !== null) this.#clock.clearTimeout(this.#watchTimer);
    this.#watchTimer = this.#clock.setTimeout(() => {
      this.#watchTimer = null;
      if (generation === this.#generation) this.#unwatch();
    }, this.#timing.nearbyFor);
    if (this.#watch === null) {
      const stop = nearby.watch();
      const unsubscribe = nearby.subscribe(() => this.#nearbyChanged(entry, generation));
      this.#watch = () => {
        unsubscribe();
        stop();
      };
    }
    // What is announced now, each check that failed: a candidate whose backoff ended, or one
    // forgotten by a refresh, is tried again without waiting for a new announcement.
    this.#nearbyChanged(entry, generation);
  }

  /** Every saved route failed (or none is left): where the Host is now, from its relay
   * service's copy of its document, then from this network's announcements (not on a cellular
   * network, whose announcements are none of the Host's; never offline). */
  async #recover(entry: HostEntry, generation: number, signal: AbortSignal): Promise<void> {
    const network = this.#routes.network;
    if (entry.local || network === "none" || entry.identity.state !== "confirmed") return;
    await this.#documentFromRelay(entry, generation, signal);
    if (generation !== this.#generation || network === "cellular") return;
    this.#watchNearby(entry, generation);
  }

  /**
   * One check of this computer's Host, over the desktop application's link (its local socket,
   * this user's own): its version and its identity's signed document as for any Host, then its
   * status and configurations, read with no credential (the link carries the access of the Host's
   * own user). No route is probed and no challenge asked: nothing secret goes.
   */
  async #checkLocal(entry: HostEntry, generation: number, signal: AbortSignal): Promise<number | null> {
    const fresh = () => generation === this.#generation;
    const link = this.#local;
    const crypto = this.#crypto;
    if (link === null || crypto === null) {
      this.#update({ link: { ...NO_LINK, state: "unsupported", checkedAt: this.#clock.now() } });
      return null;
    }
    const client = new HostClient({ baseUrl: THIS_COMPUTER, transport: link, timeouts: this.#timeouts, local: true });
    const expected = { identityKey: entry.identity.identityKey, sequence: entry.identity.sequence };
    let reached;
    try {
      reached = await reachLocal(client, expected, crypto, () => this.#clock.now(), { signal });
    } catch (error) {
      return fresh() ? this.#identityFailed(entry, error) : null;
    }
    if (!fresh()) return null;
    const { versions, verified } = reached;
    const { document } = verified;
    let now = this.#clock.now();
    this.#update({ address: THIS_COMPUTER, route: null, link: reachable(now, this.#failures) });

    const identity = verifiedIdentity(entry, document.host_id, entry.identity.fingerprint);
    const known = this.#incompatible.get(entry.id);
    const checked = {
      transport: current<TransportValue>({ state: "this_computer", key: null, listed: null }, now),
      identity: current(identity, now),
      compatibility: known !== undefined ? lastSeen(known) : current(compatibilityOf(versions), now),
    };
    if (identity.state !== "verified") {
      this.#update({ ...this.#staled(), ...checked, authorization: current(notSent(entry, "identity"), now) });
      return this.#timing.waiting;
    }
    this.#update(checked);
    if (document.sequence > entry.identity.sequence) {
      // A newer document: its sequence recorded (a failure changes nothing: the next records it).
      const { host_id: hostId, identity_key: identityKey } = document;
      const fingerprint = entry.identity.fingerprint ?? "";
      await this.#registry.saveLocal({ name: entry.name, identity: { hostId, identityKey, fingerprint, sequence: document.sequence } }).catch(() => undefined);
      if (!fresh()) return null;
    }

    if (!this.#reads) return this.#timing.waiting;
    const due = this.#configsDue || this.#configsAt === null || now - this.#configsAt >= this.#timing.configsEvery;
    const [status, configs] = await Promise.allSettled([client.status({ signal }), due ? client.configs({ signal }) : Promise.resolve(null)]);
    if (!fresh()) return null;
    now = this.#clock.now();
    if (status.status === "rejected" || configs.status === "rejected") {
      const failed = [
        ...(status.status === "rejected" ? [{ error: status.reason as unknown, during: "status" as const }] : []),
        ...(configs.status === "rejected" ? [{ error: configs.reason as unknown, during: "configs" as const }] : []),
      ];
      const { error, during } = [...failed].sort((a, b) => rank(a.error) - rank(b.error))[0]!;
      return this.#failed(entry, error, during);
    }
    return this.#read(entry, versions, status.value, configs.value, now);
  }

  /** One check; the delay until the next, or null for none. */
  async #check(entry: HostEntry, generation: number, signal: AbortSignal): Promise<number | null> {
    if (entry.local) return this.#checkLocal(entry, generation, signal);
    const fresh = () => generation === this.#generation;
    if (this.#transport === null || this.#crypto === null) {
      this.#update({ link: { ...NO_LINK, state: "unsupported", checkedAt: this.#clock.now() } });
      return null;
    }
    const crypto = this.#crypto;
    const expected = { identityKey: entry.identity.identityKey, sequence: entry.identity.sequence };

    // 1–2. A route, its version this App's, and over it the document its identity signed, asked
    // with nothing secret (`reachRoute`).
    let taken: Taken<RouteReached>;
    try {
      taken = await this.#probe(entry, expected, signal, { checking: true });
    } catch (error) {
      if (!fresh()) return null;
      const delay = this.#unreached(entry, error);
      if (error instanceof RoutesFailed) await this.#recover(entry, generation, signal);
      return fresh() ? delay : null;
    }
    if (!fresh()) return null;
    const { address, value } = taken;
    const { reached, versions } = value;
    this.#route = address;
    this.#served(taken.kind);
    // Reached: this network watched for it no more.
    this.#unwatch();
    let now = this.#clock.now();
    const compatibility = compatibilityOf(versions);
    this.#update({
      address,
      route: { address, kind: taken.kind, network: taken.network },
      link: reachable(now, this.#failures),
    });

    // Over what. Where keys are seen (native), the connection is held to the key the document
    // listed: pinned. Plain HTTP to another machine was refused before (`reachRoute`).
    const { verified } = reached;
    const { document } = verified;
    const trust: TransportValue = reached.held
      ? { state: "pinned", key: verified.spki, listed: true }
      : transportOf(address, verified, document.tls_spki);

    // Who: the recorded identity (or, not paired, the one that answered, shown only). An
    // authenticated read found not this protocol's stays so until that read is answered as
    // this protocol's: the public answers say nothing about it.
    const fingerprint = entry.identity.state === "confirmed" ? entry.identity.fingerprint : await fingerprintOf(document.identity_key, crypto);
    if (!fresh()) return null;
    const identity = verifiedIdentity(entry, document.host_id, fingerprint);
    const known = this.#incompatible.get(entry.id);
    const checked = {
      transport: current(trust, now),
      identity: current(identity, now),
      compatibility: known !== undefined ? lastSeen(known) : current(compatibility, now),
    };
    if (identity.state !== "verified") {
      this.#update({ ...this.#staled(), ...checked, authorization: current(notSent(entry, "identity"), now) });
      return this.#timing.waiting;
    }
    this.#update(checked);
    await recordReached(this.#registry, entry, address, reached, taken.network);
    if (!fresh()) return null;
    // Every request from here on, the challenge and each with the credential, over the key the
    // document listed (native), or to the origin it reached (a browser).
    const { sending } = reached;

    // 3. Its credential, read only now, and used only once confirmed. A refused one is never
    // sent again; none is not "refused". Reads given up (a 401, a 403, an answer not this
    // protocol's) wait for a refresh or a new generation.
    if (!this.#reads) return this.#timing.waiting;
    // Taken again though its reads were answered as no Host of this protocol answers them: given
    // up as a failed route, so that another, which may read, is tried; never kept as the one.
    if (this.#withheld.has(address)) return this.#givenUp(entry, address, taken.epoch, this.#timing.waiting);
    let held: HeldCredential | null;
    try {
      held = await this.#registry.credential(entry.id);
    } catch (error) {
      if (!fresh()) return null;
      if (error instanceof HostRegistryError && error.kind === "identity_changed") {
        this.#update({ ...this.#staled(), ...checked, authorization: current(notSent(entry, "identity"), now) });
        return this.#timing.waiting;
      }
      const storage = (error instanceof HostRegistryError && error.storage) || "read_failed";
      this.#update({
        ...this.#staled(),
        ...checked,
        authorization: current(authorization("storage_failed", entry, { storage }), now),
      });
      return this.#timing.waiting;
    }
    if (!fresh()) return null;
    const rejected = this.#rejected.get(entry.id);
    if (held !== null && rejected !== undefined && rejected.requestId !== held.requestId) {
      this.#rejected.delete(entry.id);
    }
    const refused = this.#rejected.get(entry.id);
    if (held === null || held.stage !== "confirmed" || refused !== undefined) {
      const value =
        refused !== undefined
          ? authorization("rejected", entry, { cleanup: refused.cleanup })
          : held !== null
            ? authorization("pairing", entry)
            : authorization("unpaired", entry);
      this.#update({ ...this.#staled(), ...checked, authorization: current(value, now) });
      return this.#timing.waiting;
    }

    // The identity, proved over this very connection right before the credential goes on it.
    try {
      await prove(sending, held, crypto, this.#newKey(32), { signal });
    } catch (error) {
      return fresh() ? this.#routeFailed(entry, address, taken.epoch, error, this.#identityFailed(entry, error, document.host_id)) : null;
    }
    if (!fresh()) return null;

    // What it says: the status, and the configurations when due, read at once.
    const authorized = sending.withCredential(held.credential);
    const due =
      this.#configsDue ||
      this.#configsAt === null ||
      now - this.#configsAt >= this.#timing.configsEvery;
    const [status, configs] = await Promise.allSettled([
      authorized.status({ signal }),
      due ? authorized.configs({ signal }) : Promise.resolve(null),
    ]);
    if (!fresh()) return null;
    now = this.#clock.now();
    const failed = [
      ...(status.status === "rejected" ? [{ error: status.reason, during: "status" as const }] : []),
      ...(configs.status === "rejected" ? [{ error: configs.reason, during: "configs" as const }] : []),
    ];
    if (status.status === "rejected" || configs.status === "rejected") {
      const telling = [...failed].sort((a, b) => rank(a.error) - rank(b.error))[0]!.error;
      return this.#routeFailed(entry, address, taken.epoch, telling, this.#refused(failed, entry, held));
    }
    if (status.value.host_id === entry.identity.hostId) this.#routes.restore(address, taken.epoch); // It served
    return this.#read(entry, versions, status.value, configs.value, now);
  }

  // Operations

  /**
   * One operation on this Host with this device's credential (Devices & access: inviting,
   * deciding, revoking), over the route checks take (else every route, probed as a check
   * probes them), its identity shown by its signed document and proved over that very connection
   * right before the credential goes on it, as for a check. Sent once: never again over another
   * route, whatever became of it (its caller reads that). This computer's Host is never operated
   * from here: its owner's changes go through the desktop application's own window. Over a
   * relay's route, this device's permission is read again after each wait and right before each
   * request goes (the challenge, each of `work`'s): withdrawn meanwhile, what is not sent yet is
   * refused (`relay_not_allowed`), nothing sent; one already sent keeps its outcome.
   */
  async operate<T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, { signal }: { readonly signal?: AbortSignal } = {}): Promise<T> {
    const entry = this.#entry;
    if (entry === null) throw new HostError("not_found", "No Host is supervised here");
    if (entry.local) throw new HostError("forbidden", "This computer's Host is managed in its own window", { code: "owner_window" });
    // Disconnected here: nothing is sent; what is held stays held, checked once it is connected.
    if (entry.disconnected) throw new HostError("unreachable", "This Host is disconnected on this device", { code: "disconnected" });
    if (this.#transport === null || this.#crypto === null) throw new HostError("unreachable", "This platform has no Host transport yet");
    if (entry.identity.identityKey === null) throw new HostError("unauthorized", "This Host's identity is not saved here", { code: "not_paired" });
    const own = signal ?? new AbortController().signal;
    const expected = { identityKey: entry.identity.identityKey, sequence: entry.identity.sequence };
    // Disconnected (or forgotten) while it went on: what is not sent yet never is. Checked after
    // each wait, the last right before the change goes; one already sent keeps its own outcome.
    let relayed = false;
    const stillConnected = (): void => {
      const now = this.#registry.snapshot().hosts.find((host) => host.id === entry.id);
      if (now === undefined) throw new HostError("not_found", "This Host is no longer saved here");
      if (now.disconnected) throw new HostError("unreachable", "This Host is disconnected on this device", { code: "disconnected" });
      if (relayed && !now.relayAllowed) throw new HostError("forbidden", "This device no longer connects to this Host through its relay", { code: "relay_not_allowed" });
    };
    let taken: Taken<RouteReached>;
    try {
      taken = await this.#probe(entry, expected, own);
    } catch (error) {
      throw error instanceof RoutesFailed ? (mostTelling(error.failures)?.error ?? error) : error;
    }
    relayed = taken.kind === "relay";
    stillConnected();
    const held = await this.#registry.credential(entry.id);
    if (held === null || held.stage !== "confirmed") throw new HostError("unauthorized", "This device holds no access to this Host", { code: "not_paired" });
    stillConnected();
    // Over a relay's, each request asks first whether it still may go that way.
    const reached = taken.value.reached.sending;
    const sending = relayed ? reached.guarded(stillConnected) : reached;
    await prove(sending, held, this.#crypto, this.#newKey(32), { signal: own });
    stillConnected();
    return work(sending.withCredential(held.credential), own);
  }

  /**
   * Whether this Host is reached now over its one route `address` (remote access's check, log
   * §110): its version, its signed document over that route's own connection (a certificate
   * nothing vouches for observed, as for any check), and a fresh challenge proved over that very
   * connection. Nothing secret is sent and nothing recorded: a read, whatever it finds. Whether
   * it reached the Host (else the failure's kind), on the network the device reported when it
   * began; `changed`: the device's network changed meanwhile (its epoch: there and back again
   * counts), so it says nothing of either. Throws only when nothing could be tried (no Host, a
   * Host disconnected here, no transport, a relay's route this device does not allow) or the
   * caller canceled it.
   */
  async reachOver(address: string, { signal }: { readonly signal?: AbortSignal } = {}): Promise<ReachedOver> {
    const entry = this.#entry;
    if (entry === null) throw new HostError("not_found", "No Host is supervised here");
    if (entry.local) throw new HostError("forbidden", "This computer's Host is reached over its own link", { code: "owner_window" });
    if (entry.disconnected) throw new HostError("unreachable", "This Host is disconnected on this device", { code: "disconnected" });
    if (this.#transport === null || this.#crypto === null) throw new HostError("unreachable", "This platform has no Host transport yet");
    const { identityKey, hostId } = entry.identity;
    if (identityKey === null || hostId === null) throw new HostError("unauthorized", "This Host's identity is not saved here", { code: "not_paired" });
    // A relay's route only where this device allows it for this Host: else nothing is tried.
    if (routeKind(address) === "relay" && !entry.relayAllowed) throw new HostError("forbidden", "This device does not connect to this Host through its relay", { code: "relay_not_allowed" });

    const { kind: network, epoch } = this.#routes.current;
    const client = this.#client(entry, address);
    const expected = { identityKey, sequence: entry.identity.sequence };
    let problem: string | null = null;
    try {
      const { reached } = await reachRoute(client, expected, this.#crypto, () => this.#clock.now(), { observe: true, signal });
      await prove(reached.sending, { identityKey, hostId }, this.#crypto, this.#newKey(32), { signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      problem = error instanceof HostError ? (error.detail.code ?? error.kind) : error instanceof IdentityError ? "identity" : "failed";
    }
    return { network, changed: this.#routes.current.epoch !== epoch, reached: problem === null, problem };
  }

  // Lifecycle

  /** Check again now: after the user asked, the reads given up (a 401, a 403) included. A
   * check under way finishes first. */
  refresh(): void {
    if (!this.#started || this.#view.supervision !== "active") return;
    // Asked again: every address announced for the Host is verified again.
    this.#candidates.clear();
    this.#reads = true;
    this.#withheld.clear();
    this.#configsDue = true;
    if (this.#timer !== null) {
      this.#clock.clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#runCycle();
  }

  /** Supervise the registry's chosen Host, and whichever it chooses next. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#unsubscribe = [
      this.#registry.subscribe(this.#retarget),
      this.#activity.subscribe(this.#retarget),
      this.#network.subscribe(this.#networkChanged),
    ];
    this.#retarget();
  }

  /**
   * Stop supervising: requests aborted, timer cleared, subscriptions removed. Resolves once the
   * check under way has ended; what it still gets is dropped. Nothing on the Host stops.
   */
  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    this.#unsubscribe.forEach((unsubscribe) => unsubscribe());
    this.#unsubscribe = [];
    const cycle = this.#cycle;
    this.#end();
    this.#entry = null;
    this.#key = null;
    this.#route = null;
    this.#update({
      ...this.#staled(),
      supervision: "stopped",
      checking: false,
      link: this.#link({ nextCheckAt: null }),
    });
    await cycle;
  }
}
