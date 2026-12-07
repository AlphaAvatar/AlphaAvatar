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
import { HostRegistryError, type BorrowedRegistry, type LocalIdentity } from "./host-registry";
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
  /** Another Host runs on this computer than the one saved (`hostId`): not connected to.
   * `candidate`: its identity, as read, which the user reviews before choosing to use it. */
  | { readonly step: "changed"; readonly hostId: string; readonly candidate: LocalIdentity }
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
  /** Using another Host found here, the user's choice under way: a finding since ends it. */
  #confirming: AbortController | null = null;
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

  /** The identity of the Host running now, as its document over the link shows it, checked by
   * its own key. */
  async #read(link: LocalHostLink, crypto: PlatformCrypto, signal: AbortSignal): Promise<LocalIdentity> {
    const client = new HostClient({ baseUrl: THIS_COMPUTER, transport: link.transport, local: true });
    const { verified } = await reachLocal(client, { identityKey: null, sequence: 0 }, crypto, () => this.#clock.now(), { signal });
    const { document } = verified;
    const fingerprint = await fingerprintOf(document.identity_key, crypto);
    return { hostId: document.host_id, identityKey: document.identity_key, fingerprint: fingerprint ?? "", sequence: document.sequence };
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
    let identity: LocalIdentity | null = null;
    try {
      identity = await this.#read(link, crypto, signal);
      if (!fresh()) return;
      const entry = await this.#registry.saveLocal({ name: link.computerName, identity });
      if (fresh()) this.#show({ step: "saved", entryId: entry.id });
    } catch (error) {
      if (!fresh()) return;
      const changed = error instanceof HostRegistryError && error.kind === "identity_changed";
      if (changed && identity !== null) this.#show({ step: "changed", hostId: saved?.identity.hostId ?? "", candidate: identity });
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
    // What runs here is read again: a choice under way to use another Host ends (not written,
    // where it was not yet), and the user reviews what runs now.
    this.#confirming?.abort();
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
   * Another Host runs on this computer than the one saved (`changed`), and the user reviewed it
   * (`reviewed`: its identity, as the page showed it) and chose to use it. Only that Host is
   * taken: the one running is read again first, and another identity than the one reviewed
   * (the Host here changed meanwhile) is shown for review instead. It replaces the one saved in
   * one write (`replaceLocal`): until then the one saved stays, and a failure keeps it. The
   * Host running changing before the write (a finding since) ends the choice, nothing written;
   * once written, a finding since shows what runs now. Nothing changes on either Host.
   */
  async useRunning(reviewed: LocalIdentity): Promise<void> {
    const link = this.#link;
    const crypto = this.#crypto;
    const step = this.#step;
    const saved = this.#registry.snapshot().hosts.find((host) => host.local);
    const replacing = saved?.identity.identityKey ?? null;
    if (!this.#started || link === null || crypto === null || saved === undefined || replacing === null) return;
    if (step.step !== "changed" || step.candidate.identityKey !== reviewed.identityKey) return; // Another one to review since
    this.#confirming?.abort();
    const controller = new AbortController();
    this.#confirming = controller;
    const fresh = () => this.#started && this.#confirming === controller && !controller.signal.aborted;
    try {
      let running: LocalIdentity;
      try {
        running = await this.#read(link, crypto, controller.signal);
      } catch {
        if (fresh()) this.#show({ step: "unreadable", problem: "This computer's Host could not be read again: the Host saved for it is kept" });
        return;
      }
      if (!fresh()) return;
      if (running.identityKey !== reviewed.identityKey) {
        this.#show({ step: "changed", hostId: saved.identity.hostId ?? "", candidate: running }); // Reviewed again
        return;
      }
      let entry;
      try {
        entry = await this.#registry.replaceLocal({ name: link.computerName, identity: running }, replacing, { signal: controller.signal });
      } catch {
        if (fresh()) this.#show({ step: "unreadable", problem: "The Host saved for this computer could not be replaced: it is kept" });
        return;
      }
      if (fresh()) this.#show({ step: "saved", entryId: entry.id });
    } finally {
      if (this.#confirming === controller) this.#confirming = null;
    }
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
    this.#confirming?.abort();
    this.#confirming = null;
  }
}

/** The service as screens borrow it. */
export type BorrowedLocalHost = Omit<LocalHostService, "start" | "stop">;
