/**
 * A stand-in of the App's native transport module (modules/alphaavatar-transport/ios), modelled
 * on its ownership rules (PinningTransport.swift): owners within JS runtimes; the first open
 * from a new runtime reclaims every other runtime's owners; an owner's close ends its exchanges
 * and invalidates its sessions; cancel touches only the owner's own exchange; an exchange that
 * ended resolves once, `aborted`, whatever comes for it later. It tests the JS side's use of
 * those rules; the Swift code itself runs on iOS only.
 */
import type { NativeOutcome, NativeRequest, NativeTransportModule } from "../../modules/alphaavatar-transport";

interface Running {
  readonly request: NativeRequest;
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
  /** Sessions invalidated, by owner: what closing or reclaiming released. */
  readonly invalidated: { owner: string; sessions: number; why: "closed" | "reclaimed" }[] = [];
  readonly closes: string[] = [];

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
