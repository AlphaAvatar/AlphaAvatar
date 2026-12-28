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
 *   another; then it has failed (`timeout`) there and then, its requests aborted and whatever
 *   it still gets dropped.
 * - At most `parallel` attempts at once, one place kept for the routes of no local network, so
 *   that unreachable LAN routes never hold them up. The first that proves the identity ends the
 *   others, and so does the caller's signal: what they still get is dropped.
 * - A route that proved the identity and then failed its caller (the challenge, a read: `demote`)
 *   is tried on this network only once every other route has failed, until it serves again
 *   (`restore`): another route is never held back by one that keeps proving itself and failing.
 *   Demoted routes are then tried one at a time, the one demoted longest ago first, so that each
 *   gets its turn: a fast one that keeps failing never keeps a slower one from being taken. A
 *   demotion or restoration counts only on the network its probe was on (`epoch`): a late answer
 *   from an earlier network changes nothing of this one.
 *
 * - A relay's route only where the caller allows it (`relay`: this device's choice for that Host,
 *   KD-63): never on the Host's word alone, nor by default.
 *
 * It only reads. A change is its caller's to send, once, over the route taken: never again over
 * another route, whatever became of it.
 */
import type { Clock, Diagnostics } from "../../../../platform/environment";
import type { DeviceNetwork, NetworkKind } from "../../../../platform/network";
import { HostError, relayRoute } from "../../../../protocol";
import { IdentityError } from "./verify";

/** `local`: this device (loopback); `lan`: a local network's; `remote`: any other direct one;
 * `relay`: through a relay service (`relayRoute`), tried only after the direct ones. */
export type RouteKind = "local" | "lan" | "remote" | "relay";

/** Whether a route of `kind` is of no local network: it takes the time and place a far one does. */
const far = (kind: RouteKind) => kind === "remote" || kind === "relay";

export interface RouteTiming {
  /** How long a route of this device or a local network has to prove the identity. */
  readonly lan: number;
  /** How long any other route has. */
  readonly remote: number;
  /** How long the other routes wait for those of a local network, unless one failed. */
  readonly stagger: number;
  /** How long a relay route waits for the direct ones, unless they all failed: a direct route
   * that answers is taken first. */
  readonly relay: number;
  /** At most this many routes tried at once. */
  readonly parallel: number;
}

export const ROUTE_TIMING: RouteTiming = { lan: 1_500, remote: 10_000, stagger: 250, relay: 2_000, parallel: 4 };

/** The networks a route is remembered as preferred on: every one but offline. */
export type PreferredNetwork = Exclude<NetworkKind, "none">;

export interface RouteFailure {
  readonly address: string;
  readonly kind: RouteKind;
  readonly error: unknown;
}

/** No route proved the identity: why each tried failed, in the order they were tried; none
 * when this network allows none of the Host's routes (offline, say), or when the only ones are
 * a relay's the caller did not allow. `withheld`: the relay's routes left out so (KD-63): a
 * Host reached only through its relay waits for the person's choice, it is not offline. */
export class RoutesFailed extends Error {
  override readonly name = "RoutesFailed";

  constructor(
    readonly failures: readonly RouteFailure[],
    readonly network: NetworkKind,
    readonly withheld: readonly string[] = [],
  ) {
    super(failures.length === 0 ? "No route of the Host can be tried on this network" : "No route of the Host proved its identity");
  }
}

export interface Taken<T> {
  readonly address: string;
  readonly kind: RouteKind;
  readonly value: T;
  /** The network it was taken on, and which (`epoch`): what then fails over it counts there. */
  readonly network: NetworkKind;
  readonly epoch: number;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const LOCAL_V6 = /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i;

/** An IPv4 address's four numbers, as a URL's host writes it; null for anything else (a name,
 * even one beginning `127.`). */
function ipv4(host: string): readonly number[] | null {
  const found = IPV4.exec(host);
  const numbers = found === null ? null : found.slice(1).map(Number);
  return numbers !== null && numbers.every((number) => number <= 255) ? numbers : null;
}

/** What kind of route `address` is, by its host: this device (`localhost`, a loopback IP
 * address: never a name that only begins like one); a private or link-local address, a `.local`
 * name or a single-label one; or any other. */
export function routeKind(address: string): RouteKind {
  if (relayRoute(address) !== null) return "relay";
  let host: string;
  try {
    host = new URL(address).hostname.toLowerCase();
  } catch {
    return "remote";
  }
  if (host === "localhost" || host === "[::1]") return "local";
  const v4 = ipv4(host);
  if (v4 !== null) {
    const [a, b] = v4 as [number, number];
    if (a === 127) return "local";
    const near = a === 10 || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31);
    return near ? "lan" : "remote";
  }
  if (host.startsWith("[")) return LOCAL_V6.test(host) ? "lan" : "remote";
  return host.endsWith(".local") || !host.includes(".") ? "lan" : "remote";
}

/** Whether `address` is plain HTTP to this very device: the only plain HTTP a Host is trusted
 * over. */
export function plainLoopback(address: string): boolean {
  return address.startsWith("http://") && routeKind(address) === "local";
}

/** Whether a failure after a route proved the identity (its challenge, a read) says something
 * of the route, which another may not share: no answer, an error answered, an answer not this
 * protocol's, a certificate, a challenge not bound to it. Not the Host's own decision (a
 * credential refused, a scope missing, its version), which every route would give alike. */
export function routeFailed(error: unknown): boolean {
  if (error instanceof IdentityError) return true;
  if (!(error instanceof HostError)) return false;
  return !["aborted", "unauthorized", "forbidden", "version_mismatch", "unconfirmed", "conflict", "invalid_request"].includes(error.kind);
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
  /** Diagnostics on demand: each attempt's start (its kind, route and budget), its wait or
   * queue, and how it ended (proved, failed, its budget spent, ended by another or the caller);
   * its requests named by it (`p<probe>.<round>.<route>`). */
  readonly diagnostics?: Diagnostics | null;
}

/** Probes routes, and remembers which of a local network failed on the current network, for
 * every probe after (shared by the App's runtime: supervision and pairing alike). */
export class RouteProber {
  readonly #network: DeviceNetwork;
  readonly #clock: Clock;
  readonly #timing: RouteTiming;
  readonly #diagnostics: Diagnostics | null;
  #probes = 0;
  // A local network's routes that failed, and the routes that proved the identity and then
  // failed their caller, by the network (`epoch`) they failed on.
  readonly #failed = new Map<string, number>();
  readonly #demoted = new Map<string, { readonly epoch: number; readonly order: number }>();
  #demotions = 0;

  constructor(options: RouteProberOptions) {
    this.#network = options.network;
    this.#clock = options.clock;
    this.#timing = { ...ROUTE_TIMING, ...options.timing };
    this.#diagnostics = options.diagnostics ?? null;
  }

  /** The network as the platform tells it now. */
  /** The device's network, and which one (its `epoch`, changed by every change of network,
   * one back to the same kind included). */
  get current(): { readonly kind: NetworkKind; readonly epoch: number } {
    return this.#network.current();
  }

  get network(): NetworkKind {
    return this.#network.current().kind;
  }

  /** `address`, taken on network `epoch`, proved the identity, then failed its caller (its
   * challenge, a read: `routeFailed`): on that network, if it is still the current one, it is
   * tried only once every other route has failed, after those demoted before it. */
  demote(address: string, epoch: number): void {
    if (epoch !== this.#network.current().epoch) return;
    this.#demotions += 1;
    this.#demoted.set(address, { epoch, order: this.#demotions });
  }

  /** `address`, taken on network `epoch`, served its caller: tried as any other again there. */
  restore(address: string, epoch: number): void {
    if (this.#demoted.get(address)?.epoch === epoch) this.#demoted.delete(address);
  }

  #plan(routes: readonly string[], network: NetworkKind, epoch: number, preferred: string | null, relaying: boolean): Planned[] {
    const allowed = [...new Set(routes)]
      .map((address) => ({ address, kind: routeKind(address) }))
      .filter(({ kind }) => relaying || kind !== "relay")
      .filter(({ kind }) => (network === "none" ? kind === "local" : network !== "cellular" || kind !== "lan"));

    // The route last taken on this network first; then this device's, a local network's, others,
    // and a relay's last: it waits for the direct ones even when it was taken last (a direct
    // route that answers again is taken over it).
    const order: Record<RouteKind, number> = { local: 0, lan: 1, remote: 2, relay: 3 };
    allowed.sort((a, b) => Number(b.address === preferred) - Number(a.address === preferred) || order[a.kind] - order[b.kind]);
    const near = allowed.some(({ kind }) => !far(kind));
    const direct = allowed.some(({ kind }) => kind !== "relay");
    const failed = allowed.some(({ address, kind }) => kind === "lan" && this.#failed.get(address) === epoch);
    const { lan, remote, stagger, relay } = this.#timing;
    const at = (address: string, kind: RouteKind) => {
      if (kind === "relay") return direct ? relay : 0;
      return kind !== "remote" || address === preferred || !near || failed ? 0 : stagger;
    };
    return allowed.map(({ address, kind }) => ({ address, kind, at: at(address, kind), budget: far(kind) ? remote : lan }));
  }

  /** One round over `planned`: the first that proves the identity, or why each failed. */
  #round<T>(
    planned: readonly Planned[],
    attempt: (address: string, signal: AbortSignal) => Promise<T>,
    network: NetworkKind,
    epoch: number,
    signal: AbortSignal | undefined,
    trace: string,
  ): Promise<Taken<T>> {
    // Ended before this round began (between two): nothing of it starts.
    if (signal?.aborted) return Promise.reject(new HostError("aborted", "The probe was ended"));
    const clock = this.#clock;
    const diagnostics = this.#diagnostics;
    const note = (index: number, what: string) => diagnostics?.note(`probe ${trace}.${index} ${what}`);
    const { parallel } = this.#timing;
    // One place kept for the others, so that a local network's routes never fill them all.
    const others = planned.some(({ kind }) => far(kind));
    const nearLimit = Math.max(1, parallel - (others ? 1 : 0));

    return new Promise<Taken<T>>((resolve, reject) => {
      const failures: (RouteFailure | undefined)[] = [];
      const controllers = new Set<AbortController>();
      const budgets = new Set<unknown>();
      const waiting = new Map<number, unknown>();
      const queued: number[] = [];
      let running = 0;
      let runningNear = 0;
      let ended = 0;
      let done = false;

      const finish = (settle: () => void, how: string) => {
        diagnostics?.note(`probe ${trace} ${how} running=${controllers.size} network=${network}`);
        done = true;
        signal?.removeEventListener("abort", stopped);
        waiting.forEach((timer) => clock.clearTimeout(timer));
        waiting.clear();
        budgets.forEach((timer) => clock.clearTimeout(timer));
        controllers.forEach((controller) => controller.abort());
        settle();
      };
      const stopped = () => finish(() => reject(new HostError("aborted", "The probe was ended")), "stopped");
      signal?.addEventListener("abort", stopped, { once: true });

      // The direct routes left to end: once none is, a relay's waits no more.
      let direct = planned.filter(({ kind }) => kind !== "relay").length;

      // Start the routes waiting now (`relays`: the relay's too, all direct ones having failed).
      const hurry = (relays: boolean) => {
        const now = [...waiting.keys()].filter((index) => relays || planned[index]!.kind !== "relay");
        now.forEach((index) => {
          clock.clearTimeout(waiting.get(index));
          waiting.delete(index);
        });
        now.forEach((index) => run(index));
      };

      const fits = (index: number) => running < parallel && (far(planned[index]!.kind) || runningNear < nearLimit);
      const next = () => {
        const at = queued.findIndex(fits);
        if (at >= 0) run(queued.splice(at, 1)[0]!);
      };

      const run = (index: number) => {
        if (done) return;
        if (!fits(index)) {
          note(index, "queued");
          queued.push(index);
          return;
        }
        const route = planned[index]!;
        const near = !far(route.kind);
        running += 1;
        if (near) runningNear += 1;
        const controller = new AbortController();
        controllers.add(controller);
        diagnostics?.name(controller.signal, `${trace}.${index}`);
        note(index, `start kind=${route.kind} route=${route.address} budget=${route.budget}`);
        // Settled once: by its answer, its failure, or its time, whichever comes first.
        let over = false;
        const release = () => {
          over = true;
          clock.clearTimeout(budget);
          budgets.delete(budget);
          controllers.delete(controller);
          running -= 1;
          if (near) runningNear -= 1;
        };
        const failed = (error: unknown) => {
          if (over) return;
          release();
          if (done) return;
          note(index, `failed ${error instanceof HostError ? error.kind : "error"}`);
          failures[index] = { address: route.address, kind: route.kind, error };
          if (route.kind === "lan") {
            this.#failed.set(route.address, epoch);
            hurry(false);
          }
          if (route.kind !== "relay" && --direct === 0) hurry(true);
          ended += 1;
          if (ended === planned.length) {
            const all = failures.filter((failure): failure is RouteFailure => failure !== undefined);
            finish(() => reject(new RoutesFailed(all, network)), "failed");
          } else {
            next();
          }
        };
        // Its time up, it has failed now: what it still gets is dropped.
        const budget = clock.setTimeout(() => {
          note(index, `budget spent ms=${route.budget}`);
          controller.abort();
          failed(new HostError("timeout", `No proof of the identity within ${route.budget} ms`));
        }, route.budget);
        budgets.add(budget);

        attempt(route.address, controller.signal).then((value) => {
          if (over) return;
          release();
          if (done) return;
          note(index, "proved");
          finish(() => resolve({ address: route.address, kind: route.kind, value, network, epoch }), "taken");
        }, failed);
      };

      planned.forEach((route, index) => {
        if (route.at === 0) {
          run(index);
          return;
        }
        note(index, `waits ms=${route.at} kind=${route.kind}`);
        waiting.set(index, clock.setTimeout(() => {
          waiting.delete(index);
          run(index);
        }, route.at));
      });
    });
  }

  /**
   * The first of `routes` over which `attempt` succeeds, the route last taken on this kind of
   * network (`preferred`) first; `RoutesFailed` when none does. Routes demoted on this network
   * are tried only once the others have all failed, one at a time, the one demoted longest ago
   * first. Ends, its attempts with it, when `signal` aborts (rejecting with `aborted`), before a
   * round as within one. A relay's route is tried only with `relay` (this device allows it for
   * that Host); else it is left out, as one this network does not allow.
   */
  async probe<T>(
    routes: readonly string[],
    attempt: (address: string, signal: AbortSignal) => Promise<T>,
    { preferred = null, signal, relay = false }: { readonly preferred?: string | null; readonly signal?: AbortSignal; readonly relay?: boolean } = {},
  ): Promise<Taken<T>> {
    const { kind: network, epoch } = this.#network.current();
    for (const [address, at] of this.#failed) if (at !== epoch) this.#failed.delete(address);
    for (const [address, { epoch: at }] of this.#demoted) if (at !== epoch) this.#demoted.delete(address);
    const planned = this.#plan(routes, network, epoch, preferred, relay);
    const withheld = relay ? [] : [...new Set(routes)].filter((address) => routeKind(address) === "relay");
    if (planned.length === 0) throw new RoutesFailed([], network, withheld);
    if (signal?.aborted) throw new HostError("aborted", "The probe was ended");

    // Each round planned from its own routes: one held back never makes another wait. The
    // demoted, after the others, one at a time, the one demoted longest ago first.
    const demoted = (address: string) => this.#demoted.get(address)?.order ?? 0;
    const first = planned.filter(({ address }) => demoted(address) === 0).map(({ address }) => address);
    const later = planned.map(({ address }) => address).filter((address) => demoted(address) > 0).sort((a, b) => demoted(a) - demoted(b));
    const failures: RouteFailure[] = [];
    const rounds = [...(first.length > 0 ? [first] : []), ...later.map((address) => [address])];
    this.#probes += 1;
    const probe = this.#probes;
    for (const [index, round] of rounds.entries()) {
      const timed = this.#plan(round, network, epoch, preferred, relay);
      try {
        return await this.#round(index === 0 ? timed : timed.map((route) => ({ ...route, at: 0 })), attempt, network, epoch, signal, `p${probe}.${index}`);
      } catch (error) {
        if (!(error instanceof RoutesFailed)) throw error;
        failures.push(...error.failures);
      }
    }
    throw new RoutesFailed(failures, network, withheld);
  }
}
