/**
 * Pairing this device with a Host (plan §13.10, §13.17; Figma Setup C19–C26, D03, E03): check the
 * address, confirm the target, ask for access, wait for the Host's user to approve, keep the
 * token once, and hand the Host to connection supervision.
 *
 * 1. Checking: the Host's version, then who answers at the address, asked without anything
 *    secret. Its release version and protocol revision must be this App's (`GET /hello`), else
 *    nothing more is sent. Its transport must be trusted: HTTPS the system trusts, the key the
 *    invitation names (or the user confirmed), or plain HTTP on this machine. Then the Host
 *    there must be the one the invitation names.
 * 2. Confirming: the user sees the address, how its transport is trusted, the Host's identity
 *    (a public `host_id`: not a cryptographic proof) and the access asked for.
 * 3. Requesting: one `POST /api/pairing/requests`, never sent again on its own: if its answer
 *    is lost, the user asks again.
 * 4. Waiting: the request, polled each 2 s while the App is in use, until the Host's user decides
 *    or it ends; the Host's version confirmed first in each wait (after a restart too), and its
 *    key not sent while the Host is another version's. Stopping the wait stops it here only: the Host keeps the request until it
 *    expires, is rejected or is invalidated, and the device key kept for it lets the App wait
 *    again, after a restart too.
 * 5. Keeping: the token, given once, goes to the secret store with the access granted; then the
 *    Host is chosen, and supervision takes it over. When the store fails, the token is held in
 *    memory for another try; once it is gone, only pairing again gets another.
 *
 * One pairing at a time, its own generation: whatever is started for it (requests, a timer)
 * ends with it, and what an ended one still receives is dropped. Disconnecting or stopping
 * stops nothing on the Host.
 */
import type { AppActivity } from "../../platform/activity";
import { systemClock, type Clock } from "../../platform/clock";
import type { HttpTransport } from "../../platform/http";
import type { SecretPersistence, StorageFailure, StorageOutcome } from "../../platform/storage/types";
import { DeviceKey, DeviceToken, normalizeHostAddress } from "../../protocol";
import { HostError, type MadeRequest, type Scope, versionsOf } from "../../protocol";
import {
  NOT_THIS_PROTOCOL,
  compatibilityOf,
  transportOf,
  unreadable,
  versionProblem,
  type CompatibilityValue,
  type TransportValue,
} from "../connection/connection-view";
import { HostClient, type IdentityProbe, type PairingProgress, type Timeouts } from "../hosts/host-client";
import { HostRegistryError, type BorrowedRegistry, type HostEntry } from "../hosts/host-registry";

/** What the first management connection asks for: the plan's (§13.10), never `pair`. */
export const PAIRING_SCOPES: readonly Scope[] = ["manage"];

const POLL_MS = 2_000;
const POLL_MAX_MS = 30_000;

/** Where to pair, and what to expect there: from an invitation, or entered by hand. */
export interface PairingTarget {
  readonly address: string;
  readonly code: string;
  /** From an invitation: the Host it names, and the key of the certificate it serves itself. */
  readonly expected: {
    readonly hostId: string;
    readonly fingerprint: string;
    readonly spki: string | null;
    readonly expiresAt: number;
  } | null;
  /** The name the Host's user sees beside the request. */
  readonly deviceName: string;
  /** Web: for this browser session (the default), or remembered by the user's choice. */
  readonly persistence: SecretPersistence;
}

export interface FoundHost {
  readonly hostId: string;
  readonly fingerprint: string;
  readonly version: string;
}

export interface PendingRequest {
  readonly entryId: string;
  readonly requestId: string;
  /** The fingerprint of this device's key, computed here, to compare with the Host's screen. */
  readonly fingerprint: string | null;
  readonly expiresAt: number | null;
  readonly scopes: readonly Scope[];
  readonly deviceName: string;
  /** Whether the request is kept in the secret store, so a restart can wait for it again. */
  readonly resumable: boolean;
}

/**
 * Each step of a pairing, as the screens show it. `checking`, `requesting`, `waiting` and
 * `saving` are under way; the rest wait for the user.
 */
export type PairingStep =
  | { readonly step: "idle" }
  | { readonly step: "checking"; readonly target: PairingTarget }
  | { readonly step: "invitation_expired"; readonly target: PairingTarget }
  | {
      readonly step: "unreachable";
      /** `server`: something answered, with an error (the Host failing or restarting, a proxy
       * before it): nothing was sent, and checking again may find it. `unsupported`: this build
       * of the App has no Host transport (iOS without its module). */
      readonly reason: "network" | "timeout" | "server" | "unsupported";
      readonly target: PairingTarget;
    }
  | { readonly step: "redirected"; readonly detail: string; readonly target: PairingTarget }
  | {
      readonly step: "untrusted";
      /** The key of the certificate the address showed, when it could be read. */
      readonly shown: string | null;
      /** The key the invitation named: one that does not match is never trusted here. */
      readonly expected: string | null;
      readonly target: PairingTarget;
    }
  /** The Host's release version or protocol revision is not this App's, or cannot be read:
   * nothing but `/hello` was sent. */
  | { readonly step: "incompatible"; readonly compatibility: CompatibilityValue; readonly target: PairingTarget }
  | {
      readonly step: "not_this_host";
      readonly expected: string;
      readonly found: string;
      readonly target: PairingTarget;
    }
  | {
      readonly step: "confirm";
      readonly target: PairingTarget;
      readonly host: FoundHost;
      readonly transport: TransportValue;
      readonly scopes: readonly Scope[];
    }
  | { readonly step: "requesting"; readonly target: PairingTarget }
  | {
      readonly step: "not_requested";
      /** `wrong_code`, `no_code` (expired, used or replaced), `refused` (invalid), `storage`
       * (this device could not keep what the request needs: nothing was sent) or `unknown` (no
       * answer came: the request may exist; nothing is sent again on its own). */
      readonly reason: "wrong_code" | "no_code" | "refused" | "storage" | "saved_changed" | "unknown";
      readonly target: PairingTarget;
    }
  | {
      readonly step: "waiting";
      readonly request: PendingRequest;
      readonly interrupted: boolean;
      /** The Host's version found not this App's while waiting: its key is not sent until it is. */
      readonly compatibility: CompatibilityValue | null;
    }
  | { readonly step: "stopped"; readonly request: PendingRequest }
  | { readonly step: "rejected" | "expired" | "invalidated" | "token_lost"; readonly entryId: string }
  /** Closing could not confirm that the token given was kept (its save's outcome unknown, and
   * this device's storage unreadable): the next run checks this device before deciding. */
  | { readonly step: "save_unknown"; readonly entryId: string }
  | { readonly step: "saving"; readonly entryId: string }
  /** The saved Host was changed (another address, Host or key) while its request waited: the
   * token given for the old one is not kept for it. */
  | { readonly step: "target_changed"; readonly entryId: string }
  | {
      readonly step: "saved";
      readonly entryId: string;
      readonly scopes: readonly Scope[];
      readonly persistence: SecretPersistence | null;
    }
  | {
      readonly step: "save_failed";
      readonly entryId: string;
      readonly storage: StorageFailure | null;
      readonly outcome: StorageOutcome | null;
    };

/**
 * Closing could not keep a token the Host gave (one more try included), and the Host gives a
 * token once. `lost`: it is not kept; this device must pair again (until the Host's user
 * revokes it there, the Host lists it as paired). `unknown`: its save's outcome is unknown and
 * this device's storage could not be read, so it may be kept after all. Either way the request
 * stays kept: the next run asks the Host and checks this device before deciding.
 */
export class TokenNotKeptError extends Error {
  override readonly name = "TokenNotKeptError";

  constructor(
    readonly entryId: string,
    readonly outcome: "lost" | "unknown",
  ) {
    super(
      outcome === "lost"
        ? "The token the Host gave could not be kept before closing: this device must pair again"
        : "Whether the token the Host gave was kept before closing is unknown: the next start checks",
    );
  }
}

/** Pairing as screens borrow it from the App's runtime: they drive it, and never close it
 * (the runtime does). */
export type BorrowedPairing = Omit<PairingService, "close">;

export interface PairingServiceOptions {
  readonly registry: BorrowedRegistry;
  readonly transport: HttpTransport | null;
  /** A new device key: random, base64url. */
  readonly newKey: () => string;
  /** SHA-256, lowercase hex: for the request's fingerprint, as the Host computes it. */
  readonly sha256: (text: string) => Promise<string>;
  readonly clock?: Clock;
  readonly activity?: AppActivity;
  readonly timeouts?: Partial<Timeouts>;
}

const ALWAYS_ACTIVE: AppActivity = { active: () => true, subscribe: () => () => undefined };

/** A Host's fingerprint of a device key: sixteen hex digits of its SHA-256, in fours. */
async function fingerprintOf(sha256: (text: string) => Promise<string>, key: string): Promise<string | null> {
  try {
    const hex = (await sha256(key)).slice(0, 16).toUpperCase();
    return (hex.match(/.{4}/g) ?? []).join("-");
  } catch {
    return null;
  }
}

/** A name for a Host saved by its address: the address's host. */
function nameOf(address: string): string {
  const host = address.replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/^\[|\]$/g, "");
  return (host || "Host").slice(0, 64);
}

/** What a request was made to: its token is kept only for a record that still has all three. */
interface Binding {
  readonly address: string;
  readonly hostId: string;
  readonly pin: string | null;
}

/** A request waited for: its own controller and timer, ended only when the pairing is left. */
interface Waiting {
  readonly request: PendingRequest;
  readonly key: DeviceKey;
  readonly client: HostClient;
  readonly binding: Binding;
  readonly persistence: SecretPersistence;
  readonly controller: AbortController;
  failures: number;
  polling: boolean;
  stopped: boolean;
  /** The Host's version found this App's in this wait: until then, nothing but `/hello`. */
  confirmed: boolean;
  timer: unknown;
  unsubscribe: () => void;
}

/** What a pairing knows of the Host it is with: kept between steps. */
interface Found {
  readonly target: PairingTarget;
  /** The saved record at the address when the check began; null when none was. */
  readonly record: string | null;
  readonly probe: IdentityProbe;
  readonly transport: TransportValue;
  /** The key to pin: the invitation's, or the one the user confirmed. */
  readonly pin: string | null;
}

export class PairingService {
  readonly #registry: BorrowedRegistry;
  readonly #transport: HttpTransport | null;
  readonly #newKey: () => string;
  readonly #sha256: (text: string) => Promise<string>;
  readonly #clock: Clock;
  readonly #activity: AppActivity;
  readonly #timeouts: Partial<Timeouts> | undefined;

  // The step shown, and who listens to it.
  #step: PairingStep = { step: "idle" };
  readonly #listeners = new Set<() => void>();

  // The current pairing: its generation and all it owns.
  #generation = 0;
  #controller: AbortController | null = null;
  #timer: unknown = null;
  #found: Found | null = null;
  #pending: Waiting | null = null;
  #queued: PairingTarget | null = null;

  // Closing: polls and token saves under way, which closing lets end.
  #closed = false;
  #closing: Promise<void> | null = null;
  readonly #settling = new Set<Promise<void>>();
  // A token given and not yet kept: held only in memory, for another try at keeping it.
  #given: {
    readonly token: DeviceToken;
    readonly deviceId: string;
    readonly entryId: string;
    readonly scopes: readonly Scope[];
    readonly binding: Binding;
    readonly persistence: SecretPersistence;
  } | null = null;
  // Whether a save of that token said its outcome was unknown: it may be stored after all. Kept
  // across the tries that follow: one that changed nothing does not undo what an earlier did.
  #saveUncertain = false;

  constructor(options: PairingServiceOptions) {
    this.#registry = options.registry;
    this.#transport = options.transport;
    this.#newKey = options.newKey;
    this.#sha256 = options.sha256;
    this.#clock = options.clock ?? systemClock;
    this.#activity = options.activity ?? ALWAYS_ACTIVE;
    this.#timeouts = options.timeouts;
  }

  /** For `useSyncExternalStore`: called after every change. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): PairingStep => this.#step;

  /** A new pairing asked for while the current one still holds a request or a token: it begins
   * once that one ends. */
  readonly queued = (): PairingTarget | null => this.#queued;

  toJSON(): PairingStep {
    return this.#step;
  }

  // Helpers

  #show(step: PairingStep): void {
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  /**
   * Whether the current pairing still holds what a new one would lose: a request being made, a
   * wait under way, a poll not yet answered (stopped waiting or not: its answer may be the token),
   * or a token not yet kept.
   */
  #busy(): boolean {
    const waiting = this.#pending;
    return (
      this.#given !== null ||
      this.#step.step === "requesting" ||
      this.#step.step === "saving" ||
      (waiting !== null && (waiting.polling || !waiting.stopped))
    );
  }

  /** Work closing lets end: a poll (its answer may be the token) or a token being kept. */
  #settle(work: Promise<void>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.#settling.add(settled);
    void settled.then(() => this.#settling.delete(settled));
  }

  /** Begin the pairing asked for meanwhile, once the current one holds nothing. */
  #next(): void {
    const queued = this.#queued;
    if (this.#closed || queued === null || this.#busy()) return;
    this.#queued = null;
    void this.#check(queued, queued.expected?.spki ?? null);
  }

  /** End the current pairing's requests and timer; what they still receive is dropped. */
  #end(): void {
    this.#generation += 1;
    this.#controller?.abort();
    this.#controller = null;
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Begin a generation: what it starts is its own. */
  #begin(): { generation: number; signal: AbortSignal; fresh: () => boolean } {
    this.#end();
    this.#controller = new AbortController();
    const generation = this.#generation;
    return { generation, signal: this.#controller.signal, fresh: () => generation === this.#generation };
  }

  #client(address: string, pin: string | null): HostClient {
    if (this.#transport === null) throw new HostError("unreachable", "This platform has no Host transport yet");
    return new HostClient({ baseUrl: address, transport: this.#transport, timeouts: this.#timeouts, pin });
  }

  // Checking

  async #check(target: PairingTarget, pin: string | null): Promise<void> {
    const { signal, fresh } = this.#begin();
    this.#found = null;
    // A new pairing leaves a request waited for: it stays kept, to be waited for again.
    if (this.#pending !== null) this.#forget(this.#pending);
    if (target.expected !== null && this.#clock.now() >= target.expected.expiresAt) {
      this.#show({ step: "invitation_expired", target });
      return;
    }
    if (this.#transport === null) {
      this.#show({ step: "unreachable", reason: "unsupported", target });
      return;
    }
    this.#show({ step: "checking", target });

    // The check is made for the Host saved at the address now, as storage holds it (read under
    // the storage lock, not this tab's copy), or for none: what it finds goes on that record
    // or nowhere. A failed read is not "none", and nothing is checked after it.
    let record: string | null;
    try {
      record = await this.#registry.recordAt(target.address);
    } catch {
      if (fresh()) {
        this.#show({ step: "not_requested", reason: "storage", target });
        this.#next();
      }
      return;
    }
    if (!fresh()) return;

    // The Host's version first, asked with nothing secret: another, or none readable, ends the
    // check before its identity is asked and before any code or key is sent.
    const client = this.#client(target.address, pin);
    let probe: IdentityProbe;
    let asked: "hello" | "identity" = "hello";
    try {
      const { hello } = await client.hello({ signal });
      if (!fresh()) return;
      const compatibility = compatibilityOf(versionsOf(hello));
      if (compatibility.state !== "compatible") {
        this.#show({ step: "incompatible", compatibility, target });
        return;
      }
      asked = "identity";
      probe = await client.probe({ signal });
    } catch (error) {
      if (!fresh()) return;
      const kind = error instanceof HostError ? error.kind : "unreachable";
      const answered = error instanceof HostError && error.detail.status !== undefined;
      const versions = versionProblem(error);
      if (versions !== null) {
        this.#show({ step: "incompatible", compatibility: versions, target });
      } else if (kind === "untrusted") {
        const shown = error instanceof HostError ? (error.detail.spki ?? null) : null;
        this.#show({ step: "untrusted", shown, expected: target.expected?.spki ?? null, target });
      } else if (kind === "redirected") {
        this.#show({ step: "redirected", detail: (error as HostError).message, target });
      } else if (asked === "identity" && NOT_THIS_PROTOCOL.has(kind)) {
        // The versions matched, but its identity is not an answer this protocol gives.
        this.#show({ step: "incompatible", compatibility: unreadable("identity"), target });
      } else {
        // A failure to retry: no answer, or an error answered (the Host failing or restarting).
        const reason = kind === "timeout" ? "timeout" : answered ? "server" : "network";
        this.#show({ step: "unreachable", reason, target });
      }
      return;
    }
    if (!fresh()) return;

    // An answer over an untrusted transport is no evidence of who answered.
    const transport = transportOf(target.address, probe, probe.identity.tls_spki);
    if (transport.state === "untrusted") {
      this.#show({ step: "untrusted", shown: transport.key, expected: target.expected?.spki ?? null, target });
      return;
    }
    if (target.expected !== null && probe.identity.host_id !== target.expected.hostId) {
      this.#show({ step: "not_this_host", expected: target.expected.hostId, found: probe.identity.host_id, target });
      return;
    }
    this.#found = { target, record, probe, transport, pin };
    this.#show({
      step: "confirm",
      target,
      host: {
        hostId: probe.identity.host_id,
        fingerprint: probe.identity.fingerprint,
        version: probe.identity.version,
      },
      transport,
      scopes: PAIRING_SCOPES,
    });
  }

  /** Check `target`: the invitation's key pinned, or none for an address entered by hand.
   * Throws `HostAddressError` for an address that cannot be used. */
  begin(target: PairingTarget): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const checked = { ...target, address: normalizeHostAddress(target.address) };
    if (this.#busy()) {
      // The pairing under way still holds a request or a token: this one waits for it to end.
      this.#queued = checked;
      this.#listeners.forEach((listener) => listener());
      return Promise.resolve();
    }
    this.#queued = null;
    return this.#check(checked, checked.expected?.spki ?? null);
  }

  /**
   * After `untrusted`, for an address entered by hand: the user compared the key shown with
   * the one the Host's screen shows, and trusts it. A key differing from an invitation's is
   * never trusted: a new invitation is needed.
   */
  trustKey(key: string): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const step = this.#step;
    if (step.step !== "untrusted" || step.shown !== key || step.expected !== null) {
      return Promise.resolve();
    }
    return this.#check(step.target, key);
  }

  // Requesting

  /**
   * What the check found, recorded in one locked write on the record at the address checked
   * (made when none is there): never on a record pointed elsewhere since. The request then goes
   * to that address, as checked, never to what a record says later.
   */
  #entry(found: Found): Promise<HostEntry> {
    const { target, record, probe, transport, pin } = found;
    const trust =
      transport.state === "pinned"
        ? { kind: "pinned" as const, spki: pin }
        : transport.state === "system_trusted"
          ? { kind: "system" as const, spki: null }
          : { kind: "loopback" as const, spki: null };
    return this.#registry.confirmTarget({
      address: target.address,
      record,
      name: nameOf(target.address),
      hostId: probe.identity.host_id,
      fingerprint: probe.identity.fingerprint,
      trust,
    });
  }

  /** Ask the Host for access, once: from `confirm`. */
  async request(): Promise<void> {
    if (this.#closed) return;
    const found = this.#found;
    if (this.#step.step !== "confirm" || found === null) return;
    const { signal, fresh } = this.#begin();
    const { target } = found;
    this.#show({ step: "requesting", target });

    let entry: HostEntry;
    try {
      entry = await this.#entry(found);
    } catch (error) {
      if (fresh()) {
        // The saved Host it was checked for was forgotten or pointed elsewhere meanwhile: the
        // check is not its any more, and nothing is sent. Checking again is the user's choice.
        const changed = error instanceof HostRegistryError && ["forgotten", "not_found", "target_changed"].includes(error.kind);
        this.#show({ step: "not_requested", reason: changed ? "saved_changed" : "storage", target });
        this.#next();
      }
      return;
    }
    if (!fresh()) return;

    const key = new DeviceKey(this.#newKey());
    const client = this.#client(target.address, found.pin);
    let made: MadeRequest;
    try {
      made = await client.requestPairing(
        { code: target.code, deviceName: target.deviceName, deviceKey: key, scopes: PAIRING_SCOPES },
        { signal },
      );
    } catch (error) {
      if (!fresh()) return;
      const versions = versionProblem(error);
      if (versions !== null) {
        // The Host changed since its /hello: it refused the request before reading it.
        this.#show({ step: "incompatible", compatibility: versions, target });
        this.#next();
        return;
      }
      const answered = error instanceof HostError ? error : null;
      const reason =
        answered?.detail.code === "pairing_refused"
          ? "wrong_code"
          : answered?.detail.code === "pairing_unavailable"
            ? "no_code"
            : answered !== null && !answered.transport
              ? "refused"
              : "unknown";
      this.#show({ step: "not_requested", reason, target });
      this.#next();
      return;
    }
    if (!fresh()) return;

    // What it was made to: the address it went to, the Host found there and the key that
    // connection was pinned to. Kept with it (and how its token is to be kept), so that a
    // restart can wait for it again; without it, this run still can.
    const binding: Binding = {
      address: target.address,
      hostId: found.probe.identity.host_id,
      pin: found.transport.state === "pinned" ? found.pin : null,
    };
    const expiresAt = Date.parse(made.expires_at);
    let resumable = true;
    try {
      await this.#registry.storePairing(entry.id, {
        deviceKey: key,
        requestId: made.id,
        ...binding,
        persistence: target.persistence,
        expiresAt: Number.isNaN(expiresAt) ? null : expiresAt,
      });
    } catch (error) {
      if (!fresh()) return;
      if (error instanceof HostRegistryError && error.kind === "target_changed") {
        // The record was pointed elsewhere while the answer came: the request is not this
        // record's, and nothing is waited for with its key.
        this.#show({ step: "target_changed", entryId: entry.id });
        this.#next();
        return;
      }
      resumable = false;
    }
    if (!fresh()) return;
    const request: PendingRequest = {
      entryId: entry.id,
      requestId: made.id,
      fingerprint: await fingerprintOf(this.#sha256, key.reveal()),
      expiresAt: Number.isNaN(expiresAt) ? null : expiresAt,
      scopes: made.scopes,
      deviceName: target.deviceName,
      resumable,
    };
    if (!fresh()) return;
    this.#wait(this.#waiting(request, key, binding, target.persistence));
  }

  // Waiting

  /** Stop waiting for `waiting` for good: its timer cleared, a poll under way ended. */
  #forget(waiting: Waiting): void {
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = null;
    waiting.controller.abort();
    waiting.unsubscribe();
    if (this.#pending === waiting) this.#pending = null;
  }

  /** Ends the wait as the Host decided it, or as it expired: what is kept for it goes. */
  async #ended(waiting: Waiting, step: "rejected" | "expired" | "invalidated" | "token_lost"): Promise<void> {
    this.#forget(waiting);
    this.#show({ step, entryId: waiting.request.entryId });
    await this.#registry.clearPairing(waiting.request.entryId).catch(() => undefined);
    this.#next();
  }

  /**
   * Whether this device holds, for `entryId`, the token of the Host's device `deviceId` (the
   * device an approved request was given): read from storage under its lock. `unknown` when it
   * cannot be read. A token given and kept, though its save said otherwise, is found here.
   */
  async #keptLocally(entryId: string, deviceId: string): Promise<"kept" | "not_kept" | "unknown"> {
    try {
      const token = await this.#registry.token(entryId);
      const entry = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
      return token !== null && entry?.token.deviceId === deviceId ? "kept" : "not_kept";
    } catch {
      return "unknown";
    }
  }

  /**
   * Kept after all (found by `#keptLocally`): what is kept for the request goes, and the Host is
   * chosen, as a save that succeeded leaves them; in a generation of its own, so that once the
   * pairing is left or another begins, it neither chooses the Host nor says it was saved.
   * Whether it finished so.
   */
  async #keptAfterAll(entryId: string): Promise<boolean> {
    const { fresh, signal } = this.#begin();
    await this.#registry.clearPairing(entryId).catch(() => undefined);
    if (!fresh()) return false;
    // Its generation's signal: a choice still waiting for the storage lock when the pairing is
    // left is not written (checked under the lock).
    await this.#registry.select(entryId, { signal }).catch(() => undefined);
    if (!fresh()) return false;
    const entry = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
    this.#show({ step: "saved", entryId, scopes: entry?.token.scopes ?? [], persistence: entry?.token.persistence ?? "session" });
    return true;
  }

  async #keep(): Promise<void> {
    const given = this.#given;
    if (given === null) return;
    const { fresh, signal } = this.#begin();
    const { entryId, binding } = given;
    this.#show({ step: "saving", entryId });
    try {
      // The registry checks, under its lock, that the record is still what the request was made
      // to: the same address, Host identity and pinned key.
      const saved = await this.#registry.storeToken(entryId, {
        token: given.token,
        deviceId: given.deviceId,
        scopes: given.scopes,
        hostId: binding.hostId,
        address: binding.address,
        pin: binding.pin,
        persistence: given.persistence,
      });
      if (!fresh()) return;
      this.#given = null;
      await this.#registry.clearPairing(entryId).catch(() => undefined);
      await this.#registry.select(entryId, { signal }).catch(() => undefined);
      if (fresh()) {
        this.#show({ step: "saved", entryId, scopes: saved.token.scopes, persistence: saved.token.persistence });
        this.#next();
      }
    } catch (error) {
      if (!fresh()) return;
      const failed = error instanceof HostRegistryError ? error : null;
      if (failed !== null && ["target_changed", "identity_unconfirmed", "not_found", "forgotten"].includes(failed.kind)) {
        // Not this record's any more: the token is dropped, never kept for another Host.
        this.#given = null;
        this.#show({ step: "target_changed", entryId });
        await this.#registry.clearPairing(entryId).catch(() => undefined);
        this.#next();
        return;
      }
      if (failed?.outcome === "unknown") this.#saveUncertain = true;
      const outcome = this.#saveUncertain ? "unknown" : (failed?.outcome ?? null);
      this.#show({ step: "save_failed", entryId, storage: failed?.storage ?? null, outcome });
    }
  }

  #later(waiting: Waiting, ms: number): void {
    if (this.#closed) return;
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = this.#clock.setTimeout(() => {
      waiting.timer = null;
      if (this.#activity.active()) this.#settle(this.#poll(waiting));
    }, ms);
  }

  /** A poll (or its /hello) that failed otherwise: the request gone, or asked again later. */
  async #pollFailed(waiting: Waiting, error: unknown): Promise<void> {
    waiting.polling = false;
    if (this.#pending !== waiting) return;
    if (error instanceof HostError && error.kind === "not_found") {
      // The Host no longer has it: restarted, or the request long gone.
      await this.#ended(waiting, "invalidated");
      return;
    }
    // A read: asked again, less often while the Host does not answer.
    waiting.failures += 1;
    if (waiting.stopped) {
      this.#next();
      return;
    }
    this.#show({ step: "waiting", request: waiting.request, interrupted: true, compatibility: null });
    this.#later(waiting, Math.min(POLL_MAX_MS, POLL_MS * 2 ** waiting.failures));
  }

  /** What a poll answered. */
  async #polled(waiting: Waiting, progress: PairingProgress): Promise<void> {
    const { request } = waiting;
    if (progress.state === "approved") {
      if (progress.token === null || progress.deviceId === null) {
        // Given once already. This device may hold it (a save whose outcome was unknown, a run
        // that ended before it cleared the request): the Host's answer does not say it is lost.
        const local = progress.deviceId === null ? "not_kept" : await this.#keptLocally(request.entryId, progress.deviceId);
        if (this.#pending !== waiting) return;
        if (local === "kept") {
          this.#forget(waiting);
          if (await this.#keptAfterAll(request.entryId)) this.#next();
          return;
        }
        if (local === "unknown") {
          // This device's storage not read: asked again later, not concluded.
          this.#show({ step: "waiting", request, interrupted: true, compatibility: null });
          this.#later(waiting, POLL_MAX_MS);
          return;
        }
        await this.#ended(waiting, "token_lost");
        return;
      }
      // Kept even when waiting was stopped meanwhile: the Host's user approved, and the token
      // will not be given again.
      this.#forget(waiting);
      this.#saveUncertain = false;
      this.#given = {
        token: progress.token,
        deviceId: progress.deviceId,
        entryId: request.entryId,
        scopes: request.scopes,
        binding: waiting.binding,
        persistence: waiting.persistence,
      };
      await this.#keep();
      return;
    }
    if (progress.state !== "pending") {
      await this.#ended(waiting, progress.state);
      return;
    }
    if (waiting.stopped) {
      this.#next();
      return;
    }
    this.#show({ step: "waiting", request, interrupted: false, compatibility: null });
    this.#later(waiting, POLL_MS);
  }

  /** One poll at a time: one under way is never followed by another until it ends. A token is
   * given only once: a second poll alongside it would find it gone. */
  async #poll(waiting: Waiting): Promise<void> {
    if (waiting.polling || waiting.stopped || this.#pending !== waiting) return;
    const { request } = waiting;
    if (request.expiresAt !== null && this.#clock.now() >= request.expiresAt) {
      await this.#ended(waiting, "expired");
      return;
    }

    waiting.polling = true;
    let progress: PairingProgress | null = null;
    let differs: CompatibilityValue | null = null;
    try {
      // The Host's version, confirmed once in this wait before its key is sent with a poll.
      if (!waiting.confirmed) {
        const { hello } = await waiting.client.hello({ signal: waiting.controller.signal });
        const found = compatibilityOf(versionsOf(hello));
        if (found.state === "compatible") waiting.confirmed = true;
        else differs = found;
      }
      if (differs === null) {
        progress = await waiting.client.pollPairing(request.requestId, waiting.key, { signal: waiting.controller.signal });
      }
    } catch (error) {
      differs = versionProblem(error);
      if (differs === null) {
        await this.#pollFailed(waiting, error);
        return;
      }
    }
    waiting.polling = false;
    if (this.#pending !== waiting) return;
    if (differs !== null || progress === null) {
      // Kept, and asked again: only /hello, until the Host is this App's version again.
      waiting.confirmed = false;
      if (waiting.stopped) {
        this.#next();
        return;
      }
      this.#show({ step: "waiting", request, interrupted: true, compatibility: differs });
      this.#later(waiting, POLL_MAX_MS);
      return;
    }
    waiting.failures = 0;
    await this.#polled(waiting, progress);
  }

  /** Wait for `waiting`: polled while the App is in use, at once when it is again. */
  #wait(waiting: Waiting): void {
    if (this.#closed) return;
    if (this.#pending !== null && this.#pending !== waiting) this.#forget(this.#pending);
    this.#pending = waiting;
    waiting.stopped = false;
    this.#show({ step: "waiting", request: waiting.request, interrupted: false, compatibility: null });
    if (this.#activity.active()) this.#settle(this.#poll(waiting));
  }

  #waiting(
    request: PendingRequest,
    key: DeviceKey,
    binding: Binding,
    persistence: SecretPersistence,
  ): Waiting {
    const waiting: Waiting = {
      request,
      key,
      client: this.#client(binding.address, binding.pin),
      binding,
      persistence,
      controller: new AbortController(),
      failures: 0,
      polling: false,
      stopped: false,
      confirmed: false,
      timer: null,
      unsubscribe: () => undefined,
    };
    waiting.unsubscribe = this.#activity.subscribe((active) => {
      if (!active || this.#pending !== waiting || waiting.stopped) return;
      if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
      waiting.timer = null;
      this.#settle(this.#poll(waiting));
    });
    return waiting;
  }

  /** Stop waiting here: the request stays on the Host until it expires or is decided, and what
   * is kept for it lets the App wait again. A poll already under way still ends, and a token it
   * brings is kept: it is not given twice. */
  stopWaiting(): void {
    if (this.#closed) return;
    const waiting = this.#pending;
    if (this.#step.step !== "waiting" || waiting === null) return;
    waiting.stopped = true;
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = null;
    this.#show({ step: "stopped", request: waiting.request });
    this.#next();
  }

  /** Wait again: for the request stopped, or for one kept for `entryId` (after a restart). */
  async resume(entryId?: string): Promise<void> {
    if (this.#closed) return;
    const current = this.#pending;
    if (current !== null && (entryId === undefined || current.request.entryId === entryId)) {
      this.#wait(current);
      return;
    }
    if (entryId === undefined) return;
    const { fresh } = this.#begin();
    const entry = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
    let kept: Awaited<ReturnType<BorrowedRegistry["pairing"]>> = null;
    try {
      kept = entry === undefined ? null : await this.#registry.pairing(entryId);
    } catch (error) {
      if (!fresh()) return;
      if (error instanceof HostRegistryError && error.kind === "target_changed") {
        // Kept for a target the record no longer is: never waited for at the record's address.
        this.#show({ step: "target_changed", entryId });
        await this.#registry.clearPairing(entryId).catch(() => undefined);
      }
      return;
    }
    if (!fresh() || entry === undefined || kept === null || this.#transport === null) return;
    const request: PendingRequest = {
      entryId,
      requestId: kept.requestId,
      fingerprint: await fingerprintOf(this.#sha256, kept.deviceKey.reveal()),
      expiresAt: kept.expiresAt,
      scopes: PAIRING_SCOPES,
      deviceName: "",
      resumable: true,
    };
    if (!fresh()) return;
    const binding = { address: kept.address, hostId: kept.hostId, pin: kept.pin };
    this.#wait(this.#waiting(request, kept.deviceKey, binding, kept.persistence));
  }

  /** Try keeping the token again, after `save_failed`: it is still held in memory. */
  retrySave(): Promise<void> {
    if (this.#closed || this.#step.step !== "save_failed") return Promise.resolve();
    const keeping = this.#keep();
    this.#settle(keeping);
    return keeping;
  }

  /** Leave the pairing: requests and timers end; a token not kept is dropped (pairing again
   * gets another); a request kept for waiting is forgotten here, and stays on the Host until it
   * ends. Nothing on the Host changes. */
  async cancel(): Promise<void> {
    if (this.#closed) return;
    const waiting = this.#pending;
    if (waiting !== null) this.#forget(waiting);
    this.#end();
    this.#found = null;
    this.#given = null;
    this.#show({ step: "idle" });
    if (waiting !== null) await this.#registry.clearPairing(waiting.request.entryId).catch(() => undefined);
    this.#next();
  }

  // Lifecycle

  async #close(): Promise<void> {
    this.#closed = true;
    this.#queued = null;
    const waiting = this.#pending;
    if (waiting !== null) {
      waiting.stopped = true;
      if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
      waiting.timer = null;
    }
    // A check or request under way is abandoned; a token being kept is not (its generation).
    if (this.#step.step !== "saving") this.#end();
    while (this.#settling.size > 0) await Promise.all([...this.#settling]);
    // A token given and not kept yet gets one more try, while the saved Hosts are still open.
    if (this.#given !== null) await this.#keep();
    this.#end();
    if (this.#pending !== null) this.#forget(this.#pending);

    // Still not kept. A save whose outcome was unknown may have kept it: this device is checked.
    // No retry is offered: nothing here could keep it any more.
    const given = this.#given;
    if (given === null) return;
    this.#given = null;
    // Any try that said its outcome was unknown counts, not only the last.
    const local = this.#saveUncertain ? await this.#keptLocally(given.entryId, given.deviceId) : "not_kept";
    if (local === "kept") {
      await this.#keptAfterAll(given.entryId);
      this.#end();
      return;
    }
    const outcome = local === "unknown" ? "unknown" : "lost";
    this.#show({ step: outcome === "unknown" ? "save_unknown" : "token_lost", entryId: given.entryId });
    throw new TokenNotKeptError(given.entryId, outcome);
  }

  /**
   * Close the service, as the App's runtime ends: no flow begins or goes on afterwards, and
   * nothing changes on the Host. A check or request under way is abandoned, its answer dropped.
   * A poll under way is let end, and a token it brings is kept, as is a token being kept: the
   * Host gives a token once. A request kept for waiting stays kept, to be waited for again
   * after a restart. Resolves once that work has ended; rejects with `TokenNotKeptError` when a
   * token given could not be kept (the step is then `token_lost`). Closing again waits for the
   * same close.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }
}
