/**
 * Remote access of one Host as this device reads it (log §110), over its own connection to it
 * (its supervisor in the pool). Four facts, each its own and each with when it was had: the
 * setting (whether remote access is on, as the Host last confirmed it); how it stands (the Host's
 * word: off, checking, candidate routes, or why none; never that a route reaches it); this
 * device's verification from outside (`evidence.ts`); and the connection in use (the
 * supervisor's).
 *
 * - Read only. Remote access is changed by the Host's own user alone, on its own computer (the
 *   desktop application's window, `access-switch.ts` over the owner's port): a device, whatever it
 *   holds, reads it and checks its own reach from outside, and asks nothing of it.
 * - A reading is the setting and the status at once, every few seconds while the page is shown.
 *   One that fails keeps what was read, said to be as last confirmed then, never as now.
 * - Answers come in any order (a reading begun before another may answer after it). Each fact
 *   shown is the newest evidence of it: the Host's revisions only grow, so a fact at a lower
 *   revision than the one shown is older whenever its answer came; at the same revision, the one
 *   read by what began later. How reading stands (read, failed, forbidden) is the newest
 *   answer's by when each began, a failure's included: an older answer never makes a fact
 *   current again over a newer failure, nor a newer one's word stale.
 * - Checking the connection tries each route the Host publishes from outside over its own
 *   connection, the Host's identity proved over it (`reachOver`), and keeps what each found.
 *   Over Wi-Fi a route reached proves nothing of the Internet, and is kept as such.
 */
import { randomKey } from "../../../../../platform/crypto";
import type { Clock } from "../../../../../platform/environment";
import { systemClock } from "../../../../../platform/environment";
import type { NetworkKind } from "../../../../../platform/network";
import { HostError, type RemoteSettingView, type RemoteStatus } from "../../../../../protocol";
import type { BorrowedSupervisor } from "../../connection/connection-supervisor";
import { current, lastSeen, UNKNOWN, type Observed } from "../../connection/connection-view";
import type { HostEntry } from "../../../host-registry";
import { routeKind } from "../../connection/routes";
import { outside, outsideHistory, type Evidence, type Outside, type OutsideHistory, type ReachEvidence } from "./evidence";

/** How often the page reads the Host again while it is shown. */
const POLL_MS = 5_000;

type Show = (change: Partial<RemoteAccessState> | ((state: RemoteAccessState) => Partial<RemoteAccessState>)) => boolean;

export type CheckStep =
  | { readonly step: "idle" }
  | { readonly step: "checking"; readonly routes: readonly string[] }
  /** Tried: each route's result, on `network`; `changed`: the network changed meanwhile, so
   * nothing was kept. */
  | { readonly step: "done"; readonly at: number; readonly network: NetworkKind; readonly changed: boolean; readonly results: readonly { readonly route: string; readonly reached: boolean; readonly problem: string | null }[] }
  /** Nothing to try: the Host publishes no route from outside (`no_routes`), or this device
   * cannot try one (`not_here`: a browser, which trusts no Host's own certificate). */
  | { readonly step: "unavailable"; readonly why: "no_routes" | "not_here" }
  /** The evidence could not be kept (or read). */
  | { readonly step: "storage" };

export interface RemoteAccessState {
  /** `forbidden`: this device holds no access to read it (the Host refused); `unreadable`: never
   * read yet, the last reading failed (`problem`). */
  readonly load: "loading" | "ready" | "unreadable" | "forbidden";
  readonly setting: Observed<RemoteSettingView>;
  readonly status: Observed<RemoteStatus>;
  readonly problem: string | null;
  readonly check: CheckStep;
  /** What this device found from outside, as kept. */
  readonly evidence: readonly Evidence[];
}

const INITIAL: RemoteAccessState = {
  load: "loading",
  setting: UNKNOWN,
  status: UNKNOWN,
  problem: null,
  check: { step: "idle" },
  evidence: [],
};

/** The routes to try from outside, and to verify by: an address entered on this device (a
 * public IP, an EIP or a name the person gave), the routes the Host's latest signed document
 * lists, and those its status says it publishes, only while that status is current. A route
 * the Host withdrew is none of these: what was found over it is history only. */
export function outsideRoutes(entry: HostEntry, status: Observed<RemoteStatus>): readonly string[] {
  const saved = entry.routes.map((route) => route.address).filter((address) => routeKind(address) === "remote");
  const told = status.freshness === "current" ? status.value.routes : [];
  return [...new Set([...told, ...saved])];
}

/** A failure's kind, as evidence keeps it. */
function problemOf(error: unknown): string {
  if (error instanceof HostError) return error.detail.code ?? error.kind;
  return error instanceof Error ? error.name : "failed";
}

export class HostRemoteAccess {
  /** The saved Host as it is now: its routes follow each document the Host signs. */
  readonly #entry: () => HostEntry;
  readonly #supervisor: BorrowedSupervisor;
  readonly #evidence: ReachEvidence;
  readonly #device: string;
  readonly #browser: boolean;
  readonly #clock: Clock;
  readonly #newRequest: () => string;

  #state: RemoteAccessState = INITIAL;
  readonly #listeners = new Set<() => void>();
  /** The page shown now: work a page left began shows nothing. */
  #page = 0;
  #controller = new AbortController();
  #timer: unknown = null;
  #reading: Promise<boolean> | null = null;
  /** Readings, numbered as they begin (never reset, so what a page left began is older than all
   * a later page begins); the newest answered of them, and whether it read the Host; and the one
   * each fact shown came from. */
  #begun = 0;
  #answered = 0;
  #answeredRead = true;
  #settingFrom = 0;
  #statusFrom = 0;

  constructor(
    entry: () => HostEntry,
    supervisor: BorrowedSupervisor,
    evidence: ReachEvidence,
    { device, browser, clock = systemClock, newRequest = () => randomKey(16) }: { readonly device: string; readonly browser: boolean; readonly clock?: Clock; readonly newRequest?: () => string },
  ) {
    this.#entry = entry;
    this.#supervisor = supervisor;
    this.#evidence = evidence;
    this.#device = device;
    this.#browser = browser;
    this.#clock = clock;
    this.#newRequest = newRequest;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): RemoteAccessState => this.#state;

  /** This device's verification from outside, as its evidence says at `now`. */
  outside(now: number): Outside {
    const state = this.#state;
    return outside(state.evidence, outsideRoutes(this.#entry(), state.status), now);
  }

  /** This device's latest success and latest failure from outside, each its own fact. */
  history(): OutsideHistory {
    return outsideHistory(this.#state.evidence);
  }

  #show(change: Partial<RemoteAccessState> | ((state: RemoteAccessState) => Partial<RemoteAccessState>)): void {
    this.#state = { ...this.#state, ...(typeof change === "function" ? change(this.#state) : change) };
    this.#listeners.forEach((listener) => listener());
  }

  /** `show`, only while the page `work` began on is still shown. */
  #on(): Show {
    const page = this.#page;
    return (change) => {
      if (page !== this.#page) return false;
      this.#show(change);
      return true;
    };
  }

  #hostId(): string {
    const entry = this.#entry();
    return entry.identity.hostId ?? entry.id;
  }

  /** Whether the answer of what began `order`-th is the newest answered, so says how reading
   * stands (`read`: it read the Host); an older one's, success or failure, says nothing over it. */
  #newest(order: number, read: boolean): boolean {
    if (order <= this.#answered) return false;
    this.#answered = order;
    this.#answeredRead = read;
    return true;
  }

  /** A fact an answer begun `order`-th brought, if newer evidence than the one shown (from
   * `from`): a later revision, or the same one read later; current while the newest answer read
   * the Host, else as last confirmed. Null: older, the one shown stays. */
  #fact<T extends { readonly revision: number }>(shown: Observed<T>, from: number, order: number, value: T): Observed<T> | null {
    if (shown.freshness !== "unknown" && (value.revision < shown.value.revision || (value.revision === shown.value.revision && order <= from))) return null;
    const read = current(value, this.#clock.now());
    return this.#answeredRead ? read : lastSeen(read);
  }

  /** What an answer that read the Host (begun `order`-th) shows: the setting and the status, each
   * where newer; ready if newest. Called only while its page is shown. */
  #answerRead(order: number, setting: RemoteSettingView, status: RemoteStatus): Partial<RemoteAccessState> {
    const newest = this.#newest(order, true);
    const state = this.#state;
    const keptSetting = this.#fact(state.setting, this.#settingFrom, order, setting);
    const keptStatus = this.#fact(state.status, this.#statusFrom, order, status);
    if (keptSetting !== null) this.#settingFrom = order;
    if (keptStatus !== null) this.#statusFrom = order;
    // The newest answer read the Host, yet a fact shown is newer than what it found (a lower
    // revision: read by a reading begun earlier, answered later): that fact stands, current
    // again, never replaced by the older one.
    const standing = <T,>(shown: Observed<T>): Observed<T> => (newest && shown.freshness === "last_seen" ? { ...shown, freshness: "current" } : shown);
    const settingNow = keptSetting ?? (standing(state.setting) === state.setting ? null : standing(state.setting));
    const statusNow = keptStatus ?? (standing(state.status) === state.status ? null : standing(state.status));
    return { ...(newest ? { load: "ready" as const, problem: null } : {}), ...(settingNow === null ? {} : { setting: settingNow }), ...(statusNow === null ? {} : { status: statusNow }) };
  }

  /** What an answer that failed (begun `order`-th) shows, if newest: what was read kept, as last
   * confirmed; refused as this device's (`forbidden`), no access. Called only while its page is
   * shown. */
  #answerFailed(order: number, error: unknown): Partial<RemoteAccessState> {
    if (!this.#newest(order, false)) return {};
    const state = this.#state;
    const forbidden = error instanceof HostError && (error.kind === "forbidden" || error.kind === "unauthorized");
    const problem = error instanceof Error ? error.message : "The Host could not be read";
    return { load: forbidden ? "forbidden" : state.load === "ready" ? "ready" : "unreadable", problem, setting: lastSeen(state.setting), status: lastSeen(state.status) };
  }

  /** Read the setting and the status: true when read. */
  async #readHost(): Promise<boolean> {
    const show = this.#on();
    const signal = this.#controller.signal;
    const order = (this.#begun += 1);
    try {
      const [setting, status] = await this.#supervisor.operate((client, own) => Promise.all([client.remoteSetting(null, { signal: own }), client.remoteStatus({ signal: own })]), { signal });
      return show(() => this.#answerRead(order, setting.setting, status));
    } catch (error) {
      if (signal.aborted) return false;
      show(() => this.#answerFailed(order, error));
      return false;
    }
  }

  /** Read the Host now (a read under way is that read): true when it was read. */
  load(): Promise<boolean> {
    this.#reading ??= this.#readHost().finally(() => (this.#reading = null));
    return this.#reading;
  }

  /** Try each route the Host publishes from outside, now, and keep what each found. A check
   * this page no longer shows (left, or the person gone on) keeps nothing: what its canceled
   * requests "found" is no fact of the network. */
  async check(): Promise<void> {
    if (this.#state.check.step === "checking") return;
    const show = this.#on();
    const { signal } = this.#controller;
    if (this.#browser) {
      show({ check: { step: "unavailable", why: "not_here" } });
      return;
    }
    const routes = outsideRoutes(this.#entry(), this.#state.status);
    if (routes.length === 0) {
      show({ check: { step: "unavailable", why: "no_routes" } });
      return;
    }

    show({ check: { step: "checking", routes } });
    const check = this.#newRequest();
    const tried = await Promise.all(
      routes.map(async (route) => {
        try {
          const found = await this.#supervisor.reachOver(route, { signal });
          return { route, reached: found.reached, problem: found.problem, network: found.network, changed: found.changed, at: this.#clock.now() };
        } catch (error) {
          return { route, reached: false, problem: problemOf(error), network: null, changed: false, at: this.#clock.now() };
        }
      }),
    );
    if (signal.aborted) return; // This check's page left: its requests were canceled

    const network = tried.find((one) => one.network !== null)?.network ?? this.#supervisor.snapshot().route?.network ?? "unknown";
    const changed = tried.some((one) => one.changed);
    const results = tried.map(({ route, reached, problem }) => ({ route, reached, problem }));
    const at = this.#clock.now();
    if (changed) {
      show({ check: { step: "done", at, network, changed, results } });
      return;
    }
    const found: Evidence[] = tried.map((one) => ({ check, route: one.route, network, device: this.#device, result: one.reached ? "reached" : "failed", at: one.at, problem: one.problem }));
    try {
      if (signal.aborted) return;
      const kept = await this.#evidence.record(this.#hostId(), found);
      show({ evidence: kept, check: { step: "done", at, network, changed, results } });
    } catch {
      show({ check: { step: "storage" } });
    }
  }

  #poll(): void {
    const page = this.#page;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      void this.load().then(() => {
        if (page === this.#page) this.#poll(); // A page left polls no more
      });
    }, POLL_MS);
  }

  /** The page shown: the evidence kept read, the Host read now and again. */
  start(): void {
    const show = this.#on();
    void this.#evidence.of(this.#hostId()).then(
      (evidence) => show({ evidence }),
      () => show({ check: { step: "storage" } }),
    );
    void this.load();
    this.#poll();
  }

  /** The page left: nothing it began shows anything any more. */
  leave(): void {
    this.#page += 1;
    this.#controller.abort();
    this.#controller = new AbortController();
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#reading = null;
    // All begun so far is older than what the next page begins; nothing shown yet.
    this.#answered = this.#begun;
    this.#answeredRead = true;
    this.#settingFrom = 0;
    this.#statusFrom = 0;
    this.#state = INITIAL;
  }
}
