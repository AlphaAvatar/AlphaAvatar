import { randomKey } from "../../../platform/crypto";
import type { RemoteAccess, RemoteSettingView, RemoteStatus } from "../../../protocol";
import type { AccessPart, HeldChange } from "../held-changes";
import type { AccessPort, Change, RemoteRead } from "../ports";

type HeldRemote = Extract<HeldChange, { kind: "remote" }>;

/** A part of remote access switched from a page of devices and access (KD-63): sent, done, refused
 * (the Host's code, or not sent: `held`, `storage`, `not_read`, `not_verified`), not known (read
 * back by its request, never sent again: `checking`, `unread` when the last reading back found
 * no Host either), read back as never applied, or untold (older than what the Host keeps). */
export type SwitchStep =
  | { readonly step: "idle" }
  | { readonly step: "sending"; readonly what: AccessPart; readonly on: boolean }
  | { readonly step: "done"; readonly what: AccessPart; readonly on: boolean }
  | { readonly step: "refused"; readonly code: string }
  | { readonly step: "unknown"; readonly held: HeldRemote; readonly checking: boolean; readonly unread: boolean }
  | { readonly step: "not_applied"; readonly what: AccessPart; readonly on: boolean }
  | { readonly step: "untold" };

export interface SwitchState {
  /** The setting and how remote access stands, as last read (null: not read). */
  readonly setting: RemoteSettingView | null;
  readonly status: RemoteStatus | null;
  readonly change: SwitchStep;
}

const INITIAL: SwitchState = { setting: null, status: null, change: { step: "idle" } };

/**
 * One part of remote access switched where devices are invited (KD-63, log §116): devices on this
 * network allowed when an invitation names no route another device can use. The setting is
 * written whole, the other parts as read, written down first and sent once (`held`); a change not
 * known is read back by its request, never sent again; one held from an earlier page is taken up
 * as not known. The same contract as the Remote access page's, over the page's own port: the
 * owner's window (verified only) or a paired device holding `pair`.
 */
export class AccessSwitch {
  readonly #port: AccessPort;
  readonly #hostId: () => string | null;
  readonly #newRequest: () => string;
  readonly #listeners = new Set<() => void>();
  #state: SwitchState = INITIAL;

  constructor(port: AccessPort, hostId: () => string | null, { newRequest = () => randomKey(16) }: { readonly newRequest?: () => string } = {}) {
    this.#port = port;
    this.#hostId = hostId;
    this.#newRequest = newRequest;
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
      this.#show({ setting: outcome.value.setting, change: { step: "done", what, on: change.access[what] } });
      void this.load();
    } else if (outcome.outcome === "unknown") {
      this.#show({ change: { step: "unknown", held: change, checking: false, unread: false } });
    } else {
      this.#show({ change: { step: "refused", code: outcome.outcome === "refused" ? outcome.code : "not_verified" } });
    }
  }

  /** Read the setting and how it stands, and take up a change held from an earlier page. */
  async load(): Promise<void> {
    const hostId = this.#hostId();
    if (hostId === null) return;

    const read = await this.#port.remote(hostId, null, new AbortController().signal);
    if (read.outcome === "done") this.#show({ setting: read.value.setting.setting, status: read.value.status });
    if (this.#state.change.step === "idle") await this.#takeUp(hostId);
  }

  /** Turn `what` on or off, the other parts as read: written down first, sent once. */
  async set(what: AccessPart, on: boolean): Promise<void> {
    const hostId = this.#hostId();
    const setting = this.#state.setting;
    const step = this.#state.change.step;
    if (step === "sending" || step === "unknown") return; // One at a time: that one first
    if (hostId === null || setting === null) {
      this.#show({ change: { step: "refused", code: "not_read" } });
      return;
    }

    const { nearby, outside, relay } = setting;
    const access: RemoteAccess = { nearby, outside, relay, [what]: on };
    const change: HeldRemote = { kind: "remote", hostId, requestId: this.#newRequest(), access, what, baseRevision: setting.revision };
    this.#show({ change: { step: "sending", what, on } });
    let sent;
    try {
      sent = await this.#port.held.send(change, () => this.#port.changeRemote(hostId, { access, baseRevision: change.baseRevision, requestId: change.requestId }, new AbortController().signal));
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
    const read = await this.#port.remote(held.hostId, { id: held.requestId, baseRevision: held.baseRevision }, new AbortController().signal);
    if (read.outcome !== "done") {
      this.#show({ change: { step: "unknown", held, checking: false, unread: true } });
      return;
    }

    const request = read.value.setting.request;
    const { what } = held;
    const next: SwitchStep =
      request?.state === "applied"
        ? { step: "done", what, on: (request.access ?? held.access)[what] }
        : request?.state === "not_applied"
          ? { step: "not_applied", what, on: held.access[what] }
          : { step: "untold" };
    this.#show({ setting: read.value.setting.setting, status: read.value.status, change: next });
    await this.#port.held.settle(held).catch(() => undefined); // Let go again at the next showing
  }
}
