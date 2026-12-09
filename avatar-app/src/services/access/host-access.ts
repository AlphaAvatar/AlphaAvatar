/**
 * Devices & access of one Host (Figma Settings — Host — Access, P00–P20; log §74, §75): its
 * pending requests, its devices, and an invitation made here, as the Host has them; inviting,
 * deciding (a device holding `pair`) and revoking, over the port the page was opened with
 * (`ports.ts`). The page's state is the page's; a change it sends is not: it is written down
 * first, apart from any page (`held-changes.ts`), and kept until what the Host says settles it. A
 * page left stops reading and drops what it shows; a page shown again (or after the App
 * restarted) finds what is still held, checks it, and makes no other change that it stops.
 *
 * - What is shown is what the Host last said, and said to be: after a read that failed it stays,
 *   marked as last confirmed then (`current`, `confirmedAt`), never as the Host now.
 * - An invitation is sent as an operation the page names: one whose answer was lost is asked
 *   again by it, and the Host answers the invitation it made then, never a second one. One
 *   naming no route another device can use (this computer's loopback only, or none) is said so,
 *   not offered. A held invitation stops another until it is settled.
 * - A decision whose result is not known is read by its request (`decision`), never made again;
 *   still pending says nothing. Meanwhile other requests can be seen, not decided (Figma O71).
 * - A revocation whose answer was lost is settled by the device gone from the list; still listed
 *   says nothing (it may still be applied): it is sent again only when asked, the same
 *   revocation, which the Host applies once however often it comes.
 * - The owner's device list is a protected review: read only while the system's verification of
 *   whoever is at this computer lasts (`locked` otherwise, nothing read).
 * - The page is the Host it first read: another answering this computer later (the owner's
 *   socket) is said, nothing of its shown or done, until the person asks to see that one
 *   (`follow`), which drops what this page showed of the first.
 */
import { randomKey } from "../../platform/crypto";
import type { Clock } from "../../platform/environment";
import { systemClock } from "../../platform/environment";
import { HostError, InvitationError, parseInvitation, reachesOtherDevices, type DeviceView, type IssuedCode, type PairingCode, type PairingRequest } from "../../protocol";
import { keyOf, type HeldChange } from "./held-changes";
import type { AccessPort, Change } from "./ports";

/** How often the page reads the Host again while it is shown. */
const POLL_MS = 4_000;
/** Changes are sent on a signal no page ends: a page left does not cut one short. */
const UNENDING = new AbortController().signal;

export type InviteStep =
  | { readonly step: "none" }
  | { readonly step: "creating" }
  /** P02: made here; `link` its invitation, which names a route another device can use. */
  | { readonly step: "shown"; readonly issued: IssuedCode; readonly link: string }
  /** Made, but naming no route another device can use: said so, not offered (`problem`). */
  | { readonly step: "unreachable"; readonly problem: string }
  /** P18: sent, no answer: asked again by its `operation`. `unread`: the last asking found no
   * Host either. */
  | { readonly step: "unknown"; readonly operation: string; readonly unread: boolean }
  /** P11: refused (its code). */
  | { readonly step: "refused"; readonly code: string };

/** What became of the invitation shown, as the pairing's code says now. */
export type InvitationState = "active" | "expired" | "replaced" | "used" | "invalidated";

export type DecisionStep =
  | { readonly step: "deciding"; readonly decision: "approve" | "reject" }
  /** P04. `access`: whether a device holds what was approved now (`current`), none does
   * (`gone`), or that could not be read (`unchecked`). */
  | { readonly step: "approved"; readonly device: DeviceView | null; readonly access: "current" | "gone" | "unchecked" }
  | { readonly step: "rejected" }
  /** Refused by the Host (its code: decided, changed, gone), or not sent (`held`: another
   * decision is held; `storage`: it could not be written down first). */
  | { readonly step: "refused"; readonly code: string }
  /** P13: sent, no answer: read by `check`, never decided again. `pending`: still waiting, which
   * says nothing; `unread`: the last check found no Host either. */
  | { readonly step: "unknown"; readonly decision: "approve" | "reject"; readonly pending: boolean; readonly unread: boolean }
  /** Neither its record nor a device holding it: the Host restarted since; nothing can be told. */
  | { readonly step: "untold" }
  /** It ended without an approval (`state`: expired, withdrawn, invalidated). */
  | { readonly step: "ended"; readonly state: string };

export type RevokeStep =
  | { readonly step: "revoking" }
  /** P17: the Host said so, or no longer lists the device. */
  | { readonly step: "revoked" }
  /** P16: sent, no answer. `listed`: a reading since still lists the device, which says nothing
   * (it may still be revoked); `unread`: the last check found no Host either. */
  | { readonly step: "unknown"; readonly listed: boolean; readonly unread: boolean }
  | { readonly step: "refused"; readonly code: string };

/** The owner's verification, for the protected review: never made (or cancelled or failed
 * before: `needed`), ended since (`lapsed`), under way, cancelled, failed. */
export type LockStep = "needed" | "lapsed" | "verifying" | "canceled" | "failed";

export interface AccessState {
  /** `forbidden`: this device may not manage access (P08); `unreadable`: the Host could not be
   * read, and nothing was read before (`problem`); `elsewhere`: another Host answers this
   * computer now; `locked`: the owner's verification is needed (`lock`). */
  readonly load: "reading" | "ready" | "unreadable" | "forbidden" | "elsewhere" | "locked";
  readonly lock: LockStep | null;
  /** Whether what is shown is what the Host said at the last read; false after one that failed
   * (`problem`), what is shown being as confirmed at `confirmedAt`. */
  readonly current: boolean;
  readonly confirmedAt: number | null;
  readonly problem: string | null;
  /** The Host the page shows, as its own answer says. */
  readonly hostId: string | null;
  readonly code: PairingCode | null;
  /** Requests waiting for a decision, any kind, as the Host lists them. */
  readonly requests: readonly PairingRequest[];
  readonly devices: readonly DeviceView[];
  readonly invite: InviteStep;
  readonly decisions: Readonly<Record<string, DecisionStep>>;
  /** What each request decided here was, as shown when it was decided. */
  readonly decided: Readonly<Record<string, PairingRequest>>;
  readonly revocations: Readonly<Record<string, RevokeStep>>;
}

/** A change shown, while the page it was begun on is still shown. */
type Show = (change: Partial<AccessState> | ((state: AccessState) => Partial<AccessState>)) => boolean;

const INITIAL: AccessState = {
  load: "reading",
  lock: null,
  current: false,
  confirmedAt: null,
  problem: null,
  hostId: null,
  code: null,
  requests: [],
  devices: [],
  invite: { step: "none" },
  decisions: {},
  decided: {},
  revocations: {},
};

/** What became of the invitation `issued`, as the pairing's `code` says at `now`. */
export function invitationState(issued: IssuedCode, code: PairingCode | null, now: number): InvitationState {
  if (code === null || code.generation !== issued.generation) return "replaced";
  if (code.state === "consumed") return "used";
  if (code.state === "invalidated") return "invalidated";
  if (code.state === "expired" || now >= Date.parse(issued.expires_at)) return "expired";
  return "active";
}

function decisionOf(held: HeldChange): held is Extract<HeldChange, { kind: "approve" | "reject" }> {
  return held.kind === "approve" || held.kind === "reject";
}

export class HostAccess {
  readonly #port: AccessPort;
  readonly #clock: Clock;
  readonly #newOperation: () => string;
  #state: AccessState;
  readonly #listeners = new Set<() => void>();
  /** Advanced by each page leaving: what an earlier page began shows nothing. */
  #page = 0;
  #controller = new AbortController();
  #timer: unknown = null;
  #reading: Promise<boolean> | null = null;
  /** Actions under way, by key: a second tap is the first one. */
  readonly #running = new Map<string, Promise<void>>();
  /** Held changes this page waits on, sent by an earlier page still (by key). */
  readonly #awaited = new Set<string>();
  /** Held changes this page saw settled (by key): a reading listed before that is not shown. */
  readonly #known = new Set<string>();

  constructor(port: AccessPort, { clock = systemClock, newOperation = () => randomKey(16) }: { readonly clock?: Clock; readonly newOperation?: () => string } = {}) {
    this.#port = port;
    this.#clock = clock;
    this.#newOperation = newOperation;
    this.#state = port.allowed ? INITIAL : { ...INITIAL, load: "forbidden" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): AccessState => this.#state;

  get kind(): AccessPort["kind"] {
    return this.#port.kind;
  }

  get selfId(): string | null {
    return this.#port.selfId;
  }

  /** Whether requests are decided on this page (not the owner's request page). */
  get decides(): boolean {
    return this.#port.decides !== null;
  }

  /** What became of the invitation made here, as the pairing's code says at `now`; null: none
   * is shown. */
  invitation(now: number): InvitationState | null {
    const step = this.#state.invite;
    return step.step === "shown" ? invitationState(step.issued, this.#state.code, now) : null;
  }

  #show(change: Partial<AccessState>): void {
    this.#state = { ...this.#state, ...change };
    this.#listeners.forEach((listener) => listener());
  }

  /** What `work` shows, only while the page it began on is still shown. */
  #on(): Show {
    const page = this.#page;
    return (change) => {
      if (page !== this.#page) return false;
      this.#show(typeof change === "function" ? change(this.#state) : change);
      return true;
    };
  }

  #alone(key: string, work: () => Promise<void>): Promise<void> {
    const running = this.#running.get(key);
    if (running !== undefined) return running;
    const made = work().finally(() => {
      if (this.#running.get(key) === made) this.#running.delete(key);
    });
    this.#running.set(key, made);
    return made;
  }

  #forbidden(error: unknown): boolean {
    return error instanceof HostError && (error.kind === "forbidden" || error.detail.code === "forbidden");
  }

  /** Read again after a change, while the page it was made on is shown (and not refused: this
   * device's access refused stays said until the page is left). */
  #after(page: number): void {
    if (page === this.#page && this.#state.load !== "forbidden") void this.load();
  }

  /* Changes and their outcomes */

  #issued(issued: IssuedCode): InviteStep {
    const link = issued.invitation;
    if (link === null) return { step: "unreachable", problem: issued.invitation_problem ?? "No address another device can reach is known" };
    try {
      if (!reachesOtherDevices(parseInvitation(link))) {
        return { step: "unreachable", problem: "This Host can be reached on its own computer only: another device needs it on your network." };
      }
    } catch (error) {
      return { step: "unreachable", problem: error instanceof InvitationError ? error.message : "The Host's invitation could not be read" };
    }
    return { step: "shown", issued, link };
  }

  /** What `outcome` of the held `change` shows. "held": it was not sent (another change stops
   * it): read again, which shows that one. */
  #apply(show: Show, change: HeldChange, outcome: Change<unknown> | "held"): void {
    if (outcome === "held") {
      if (decisionOf(change)) show((state) => ({ decisions: { ...state.decisions, [change.request.id]: { step: "refused", code: "held" } } }));
      if (change.kind === "invite") show({ invite: { step: "none" } });
      if (change.kind === "revoke") {
        show((state) => {
          const revocations = { ...state.revocations };
          delete revocations[change.deviceId]; // Sent by an earlier page: the next reading waits on it
          return { revocations };
        });
      }
      void this.load();
      return;
    }
    if (outcome.outcome !== "unknown") this.#known.add(keyOf(change));
    if (outcome.outcome === "refused" && outcome.code === "forbidden") {
      show({ load: "forbidden" });
      return;
    }
    if (outcome.outcome === "not_verified") {
      // The owner's verification ended: nothing was sent.
      show((state) => {
        const revocations = { ...state.revocations };
        if (change.kind === "revoke") delete revocations[change.deviceId];
        return { load: "locked", lock: "lapsed", revocations, ...(change.kind === "invite" ? { invite: { step: "none" } as const } : {}) };
      });
      return;
    }
    switch (change.kind) {
      case "approve":
      case "reject": {
        const id = change.request.id;
        const step: DecisionStep =
          outcome.outcome === "done"
            ? change.kind === "approve"
              ? { step: "approved", device: outcome.value as DeviceView, access: "current" }
              : { step: "rejected" }
            : outcome.outcome === "unknown"
              ? { step: "unknown", decision: change.kind, pending: false, unread: false }
              : { step: "refused", code: outcome.code };
        show((state) => ({ decisions: { ...state.decisions, [id]: step } }));
        return;
      }
      case "invite":
        show({
          invite:
            outcome.outcome === "done"
              ? this.#issued(outcome.value as IssuedCode)
              : outcome.outcome === "unknown"
                ? { step: "unknown", operation: change.operation, unread: false }
                : { step: "refused", code: outcome.code },
        });
        return;
      case "revoke": {
        // Gone already (`not_found`): no device to revoke, which is what was asked.
        const step: RevokeStep =
          outcome.outcome === "done" || (outcome.outcome === "refused" && outcome.code === "not_found")
            ? { step: "revoked" }
            : outcome.outcome === "unknown"
              ? { step: "unknown", listed: false, unread: false }
              : { step: "refused", code: outcome.code };
        show((state) => ({ revocations: { ...state.revocations, [change.deviceId]: step } }));
      }
    }
  }

  /** Wait on a held change an earlier page sent and still awaits, once per page. */
  #await(change: HeldChange, running: Promise<Change<unknown> | "held">, key: string): void {
    if (this.#awaited.has(key)) return;
    this.#awaited.add(key);
    const show = this.#on();
    void running.then((outcome) => this.#apply(show, change, outcome));
  }

  /** What is held for the Host read (`hostId`), as this page shows it: still being sent (an
   * earlier page's: waited on), or not known; a step this page already shows is kept. */
  #heldState(state: AccessState, held: readonly HeldChange[]): Partial<AccessState> {
    const decisions = { ...state.decisions };
    const decided = { ...state.decided };
    const revocations = { ...state.revocations };
    let invite = state.invite;
    for (const change of held) {
      if (this.#known.has(keyOf(change))) continue;
      const running = this.#port.held.running(change);
      if (decisionOf(change)) {
        const id = change.request.id;
        decided[id] = change.request;
        const now = decisions[id];
        if (now?.step === "deciding" || now?.step === "unknown") continue;
        if (running !== null) this.#await(change, running, `decision:${id}`);
        decisions[id] = running !== null ? { step: "deciding", decision: change.kind } : { step: "unknown", decision: change.kind, pending: false, unread: false };
      } else if (change.kind === "invite") {
        if (invite.step === "creating" || (invite.step === "unknown" && invite.operation === change.operation)) continue;
        if (running !== null) this.#await(change, running, `invite:${change.operation}`);
        invite = running !== null ? { step: "creating" } : { step: "unknown", operation: change.operation, unread: false };
      } else {
        const now = revocations[change.deviceId];
        if (now?.step === "revoking" || now?.step === "unknown") continue;
        if (running !== null) this.#await(change, running, `revoke:${change.deviceId}`);
        revocations[change.deviceId] = running !== null ? { step: "revoking" } : { step: "unknown", listed: false, unread: false };
      }
    }
    return { decisions, decided, revocations, invite };
  }

  /* Reading */

  /** Read the Host: its pairing (with its own ID) and its devices, from the same Host, and what is
   * held for it here. True when this read is what is shown now. */
  async #read(): Promise<boolean> {
    if (!this.#port.allowed || this.#state.load === "forbidden") return false;
    const show = this.#on();
    const { signal } = this.#controller;
    try {
      const pairing = await this.#port.pairing(signal);
      const shown = this.#state.hostId;
      if (pairing === "other_host" || (shown !== null && pairing.host_id !== shown)) {
        show({ load: "elsewhere" });
        return false;
      }
      const devices = await this.#port.devices(pairing.host_id, signal);
      if (devices === "other_host") {
        show({ load: "elsewhere" });
        return false;
      }
      if (devices === "unverified" || devices === "lapsed") {
        // A protected review: nothing of it shown until the owner is verified again.
        show((state) => ({
          load: "locked",
          lock: state.lock === "canceled" || state.lock === "failed" || state.lock === "verifying" ? state.lock : devices === "lapsed" ? "lapsed" : "needed",
          hostId: pairing.host_id,
          requests: [],
          devices: [],
          current: false,
        }));
        return false;
      }
      const held = (await this.#port.held.list()).filter((change) => change.hostId === pairing.host_id);
      return show((state) => ({
        ...this.#heldState(state, held),
        load: "ready",
        lock: null,
        current: true,
        confirmedAt: this.#clock.now(),
        problem: null,
        hostId: pairing.host_id,
        code: pairing.code,
        requests: pairing.requests.filter((request) => request.state === "pending"),
        devices,
      }));
    } catch (error) {
      if (signal.aborted) return false;
      const problem = error instanceof Error ? error.message : "The Host could not be read";
      // Read before: kept, said to be as last confirmed, not as the Host now.
      show(this.#forbidden(error) ? { load: "forbidden" } : this.#state.load === "ready" ? { current: false, problem } : { load: "unreadable", problem });
      return false;
    }
  }

  /** Read the Host now (a read under way is that read): true when it was read. */
  load(): Promise<boolean> {
    this.#reading ??= this.#read().finally(() => (this.#reading = null));
    return this.#reading;
  }

  /** A read begun after this call (one under way began before it: it says nothing of what
   * happened since). */
  async #fresh(): Promise<boolean> {
    await this.#reading;
    return this.load();
  }

  /** Show the Host that answers now, after another answered: what this page showed of the one
   * before is dropped, never taken for this one's (its held changes stay, its own). */
  follow(): Promise<boolean> {
    if (this.#state.load !== "elsewhere") return this.load();
    this.#page += 1; // What was begun for the Host before shows nothing now
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#running.clear();
    this.#awaited.clear();
    this.#known.clear();
    this.#reading = null;
    this.#show({ ...INITIAL });
    return this.load();
  }

  /* The owner's verification */

  async #verify(): Promise<void> {
    const verification = this.#port.verification;
    if (verification === null || this.#state.load !== "locked") return;
    const show = this.#on();
    show({ lock: "verifying" });
    const verified = await verification.verify();
    if (verified !== "verified") {
      show({ lock: verified === "canceled" ? "canceled" : "failed" });
      return;
    }
    show({ lock: null });
    await this.load();
  }

  /** O61: have the system verify whoever is at this computer, for the protected review. */
  verify(): Promise<void> {
    return this.#alone("verify", () => this.#verify());
  }

  /** End the system's prompt under way: nothing is read. */
  cancelVerification(): void {
    if (this.#state.lock === "verifying") this.#port.verification?.cancel();
  }

  /* Invitations */

  async #invite(): Promise<void> {
    const hostId = this.#state.hostId;
    const now = this.#state.invite.step;
    if (hostId === null || now === "creating" || now === "unknown") return;
    const show = this.#on();
    const page = this.#page;
    const change: HeldChange = { kind: "invite", hostId, operation: this.#newOperation(), before: this.#state.code?.generation ?? null };
    show({ invite: { step: "creating" } });
    let outcome;
    try {
      outcome = await this.#port.held.send(change, () => this.#port.invite(hostId, change.operation, UNENDING));
    } catch {
      show({ invite: { step: "refused", code: "storage" } }); // Not written down: not sent
      return;
    }
    this.#apply(show, change, outcome);
    if (outcome !== "held" && outcome.outcome === "done") this.#after(page); // Its code, as the pairing lists it
  }

  /** P00/P01: make a new invitation (the Host invalidates the one before it). Not while one is
   * held: that one is checked first. */
  invite(): Promise<void> {
    return this.#alone("invite", () => this.#invite());
  }

  async #checkInvite(): Promise<void> {
    const step = this.#state.invite;
    const hostId = this.#state.hostId;
    if (step.step !== "unknown" || hostId === null) return;
    const show = this.#on();
    const change: HeldChange = { kind: "invite", hostId, operation: step.operation, before: null };
    const running = this.#port.held.running(change);
    if (running !== null) {
      this.#apply(show, change, await running);
      return;
    }
    // The same operation asked again: the Host answers the invitation it made then, never a
    // second one; one it never received is made now, once.
    const outcome = await this.#port.invite(hostId, step.operation, UNENDING);
    if (outcome.outcome === "unknown") {
      show({ invite: { step: "unknown", operation: step.operation, unread: true } });
      return;
    }
    if (outcome.outcome !== "not_verified") await this.#port.held.settle(change).catch(() => undefined);
    this.#apply(show, change, outcome);
  }

  /** P18: ask again for the invitation whose answer was lost, by its operation. */
  checkInvite(): Promise<void> {
    return this.#alone("invite", () => this.#checkInvite());
  }

  /** Back to making one (after it ended, or was refused). */
  resetInvite(): void {
    const step = this.#state.invite.step;
    if (step !== "creating" && step !== "unknown") this.#show({ invite: { step: "none" } });
  }

  /* Decisions (a device holding `pair`) */

  /** Whether request `id` may be decided now: no other request's decision is still not known,
   * and none is under way (Figma O71). */
  decidable(id: string): boolean {
    return !Object.entries(this.#state.decisions).some(([other, step]) => other !== id && (step.step === "unknown" || step.step === "deciding"));
  }

  async #decide(request: PairingRequest, decision: "approve" | "reject"): Promise<void> {
    const decides = this.#port.decides;
    const hostId = this.#state.hostId;
    const now = this.#state.decisions[request.id];
    if (decides === null || hostId === null || !this.decidable(request.id) || (now !== undefined && now.step !== "refused")) return;
    const show = this.#on();
    const page = this.#page;
    const change: HeldChange = { kind: decision, hostId, request };
    show((state) => ({ decisions: { ...state.decisions, [request.id]: { step: "deciding", decision } }, decided: { ...state.decided, [request.id]: request } }));
    let outcome;
    try {
      outcome = await this.#port.held.send<unknown>(change, () => (decision === "approve" ? decides.approve(request, UNENDING) : decides.reject(request, UNENDING)));
    } catch {
      show((state) => ({ decisions: { ...state.decisions, [request.id]: { step: "refused", code: "storage" } } }));
      return;
    }
    this.#apply(show, change, outcome);
    this.#after(page);
  }

  /** P03: approve the request as shown (its comparison code, credential hash and scopes). */
  approve(request: PairingRequest): Promise<void> {
    return this.#alone(`decide:${request.id}`, () => this.#decide(request, "approve"));
  }

  reject(request: PairingRequest): Promise<void> {
    return this.#alone(`decide:${request.id}`, () => this.#decide(request, "reject"));
  }

  async #check(id: string): Promise<void> {
    const decides = this.#port.decides;
    const step = this.#state.decisions[id];
    const request = this.#state.decided[id];
    const hostId = this.#state.hostId;
    if (decides === null || hostId === null || request === undefined || step === undefined || (step.step !== "unknown" && !(step.step === "approved" && step.access === "unchecked"))) return;
    const show = this.#on();
    const decision = (next: DecisionStep) => (state: AccessState): Partial<AccessState> => ({ decisions: { ...state.decisions, [id]: next } });
    let found;
    try {
      found = await decides.decision(request, this.#controller.signal);
    } catch {
      if (step.step === "unknown") show(decision({ ...step, unread: true }));
      return;
    }
    const record = found.request;
    let next: DecisionStep;
    if (found.device !== null) next = { step: "approved", device: found.device, access: "current" };
    else if (record === null) next = { step: "untold" };
    else if (record.state === "approved" || record.state === "completed") next = { step: "approved", device: null, access: "gone" };
    else if (record.state === "rejected") next = { step: "rejected" };
    else if (record.state === "pending" && step.step === "unknown") {
      // Still waiting says nothing: the decision may still be being recorded.
      show(decision({ ...step, pending: true, unread: false }));
      return;
    } else next = { step: "ended", state: record.state };
    if (step.step === "unknown") {
      const change: HeldChange = { kind: step.decision, hostId, request };
      this.#known.add(keyOf(change));
      await this.#port.held.settle(change).catch(() => undefined);
    }
    show(decision(next));
  }

  /** P13: read what became of a decision whose answer was lost (never decided again). */
  check(id: string): Promise<void> {
    return this.#alone(`decide:${id}`, () => this.#check(id));
  }

  /* Devices */

  async #revoke(deviceId: string): Promise<void> {
    const hostId = this.#state.hostId;
    const now = this.#state.revocations[deviceId];
    // Again only after a reading still listed it (the same revocation, applied once), or after
    // a refusal (nothing was done).
    if (hostId === null || deviceId === this.#port.selfId || (now !== undefined && now.step !== "refused" && !(now.step === "unknown" && now.listed))) return;
    const show = this.#on();
    const page = this.#page;
    const change: HeldChange = { kind: "revoke", hostId, deviceId };
    show((state) => ({ revocations: { ...state.revocations, [deviceId]: { step: "revoking" } } }));
    let outcome;
    try {
      outcome = await this.#port.held.send(change, () => this.#port.revoke(deviceId, hostId, UNENDING));
    } catch {
      show((state) => ({ revocations: { ...state.revocations, [deviceId]: { step: "refused", code: "storage" } } }));
      return;
    }
    this.#apply(show, change, outcome);
    this.#after(page);
  }

  /** P15: revoke a device's access (never this device's own: leaving is its own way). After a
   * reading that still lists one whose answer was lost: the same revocation, sent again. */
  revoke(deviceId: string): Promise<void> {
    return this.#alone(`revoke:${deviceId}`, () => this.#revoke(deviceId));
  }

  async #checkRevoke(deviceId: string): Promise<void> {
    const step = this.#state.revocations[deviceId];
    const hostId = this.#state.hostId;
    if (step?.step !== "unknown" || hostId === null) return;
    const show = this.#on();
    const reading = (next: RevokeStep) => (state: AccessState): Partial<AccessState> => ({ revocations: { ...state.revocations, [deviceId]: next } });
    if (!(await this.#fresh())) {
      show(reading({ ...step, unread: true }));
      return;
    }
    if (this.#state.devices.some((device) => device.id === deviceId)) {
      show(reading({ step: "unknown", listed: true, unread: false })); // Proves nothing either way
      return;
    }
    const change: HeldChange = { kind: "revoke", hostId, deviceId };
    this.#known.add(keyOf(change));
    await this.#port.held.settle(change).catch(() => undefined);
    show(reading({ step: "revoked" }));
  }

  /** P16: read whether a revocation whose answer was lost took effect (the device gone). */
  checkRevoke(deviceId: string): Promise<void> {
    return this.#alone(`revoke:${deviceId}`, () => this.#checkRevoke(deviceId));
  }

  /* Lifecycle */

  #poll(): void {
    const page = this.#page;
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      void this.load().then(() => {
        if (page === this.#page) this.#poll(); // A page left polls no more
      });
    }, POLL_MS);
  }

  /** The page shown: read now, and again while it is. */
  start(): void {
    void this.load();
    this.#poll();
  }

  /** The page left: nothing it began shows anything any more. Changes it sent go on, held apart
   * from it, and are found again by the next page. */
  leave(): void {
    this.#page += 1;
    this.#controller.abort();
    this.#controller = new AbortController();
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#running.clear();
    this.#awaited.clear();
    this.#known.clear();
    this.#reading = null;
    this.#state = this.#port.allowed ? INITIAL : { ...INITIAL, load: "forbidden" };
  }
}
