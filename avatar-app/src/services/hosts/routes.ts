/**
 * Choosing a route to a Host (log §30.4.4, §31.2.3). A saved Host has one or more routes (its
 * management URLs: entered here, or listed by its signed document); its identity and this
 * device's credential are the Host's, whichever route reaches it. `RouteProber.probe` tries
 * them with `attempt`, a read over each route's own connection (its version, its document, the
 * key it presents: `reachRoute`), and takes the first that proves the identity.
 *
 * - Which: on `cellular`, none of a local network; offline (`none`), only this device's own
 *   (loopback); on `wifi`, `wired` or a network of a kind not told (`unknown`: never taken for
 *   "no LAN"), all.
 * - When: this device's own and a local network's at once, the others `stagger` ms (250) later;
 *   at once too when one of a local network already failed on this network (`epoch`), when no
 *   route is of a local network, or for the route last taken on this kind of network
 *   (`preferred`). A local network's route that fails starts the others waiting at once, so an
 *   unreachable LAN never holds them up.
 * - How long: `lan` ms (1.5 s) for a local network's route or this device's, `remote` ms for
 *   another; then it is given up (`timeout`), its requests aborted.
 * - At most `parallel` attempts at once. The first that proves the identity ends the others,
 *   and so does the caller's signal: what they still get is dropped.
 *
 * It only reads. A change is its caller's to send, once, over the route taken: never again over
 * another route, whatever became of it.
 */
import type { Clock } from "../../platform/clock";
import type { DeviceNetwork, NetworkKind } from "../../platform/network";
import { HostError } from "../../protocol";
import { IdentityError } from "./verify";

/** `local`: this device (loopback); `lan`: a local network's; `remote`: any other. */
export type RouteKind = "local" | "lan" | "remote";

export interface RouteTiming {
  /** How long a route of this device or a local network has to prove the identity. */
  readonly lan: number;
  /** How long any other route has. */
  readonly remote: number;
  /** How long the other routes wait for those of a local network, unless one failed. */
  readonly stagger: number;
  /** At most this many routes tried at once. */
  readonly parallel: number;
}

export const ROUTE_TIMING: RouteTiming = { lan: 1_500, remote: 10_000, stagger: 250, parallel: 4 };

/** The networks a route is remembered as preferred on: every one but offline. */
export type PreferredNetwork = Exclude<NetworkKind, "none">;

export interface RouteFailure {
  readonly address: string;
  readonly kind: RouteKind;
  readonly error: unknown;
}

/** No route proved the identity: why each tried failed, in the order they were tried; none
 * when this network allows none of the Host's routes (offline, say). */
export class RoutesFailed extends Error {
  override readonly name = "RoutesFailed";

  constructor(
    readonly failures: readonly RouteFailure[],
    readonly network: NetworkKind,
  ) {
    super(failures.length === 0 ? "No route of the Host can be tried on this network" : "No route of the Host proved its identity");
  }
}

export interface Taken<T> {
  readonly address: string;
  readonly kind: RouteKind;
  readonly value: T;
  /** The network it was taken on. */
  readonly network: NetworkKind;
}

const PRIVATE_V4 = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;
const LOCAL_V6 = /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i;

/** What kind of route `address` is, by its host: loopback; a private or link-local address,
 * a `.local` name or a single-label one; or any other. */
export function routeKind(address: string): RouteKind {
  let host: string;
  try {
    host = new URL(address).hostname.toLowerCase();
  } catch {
    return "remote";
  }
  if (host === "localhost" || host === "[::1]" || /^127\./.test(host)) return "local";
  if (PRIVATE_V4.test(host) || LOCAL_V6.test(host) || host.endsWith(".local")) return "lan";
  const ip = /^[\d.]+$/.test(host) || host.startsWith("[");
  return !ip && !host.includes(".") ? "lan" : "remote";
}

/** How telling a route's failure is, most first: the identity's own document refused (old,
 * expired, a key it does not list); another version; another identity answering; a
 * certificate nothing vouches for; a redirect; an error answered; no answer in time; none. */
function rank(error: unknown): number {
  if (error instanceof IdentityError) return error.problem === "identity" ? 2 : 0;
  if (!(error instanceof HostError)) return 7;
  if (error.kind === "version_mismatch" || error.kind === "unconfirmed") return 1;
  if (error.kind === "untrusted") return 3;
  if (error.kind === "redirected") return 4;
  if (error.detail.status !== undefined || error.kind === "server" || error.kind === "host_stopping") return 5;
  return error.kind === "timeout" ? 6 : 7;
}

/** The failure that says the most of why no route proved the identity; the first route's of
 * those that say as much. */
export function mostTelling(failures: readonly RouteFailure[]): RouteFailure | null {
  return failures.reduce<RouteFailure | null>((best, failure) => (best === null || rank(failure.error) < rank(best.error) ? failure : best), null);
}

interface Planned {
  readonly address: string;
  readonly kind: RouteKind;
  readonly at: number;
  readonly budget: number;
}

export interface RouteProberOptions {
  readonly network: DeviceNetwork;
  readonly clock: Clock;
  readonly timing?: Partial<RouteTiming>;
}

/** Probes routes, and remembers which of a local network failed on the current network, for
 * every probe after (shared by the App's runtime: supervision and pairing alike). */
export class RouteProber {
  readonly #network: DeviceNetwork;
  readonly #clock: Clock;
  readonly #timing: RouteTiming;
  // A local network's routes that failed, by the network (`epoch`) they failed on.
  readonly #failed = new Map<string, number>();

  constructor(options: RouteProberOptions) {
    this.#network = options.network;
    this.#clock = options.clock;
    this.#timing = { ...ROUTE_TIMING, ...options.timing };
  }

  /** The network as the platform tells it now. */
  get network(): NetworkKind {
    return this.#network.current().kind;
  }

  #plan(routes: readonly string[], network: NetworkKind, epoch: number, preferred: string | null): Planned[] {
    for (const [address, at] of this.#failed) if (at !== epoch) this.#failed.delete(address);
    const allowed = [...new Set(routes)]
      .map((address) => ({ address, kind: routeKind(address) }))
      .filter(({ kind }) => (network === "none" ? kind === "local" : network !== "cellular" || kind !== "lan"));

    // The route last taken on this network first; then this device's, a local network's, others.
    const order: Record<RouteKind, number> = { local: 0, lan: 1, remote: 2 };
    allowed.sort((a, b) => Number(b.address === preferred) - Number(a.address === preferred) || order[a.kind] - order[b.kind]);
    const near = allowed.some(({ kind }) => kind !== "remote");
    const failed = allowed.some(({ address, kind }) => kind === "lan" && this.#failed.get(address) === epoch);
    const { lan, remote, stagger } = this.#timing;
    return allowed.map(({ address, kind }) => ({
      address,
      kind,
      at: kind !== "remote" || address === preferred || !near || failed ? 0 : stagger,
      budget: kind === "remote" ? remote : lan,
    }));
  }

  /**
   * The first of `routes` over which `attempt` succeeds, the route last taken on this kind of
   * network (`preferred`) first; `RoutesFailed` when none does. Ends, its attempts with it, when
   * `signal` aborts (rejecting with `aborted`).
   */
  probe<T>(
    routes: readonly string[],
    attempt: (address: string, signal: AbortSignal) => Promise<T>,
    { preferred = null, signal }: { readonly preferred?: string | null; readonly signal?: AbortSignal } = {},
  ): Promise<Taken<T>> {
    const { kind: network, epoch } = this.#network.current();
    const planned = this.#plan(routes, network, epoch, preferred);
    if (planned.length === 0) return Promise.reject(new RoutesFailed([], network));
    if (signal?.aborted) return Promise.reject(new HostError("aborted", "The probe was ended"));
    const clock = this.#clock;
    const { parallel } = this.#timing;

    return new Promise<Taken<T>>((resolve, reject) => {
      const failures: (RouteFailure | undefined)[] = [];
      const controllers = new Set<AbortController>();
      const budgets = new Set<unknown>();
      const waiting = new Map<number, unknown>();
      const queued: number[] = [];
      let running = 0;
      let ended = 0;
      let done = false;

      const finish = (settle: () => void) => {
        done = true;
        signal?.removeEventListener("abort", stopped);
        waiting.forEach((timer) => clock.clearTimeout(timer));
        waiting.clear();
        budgets.forEach((timer) => clock.clearTimeout(timer));
        controllers.forEach((controller) => controller.abort());
        settle();
      };
      const stopped = () => finish(() => reject(new HostError("aborted", "The probe was ended")));
      signal?.addEventListener("abort", stopped, { once: true });

      // A local network's route failed: the routes waiting for it start now.
      const hurry = () => {
        const now = [...waiting.keys()];
        waiting.forEach((timer) => clock.clearTimeout(timer));
        waiting.clear();
        now.forEach((index) => run(index));
      };

      const run = (index: number) => {
        if (done) return;
        if (running >= parallel) {
          queued.push(index);
          return;
        }
        running += 1;
        const route = planned[index]!;
        const controller = new AbortController();
        controllers.add(controller);
        let late = false;
        const budget = clock.setTimeout(() => {
          late = true;
          controller.abort();
        }, route.budget);
        budgets.add(budget);

        attempt(route.address, controller.signal).then(
          (value) => {
            clock.clearTimeout(budget);
            budgets.delete(budget);
            controllers.delete(controller); // Taken: the others end, not it.
            if (!done) finish(() => resolve({ address: route.address, kind: route.kind, value, network }));
          },
          (error: unknown) => {
            clock.clearTimeout(budget);
            budgets.delete(budget);
            controllers.delete(controller);
            running -= 1;
            if (done) return;
            const given = late ? new HostError("timeout", `No proof of the identity within ${route.budget} ms`) : error;
            failures[index] = { address: route.address, kind: route.kind, error: given };
            if (route.kind === "lan") {
              this.#failed.set(route.address, epoch);
              hurry();
            }
            ended += 1;
            if (ended === planned.length) {
              const all = failures.filter((failure): failure is RouteFailure => failure !== undefined);
              finish(() => reject(new RoutesFailed(all, network)));
            } else if (queued.length > 0) {
              run(queued.shift()!);
            }
          },
        );
      };

      planned.forEach((route, index) => {
        if (route.at === 0) run(index);
        else waiting.set(index, clock.setTimeout(() => {
          waiting.delete(index);
          run(index);
        }, route.at));
      });
    });
  }
}
