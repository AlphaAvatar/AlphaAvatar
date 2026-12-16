/**
 * A stand-in of the App's native transport module (modules/alphaavatar-transport), modelled
 * on its ownership rules (apple/PinningTransport.swift): owners within JS runtimes; the first open
 * from a new runtime reclaims every other runtime's owners; an owner's close ends its exchanges
 * and invalidates its sessions; cancel touches only the owner's own exchange; an exchange that
 * ended resolves once, `aborted`, whatever comes for it later; an observing exchange is a GET of
 * one of two paths over a session of its own, never the owner's. P-256 verification is Node's
 * here, CryptoKit's there. It tests the JS side's use of those rules; the Swift code itself runs
 * on iOS only.
 */
import { createPublicKey, verify } from "node:crypto";

import type { NativeNearby, NativeObserve, NativeOutcome, NativeRequest, NativeTransportModule } from "../../modules/alphaavatar-transport";

interface Running {
  readonly request: NativeRequest | NativeObserve;
  readonly resolve: (outcome: NativeOutcome) => void;
}

interface Owner {
  readonly runtime: string;
  readonly running: Map<string, Running>;
  /** One per address, as the Swift side keeps them (a new pin replaces the address's). */
  readonly sessions: Map<string, string | null>;
  readonly cancelledEarly: Set<string>;
}

export const answered = (more: Partial<NativeOutcome> = {}): NativeOutcome => ({
  ok: true,
  status: 200,
  text: "{}",
  tls: "pinned",
  spki: "k".repeat(43),
  failure: null,
  message: null,
  ...more,
});

const ended = (message: string): NativeOutcome => ({
  ok: false,
  status: 0,
  text: "",
  tls: null,
  spki: null,
  failure: "aborted",
  message,
});

export class FakeNativeModule implements NativeTransportModule {
  readonly #owners = new Map<string, Owner>();
  /** Every exchange sent, by ID, with its owner. */
  readonly sent: { owner: string; id: string; request: NativeRequest }[] = [];
  /** Every observing exchange asked for, sent or refused. */
  readonly observed: { owner: string; id: string; request: NativeObserve }[] = [];
  /** Sessions invalidated, by owner: what closing or reclaiming released. */
  readonly invalidated: { owner: string; sessions: number; why: "closed" | "reclaimed" }[] = [];
  readonly closes: string[] = [];
  /** The network path's kind, as the module reports it, and who listens for its changes. */
  kind = "wifi";
  readonly #networkListeners = new Set<(change: { readonly kind: string }) => void>();

  #end(id: string, owner: Owner, why: "closed" | "reclaimed"): void {
    owner.running.forEach((exchange) => exchange.resolve(ended("Canceled")));
    owner.running.clear();
    this.invalidated.push({ owner: id, sessions: owner.sessions.size, why });
    owner.sessions.clear();
  }

  /** Owners open now, by ID. */
  owners(): string[] {
    return [...this.#owners.keys()];
  }

  /** `owner`'s exchanges under way, by ID. */
  running(owner: string): string[] {
    return [...(this.#owners.get(owner)?.running.keys() ?? [])];
  }

  /** The exchange `id`'s answer arrives; one that ended (cancelled, closed) takes none. */
  answer(id: string, outcome: NativeOutcome = answered()): void {
    for (const owner of this.#owners.values()) {
      const exchange = owner.running.get(id);
      if (exchange === undefined) continue;
      owner.running.delete(id);
      exchange.resolve(outcome);
      return;
    }
  }

  open(runtime: string, owner: string): void {
    for (const [id, other] of [...this.#owners]) {
      if (other.runtime === runtime) continue;
      this.#owners.delete(id);
      this.#end(id, other, "reclaimed");
    }
    if (!this.#owners.has(owner)) {
      this.#owners.set(owner, { runtime, running: new Map(), sessions: new Map(), cancelledEarly: new Set() });
    }
  }

  send(ownerId: string, id: string, request: NativeRequest): Promise<NativeOutcome> {
    this.sent.push({ owner: ownerId, id, request });
    const owner = this.#owners.get(ownerId);
    if (owner === undefined) return Promise.resolve(ended("The transport was closed"));
    if (owner.cancelledEarly.delete(id)) return Promise.resolve(ended("Canceled before it was sent"));
    owner.sessions.set(new URL(request.url).origin, request.pin);
    return new Promise((resolve) => owner.running.set(id, { request, resolve }));
  }

  observe(ownerId: string, id: string, request: NativeObserve): Promise<NativeOutcome> {
    this.observed.push({ owner: ownerId, id, request });
    const owner = this.#owners.get(ownerId);
    if (owner === undefined) return Promise.resolve(ended("The transport was closed"));
    const path = new URL(request.url).pathname;
    if (path !== "/hello" && path !== "/api/host/identity") return Promise.resolve(ended("Only a Host's identity is observed"));
    if (owner.cancelledEarly.delete(id)) return Promise.resolve(ended("Canceled before it was sent"));
    // Its own ephemeral session: none of the owner's is made or used.
    return new Promise((resolve) => owner.running.set(id, { request, resolve }));
  }

  networkKind(): string {
    return this.kind;
  }

  /** The browses of this network running now, by ID; and how many were ever begun. */
  readonly browses = new Set<string>();
  starts = 0;
  readonly #nearbyListeners = new Set<(event: NativeNearby) => void>();

  browse(id: string): void {
    this.starts += 1;
    this.browses.add(id);
  }

  endBrowse(id: string): void {
    this.browses.delete(id);
  }

  /** Each browse running finds what `view` says, as NWBrowser reports it. */
  found(view: Omit<NativeNearby, "id">): void {
    this.browses.forEach((id) => this.#nearbyListeners.forEach((listener) => listener({ id, ...view })));
  }

  // The network path and browses only: this stand-in has no Local Network setting
  // (local-network.test.ts).
  addListener(event: "onNetworkChange", listener: (change: { readonly kind: string }) => void): { remove(): void };
  addListener(event: "onLocalNetwork", listener: (end: { readonly id: string; readonly said: string }) => void): { remove(): void };
  addListener(event: "onNearby", listener: (event: NativeNearby) => void): { remove(): void };
  addListener(event: string, listener: (body: never) => void): { remove(): void } {
    if (event === "onNearby") {
      const heard = listener as (event: NativeNearby) => void;
      this.#nearbyListeners.add(heard);
      return { remove: () => this.#nearbyListeners.delete(heard) };
    }
    if (event !== "onNetworkChange") return { remove: () => undefined };
    const told = listener as (change: { readonly kind: string }) => void;
    this.#networkListeners.add(told);
    return { remove: () => this.#networkListeners.delete(told) };
  }

  /** The path changes to `kind`, as `NWPathMonitor` reports it. */
  pathChanged(kind: string): void {
    this.kind = kind;
    this.#networkListeners.forEach((listener) => listener({ kind }));
  }

  /** Listeners of its network changes. */
  get networkListeners(): number {
    return this.#networkListeners.size;
  }

  async verifyP256(spki: string, signature: string, data: string): Promise<boolean> {
    try {
      const key = createPublicKey({ key: Buffer.from(spki, "base64url"), format: "der", type: "spki" });
      return verify("sha256", Buffer.from(data, "base64url"), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
    } catch {
      return false;
    }
  }

  cancel(ownerId: string, id: string): void {
    const owner = this.#owners.get(ownerId);
    if (owner === undefined) return;
    const exchange = owner.running.get(id);
    if (exchange === undefined) {
      owner.cancelledEarly.add(id);
      return;
    }
    owner.running.delete(id);
    exchange.resolve(ended("Canceled"));
  }

  async close(ownerId: string): Promise<void> {
    this.closes.push(ownerId);
    const owner = this.#owners.get(ownerId);
    if (owner === undefined) return;
    this.#owners.delete(ownerId);
    this.#end(ownerId, owner, "closed");
  }
}
