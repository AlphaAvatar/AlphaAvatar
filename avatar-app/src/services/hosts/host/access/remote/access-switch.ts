import { randomKey } from "../../../../../platform/crypto";
import { systemClock, type Clock } from "../../../../../platform/environment";
import type { RemoteAccess, RemoteSettingView, RemoteStatus } from "../../../../../protocol";
import type { AccessPart, HeldChange } from "../held-changes";
import type { AccessPort, Change, RemoteRead } from "../ports";

type HeldRemote = Extract<HeldChange, { kind: "remote" }>;

/** A part of remote access switched from a page of devices and access (KD-63): verified first where
 * the side asks for it, sent, done, refused (the Host's code, or not sent: `held`, `storage`,
 * `not_read`, `not_verified`, `verify_canceled`), not known (read
 * back by its request, never sent again: `checking`, `unread` when the last reading back found
 * no Host either), read back as never applied, or untold (older than what the Host keeps). */
export type SwitchStep =
  | { readonly step: "idle" }
  /** Whoever is at this computer being verified first (`verify`), nothing written or sent yet. */
  | { readonly step: "verifying"; readonly what: AccessPart; readonly on: boolean }
  | { readonly step: "sending"; readonly what: AccessPart; readonly on: boolean }
  /** Applied, as the Host's answer (or its read-back) said: history, and the newest fact only
   * until a reading begun after it says how the setting stands now. `after`: how many readings
   * had begun when it was applied; a reading shown (`readOrder`) is evidence of the setting since
   * the change only if it began later (a greater order), whenever its answer came. */
  | { readonly step: "done"; readonly what: AccessPart; readonly on: boolean; readonly after: number }
  | { readonly step: "refused"; readonly code: string }
  | { readonly step: "unknown"; readonly held: HeldRemote; readonly checking: boolean; readonly unread: boolean }
  | { readonly step: "not_applied"; readonly what: AccessPart; readonly on: boolean }
  | { readonly step: "untold" };

export interface SwitchState {
  /** The setting and how remote access stands, as last read (null: not read). */
  readonly setting: RemoteSettingView | null;
  readonly status: RemoteStatus | null;
  /** When this side last read them (null: never), and whether a reading begun after that one
   * failed (`stale`): what is shown is then as last read, never as it is now. */
  readonly readAt: number | null;
  readonly stale: boolean;
  /** The order the reading the setting came from began in (0: none): readings are numbered as
   * they begin, and an older one's answer never takes the place of a newer one's. A failure has
   * no setting, so never gives its order here. */
  readonly readOrder: number;
  /** How the newest reading answered (by the order readings began in, whenever the answer came):
   * `not_verified`, the owner's verification ended (or never was); `failed`, no answer. */
  readonly read: "loading" | "ready" | "not_verified" | "failed";
  readonly change: SwitchStep;
}

/** How often a watched page reads again: what the Host does with a change shows up over time. */
const POLL_MS = 5_000;

const INITIAL: SwitchState = { setting: null, status: null, readAt: null, stale: false, readOrder: 0, read: "loading", change: { step: "idle" } };

/**
 * One part of remote access switched where devices are invited (KD-63, log §116): devices on this
 * network allowed when an invitation names no route another device can use. The setting is
 * written whole, the other parts as read, written down first and sent once (`held`); a change not
 * known is read back by its request, never sent again; one held from an earlier page is taken up
 * as not known. Changed by the Host's own user alone, over the owner's port (its window, verified
 * only); over a device's port (which has no way to change it) only read, nothing held or taken up.
 */
export class AccessSwitch {
  readonly #port: AccessPort;
  readonly #hostId: () => string | null;
  readonly #newRequest: () => string;
  readonly #clock: Clock;
  /** Whoever changes it verified first, where the side asks for it (this computer's owner). */
  readonly #verify: (() => Promise<"verified" | "canceled" | "not_verified">) | null;
  readonly #listeners = new Set<() => void>();
  #state: SwitchState = INITIAL;
  /** Pages watching it, and the reading under way (one at a time). */
  #watching = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #reading: Promise<void> | null = null;
  /** Readings begun so far: each takes the next order as it begins; and the newest of them
   * answered, a success or a failure (what `read` says). */
  #begun = 0;
  #answered = 0;

  constructor(
    port: AccessPort,
    hostId: () => string | null,
    {
      newRequest = () => randomKey(16),
      clock = systemClock,
      verify = null,
    }: { readonly newRequest?: () => string; readonly clock?: Clock; readonly verify?: (() => Promise<"verified" | "canceled" | "not_verified">) | null } = {},
  ) {
    this.#port = port;
    this.#hostId = hostId;
    this.#newRequest = newRequest;
    this.#clock = clock;
    this.#verify = verify;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): SwitchState => this.#state;

  #show(change: Partial<SwitchState>): void {
    this.#state = { ...this.#state, ...change };
    this.#listeners.forEach((listener) => listener());
  }

  /** The held change of this Host, if any, shown as not known (or sending, while it is). */
  async #takeUp(hostId: string): Promise<void> {
    const held = await this.#port.held.list().catch(() => [] as readonly HeldChange[]);
    const mine = held.find((change): change is HeldRemote => change.kind === "remote" && change.hostId === hostId);
    if (mine === undefined) return;

    const running = this.#port.held.running(mine);
    if (running === null) {
      this.#show({ change: { step: "unknown", held: mine, checking: false, unread: false } });
      return;
    }
    this.#show({ change: { step: "sending", what: mine.what, on: mine.access[mine.what] } });
    const sent = await running;
    if (sent !== "held") this.#settled(mine, sent.outcome as Change<RemoteRead["setting"]>);
  }

  #settled(change: HeldRemote, outcome: Change<RemoteRead["setting"]>): void {
    const { what } = change;
    if (outcome.outcome === "done") {
      // The change applied: history. The setting stays as last read, with its own time, until a
      // reading begun after it says how it stands: never a new value under an old reading's
      // time, nor the answer's time taken for a reading, nor a reading begun before it (still
      // under way, its answer late) taken for one after.
      this.#show({ change: { step: "done", what, on: change.access[what], after: this.#begun } });
      this.#readAfter();
    } else if (outcome.outcome === "unknown") {
      this.#show({ change: { step: "unknown", held: change, checking: false, unread: false } });
    } else {
      this.#show({ change: { step: "refused", code: outcome.outcome === "refused" ? outcome.code : "not_verified" } });
    }
  }

  /** What the answer of the reading begun `order`-th shows (a reading, or a change read back by
   * its request). Its setting is the one shown unless a
   * reading begun later brought one already (`readOrder`); how it went is how reading stands
   * unless a reading begun later answered already (`#answered`): a newer failure stays, its
   * setting then as last read; an older failure says nothing over a newer answer. */
  #answer(order: number, read: Change<RemoteRead>): Partial<SwitchState> {
    const newest = order > this.#answered;
    if (newest) this.#answered = order;
    if (read.outcome === "done") {
      if (order <= this.#state.readOrder) return {};
      const evidence = { setting: read.value.setting.setting, status: read.value.status, readAt: this.#clock.now(), readOrder: order };
      return newest ? { ...evidence, stale: false, read: "ready" } : { ...evidence, stale: true };
    }
    // Read before: kept, as last read; never read: nothing shown as the Host's.
    return newest ? { stale: this.#state.readAt !== null, read: read.outcome === "not_verified" ? "not_verified" : "failed" } : {};
  }

  async #load(hostId: string): Promise<void> {
    const order = (this.#begun += 1);
    const read = await this.#port.remote(hostId, null, new AbortController().signal);
    this.#show(this.#answer(order, read));
    // Only a side that changes it holds changes of it.
    if (this.#state.change.step === "idle" && this.#port.changeRemote !== null) await this.#takeUp(hostId);
  }

  /** A reading begun from now on: the one under way began before now, so another is begun once
   * it ends (its answer is never evidence of what happened since it began). */
  #readAfter(): void {
    const under = this.#reading;
    const next = () => void this.load();
    if (under === null) next();
    else void under.then(next, next);
  }

  /** Read the setting and how it stands, and take up a change held from an earlier page: a
   * reading under way is the one awaited. */
  load(): Promise<void> {
    const hostId = this.#hostId();
    if (hostId === null) return Promise.resolve();
    this.#reading ??= this.#load(hostId).finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  /** Read now and again every few seconds while a page watches: the function answered stops
   * its watch (reading ends with the last). */
  watch(): () => void {
    this.#watching += 1;
    void this.load();
    this.#timer ??= setInterval(() => void this.load(), POLL_MS);
    let watched = true;
    return () => {
      if (!watched) return;
      watched = false;
      this.#watching -= 1;
      if (this.#watching > 0 || this.#timer === null) return;
      clearInterval(this.#timer);
      this.#timer = null;
    };
  }

  /** Turn `what` on or off, the other parts as read: whoever changes it verified first where the
   * side asks for it, then written down first, sent once. */
  async set(what: AccessPart, on: boolean): Promise<void> {
    const hostId = this.#hostId();
    const step = this.#state.change.step;
    const send = this.#port.changeRemote;
    if (send === null) return; // A device reads it only
    if (step === "verifying" || step === "sending" || step === "unknown") return; // One at a time: that one first
    if (hostId === null || this.#state.setting === null) {
      this.#show({ change: { step: "refused", code: "not_read" } });
      return;
    }
    if (this.#verify !== null) {
      this.#show({ change: { step: "verifying", what, on } });
      const verified = await this.#verify().catch(() => "not_verified" as const);
      if (verified !== "verified") {
        this.#show({ change: { step: "refused", code: verified === "canceled" ? "verify_canceled" : "not_verified" } });
        return;
      }
    }

    // The setting as read now: a reading during the verification may have brought a newer one.
    const setting = this.#state.setting;

    const { nearby, outside, relay } = setting;
    const access: RemoteAccess = { nearby, outside, relay, [what]: on };
    const change: HeldRemote = { kind: "remote", hostId, requestId: this.#newRequest(), access, what, baseRevision: setting.revision };
    this.#show({ change: { step: "sending", what, on } });
    let sent;
    try {
      sent = await this.#port.held.send(change, () => send(hostId, { access, baseRevision: change.baseRevision, requestId: change.requestId }, new AbortController().signal));
    } catch {
      this.#show({ change: { step: "refused", code: "storage" } }); // Not written down: nothing sent
      return;
    }
    if (sent === "held") {
      this.#show({ change: { step: "refused", code: "held" } });
      return;
    }
    this.#settled(change, sent.outcome as Change<RemoteRead["setting"]>);
  }

  /** Read back the change not known by its request, never sending it again. */
  async checkOriginal(): Promise<void> {
    const step = this.#state.change;
    if (step.step !== "unknown" || step.checking) return;

    const { held } = step;
    this.#show({ change: { ...step, checking: true } });
    // A reading of its own, begun now (after the change was sent): numbered as any reading.
    const order = (this.#begun += 1);
    const read = await this.#port.remote(held.hostId, { id: held.requestId, baseRevision: held.baseRevision }, new AbortController().signal);
    if (read.outcome !== "done") {
      // Not read: the change still not known, its record kept (never sent again); and a reading
      // that failed, in its order as any other (an older one answering later never current).
      this.#show({ ...this.#answer(order, read), change: { step: "unknown", held, checking: false, unread: true } });
      return;
    }

    const request = read.value.setting.request;
    const { what } = held;
    // The original change as this reading found it, whatever was read since: applied, its held
    // record let go. The setting and how reading stands as this reading's answer says, by when it
    // began: its own time, never the change's; never over a newer reading's answer, a failure's
    // or an ended verification's included.
    const next: SwitchStep =
      request?.state === "applied"
        ? { step: "done", what, on: (request.access ?? held.access)[what], after: order - 1 }
        : request?.state === "not_applied"
          ? { step: "not_applied", what, on: held.access[what] }
          : { step: "untold" };
    this.#show({ ...this.#answer(order, read), change: next });
    await this.#port.held.settle(held).catch(() => undefined); // Let go again at the next showing
  }
}
