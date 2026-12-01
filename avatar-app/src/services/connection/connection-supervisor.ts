/**
 * Supervision of the connection to the Host chosen in the registry: who answers at its address,
 * whether to trust it, whether to send it this device's credential, and what it then says,
 * checked again and again for as long as the App is in use (plan §13.10, §13.14 step 4).
 *
 * Every check runs in order and stops at the first thing that fails:
 *
 * 1. `GET /hello`, with nothing secret: is the address reachable, and is the Host's release
 *    version and protocol revision this App's. Another, or none readable, ends the check: the
 *    credential is kept, never sent, and only `/hello` is asked again, at the waiting cadence.
 * 2. `GET /api/host/identity`, with nothing secret: the Host's document, signed by the
 *    recorded identity key, valid now, no older than one seen, and over a pinned connection
 *    listing the TLS key it presented (log §42.2). A certificate nothing vouches for is
 *    observed (native only): a Host that changed its TLS key is followed when its identity
 *    signs a document listing the new one; its address can change the same way. A newer
 *    document's sequence and keys are recorded.
 * 3. Only then is the credential read from the registry, and only a confirmed one is used:
 *    a fresh challenge the identity signs, bound to this connection, then at once
 *    `GET /api/host/status` (the Host, its Avatar, its operations, when it started) and, when
 *    due, `GET /api/configs`.
 *
 * So every authenticated request follows, in the same check, a proof of the identity over the
 * connection it goes on.
 *
 * Ownership. Supervising one Host is one generation: its `AbortController`, its one timer and
 * its one check in flight. Stopping, choosing another Host, a change of the Host's record and
 * the App going to the background end the generation: its requests are aborted, its timer
 * cleared, and whatever it still receives is dropped. Checks never overlap: `refresh` during
 * one runs another after it.
 *
 * Cadence. Each 1 s while the Avatar or an operation is between states, each 5 s otherwise,
 * slowing to 30 s while nothing changes; after a failure, backoff from 1 s to 60 s with
 * jitter; each 60 s (identity only) while waiting for the user: an identity not shown, no
 * credential, a credential refused. Nothing runs in the background.
 *
 * It only reads, and records what the Host's identity signed. It never sends a start, stop,
 * save or any other change, so reconnecting never replays one, and stopping supervision or
 * switching Hosts stops nothing on a Host.
 */
import type { AppActivity } from "../../platform/activity";
import { systemClock, type Clock } from "../../platform/clock";
import type { PlatformCrypto } from "../../platform/crypto";
import type { HttpTransport } from "../../platform/http";
import { HostError, fingerprintOf, type ConfigList, type HostStatus, type Versions, versionsOf } from "../../protocol";
import { HostClient, type HelloProbe, type Timeouts } from "../hosts/host-client";
import { HostRegistryError, type BorrowedRegistry, type HeldCredential, type HostEntry } from "../hosts/host-registry";
import { IdentityError, bound, keyed, observeIdentity, prove, verifyIdentity, type Verified } from "../hosts/verify";
import {
  EMPTY_VIEW,
  NOT_THIS_PROTOCOL,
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
}

export const DEFAULT_TIMING: SupervisorTiming = {
  transitional: 1_000,
  stable: 5_000,
  stableMax: 30_000,
  backoffBase: 1_000,
  backoffMax: 60_000,
  waiting: 60_000,
  configsEvery: 60_000,
};

const ALWAYS_ACTIVE: AppActivity = { active: () => true, subscribe: () => () => undefined };

/** Supervision as screens borrow it from the App's runtime: they read and refresh it, and
 * never start or stop it (the runtime does). */
export type BorrowedSupervisor = Omit<ConnectionSupervisor, "start" | "stop">;

export interface ConnectionSupervisorOptions {
  readonly registry: BorrowedRegistry;
  /** The Host transport, borrowed from the App's runtime; null where the platform has none. */
  readonly transport: HttpTransport | null;
  /** The platform's cryptography: null where it has none, and then nothing is sent. */
  readonly crypto: PlatformCrypto | null;
  /** `bytes` random bytes, base64url: each challenge's nonce. */
  readonly newKey: (bytes: number) => string;
  readonly clock?: Clock;
  readonly activity?: AppActivity;
  /** In [0, 1): spreads the retries of many Apps apart. */
  readonly random?: () => number;
  readonly timing?: Partial<SupervisorTiming>;
  readonly timeouts?: Partial<Timeouts>;
}

/** What of the chosen Host's record a connection depends on: when it changes, so does the
 * connection. */
function targetKey(entry: HostEntry): string {
  // Not the document's sequence: recording a newer one changes nothing of the connection.
  return JSON.stringify([
    entry.id,
    entry.address,
    entry.identity.state,
    entry.identity.identityKey,
    entry.credential.state,
    entry.credential.stage,
    entry.credential.generation,
    entry.transport?.kind ?? null,
    entry.transport?.pins[0] ?? null,
  ]);
}

/** The key a connection to `entry` is pinned to: the first its record lists. */
function pinOf(entry: HostEntry): string | null {
  return entry.transport?.kind === "pinned" ? (entry.transport.pins[0] ?? null) : null;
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
  readonly #transport: HttpTransport | null;
  readonly #crypto: PlatformCrypto | null;
  readonly #newKey: (bytes: number) => string;
  readonly #clock: Clock;
  readonly #activity: AppActivity;
  readonly #random: () => number;
  readonly #timing: SupervisorTiming;
  readonly #timeouts: Partial<Timeouts> | undefined;

  // The view, and who listens to it.
  #view: ConnectionView = EMPTY_VIEW;
  readonly #listeners = new Set<() => void>();

  // Whether it supervises, and the chosen Host as the registry has it.
  #started = false;
  #unsubscribe: (() => void)[] = [];
  #entry: HostEntry | null = null;
  #key: string | null = null;

  // The current generation, and all it owns: requests, a timer, a check in flight.
  #generation = 0;
  #controller: AbortController | null = null;
  #timer: unknown = null;
  #cycle: Promise<void> | null = null;
  #again = false;
  #reads = true;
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

  constructor(options: ConnectionSupervisorOptions) {
    this.#registry = options.registry;
    this.#transport = options.transport;
    this.#crypto = options.crypto;
    this.#newKey = options.newKey;
    this.#clock = options.clock ?? systemClock;
    this.#activity = options.activity ?? ALWAYS_ACTIVE;
    this.#random = options.random ?? Math.random;
    this.#timing = { ...DEFAULT_TIMING, ...options.timing };
    this.#timeouts = options.timeouts;
    this.#stableDelay = this.#timing.stable;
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
    this.#view = { ...this.#view, ...change };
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

  /** End the current generation: abort its requests, clear its timer, drop what it still gets. */
  #end(): void {
    this.#generation += 1;
    this.#controller?.abort();
    this.#controller = null;
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#cycle = null;
    this.#again = false;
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

  #cycleDone(generation: number, delay: number | null): void {
    if (generation !== this.#generation) return;
    this.#cycle = null;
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
    this.#update({ checking: true, link: this.#link({ nextCheckAt: null }) });
    this.#cycle = this.#check(entry, generation, controller.signal).then(
      (delay) => this.#cycleDone(generation, delay),
      // Not a failure of the Host's (those are handled): try again later, as after one.
      () => {
        this.#failing = true;
        this.#failures += 1;
        this.#cycleDone(generation, this.#backoff(this.#failures));
      },
    );
  }

  #begin(): void {
    this.#end();
    this.#controller = new AbortController();
    this.#reads = true;
    this.#stableDelay = this.#timing.stable;
    this.#configsDue = true;
    this.#update({ supervision: "active" });
    this.#runCycle();
  }

  /** Follow the registry's chosen Host and the App's activity. */
  readonly #retarget = (): void => {
    if (!this.#started) return;
    const snapshot = this.#registry.snapshot();
    const ready = snapshot.state === "ready";
    const entry = (ready && snapshot.hosts.find((host) => host.id === snapshot.selectedId)) || null;
    const key = entry === null ? null : targetKey(entry);
    const switched = entry?.id !== this.#entry?.id;
    const changed = key !== this.#key;
    const moved = !switched && entry !== null && entry.address !== this.#entry?.address;
    this.#entry = entry;
    this.#key = key;

    if (entry === null) {
      if (switched || this.#view.supervision !== "idle") {
        this.#end();
        this.#update({ ...EMPTY_VIEW, supervision: "idle" });
      }
      return;
    }

    const active = this.#activity.active();
    if (switched) {
      this.#end();
      this.#failures = 0;
      this.#update({ ...EMPTY_VIEW, supervision: "paused", entryId: entry.id, address: entry.address });
    } else if (changed) {
      // The same Host, its record changed (an address, an identity, a credential): what was seen
      // was seen under the old one.
      this.#end();
      this.#update({
        ...this.#staled(),
        address: entry.address,
        checking: false,
        ...(moved ? { link: NO_LINK } : {}),
      });
    }

    if (!active) {
      if (this.#view.supervision !== "paused" || this.#controller !== null) {
        this.#end();
        this.#update({ ...this.#staled(), supervision: "paused", checking: false });
      }
      return;
    }
    if (switched || changed || this.#view.supervision !== "active") this.#begin();
  };

  // Checks

  /** An authenticated read answered as this protocol never answers: the credential is not sent to
   * it again until a check (asked for, or a new generation's) finds it answered as it. */
  #incompatibleAt(entry: HostEntry, value: CompatibilityValue, now: number): number {
    const found = current(value, now);
    this.#reads = false;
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
  #failed(entry: HostEntry, error: unknown, during: "hello" | "identity" | "status" | "configs"): number | null {
    const now = this.#clock.now();
    const kind = error instanceof HostError ? error.kind : "unreachable";

    // No version readable, or another (a Host changed since its /hello: refused before anything
    // ran, the credential unread).
    const versions = versionProblem(error);
    if (versions !== null) return this.#versions(entry, versions, now);
    if (during !== "hello" && NOT_THIS_PROTOCOL.has(kind)) {
      const value = unreadable(during);
      this.#update({ link: reachable(now, this.#failures) });
      if (during !== "identity") return this.#incompatibleAt(entry, value, now);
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
      authorization: current(authorization("authorized", entry), now),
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

  /**
   * Record what the verified document says that the record does not: a newer sequence, the
   * TLS keys it lists, how this connection is trusted. Recording another first pin changes the
   * connection, which begins a new generation; a failure to record changes nothing here.
   */
  async #record(entry: HostEntry, verified: Verified, kind: "system" | "pinned" | "loopback"): Promise<void> {
    const { document, spki } = verified;
    const pins = kind === "pinned" && spki !== null ? [spki, ...document.tls_spki.filter((pin) => pin !== spki)] : [];
    const same =
      entry.identity.sequence === document.sequence &&
      entry.transport?.kind === kind &&
      JSON.stringify(entry.transport.pins) === JSON.stringify(pins);
    if (same || entry.identity.fingerprint === null) return;
    try {
      await this.#registry.confirmIdentity({
        address: entry.address,
        record: entry.id,
        identity: {
          hostId: document.host_id,
          identityKey: document.identity_key,
          fingerprint: entry.identity.fingerprint,
          sequence: document.sequence,
        },
        trust: { kind, pins },
      });
    } catch {
      // Kept as it was: the next check records it again.
    }
  }

  /** One check; the delay until the next, or null for none. */
  async #check(entry: HostEntry, generation: number, signal: AbortSignal): Promise<number | null> {
    const fresh = () => generation === this.#generation;
    if (this.#transport === null || this.#crypto === null) {
      this.#update({ link: { ...NO_LINK, state: "unsupported", checkedAt: this.#clock.now() } });
      return null;
    }
    const crypto = this.#crypto;
    const client = new HostClient({
      baseUrl: entry.address,
      transport: this.#transport,
      timeouts: this.#timeouts,
      pin: pinOf(entry),
    });

    // A certificate nothing vouches for (another key than the one pinned, say) is observed
    // (native), for a Host whose identity is known: what it says counts only once signed.
    const expected = { identityKey: entry.identity.identityKey, sequence: entry.identity.sequence };
    const observable = (error: unknown) =>
      error instanceof HostError && error.kind === "untrusted" && expected.identityKey !== null && this.#transport?.observe !== undefined;

    // 1. The Host's version, asked with nothing secret: this App's, or nothing more is sent.
    let hello: HelloProbe | null = null;
    try {
      hello = await client.hello({ signal });
    } catch (error) {
      if (!observable(error)) return fresh() ? this.#failed(entry, error, "hello") : null;
    }
    if (!fresh()) return null;
    let now = this.#clock.now();
    // Observed, the version is the one the identity's document signs (an `/api/` request of
    // another version is refused before anything else).
    let versions = hello === null ? null : versionsOf(hello.hello);
    if (versions !== null) {
      const found = compatibilityOf(versions);
      if (found.state !== "compatible") return this.#versions(entry, found, now);
      this.#update({ link: reachable(now, this.#failures) });
    }

    // 2. Who answers: the document its identity signed, asked with nothing secret.
    let verified: Verified;
    let observed = false;
    try {
      try {
        if (hello === null) throw new HostError("untrusted", "Observed from the start");
        verified = await verifyIdentity(client, expected, crypto, this.#clock.now(), { signal });
      } catch (error) {
        if (!observable(error) || !fresh()) throw error;
        verified = await observeIdentity(client, expected, crypto, this.#clock.now(), { signal });
        observed = true;
      }
    } catch (error) {
      return fresh() ? this.#identityFailed(entry, error) : null;
    }
    if (!fresh()) return null;
    now = this.#clock.now();
    versions ??= { version: verified.document.version, protocol: verified.document.protocol };
    const compatibility = compatibilityOf(versions);
    if (compatibility.state !== "compatible") return this.#versions(entry, compatibility, now);

    // Over what. An answer over an untrusted transport is no evidence of who answered. Where
    // keys are seen (native), the connection is held to the key the document listed: pinned.
    const { document } = verified;
    const keyHeld = observed || keyed(client);
    const trust: TransportValue = keyHeld
      ? { state: "pinned", key: verified.spki, listed: true }
      : transportOf(entry.address, verified, document.tls_spki);
    if (trust.state === "untrusted") {
      this.#update({
        ...this.#staled(),
        transport: current(trust, now),
        identity: current(unverified(entry, "transport"), now),
        authorization: current(notSent(entry, "transport"), now),
      });
      return this.#timing.waiting;
    }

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
    const kind = trust.state === "pinned" ? "pinned" : trust.state === "system_trusted" ? "system" : "loopback";
    await this.#record(entry, verified, kind);
    if (!fresh()) return null;
    // Every request from here on, the challenge and each with the credential, over the key the
    // document listed (native), or to the origin it reached (a browser).
    const sending = bound(client, verified);

    // 3. Its credential, read only now, and used only once confirmed. A refused one is never
    // sent again; none is not "refused". Reads given up (a 401, a 403, an answer not this
    // protocol's) wait for a refresh or a new generation.
    if (!this.#reads) return this.#timing.waiting;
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
      return fresh() ? this.#identityFailed(entry, error, document.host_id) : null;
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
      return this.#refused(failed, entry, held);
    }
    return this.#read(entry, versions, status.value, configs.value, now);
  }

  // Lifecycle

  /** Check again now: after the user asked, the reads given up (a 401, a 403) included. A
   * check under way finishes first. */
  refresh(): void {
    if (!this.#started || this.#view.supervision !== "active") return;
    this.#reads = true;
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
    this.#update({
      ...this.#staled(),
      supervision: "stopped",
      checking: false,
      link: this.#link({ nextCheckAt: null }),
    });
    await cycle;
  }
}
