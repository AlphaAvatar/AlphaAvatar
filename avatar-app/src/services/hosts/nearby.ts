import type { NearbyBrowser, NearbyFound, NearbyView } from "../../platform/network";
import type { BorrowedRegistry } from "./host-registry";

/** At most this many Hosts are listed: a network announcing more lists the first. */
const LISTED = 32;

/**
 * A Host announced on this device's network, as a candidate: its name there, the host_id it
 * announced, and the address it was found at (null: not resolved yet). `saved`: the saved Host
 * whose host_id it announced, a hint only: anyone may announce any host_id, so it is never taken
 * for that Host, nor sent anything of it (pairing proves the identity, as at any address).
 */
export interface NearbyHost {
  readonly name: string;
  readonly hostId: string | null;
  readonly address: string | null;
  readonly saved: string | null;
}

/** What Add Host shows of this network: nothing to find here (`unsupported`: a browser), not
 * browsing (`idle`), the Hosts found so far, the system's Local Network setting refusing this
 * App (`blocked`), or a browse that failed. */
export type NearbyState =
  | { readonly step: "unsupported" }
  | { readonly step: "idle" }
  | { readonly step: "browsing"; readonly found: readonly NearbyHost[] }
  | { readonly step: "blocked" }
  | { readonly step: "failed"; readonly problem: string | null };

/** The service as screens borrow it: they watch while they show the list, and never close it. */
export interface BorrowedNearby {
  subscribe(listener: () => void): () => void;
  snapshot(): NearbyState;
  /** Browse while the caller shows what is found: the function answered stops its watch (the
   * browse ends with the last). */
  watch(): () => void;
}

/**
 * Hosts announced on this device's network (DNS-SD; KD-63, log §116), for adding a Host without
 * typing an address: candidates only. Choosing one pairs as with an address entered by hand (the
 * Host's code, its identity compared, its owner's approval): being found grants nothing. A browse
 * runs only while a page watches; the runtime's close ends it.
 */
export class NearbyHosts implements BorrowedNearby {
  readonly #browser: NearbyBrowser | null;
  readonly #registry: BorrowedRegistry;
  readonly #listeners = new Set<() => void>();
  #state: NearbyState;
  #watching = 0;
  #stop: (() => void) | null = null;

  constructor(options: { readonly browser: NearbyBrowser | null; readonly registry: BorrowedRegistry }) {
    this.#browser = options.browser;
    this.#registry = options.registry;
    this.#state = options.browser === null ? { step: "unsupported" } : { step: "idle" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): NearbyState => this.#state;

  #show(state: NearbyState): void {
    this.#state = state;
    this.#listeners.forEach((listener) => listener());
  }

  /** Each Host found, named as announced, with the saved Host it claims (a hint): resolved ones
   * first, then by name; each address once. */
  #listed(found: readonly NearbyFound[]): NearbyHost[] {
    const saved = this.#registry.snapshot().hosts;
    const seen = new Set<string>();
    const hosts: NearbyHost[] = [];
    for (const one of found) {
      if (one.address !== null) {
        if (seen.has(one.address)) continue;
        seen.add(one.address);
      }
      const claimed = one.hostId === null ? undefined : saved.find((host) => host.identity.hostId === one.hostId);
      hosts.push({ ...one, saved: claimed?.id ?? null });
    }
    hosts.sort((a, b) => Number(a.address === null) - Number(b.address === null) || a.name.localeCompare(b.name));
    return hosts.slice(0, LISTED);
  }

  #told = (view: NearbyView): void => {
    if (this.#stop === null) return; // Stopped meanwhile: what it still told is no state
    if (view.state === "blocked") this.#show({ step: "blocked" });
    else if (view.state === "failed") this.#show({ step: "failed", problem: view.problem });
    else this.#show({ step: "browsing", found: this.#listed(view.found) });
  };

  readonly watch = (): (() => void) => {
    if (this.#browser === null) return () => undefined;
    this.#watching += 1;
    if (this.#stop === null) {
      this.#show({ step: "browsing", found: [] });
      this.#stop = this.#browser.browse(this.#told);
    }
    let watched = true;
    return () => {
      if (!watched) return;
      watched = false;
      this.#watching -= 1;
      if (this.#watching === 0) this.#end();
    };
  };

  #end(): void {
    const stop = this.#stop;
    this.#stop = null;
    stop?.();
    if (this.#browser !== null) this.#show({ step: "idle" });
  }

  /** The runtime closes: a browse under way ends. */
  close(): void {
    this.#watching = 0;
    this.#end();
  }
}
