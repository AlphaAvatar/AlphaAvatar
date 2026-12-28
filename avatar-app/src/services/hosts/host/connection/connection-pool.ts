/**
 * The connections to every saved Host at once: one supervisor per Host (its identity, its
 * credential, its routes, its checks, retries and cancellation its own), all of them running
 * while the App runs. One Host refused, restarted or unreachable leaves the others as they are.
 * The registry's choice is only the Host the managing pages show: `chosen` follows it, giving
 * that Host's connection; choosing another disconnects nothing, and a late answer of the Host
 * left stays that Host's (never shown as the chosen one's). The routes of one Host stay that
 * Host's (R6): no Host is another's route.
 */
import { systemClock } from "../../../../platform/environment";
import { unchangingNetwork } from "../../../../platform/network";
import { HostError } from "../../../../protocol";
import type { HostClient } from "./host-client";
import { RouteProber } from "./routes";
import { ConnectionSupervisor, type BorrowedSupervisor, type ConnectionSupervisorOptions } from "./connection-supervisor";
import { EMPTY_VIEW, type ConnectionView } from "./connection-view";

/** A supervisor's options, for every Host alike (each its own `entryId`). */
export type ConnectionPoolOptions = Omit<ConnectionSupervisorOptions, "entryId">;

/** The view of no Host: nothing chosen, or a Host not saved. */
const IDLE: ConnectionView = { ...EMPTY_VIEW, supervision: "idle" };
/** The view once the pool stopped (the App's runtime closed). */
const STOPPED: ConnectionView = { ...EMPTY_VIEW, supervision: "stopped" };

/** A Host not supervised: idle, nothing to refresh, nothing operated. */
const NONE: BorrowedSupervisor = {
  subscribe: () => () => undefined,
  snapshot: () => IDLE,
  refresh: () => undefined,
  toJSON: () => IDLE,
  operate: () => Promise.reject(new HostError("not_found", "This Host is not connected here")),
  reachOver: () => Promise.reject(new HostError("not_found", "This Host is not connected here")),
};

/** The chosen Host's connection, as one supervisor shows it: the supervisor of whichever Host
 * the registry chose, swapped as the choice changes. */
class ChosenConnection implements BorrowedSupervisor {
  #shown: BorrowedSupervisor | null = null;
  #stopped = true; // Until the pool starts, as a supervisor not started
  #off: (() => void) | null = null;
  readonly #listeners = new Set<() => void>();

  /** Follow the chosen Host: its supervisor's changes only; `stopped`, none any more. */
  follow(next: BorrowedSupervisor | null, stopped = false): void {
    if (next === this.#shown && stopped === this.#stopped) return;
    this.#stopped = stopped;
    this.#off?.();
    this.#shown = next;
    this.#off = next === null ? null : next.subscribe(() => this.#listeners.forEach((listener) => listener()));
    this.#listeners.forEach((listener) => listener());
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): ConnectionView => this.#shown?.snapshot() ?? (this.#stopped ? STOPPED : IDLE);

  refresh(): void {
    this.#shown?.refresh();
  }

  operate<T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, options?: { readonly signal?: AbortSignal }): Promise<T> {
    return this.#shown?.operate(work, options) ?? Promise.reject(new HostError("not_found", "No Host is chosen"));
  }

  reachOver(address: string, options?: { readonly signal?: AbortSignal }): ReturnType<BorrowedSupervisor["reachOver"]> {
    return this.#shown?.reachOver(address, options) ?? Promise.reject(new HostError("not_found", "No Host is chosen"));
  }

  toJSON(): ConnectionView {
    return this.snapshot();
  }
}

export class ConnectionPool {
  readonly #options: ConnectionPoolOptions;
  readonly #supervisors = new Map<string, ConnectionSupervisor>();
  readonly #chosen = new ChosenConnection();
  #unsubscribe: (() => void) | null = null;
  #started = false;

  /** One route prober for every Host (one subscription to the device's network), unless given. */
  constructor(options: ConnectionPoolOptions) {
    const network = options.network ?? unchangingNetwork();
    this.#options = { ...options, network, routes: options.routes ?? new RouteProber({ network, clock: options.clock ?? systemClock }) };
  }

  /** The chosen Host's connection: what the managing pages show. */
  get chosen(): BorrowedSupervisor {
    return this.#chosen;
  }

  /** One saved Host's connection; idle for a Host not saved. */
  of(entryId: string): BorrowedSupervisor {
    return this.#supervisors.get(entryId) ?? NONE;
  }

  /** The Hosts supervised now. */
  supervised(): readonly string[] {
    return [...this.#supervisors.keys()];
  }

  /** One supervisor per saved Host: made for a Host saved, stopped for one forgotten. */
  readonly #sync = (): void => {
    if (!this.#started) return;
    const snapshot = this.#options.registry.snapshot();
    if (snapshot.state !== "ready") return;
    const saved = new Set(snapshot.hosts.map((host) => host.id));
    for (const [id, supervisor] of this.#supervisors) {
      if (saved.has(id)) continue;
      this.#supervisors.delete(id);
      void supervisor.stop();
    }
    for (const id of saved) {
      if (this.#supervisors.has(id)) continue;
      const supervisor = new ConnectionSupervisor({ ...this.#options, entryId: id });
      this.#supervisors.set(id, supervisor);
      supervisor.start();
    }
    const selected = snapshot.selectedId;
    this.#chosen.follow(selected === null ? null : (this.#supervisors.get(selected) ?? null));
  };

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#unsubscribe = this.#options.registry.subscribe(this.#sync);
    this.#sync();
  }

  /** Stop every supervisor: their requests aborted; nothing on any Host stops. */
  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    const stopping = [...this.#supervisors.values()].map((supervisor) => supervisor.stop());
    this.#supervisors.clear();
    this.#chosen.follow(null, true);
    await Promise.all(stopping);
  }
}

/** The pool as the App's services lend it: every Host's connection, never its lifecycle. */
export type BorrowedConnections = Pick<ConnectionPool, "chosen" | "of" | "supervised">;
