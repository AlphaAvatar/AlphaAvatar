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
import type { Clock } from "../../../../platform/environment";
import { systemClock } from "../../../../platform/environment";
import type { PlatformCrypto } from "../../../../platform/crypto";
import type { LocalHostLink, LocalService } from "../../../../platform/desktop";
import { HostError, fingerprintOf } from "../../../../protocol";
import { HostClient } from "../../host/connection/host-client";
import { HostRegistryError, type BorrowedRegistry, type LocalIdentity } from "../../host-registry";
import { reachLocal } from "../../host/connection/reach";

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
  /** The user chose `candidate`: the one saved (`replacing`, its identity key) is being replaced. */
  | { readonly step: "replacing"; readonly hostId: string; readonly candidate: LocalIdentity; readonly replacing: string }
  /** The replacement's write ended with no reliable answer: whether `candidate` or the one it
   * was replacing is saved now is not known, until storage is read again (`checkReplacement`). */
  | { readonly step: "replace_unknown"; readonly hostId: string; readonly candidate: LocalIdentity; readonly replacing: string }
  /** What it said could not be read or checked, or not saved: found again on the next change. */
  | { readonly step: "unreadable"; readonly problem: string };

export interface LocalHostOptions {
  readonly registry: BorrowedRegistry;
  readonly link: LocalHostLink | null;
  readonly crypto: PlatformCrypto | null;
  readonly clock?: Clock;
}

/** What asking the application to open Devices & access answered. */
export type LocalAccessOpened = "opened" | "failed" | "unavailable";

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
  /** Using another Host found here, the user's choice under way: a finding since ends it; the
   * same choice asked again (a second tap) is that one. */
  #confirming: { readonly controller: AbortController; readonly identityKey: string; readonly done: Promise<void> } | null = null;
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
    // Disconnected here by the person: not probed on its own (at start, a service change), until
    // they connect it again. The service's own state above is the application's, not the Host's.
    if (saved?.disconnected === true) {
      this.#show({ step: "saved", entryId: saved.id });
      return;
    }
    let identity: LocalIdentity | null = null;
    try {
      identity = await this.#read(link, crypto, signal);
      // Disconnected while it was read: nothing more is asked, and what came is not saved.
      if (!fresh() || this.#localDisconnected()) return;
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
    this.#confirming?.controller.abort();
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
  useRunning(reviewed: LocalIdentity): Promise<void> {
    // The same choice asked again while it is under way (a second tap): that one, never another
    // replacement expecting what the first may have replaced already.
    const under = this.#confirming;
    if (under !== null && under.identityKey === reviewed.identityKey && !under.controller.signal.aborted) return under.done;
    const link = this.#link;
    const crypto = this.#crypto;
    const step = this.#step;
    const saved = this.#registry.snapshot().hosts.find((host) => host.local);
    const replacing = saved?.identity.identityKey ?? null;
    if (!this.#started || link === null || crypto === null || saved === undefined || replacing === null) return Promise.resolve();
    if (step.step !== "changed" || step.candidate.identityKey !== reviewed.identityKey) return Promise.resolve(); // Another one to review since
    under?.controller.abort();
    const controller = new AbortController();
    const done = this.#use(link, crypto, reviewed, saved.identity.hostId ?? "", replacing, controller);
    this.#confirming = { controller, identityKey: reviewed.identityKey, done };
    return done;
  }

  async #use(link: LocalHostLink, crypto: PlatformCrypto, reviewed: LocalIdentity, savedHostId: string, replacing: string, controller: AbortController): Promise<void> {
    const fresh = () => this.#started && this.#confirming?.controller === controller && !controller.signal.aborted;
    this.#show({ step: "replacing", hostId: savedHostId, candidate: reviewed, replacing });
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
        this.#show({ step: "changed", hostId: savedHostId, candidate: running }); // Reviewed again
        return;
      }
      let entry;
      try {
        entry = await this.#registry.replaceLocal({ name: link.computerName, identity: running }, replacing, { signal: controller.signal });
      } catch (error) {
        if (!fresh()) return;
        const outcome = error instanceof HostRegistryError ? error.outcome : null;
        if (outcome === "unknown" || outcome === "partial") {
          // Written or not, nobody can say yet: neither is claimed, nothing is replaced again.
          this.#show({ step: "replace_unknown", hostId: savedHostId, candidate: reviewed, replacing });
        } else if (error instanceof HostRegistryError && error.kind === "superseded") {
          void this.find(); // The one saved is not the one replaced any more: as it is now
        } else {
          this.#show({ step: "unreadable", problem: "The Host saved for this computer could not be replaced: it is kept" });
        }
        return;
      }
      if (fresh()) this.#show({ step: "saved", entryId: entry.id });
    } finally {
      if (this.#confirming?.controller === controller) this.#confirming = null;
    }
  }

  /**
   * After a replacement whose outcome was not known (`replace_unknown`): read storage again and
   * say which is saved, the one reviewed (saved) or the one it replaced (to review again, the
   * user choosing anew); anything else, found as it is. Read back failing, still not known.
   * Nothing is written here.
   */
  async checkReplacement(): Promise<void> {
    const step = this.#step;
    if (!this.#started || step.step !== "replace_unknown") return;
    try {
      await this.#registry.reread();
    } catch {
      return; // Still not known: said so, as it is shown
    }
    if (this.#step !== step) return;
    const saved = this.#registry.snapshot().hosts.find((host) => host.local);
    const key = saved?.identity.identityKey ?? null;
    if (saved !== undefined && key === step.candidate.identityKey) this.#show({ step: "saved", entryId: saved.id });
    else if (key === step.replacing) this.#show({ step: "changed", hostId: step.hostId, candidate: step.candidate });
    else await this.find();
  }

  /** Open Devices & access, the application's own window (the system verifies whoever is at this
   * computer there), and say what the application answered: opened; `failed`, it did not (nothing
   * was changed); `unavailable`, no application here to ask (a browser, iOS). Nothing is taken for
   * opened before the application says so. */
  async devicesAndAccess(): Promise<LocalAccessOpened> {
    const link = this.#link;
    if (link === null) return "unavailable";
    try {
      await link.devicesAndAccess();
      return "opened";
    } catch {
      return "failed";
    }
  }

  // Lifecycle

  /** Find it now, and again whenever the application says the service changed. */
  start(): void {
    if (this.#started || this.#link === null) return;
    this.#started = true;
    const offLink = this.#link.subscribe(() => void this.find());
    // Connected again after being disconnected here: found again at once.
    let disconnected = this.#localDisconnected();
    const offRegistry = this.#registry.subscribe(() => {
      const now = this.#localDisconnected();
      if (!disconnected && now) this.#disconnectedHere();
      if (disconnected && !now) void this.find();
      disconnected = now;
    });
    this.#unsubscribe = () => {
      offLink();
      offRegistry();
    };
    void this.find();
  }

  /** Disconnected here: a finding under way (automatic) ends, its requests aborted and its
   * answers dropped. A choice the person made (`useRunning`) runs its own course. */
  #disconnectedHere(): void {
    this.#finding?.abort();
    this.#finding = null;
    const saved = this.#registry.snapshot().hosts.find((host) => host.local);
    if (saved !== undefined) this.#show({ step: "saved", entryId: saved.id });
  }

  #localDisconnected(): boolean {
    return this.#registry.snapshot().hosts.find((host) => host.local)?.disconnected === true;
  }

  stop(): void {
    this.#started = false;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#finding?.abort();
    this.#finding = null;
    this.#confirming?.controller.abort();
    this.#confirming = null;
  }
}

/** The service as screens borrow it. */
export type BorrowedLocalHost = Omit<LocalHostService, "start" | "stop">;
