/**
 * The Host application's own page: this computer's Host, its management service and what the
 * application offers around it (opening the App it serves, Devices & access, a request waiting).
 * Starting the management service runs the Host's management API only: no Avatar starts with
 * it, and none is said to.
 */
import type { HostInfo, HostWindowBridge } from "../../../../../../platform/desktop";
import type { PairingRequest } from "../../../../../../protocol";

export type { HostInfo, HostService } from "../../../../../../platform/desktop";

export type HostHomeStep =
  | { readonly step: "unavailable" }
  | { readonly step: "reading" }
  /** `waiting`: a first device's request on this computer, to review (only while the service
   * runs); `busy`: the service is being started or stopped. */
  | { readonly step: "ready"; readonly host: HostInfo; readonly waiting: PairingRequest | null; readonly busy: boolean }
  | { readonly step: "unreadable" };

export class HostHome {
  readonly #bridge: HostWindowBridge | null;
  #step: HostHomeStep;
  #page = 0;
  #running: Promise<void> | null = null;
  #unsubscribe: (() => void) | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(bridge: HostWindowBridge | null) {
    this.#bridge = bridge;
    this.#step = bridge === null ? { step: "unavailable" } : { step: "reading" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): HostHomeStep => this.#step;

  #show(step: HostHomeStep): void {
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  #on(): (step: HostHomeStep) => boolean {
    const page = this.#page;
    return (step) => {
      if (page !== this.#page) return false;
      this.#show(step);
      return true;
    };
  }

  #alone(work: () => Promise<void>): Promise<void> {
    if (this.#running !== null) return this.#running;
    const running = work();
    this.#running = running;
    const ended = () => {
      if (this.#running === running) this.#running = null;
    };
    void running.then(ended, ended);
    return running;
  }

  /** The request waiting, read only while the service runs (none can be read otherwise). */
  async #waiting(host: HostInfo): Promise<PairingRequest | null> {
    if (host.service.state !== "running") return null;
    const view = await this.#bridge!.pairing().catch(() => null);
    return view?.requests.find((request) => request.kind === "local" && request.state === "pending") ?? null;
  }

  async #load(): Promise<void> {
    const bridge = this.#bridge;
    if (bridge === null) return;
    const show = this.#on();
    let host: HostInfo;
    try {
      host = await bridge.host();
    } catch {
      show({ step: "unreadable" });
      return;
    }
    show({ step: "ready", host, waiting: await this.#waiting(host), busy: false });
  }

  /** Read the Host again; and again whenever the native side says it changed. */
  load(): Promise<void> {
    if (this.#bridge !== null && this.#unsubscribe === null) this.#unsubscribe = this.#bridge.subscribe(() => void this.load());
    return this.#alone(() => this.#load());
  }

  async #service(action: "start" | "stop"): Promise<void> {
    const bridge = this.#bridge;
    const step = this.#step;
    if (bridge === null || step.step !== "ready") return;
    const show = this.#on();
    show({ ...step, busy: true });
    let host: HostInfo;
    try {
      host = await bridge.service(action);
    } catch {
      host = await bridge.host().catch(() => step.host);
    }
    show({ step: "ready", host, waiting: await this.#waiting(host), busy: false });
  }

  /** Start or stop the management service (never the Avatar). */
  service(action: "start" | "stop"): Promise<void> {
    return this.#alone(() => this.#service(action));
  }

  /** Open the App this Host serves in this computer's browser. */
  openApp(): void {
    void this.#bridge?.openApp().catch(() => undefined);
  }

  leave(): void {
    this.#page += 1;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#running = null;
    this.#step = this.#bridge === null ? { step: "unavailable" } : { step: "reading" };
  }
}
