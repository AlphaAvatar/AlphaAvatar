/**
 * This computer's Host, found and kept saved by the desktop application (log §68.10): its
 * management service started by the application where needed, its identity read over the
 * application's link (its signed document, checked as any Host's), and saved as this computer's
 * Host (`HostRegistry.saveLocal`): no address, port, pairing or prompt. Found again whenever the
 * service changes (started again, restarted, the application upgraded). It never changes which
 * Host the user chose (one is chosen only while none is), and never takes another Host found on
 * this computer for the one saved (`changed`: the user decides). Its connection is then the
 * connection pool's, as any saved Host's: one beside the others, none replacing another.
 */
import type { Clock } from "../../platform/environment";
import { systemClock } from "../../platform/environment";
import type { PlatformCrypto } from "../../platform/crypto";
import type { LocalHostLink, LocalService } from "../../platform/desktop";
import { HostError, fingerprintOf } from "../../protocol";
import { HostClient } from "./host-client";
import { HostRegistryError, type BorrowedRegistry } from "./host-registry";
import { reachLocal } from "./reach";

/** The address a client over the link is made with: the link takes only the path, and nothing is
 * ever sent to it over a network (`.invalid` names no host). */
export const THIS_COMPUTER = "http://this-computer.invalid";

export type LocalHostStep =
  /** Not the desktop application: no Host of this computer to find. */
  | { readonly step: "unsupported" }
  | { readonly step: "finding" }
  /** Saved, and supervised as any saved Host. */
  | { readonly step: "saved"; readonly entryId: string }
  /** The management service is not running (stopped, starting, failed, another release). */
  | { readonly step: "service"; readonly service: LocalService }
  /** Another Host runs on this computer than the one saved: not connected to. */
  | { readonly step: "changed"; readonly hostId: string }
  /** What it said could not be read or checked, or not saved: found again on the next change. */
  | { readonly step: "unreadable"; readonly problem: string };

export interface LocalHostOptions {
  readonly registry: BorrowedRegistry;
  readonly link: LocalHostLink | null;
  readonly crypto: PlatformCrypto | null;
  readonly clock?: Clock;
}

export class LocalHostService {
  readonly #registry: BorrowedRegistry;
  readonly #link: LocalHostLink | null;
  readonly #crypto: PlatformCrypto | null;
  readonly #clock: Clock;
  #step: LocalHostStep;
  /** The finding under way: a newer one replaces it, and what it still gets is dropped. */
  #finding: AbortController | null = null;
  /** Starting the service, once at a time. */
  #starting: Promise<void> | null = null;
  #unsubscribe: (() => void) | null = null;
  #started = false;
  readonly #listeners = new Set<() => void>();

  constructor(options: LocalHostOptions) {
    this.#registry = options.registry;
    this.#link = options.link;
    this.#crypto = options.crypto;
    this.#clock = options.clock ?? systemClock;
    this.#step = options.link === null ? { step: "unsupported" } : { step: "finding" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): LocalHostStep => this.#step;

  #show(step: LocalHostStep): void {
    if (JSON.stringify(step) === JSON.stringify(this.#step)) return;
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  async #find(link: LocalHostLink, crypto: PlatformCrypto, controller: AbortController): Promise<void> {
    const fresh = () => this.#started && this.#finding === controller;
    const { signal } = controller;
    if (this.#step.step !== "saved") this.#show({ step: "finding" });
    let service: LocalService;
    try {
      service = await link.service();
    } catch {
      if (fresh()) this.#show({ step: "unreadable", problem: "AlphaAvatar could not read the management service on this computer" });
      return;
    }
    if (!fresh()) return;
    if (service.state !== "running") {
      this.#show({ step: "service", service });
      return;
    }

    // Its document checked by its own key here; whether it is the Host saved, the registry says
    // (`identity_changed`), under its lock.
    const saved = this.#registry.snapshot().hosts.find((host) => host.local) ?? null;
    const client = new HostClient({ baseUrl: THIS_COMPUTER, transport: link.transport, local: true });
    try {
      const { verified } = await reachLocal(client, { identityKey: null, sequence: 0 }, crypto, () => this.#clock.now(), { signal });
      if (!fresh()) return;
      const { document } = verified;
      const fingerprint = await fingerprintOf(document.identity_key, crypto);
      if (!fresh()) return;
      const identity = { hostId: document.host_id, identityKey: document.identity_key, fingerprint: fingerprint ?? "", sequence: document.sequence };
      const entry = await this.#registry.saveLocal({ name: link.computerName, identity });
      if (fresh()) this.#show({ step: "saved", entryId: entry.id });
    } catch (error) {
      if (!fresh()) return;
      const changed = error instanceof HostRegistryError && error.kind === "identity_changed";
      if (changed) this.#show({ step: "changed", hostId: saved?.identity.hostId ?? "" });
      else if (error instanceof HostError && error.kind === "version_mismatch") this.#show({ step: "service", service: { state: "other_version", owned: false, problem: null } });
      else this.#show({ step: "unreadable", problem: error instanceof Error ? error.message : "This computer's Host could not be read" });
    }
  }

  /** Find this computer's Host as it runs now: a finding under way is replaced. */
  find(): Promise<void> {
    const link = this.#link;
    const crypto = this.#crypto;
    if (!this.#started || link === null) return Promise.resolve();
    if (crypto === null) {
      this.#show({ step: "unreadable", problem: "This platform cannot check a Host's identity" });
      return Promise.resolve();
    }
    this.#finding?.abort();
    const controller = new AbortController();
    this.#finding = controller;
    return this.#find(link, crypto, controller);
  }

  /** Start the management service (the Avatar is another matter), then find the Host. */
  startService(): Promise<void> {
    const link = this.#link;
    if (!this.#started || link === null) return Promise.resolve();
    this.#starting ??= (async () => {
      try {
        const service = await link.start();
        if (this.#started && service.state !== "running") this.#show({ step: "service", service });
      } catch {
        if (this.#started) this.#show({ step: "unreadable", problem: "AlphaAvatar could not start the management service" });
      }
      await this.find();
    })().finally(() => (this.#starting = null));
    return this.#starting;
  }

  /**
   * Another Host runs on this computer than the one saved (`changed`), and the user chose to use
   * it: the one saved is forgotten on this device (nothing changes on either Host), then this
   * computer's Host is found and saved.
   */
  async useRunning(): Promise<void> {
    const saved = this.#registry.snapshot().hosts.find((host) => host.local);
    if (!this.#started || this.#step.step !== "changed" || saved === undefined) return;
    try {
      await this.#registry.forget(saved.id);
    } catch {
      this.#show({ step: "unreadable", problem: "The Host saved for this computer could not be removed from this app" });
      return;
    }
    await this.find();
  }

  /** Open Devices & access, the application's own window (the system verifies whoever is at this
   * computer there). */
  devicesAndAccess(): Promise<void> {
    return this.#link?.devicesAndAccess() ?? Promise.resolve();
  }

  // Lifecycle

  /** Find it now, and again whenever the application says the service changed. */
  start(): void {
    if (this.#started || this.#link === null) return;
    this.#started = true;
    this.#unsubscribe = this.#link.subscribe(() => void this.find());
    void this.find();
  }

  stop(): void {
    this.#started = false;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#finding?.abort();
    this.#finding = null;
  }
}

/** The service as screens borrow it. */
export type BorrowedLocalHost = Omit<LocalHostService, "start" | "stop">;
