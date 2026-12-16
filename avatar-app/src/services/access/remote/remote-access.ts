/**
 * Remote access of one Host (Figma Access — Remote access, RA00–RA08, RA10, RA13–RA15; log
 * §110), over this device's own connection to it (its supervisor in the pool). Four facts, each
 * its own and each with when it was had: the setting (whether remote access is on, as the Host
 * last confirmed it); how it stands (the Host's word: off, checking, candidate routes, or why
 * none; never that a route reaches it); this device's verification from outside (`evidence.ts`);
 * and the connection in use (the supervisor's).
 *
 * - The setting is changed declaratively: on or off, over the revision read, under a request ID
 *   of this App's. The change is written down first, apart from any page (`held-changes.ts`),
 *   then sent once. Its answer settles it (RA02/RA08); a refusal is the Host's code (`forbidden`:
 *   this device may not, RA10; `revision_conflict`: it changed since, read again). Sent with no
 *   answer, it is not known (RA07): read back by its request ID (`checkOriginal`), never sent
 *   again: written (at which revision), not written, or not to be told. Until then no other
 *   change is made, and a page shown again (or the App restarted) finds it held.
 * - A reading is the setting and the status at once, every few seconds while the page is shown.
 *   One that fails keeps what was read, said to be as last confirmed then, never as now.
 * - Checking the connection tries each route the Host publishes from outside over its own
 *   connection, the Host's identity proved over it (`reachOver`), and keeps what each found.
 *   Over Wi-Fi a route reached proves nothing of the Internet, and is kept as such.
 */
import { randomKey } from "../../../platform/crypto";
import type { Clock } from "../../../platform/environment";
import { systemClock } from "../../../platform/environment";
import type { NetworkKind } from "../../../platform/network";
import { HostError, type RemoteAccess, type RemoteSetting, type RemoteSettingView, type RemoteStatus } from "../../../protocol";
import type { BorrowedSupervisor } from "../../connection/connection-supervisor";
import { current, lastSeen, UNKNOWN, type Observed } from "../../connection/connection-view";
import type { HostClient } from "../../hosts/host-client";
import type { HostEntry } from "../../hosts/host-registry";
import { routeKind } from "../../hosts/routes";
import type { AccessPart, HeldChange, ScopedChanges } from "../held-changes";
import type { Change } from "../ports";
import { outside, outsideHistory, type Evidence, type Outside, type OutsideHistory, type ReachEvidence } from "./evidence";

/** How often the page reads the Host again while it is shown. */
const POLL_MS = 5_000;

type HeldRemote = Extract<HeldChange, { kind: "remote" }>;
type Show = (change: Partial<RemoteAccessState> | ((state: RemoteAccessState) => Partial<RemoteAccessState>)) => boolean;

export type ChangeStep =
  | { readonly step: "none" }
  /** RA15: sent, the Host's answer not had yet: the access asked for, and the part changed. */
  | { readonly step: "sending"; readonly access: RemoteAccess; readonly what: AccessPart }
  /** The Host confirmed it: at `revision`. */
  | { readonly step: "done"; readonly access: RemoteAccess; readonly what: AccessPart; readonly revision: number }
  /** The Host refused it (its code), or it was not sent (`held`: another change is held;
   * `storage`: it could not be written down first; `not_read`: the setting is not read yet). */
  | { readonly step: "refused"; readonly code: string }
  /** RA07: sent, no answer. `checking`: being read back; `unread`: the last reading back found no
   * Host either. */
  | { readonly step: "unknown"; readonly held: HeldRemote; readonly checking: boolean; readonly unread: boolean }
  /** Read back: the Host never wrote it. */
  | { readonly step: "not_applied"; readonly access: RemoteAccess; readonly what: AccessPart }
  /** Read back: older than the changes the Host keeps, whether it was written cannot be told. */
  | { readonly step: "untold" };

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
  readonly change: ChangeStep;
  readonly check: CheckStep;
  /** What this device found from outside, as kept. */
  readonly evidence: readonly Evidence[];
}

const INITIAL: RemoteAccessState = {
  load: "loading",
  setting: UNKNOWN,
  status: UNKNOWN,
  problem: null,
  change: { step: "none" },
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
  readonly #held: ScopedChanges;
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
  /** A check asked for once the Host's status of this setting revision is read (RA01's "&
   * check": a Host enabling it publishes its routes after it answers). */
  #checkAfter: number | null = null;

  constructor(
    entry: () => HostEntry,
    supervisor: BorrowedSupervisor,
    held: ScopedChanges,
    evidence: ReachEvidence,
    { device, browser, clock = systemClock, newRequest = () => randomKey(16) }: { readonly device: string; readonly browser: boolean; readonly clock?: Clock; readonly newRequest?: () => string },
  ) {
    this.#entry = entry;
    this.#supervisor = supervisor;
    this.#held = held;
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

  /** Whether this device may change it: it holds `pair` (the Host checks again). */
  get mayChange(): boolean {
    return this.#entry().credential.scopes.includes("pair");
  }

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

  /** A setting the Host answered with, as the fact it is now. */
  #confirmed(answer: RemoteSetting): Partial<RemoteAccessState> {
    return { setting: current(answer.setting, this.#clock.now()) };
  }

  /** Send work over the supervisor: done, refused before or by the Host, or not known. */
  async #send<T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>): Promise<Change<T>> {
    let sent = false;
    try {
      const value = await this.#supervisor.operate((client, signal) => {
        sent = true; // From here, the Host may have it
        return work(client, signal);
      });
      return { outcome: "done", value };
    } catch (error) {
      const status = error instanceof HostError ? error.detail.status : undefined;
      if (status !== undefined && status >= 400 && status < 500) return { outcome: "refused", code: (error as HostError).detail.code ?? (error as HostError).kind };
      if (!sent) return { outcome: "refused", code: error instanceof HostError ? (error.detail.code ?? error.kind) : "unreachable" };
      return { outcome: "unknown" };
    }
  }

  /** Read the setting and the status: true when read. */
  async #read(): Promise<boolean> {
    const show = this.#on();
    const signal = this.#controller.signal;
    try {
      const [setting, status] = await this.#supervisor.operate((client, own) => Promise.all([client.remoteSetting(null, { signal: own }), client.remoteStatus({ signal: own })]), { signal });
      const now = this.#clock.now();
      const shown = show({ load: "ready", problem: null, setting: current(setting.setting, now), status: current(status, now) });
      if (shown && this.#checkAfter !== null && status.revision >= this.#checkAfter && status.state !== "checking") {
        this.#checkAfter = null;
        void this.check();
      }
      return shown;
    } catch (error) {
      if (signal.aborted) return false;
      const forbidden = error instanceof HostError && (error.kind === "forbidden" || error.kind === "unauthorized");
      const problem = error instanceof Error ? error.message : "The Host could not be read";
      show((state) => ({
        load: forbidden ? "forbidden" : state.load === "ready" ? "ready" : "unreadable",
        problem,
        setting: lastSeen(state.setting),
        status: lastSeen(state.status),
      }));
      return false;
    }
  }

  /** The held change of this Host, if any: still being sent (its answer awaited) or not known. */
  async #takeUp(): Promise<void> {
    const show = this.#on();
    let held: readonly HeldChange[];
    try {
      held = await this.#held.list();
    } catch {
      return; // Taken up at the next showing
    }
    const mine = held.find((change): change is HeldRemote => change.kind === "remote" && change.hostId === this.#hostId());
    if (mine === undefined) return;

    const running = this.#held.running(mine);
    if (running === null) {
      show({ change: { step: "unknown", held: mine, checking: false, unread: false } });
      return;
    }
    show({ change: { step: "sending", access: mine.access, what: mine.what } });
    const sent = await running;
    if (sent === "held") return;
    this.#settled(show, mine, sent.outcome as Change<RemoteSetting>);
  }

  /** What an answer to `change` shows. */
  #settled(show: Show, change: HeldRemote, outcome: Change<RemoteSetting>): void {
    if (outcome.outcome === "done") {
      const revision = outcome.value.request?.revision ?? outcome.value.setting.revision;
      show({ ...this.#confirmed(outcome.value), change: { step: "done", access: change.access, what: change.what, revision } });
    } else if (outcome.outcome === "unknown") {
      show({ change: { step: "unknown", held: change, checking: false, unread: false } });
    } else {
      show({ change: { step: "refused", code: outcome.outcome === "refused" ? outcome.code : "not_verified" } });
      if (outcome.outcome === "refused" && outcome.code === "revision_conflict") void this.load();
    }
  }

  /** Read the Host now (a read under way is that read): true when it was read. */
  load(): Promise<boolean> {
    this.#reading ??= this.#read().finally(() => (this.#reading = null));
    return this.#reading;
  }

  /** Turn a part of remote access (`what`) on or off, the others as read: the whole setting,
   * over the setting read, written down first, sent once. */
  async change(what: AccessPart, on: boolean): Promise<void> {
    const show = this.#on();
    const setting = this.#state.setting;
    const step = this.#state.change.step;
    if (step === "sending" || step === "unknown") return; // One at a time: that one first
    if (setting.freshness === "unknown") {
      show({ change: { step: "refused", code: "not_read" } });
      return;
    }

    const { nearby, outside, relay } = setting.value;
    const access: RemoteAccess = { nearby, outside, relay, [what]: on };
    const change: HeldRemote = { kind: "remote", hostId: this.#hostId(), requestId: this.#newRequest(), access, what, baseRevision: setting.value.revision };
    show({ change: { step: "sending", access, what } });
    let sent;
    try {
      sent = await this.#held.send(change, () =>
        this.#send((client, signal) => client.changeRemote({ access, baseRevision: change.baseRevision, requestId: change.requestId }, { signal })),
      );
    } catch {
      show({ change: { step: "refused", code: "storage" } }); // Not written down: nothing sent
      return;
    }
    if (sent === "held") {
      show({ change: { step: "refused", code: "held" } });
      void this.#takeUp();
      return;
    }
    this.#settled(show, change, sent.outcome as Change<RemoteSetting>);
  }

  /** Check the connection once the Host has read its network for the setting as it is now (its
   * status no longer `checking`), reading it until then. */
  checkWhenRead(): void {
    const setting = this.#state.setting;
    if (setting.freshness === "unknown" || !setting.value.outside) return;
    this.#checkAfter = setting.value.revision;
    void this.load();
  }

  /** RA07: read back the change not known by its request ID, never sending it again. */
  async checkOriginal(): Promise<void> {
    const step = this.#state.change;
    if (step.step !== "unknown" || step.checking) return;
    const show = this.#on();
    const { held } = step;
    show({ change: { ...step, checking: true } });
    let answer: RemoteSetting;
    try {
      answer = await this.#supervisor.operate((client, signal) => client.remoteSetting({ id: held.requestId, baseRevision: held.baseRevision }, { signal }));
    } catch {
      show({ change: { step: "unknown", held, checking: false, unread: true } });
      return;
    }

    const request = answer.request;
    const next: ChangeStep =
      request?.state === "applied"
        ? { step: "done", access: request.access ?? held.access, what: held.what, revision: request.revision ?? answer.setting.revision }
        : request?.state === "not_applied"
          ? { step: "not_applied", access: held.access, what: held.what }
          : { step: "untold" };
    show({ ...this.#confirmed(answer), change: next });
    await this.#held.settle(held).catch(() => undefined); // Let go again at the next showing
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

  /** The page shown: what is held taken up, the evidence kept read, the Host read now and again. */
  start(): void {
    const show = this.#on();
    void this.#takeUp();
    void this.#evidence.of(this.#hostId()).then(
      (evidence) => show({ evidence }),
      () => show({ check: { step: "storage" } }),
    );
    void this.load();
    this.#poll();
  }

  /** The page left: nothing it began shows anything any more. A change it sent goes on, held
   * apart from it, and is found again by the next page. */
  leave(): void {
    this.#page += 1;
    this.#controller.abort();
    this.#controller = new AbortController();
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#reading = null;
    this.#checkAfter = null;
    this.#state = INITIAL;
  }
}
