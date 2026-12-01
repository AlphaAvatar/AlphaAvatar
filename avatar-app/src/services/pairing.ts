/**
 * Pairing this device with a Host (plan §13.10, §13.17; Figma Setup C19–C26, D03, E03): check the
 * address, confirm the target, ask for access, wait for the Host's user to approve, keep the
 * token once, and hand the Host to connection supervision.
 *
 * 1. Checking: who answers at the address, asked without anything secret. Its transport must be
 *    trusted: HTTPS the system trusts, the key the invitation names (or the user confirmed), or
 *    plain HTTP on this machine. Then the Host there must be the one the invitation names.
 * 2. Confirming: the user sees the address, how its transport is trusted, the Host's identity
 *    (a public `host_id`: not a cryptographic proof) and the access asked for.
 * 3. Requesting: one `POST /v1/pairing/requests`, never sent again on its own: if its answer
 *    is lost, the user asks again.
 * 4. Waiting: the request, polled each 2 s while the App is in use, until the Host's user decides
 *    or it ends. Stopping the wait stops it here only: the Host keeps the request until it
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
import {
  DeviceKey,
  DeviceToken,
  HostClient,
  normalizeHostAddress,
  type IdentityProbe,
  type PairingProgress,
  type Timeouts,
} from "../clients";
import type { AppActivity } from "../platform/activity";
import { systemClock, type Clock } from "../platform/clock";
import type { HttpTransport } from "../platform/http";
import type { SecretPersistence, StorageFailure, StorageOutcome } from "../platform/storage/types";
import { HostError, type PairingRequest, type Scope } from "../protocol";
import { transportOf, type TransportValue } from "./connection-view";
import { HostRegistryError, type HostEntry, type HostRegistry } from "./host-registry";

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
  | { readonly step: "unreachable"; readonly reason: "network" | "timeout"; readonly target: PairingTarget }
  | { readonly step: "redirected"; readonly detail: string; readonly target: PairingTarget }
  | {
      readonly step: "untrusted";
      /** The key of the certificate the address showed, when it could be read. */
      readonly shown: string | null;
      /** The key the invitation named: one that does not match is never trusted here. */
      readonly expected: string | null;
      readonly target: PairingTarget;
    }
  | { readonly step: "incompatible"; readonly api: number | null; readonly target: PairingTarget }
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
      readonly reason: "wrong_code" | "no_code" | "refused" | "storage" | "unknown";
      readonly target: PairingTarget;
    }
  | { readonly step: "waiting"; readonly request: PendingRequest; readonly interrupted: boolean }
  | { readonly step: "stopped"; readonly request: PendingRequest }
  | { readonly step: "rejected" | "expired" | "invalidated" | "token_lost"; readonly entryId: string }
  | { readonly step: "saving"; readonly entryId: string }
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

export interface PairingServiceOptions {
  readonly registry: HostRegistry;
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

/** What a pairing knows of the Host it is with: kept between steps. */
interface Found {
  readonly target: PairingTarget;
  readonly probe: IdentityProbe;
  readonly transport: TransportValue;
  /** The key to pin: the invitation's, or the one the user confirmed. */
  readonly pin: string | null;
}

export class PairingService {
  readonly #registry: HostRegistry;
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
  #pending: { request: PendingRequest; key: DeviceKey; client: HostClient; failures: number } | null = null;
  // A token given and not yet kept: held only in memory, for another try at keeping it.
  #given: { token: DeviceToken; deviceId: string; entryId: string } | null = null;
  #unsubscribe: (() => void) | null = null;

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

  toJSON(): PairingStep {
    return this.#step;
  }

  // Helpers

  #show(step: PairingStep): void {
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  /** End the current pairing's requests and timer; what they still receive is dropped. */
  #end(): void {
    this.#generation += 1;
    this.#controller?.abort();
    this.#controller = null;
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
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
    if (target.expected !== null && this.#clock.now() >= target.expected.expiresAt) {
      this.#show({ step: "invitation_expired", target });
      return;
    }
    this.#show({ step: "checking", target });

    let probe: IdentityProbe;
    try {
      probe = await this.#client(target.address, pin).probe({ signal });
    } catch (error) {
      if (!fresh()) return;
      const kind = error instanceof HostError ? error.kind : "unreachable";
      if (kind === "untrusted") {
        const shown = error instanceof HostError ? (error.detail.spki ?? null) : null;
        this.#show({ step: "untrusted", shown, expected: target.expected?.spki ?? null, target });
      } else if (kind === "redirected") {
        this.#show({ step: "redirected", detail: (error as HostError).message, target });
      } else if (kind === "incompatible") {
        this.#show({ step: "incompatible", api: null, target });
      } else {
        this.#show({ step: "unreachable", reason: kind === "timeout" ? "timeout" : "network", target });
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
    if (probe.identity.api !== 1) {
      this.#show({ step: "incompatible", api: probe.identity.api, target });
      return;
    }

    this.#found = { target, probe, transport, pin };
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
    const address = normalizeHostAddress(target.address);
    return this.#check({ ...target, address }, target.expected?.spki ?? null);
  }

  /**
   * After `untrusted`, for an address entered by hand: the user compared the key shown with
   * the one the Host's screen shows, and trusts it. A key differing from an invitation's is
   * never trusted: a new invitation is needed.
   */
  trustKey(key: string): Promise<void> {
    const step = this.#step;
    if (step.step !== "untrusted" || step.shown !== key || step.expected !== null) {
      return Promise.resolve();
    }
    return this.#check(step.target, key);
  }

  // Requesting

  async #entry(found: Found): Promise<HostEntry> {
    const registry = this.#registry;
    const { target, probe, transport, pin } = found;
    const saved = registry.snapshot().hosts.find((host) => host.address === target.address);
    const entry = saved ?? (await registry.add({ name: nameOf(target.address), address: target.address }));
    const trust =
      transport.state === "pinned"
        ? { kind: "pinned" as const, spki: pin }
        : transport.state === "system_trusted"
          ? { kind: "system" as const, spki: null }
          : { kind: "loopback" as const, spki: null };
    await registry.setTransportTrust(entry.id, trust);
    return registry.confirmIdentity(entry.id, { hostId: probe.identity.host_id, fingerprint: probe.identity.fingerprint });
  }

  /** Ask the Host for access, once: from `confirm`. */
  async request(): Promise<void> {
    const found = this.#found;
    if (this.#step.step !== "confirm" || found === null) return;
    const { signal, fresh } = this.#begin();
    const { target } = found;
    this.#show({ step: "requesting", target });

    let entry: HostEntry;
    try {
      entry = await this.#entry(found);
    } catch {
      if (fresh()) this.#show({ step: "not_requested", reason: "storage", target });
      return;
    }
    if (!fresh()) return;

    const key = new DeviceKey(this.#newKey());
    const client = this.#client(entry.address, found.pin);
    let made: PairingRequest;
    try {
      made = await client.requestPairing(
        { code: target.code, deviceName: target.deviceName, deviceKey: key, scopes: PAIRING_SCOPES },
        { signal },
      );
    } catch (error) {
      if (!fresh()) return;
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
      return;
    }
    if (!fresh()) return;

    // Kept so that a restart can wait for it again; without it, this run still can.
    let resumable = true;
    try {
      await this.#registry.storePairing(entry.id, { deviceKey: key, requestId: made.id }, target.persistence);
    } catch {
      resumable = false;
    }
    if (!fresh()) return;
    const request: PendingRequest = {
      entryId: entry.id,
      requestId: made.id,
      fingerprint: await fingerprintOf(this.#sha256, key.reveal()),
      expiresAt: Date.parse(made.expires_at),
      scopes: made.scopes,
      deviceName: target.deviceName,
      resumable,
    };
    if (!fresh()) return;
    this.#pending = { request, key, client, failures: 0 };
    this.#wait();
  }

  // Waiting

  /** Ends the wait as the Host decided it, or as it expired: what is kept for it goes. */
  async #ended(step: "rejected" | "expired" | "invalidated" | "token_lost", entryId: string): Promise<void> {
    this.#end();
    this.#pending = null;
    this.#show({ step, entryId });
    await this.#registry.clearPairing(entryId).catch(() => undefined);
  }

  async #keep(): Promise<void> {
    const given = this.#given;
    if (given === null) return;
    const { fresh } = this.#begin();
    const found = this.#registry.snapshot().hosts.find((host) => host.id === given.entryId);
    this.#show({ step: "saving", entryId: given.entryId });
    const scopes = this.#pending?.request.scopes ?? PAIRING_SCOPES;
    const persistence = this.#found?.target.persistence ?? "session";
    try {
      const saved = await this.#registry.storeToken(given.entryId, {
        token: given.token,
        deviceId: given.deviceId,
        scopes,
        hostId: found?.identity.hostId ?? "",
        persistence,
      });
      if (!fresh()) return;
      this.#given = null;
      this.#pending = null;
      await this.#registry.clearPairing(given.entryId).catch(() => undefined);
      await this.#registry.select(given.entryId).catch(() => undefined);
      if (fresh()) {
        this.#show({ step: "saved", entryId: given.entryId, scopes: saved.token.scopes, persistence: saved.token.persistence });
      }
    } catch (error) {
      if (!fresh()) return;
      const failed = error instanceof HostRegistryError ? error : null;
      this.#show({
        step: "save_failed",
        entryId: given.entryId,
        storage: failed?.storage ?? null,
        outcome: failed?.outcome ?? null,
      });
    }
  }

  async #poll(generation: number, signal: AbortSignal): Promise<void> {
    const pending = this.#pending;
    const fresh = () => generation === this.#generation;
    if (pending === null) return;
    const { request } = pending;
    if (request.expiresAt !== null && this.#clock.now() >= request.expiresAt) {
      await this.#ended("expired", request.entryId);
      return;
    }

    let progress: PairingProgress;
    try {
      progress = await pending.client.pollPairing(request.requestId, pending.key, { signal });
    } catch (error) {
      if (!fresh()) return;
      const kind = error instanceof HostError ? error.kind : "unreachable";
      if (kind === "not_found") {
        // The Host no longer has it: restarted, or the request long gone.
        await this.#ended("invalidated", request.entryId);
        return;
      }
      // A read: asked again, less often while the Host does not answer.
      pending.failures += 1;
      this.#show({ step: "waiting", request, interrupted: true });
      this.#later(Math.min(POLL_MAX_MS, POLL_MS * 2 ** pending.failures));
      return;
    }
    if (!fresh()) return;
    pending.failures = 0;

    if (progress.state === "pending") {
      this.#show({ step: "waiting", request, interrupted: false });
      this.#later(POLL_MS);
      return;
    }
    if (progress.state === "approved") {
      if (progress.token === null || progress.deviceId === null) {
        // Given once already (to a run of the App that did not keep it): pair again.
        await this.#ended("token_lost", request.entryId);
        return;
      }
      this.#end();
      this.#given = { token: progress.token, deviceId: progress.deviceId, entryId: request.entryId };
      await this.#keep();
      return;
    }
    await this.#ended(progress.state, request.entryId);
  }

  #later(ms: number): void {
    const generation = this.#generation;
    const signal = this.#controller?.signal;
    if (signal === undefined) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      if (generation === this.#generation && this.#activity.active()) void this.#poll(generation, signal);
    }, ms);
  }

  #wait(): void {
    const pending = this.#pending;
    if (pending === null) return;
    const { generation, signal } = this.#begin();
    this.#show({ step: "waiting", request: pending.request, interrupted: false });
    // Polled only while the App is in use; at once when it is again.
    this.#unsubscribe = this.#activity.subscribe((active) => {
      if (!active || generation !== this.#generation) return;
      if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
      this.#timer = null;
      void this.#poll(generation, signal);
    });
    if (this.#activity.active()) void this.#poll(generation, signal);
  }

  /** Stop waiting here: the request stays on the Host until it expires or is decided, and
   * what is kept for it lets the App wait again. */
  stopWaiting(): void {
    if (this.#step.step !== "waiting" || this.#pending === null) return;
    this.#end();
    this.#show({ step: "stopped", request: this.#pending.request });
  }

  /** Wait again: for the request stopped, or for one kept for `entryId` (after a restart). */
  async resume(entryId?: string): Promise<void> {
    if (entryId === undefined || this.#pending?.request.entryId === entryId) {
      this.#wait();
      return;
    }
    const { fresh } = this.#begin();
    const entry = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
    const kept = entry === undefined ? null : await this.#registry.pairing(entryId).catch(() => null);
    if (!fresh() || entry === undefined || kept === null || kept.requestId === null) return;
    const pin = entry.transport?.kind === "pinned" ? entry.transport.spki : null;
    this.#pending = {
      request: {
        entryId,
        requestId: kept.requestId,
        fingerprint: await fingerprintOf(this.#sha256, kept.deviceKey.reveal()),
        expiresAt: null,
        scopes: PAIRING_SCOPES,
        deviceName: "",
        resumable: true,
      },
      key: kept.deviceKey,
      client: this.#client(entry.address, pin),
      failures: 0,
    };
    if (fresh()) this.#wait();
  }

  /** Try keeping the token again, after `save_failed`: it is still held in memory. */
  retrySave(): Promise<void> {
    return this.#step.step === "save_failed" ? this.#keep() : Promise.resolve();
  }

  /** Leave the pairing: requests and timers end; a token not kept is dropped (pairing again
   * gets another); a request kept for waiting is forgotten here, and stays on the Host until it
   * ends. Nothing on the Host changes. */
  async cancel(): Promise<void> {
    const entryId = this.#pending?.request.entryId ?? this.#given?.entryId ?? null;
    const waiting = this.#pending !== null;
    this.#end();
    this.#found = null;
    this.#pending = null;
    this.#given = null;
    this.#show({ step: "idle" });
    if (waiting && entryId !== null) await this.#registry.clearPairing(entryId).catch(() => undefined);
  }
}
