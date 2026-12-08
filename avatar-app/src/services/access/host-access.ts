/**
 * Devices & access of one Host (Figma Settings — Host — Access, P00–P20; log §74): its pending
 * requests, its devices, and an invitation made here, as the Host has them; inviting, deciding
 * (a device holding `pair`) and revoking, each sent once over the port the page was opened with
 * (`ports.ts`). Everything is the page's: leaving it drops what still arrives, and a page of
 * another Host is another service. What is shown is what the Host last said: a request's history
 * and a device's current access are read apart, never one taken for the other.
 *
 * - An invitation's link and code are told once, to whoever made it: shown here until it ends
 *   (its time, a newer code, the Host restarted, its request decided), as the pairing's code says.
 *   One whose answer was lost is read from the pairing (a newer code generation), never made again
 *   by itself. One naming no route another device can use (this computer's loopback only, or none)
 *   is said so, not offered as an invitation.
 * - While a decision's result is not known, no other request is decided here: they can be seen,
 *   not approved or rejected, until it is (Figma O71).
 * - Each action once at a time: a second tap is the first one.
 * - The page is the Host it first read: another answering this computer later (the owner's
 *   socket) is said, nothing of its shown or done, until the person asks to see that one
 *   (`follow`), which drops what this page held of the first.
 */
import type { Clock } from "../../platform/environment";
import { systemClock } from "../../platform/environment";
import { HostError, InvitationError, parseInvitation, reachesOtherDevices, type DeviceView, type IssuedCode, type PairingCode, type PairingRequest } from "../../protocol";
import type { AccessPort, Change } from "./ports";

/** How often the page reads the Host again while it is shown. */
const POLL_MS = 4_000;

export type InviteStep =
  | { readonly step: "none" }
  | { readonly step: "creating" }
  /** P02: made here; `link` its invitation, which names a route another device can use. */
  | { readonly step: "shown"; readonly issued: IssuedCode; readonly link: string }
  /** Made, but naming no route another device can use: said so, not offered (`problem`). */
  | { readonly step: "unreachable"; readonly problem: string }
  /** P18: sent, no answer: read from the pairing. */
  | { readonly step: "unknown"; readonly before: string | null }
  /** Made (the pairing shows a newer code), its link never seen here: another must be made to share one. */
  | { readonly step: "unseen" }
  /** P11: refused (its code). */
  | { readonly step: "refused"; readonly code: string }
  /** The owner's verification lapsed: nothing was sent. */
  | { readonly step: "not_verified" };

/** What became of the invitation shown, as the pairing's code says now. */
export type InvitationState = "active" | "expired" | "replaced" | "used" | "invalidated";

export type DecisionStep =
  | { readonly step: "deciding"; readonly decision: "approve" | "reject" }
  /** P04. `access`: whether a device holds what was approved now (`current`), none does
   * (`gone`), or that could not be read (`unchecked`). */
  | { readonly step: "approved"; readonly device: DeviceView | null; readonly access: "current" | "gone" | "unchecked" }
  | { readonly step: "rejected" }
  /** Refused by the Host (its code: decided, changed, gone). */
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
  /** Read again: the Host still lists it (nothing was revoked: it may be tried again). */
  | { readonly step: "kept" }
  /** P16: sent, no answer: read from the devices. */
  | { readonly step: "unknown"; readonly unread: boolean }
  | { readonly step: "refused"; readonly code: string }
  | { readonly step: "not_verified" };

export interface AccessState {
  /** `forbidden`: this device may not manage access (P08); `unreadable`: the Host could not be
   * read (`problem`); `elsewhere`: another Host answers this computer now. */
  readonly load: "reading" | "ready" | "unreadable" | "forbidden" | "elsewhere";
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

export class HostAccess {
  readonly #port: AccessPort;
  readonly #clock: Clock;
  #state: AccessState;
  readonly #listeners = new Set<() => void>();
  /** Advanced by each page leaving: what an earlier page began shows nothing. */
  #page = 0;
  #controller = new AbortController();
  #timer: unknown = null;
  #reading: Promise<boolean> | null = null;
  /** Actions under way, by key: a second tap is the first one. */
  readonly #running = new Map<string, Promise<void>>();

  constructor(port: AccessPort, { clock = systemClock }: { readonly clock?: Clock } = {}) {
    this.#port = port;
    this.#clock = clock;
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

  /** What became of the invitation made here, as the pairing's code says at `now`; null: none
   * is shown. */
  invitation(now: number): InvitationState | null {
    const step = this.#state.invite;
    return step.step === "shown" ? invitationState(step.issued, this.#state.code, now) : null;
  }

  /** Whether requests are decided on this page (not the owner's request page). */
  get decides(): boolean {
    return this.#port.decides !== null;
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

  /** Read the Host: its pairing (with its own ID) and its devices, from the same Host. True when
   * this read is what is shown now. */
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
      return show({
        load: "ready",
        problem: null,
        hostId: pairing.host_id,
        code: pairing.code,
        requests: pairing.requests.filter((request) => request.state === "pending"),
        devices,
      });
    } catch (error) {
      if (signal.aborted) return false;
      show(this.#forbidden(error) ? { load: "forbidden" } : { load: this.#state.load === "ready" ? "ready" : "unreadable", problem: error instanceof Error ? error.message : "The Host could not be read" });
      return false;
    }
  }

  /** Read the Host now (a read under way is that read): true when it was read. */
  load(): Promise<boolean> {
    this.#reading ??= this.#read().finally(() => (this.#reading = null));
    return this.#reading;
  }

  /** Show the Host that answers now, after another answered: what this page held of the one
   * before (its invitation, decisions, revocations) is dropped, never taken for this one's. */
  follow(): Promise<boolean> {
    if (this.#state.load !== "elsewhere") return this.load();
    this.#page += 1; // What was begun for the Host before shows nothing now
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#running.clear();
    this.#reading = null;
    this.#show({ ...INITIAL });
    return this.load();
  }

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

  /** The page left: nothing it began shows anything any more. */
  leave(): void {
    this.#page += 1;
    this.#controller.abort();
    this.#controller = new AbortController();
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
    this.#running.clear();
    this.#reading = null;
    this.#state = this.#port.allowed ? INITIAL : { ...INITIAL, load: "forbidden" };
  }

  /* Invitations */

  async #invite(): Promise<void> {
    const hostId = this.#state.hostId;
    if (hostId === null || this.#state.invite.step === "creating") return;
    const show = this.#on();
    const page = this.#page;
    const before = this.#state.code?.generation ?? null;
    show({ invite: { step: "creating" } });
    const made: Change<IssuedCode> = await this.#port.invite(hostId, this.#controller.signal);
    switch (made.outcome) {
      case "done":
        show({ invite: this.#issued(made.value) });
        this.#after(page); // Its code, as the pairing lists it
        return;
      case "unknown":
        show({ invite: { step: "unknown", before } });
        return;
      case "not_verified":
        show({ invite: { step: "not_verified" } });
        return;
      case "refused":
        show(made.code === "forbidden" ? { load: "forbidden" } : { invite: { step: "refused", code: made.code } });
    }
  }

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

  /** P00/P01: make a new invitation (the Host invalidates the one before it). */
  invite(): Promise<void> {
    return this.#alone("invite", () => this.#invite());
  }

  async #checkInvite(): Promise<void> {
    const step = this.#state.invite;
    if (step.step !== "unknown") return;
    const show = this.#on();
    if (!(await this.load())) return; // Still not known
    const code = this.#state.code;
    // A newer code than the one there before: made (whoever's); its link was never seen here.
    show({ invite: code !== null && code.generation !== step.before ? { step: "unseen" } : { step: "none" } });
  }

  /** P18: read whether the invitation whose answer was lost was made. */
  checkInvite(): Promise<void> {
    return this.#alone("invite", () => this.#checkInvite());
  }

  /** Back to making one (after it ended, or was refused). */
  resetInvite(): void {
    if (this.#state.invite.step !== "creating") this.#show({ invite: { step: "none" } });
  }

  /* Decisions (a device holding `pair`) */

  /** Whether request `id` may be decided now: no other request's decision is still not known,
   * and none is under way (Figma O71). */
  decidable(id: string): boolean {
    return !Object.entries(this.#state.decisions).some(([other, step]) => other !== id && (step.step === "unknown" || step.step === "deciding"));
  }

  #decision(id: string, step: DecisionStep): (state: AccessState) => Partial<AccessState> {
    return (state) => ({ decisions: { ...state.decisions, [id]: step } });
  }

  async #decide(request: PairingRequest, decision: "approve" | "reject"): Promise<void> {
    const decides = this.#port.decides;
    const now = this.#state.decisions[request.id];
    if (decides === null || !this.decidable(request.id) || (now !== undefined && now.step !== "refused")) return;
    const show = this.#on();
    const page = this.#page;
    show((state) => ({ ...this.#decision(request.id, { step: "deciding", decision })(state), decided: { ...state.decided, [request.id]: request } }));
    const { signal } = this.#controller;
    if (decision === "approve") {
      const made = await decides.approve(request, signal);
      if (made.outcome === "done") show(this.#decision(request.id, { step: "approved", device: made.value, access: "current" }));
      else this.#undecided(show, request.id, decision, made);
    } else {
      const made = await decides.reject(request, signal);
      if (made.outcome === "done") show(this.#decision(request.id, { step: "rejected" }));
      else this.#undecided(show, request.id, decision, made);
    }
    this.#after(page);
  }

  #undecided(show: Show, id: string, decision: "approve" | "reject", made: Exclude<Change<unknown>, { outcome: "done" }>): void {
    if (made.outcome === "unknown") show(this.#decision(id, { step: "unknown", decision, pending: false, unread: false }));
    else if (made.outcome === "refused" && made.code === "forbidden") show({ load: "forbidden" });
    else show(this.#decision(id, { step: "refused", code: made.outcome === "refused" ? made.code : "not_verified" }));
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
    if (decides === null || request === undefined || step === undefined || (step.step !== "unknown" && !(step.step === "approved" && step.access === "unchecked"))) return;
    const show = this.#on();
    let found;
    try {
      found = await decides.decision(request, this.#controller.signal);
    } catch {
      if (step.step === "unknown") show(this.#decision(id, { ...step, unread: true }));
      return;
    }
    const record = found.request;
    if (found.device !== null) show(this.#decision(id, { step: "approved", device: found.device, access: "current" }));
    else if (record === null) show(this.#decision(id, { step: "untold" }));
    else if (record.state === "approved" || record.state === "completed") show(this.#decision(id, { step: "approved", device: null, access: "gone" }));
    else if (record.state === "rejected") show(this.#decision(id, { step: "rejected" }));
    else if (record.state === "pending" && step.step === "unknown") show(this.#decision(id, { ...step, pending: true, unread: false }));
    else show(this.#decision(id, { step: "ended", state: record.state }));
  }

  /** P13: read what became of a decision whose answer was lost (never decided again). */
  check(id: string): Promise<void> {
    return this.#alone(`decide:${id}`, () => this.#check(id));
  }

  /* Devices */

  async #revoke(deviceId: string): Promise<void> {
    const hostId = this.#state.hostId;
    const now = this.#state.revocations[deviceId];
    if (hostId === null || deviceId === this.#port.selfId || (now !== undefined && now.step !== "kept" && now.step !== "refused" && now.step !== "not_verified")) return;
    const show = this.#on();
    const page = this.#page;
    const revoking = (step: RevokeStep) => (state: AccessState): Partial<AccessState> => ({ revocations: { ...state.revocations, [deviceId]: step } });
    show(revoking({ step: "revoking" }));
    const made = await this.#port.revoke(deviceId, hostId, this.#controller.signal);
    switch (made.outcome) {
      case "done":
        show(revoking({ step: "revoked" }));
        break;
      case "unknown":
        show(revoking({ step: "unknown", unread: false }));
        return;
      case "not_verified":
        show(revoking({ step: "not_verified" }));
        return;
      case "refused":
        // Gone already: no device to revoke, which is what was asked.
        if (made.code === "not_found") show(revoking({ step: "revoked" }));
        else if (made.code === "forbidden") show({ load: "forbidden" });
        else show(revoking({ step: "refused", code: made.code }));
    }
    this.#after(page);
  }

  /** P15: revoke a device's access (never this device's own: leaving is its own way). */
  revoke(deviceId: string): Promise<void> {
    return this.#alone(`revoke:${deviceId}`, () => this.#revoke(deviceId));
  }

  async #checkRevoke(deviceId: string): Promise<void> {
    const step = this.#state.revocations[deviceId];
    if (step?.step !== "unknown") return;
    const show = this.#on();
    const reading = (next: RevokeStep) => (state: AccessState): Partial<AccessState> => ({ revocations: { ...state.revocations, [deviceId]: next } });
    if (!(await this.load())) {
      show(reading({ step: "unknown", unread: true }));
      return;
    }
    show(reading(this.#state.devices.some((device) => device.id === deviceId) ? { step: "kept" } : { step: "revoked" }));
  }

  /** P16: read whether a revocation whose answer was lost was made. */
  checkRevoke(deviceId: string): Promise<void> {
    return this.#alone(`revoke:${deviceId}`, () => this.#checkRevoke(deviceId));
  }
}
