/**
 * Devices & access of one Host (Figma Settings — Host — Access, P00–P20; log §74–§76): its
 * pending requests, its devices, and an invitation made here, as the Host has them; inviting,
 * deciding (a device holding `pair`) and revoking, over the port the page was opened with
 * (`ports.ts`). The page's state is the page's; a change it sends is not: it is written down
 * first, apart from any page (`held-changes.ts`), and kept until what the Host says settles it. A
 * page left stops reading and drops what it shows; a page shown again (or after the App
 * restarted) finds what is still held, checks it, and makes no other change that it stops.
 *
 * - What is shown is what the Host last said, and said to be: after a read that failed it stays,
 *   marked as last confirmed then (`current`, `confirmedAt`), never as the Host now.
 * - An invitation is made replacing the code the page saw: the Host makes it only while that is
 *   still its current code, so one arriving late never ends a newer one, nor its requests. One
 *   whose answer was lost is recovered by asking the Host about its operation, never by making it
 *   again; the current code is read first, then the operation asked about, so that one made in
 *   between is found. No record of it says nothing by itself (it may not have arrived): while the
 *   code it replaces was still current when read it is kept (`missing`); when it had changed
 *   already, the Host can never make it (`untold`), unless it replaced none (a restarted Host
 *   has none again: kept). Another invitation is the person's own, asked for and confirmed. One
 *   made lets go only those held invitations that replaced the same code (the Host made it in
 *   their place; replacing none proves nothing, a restarted Host has none again); each other one
 *   is asked about by itself. Several held: a page takes up the newest (the one last asked for),
 *   and a check asks about every one, each by its operation; of those made, the one the Host made
 *   last is shown (none of the others replaced it; else the latest by the Host's clock), and
 *   those not known stay held. Asking about another stopped (no Host, another Host, the
 *   verification ended) is said of the page as a failed reading is; what was found stays.
 * - A decision whose result is not known is read by its request (`decision`), never made again;
 *   still pending says nothing. Meanwhile other requests can be seen, not decided (Figma O71).
 * - A revocation whose answer was lost is settled by the device gone from the list; still listed
 *   says nothing: it is sent again only when asked, the same revocation. That attempt refused
 *   (another Host, the verification ended) says nothing of the first, which stays held.
 * - A recovery that could not be made (another Host answered, the verification ended, no Host)
 *   keeps the original change, its Host and its way back; the Host's own answer settles it.
 * - A result the Host made known, its record not yet let go here (storage failed), is said so
 *   (`clearing`) and let go again at each reading or when asked; never sent again, and nothing
 *   else is sent until it is let go.
 * - The owner's device list is a protected review: shown only while the system's verification
 *   of whoever is at this computer lasts, as told without asking any Host; hidden when it ends,
 *   whatever a Host answers, and a reading that arrives after that shows nothing.
 * - The page is the Host it first read: another answering this computer later (the owner's
 *   socket) is said, nothing of its shown or done, until the person asks to see that one
 *   (`follow`), which drops what this page showed of the first.
 */
import { randomKey } from "../../platform/crypto";
import type { Clock } from "../../platform/environment";
import { systemClock } from "../../platform/environment";
import { HostError, InvitationError, parseInvitation, reachesOtherDevices, type DeviceView, type IssuedCode, type PairingCode, type PairingRequest } from "../../protocol";
import { keyOf, type HeldChange, type Sent } from "./held-changes";
import type { AccessPort } from "./ports";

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
  /** P18: sent, no answer: asked about by its `operation`, replacing the code generation
   * `before`. `pending`: the Host still makes it; `unread`: the last asking found no Host;
   * `elsewhere`: another Host answered it (kept, its own Host's to say); `missing`: the Host has no
   * record of it, and it may still be made (the code it replaces still current, or none replaced:
   * a restarted Host has none again): kept. */
  | {
      readonly step: "unknown";
      readonly operation: string;
      readonly before: string | null;
      readonly pending: boolean;
      readonly unread: boolean;
      readonly elsewhere: boolean;
      readonly missing: boolean;
    }
  /** No record of it, and the code it replaces is no longer current: the Host can never make it
   * now. Nothing made by asking; the current invitation as it was. */
  | { readonly step: "untold" }
  /** P11: refused (its code), or not made (`not_made`). */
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
   * decision is held; `storage`: it could not be written down first; `clearing`: a finished
   * change's record is still to be let go). */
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
   * (it may still be revoked); `unread`: the last check found no Host either; `attempt`: sending
   * it again was refused (its code), which says nothing of the first either. */
  | { readonly step: "unknown"; readonly listed: boolean; readonly unread: boolean; readonly attempt: string | null }
  | { readonly step: "refused"; readonly code: string };

/** The owner's verification, for the protected review: never made (or cancelled or failed
 * before: `needed`), ended since (`lapsed`), under way, cancelled, failed. */
export type LockStep = "needed" | "lapsed" | "verifying" | "canceled" | "failed";

export interface AccessState {
  /** `forbidden`: this device may not manage access (P08); `unreadable`: the Host could not be
   * read, and nothing is shown of it (`problem`); `elsewhere`: another Host answers this computer
   * now; `locked`: the owner's verification is needed (`lock`). */
  readonly load: "reading" | "ready" | "unreadable" | "forbidden" | "elsewhere" | "locked";
  readonly lock: LockStep | null;
  /** When the owner's verification ends (ms), while it lasts: the protected review is shown
   * until then only. */
  readonly verifiedUntil: number | null;
  /** Whether what is shown is what the Host said at the last read; false after one that failed
   * (`problem`), what is shown being as confirmed at `confirmedAt`. */
  readonly current: boolean;
  readonly confirmedAt: number | null;
  readonly problem: string | null;
  /** A change's result the Host made known is not yet let go here (its record): let go again at
   * each reading, or when asked (`clear`); nothing else is sent meanwhile. */
  readonly clearing: boolean;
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
  verifiedUntil: null,
  current: false,
  confirmedAt: null,
  problem: null,
  clearing: false,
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

type HeldInvite = Extract<HeldChange, { kind: "invite" }>;

/** What the Host says of a held invitation asked about by its operation: still not known (and
 * why), made, or ended unmade; or the Host itself could not be asked (`not`). */
type Asked =
  | { readonly kept: { readonly pending?: true; readonly missing?: true } }
  | { readonly made: IssuedCode }
  | { readonly ended: "not_made" | "untold" }
  | { readonly not: "unread" | "elsewhere" | "unverified" | "lapsed" };

export class HostAccess {
  readonly #port: AccessPort;
  readonly #clock: Clock;
  readonly #newOperation: () => string;
  #state: AccessState;
  readonly #listeners = new Set<() => void>();
  /** Advanced by each page leaving: what an earlier page began shows nothing. */
  #page = 0;
  /** Advanced by each lock of the protected review: a reading begun before shows nothing. */
  #epoch = 0;
  #controller = new AbortController();
  #timer: unknown = null;
  /** The protected review's lock, at the verification's end. */
  #lockTimer: unknown = null;
  #reading: Promise<boolean> | null = null;
  /** Actions under way, by key: a second tap is the first one. */
  readonly #running = new Map<string, Promise<void>>();
  /** Held changes this page waits on, sent by an earlier page still (by key). */
  readonly #awaited = new Set<string>();
  /** Held changes let go (by key): a reading listed before that is not shown. */
  readonly #known = new Set<string>();
  /** Held changes whose result the Host made known, their record not let go yet (by key). */
  readonly #clearing = new Map<string, HeldChange>();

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

  /* Held changes let go */

  /** Let `change` go here, its result known: said `clearing` when that fails, to be done again. */
  async #settle(change: HeldChange): Promise<boolean> {
    const key = keyOf(change);
    try {
      await this.#port.held.settle(change);
    } catch {
      this.#clearing.set(key, change);
      this.#show({ clearing: true });
      return false;
    }
    this.#clearing.delete(key);
    this.#known.add(key);
    if (this.#state.clearing && this.#clearing.size === 0) this.#show({ clearing: false });
    return true;
  }

  /** `made` known made: let go the invitations held for its Host that replaced the same code.
   * The Host made `made` in that code's place, and a code is never current again, so none of
   * those can ever be made. Any other (one replacing `made`'s own code, say) is kept, to be asked
   * about by itself. Replacing none proves nothing: a restarted Host has none again, and another
   * replacing none may be made then. */
  async #settleReplaced(made: HeldInvite): Promise<void> {
    if (made.before === null) return;
    let held: readonly HeldChange[];
    try {
      held = await this.#port.held.list();
    } catch {
      return; // Each is asked about by itself later
    }
    for (const other of held) {
      if (other.kind !== "invite" || other.hostId !== made.hostId || other.operation === made.operation) continue;
      if (other.before === made.before) await this.#settle(other);
    }
  }

  /** Let go again what could not be: true once nothing is left to. */
  async #clear(): Promise<boolean> {
    for (const change of [...this.#clearing.values()]) await this.#settle(change);
    return this.#clearing.size === 0;
  }

  /** Let go the records of results already known, again (after storage failed). */
  clear(): Promise<void> {
    return this.#alone("clear", async () => void (await this.#clear()));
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

  /** What `sent` of the held `change` shows. "held": it was not sent (another change stops it):
   * read again, which shows that one. `listed`: a revocation sent again after a reading still
   * listed its device. */
  async #apply(show: Show, change: HeldChange, sent: Sent<unknown> | "held", listed = false): Promise<void> {
    if (sent === "held") {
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
    const { outcome, resent } = sent;
    // Known for the change (first sent and answered; sent again and done), and let go or not.
    const known = resent ? outcome.outcome === "done" : outcome.outcome !== "unknown";
    if (sent.settled) this.#known.add(keyOf(change));
    else if (known) {
      this.#clearing.set(keyOf(change), change);
      show({ clearing: true });
    }

    if (resent && outcome.outcome !== "done") {
      // This attempt of a revocation held already: the first one's outcome still not known,
      // unless the device is gone (`not_found`), which says what was asked.
      if (change.kind !== "revoke") return;
      if (outcome.outcome === "refused" && outcome.code === "not_found") {
        await this.#settle(change);
        show((state) => ({ revocations: { ...state.revocations, [change.deviceId]: { step: "revoked" } } }));
        return;
      }
      const attempt = outcome.outcome === "refused" ? outcome.code : outcome.outcome === "not_verified" ? "not_verified" : null;
      show((state) => ({ revocations: { ...state.revocations, [change.deviceId]: { step: "unknown", listed, unread: false, attempt } } }));
      if (outcome.outcome === "not_verified") this.#lockOn(show, "lapsed");
      else if (attempt === "forbidden") show({ load: "forbidden" });
      return;
    }

    if (outcome.outcome === "refused" && outcome.code === "forbidden") {
      show({ load: "forbidden" });
      return;
    }
    if (outcome.outcome === "not_verified") {
      // First sent, the owner's verification ended: nothing was sent, nothing held.
      show((state) => {
        const revocations = { ...state.revocations };
        if (change.kind === "revoke") delete revocations[change.deviceId];
        return { revocations, ...(change.kind === "invite" ? { invite: { step: "none" } as const } : {}) };
      });
      this.#lockOn(show, "lapsed");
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
                ? { step: "unknown", operation: change.operation, before: change.before, pending: false, unread: false, elsewhere: false, missing: false }
                : { step: "refused", code: outcome.code },
        });
        if (outcome.outcome === "done") await this.#settleReplaced(change);
        return;
      case "revoke": {
        // Gone already (`not_found`): no device to revoke, which is what was asked.
        const step: RevokeStep =
          outcome.outcome === "done" || (outcome.outcome === "refused" && outcome.code === "not_found")
            ? { step: "revoked" }
            : outcome.outcome === "unknown"
              ? { step: "unknown", listed: false, unread: false, attempt: null }
              : { step: "refused", code: outcome.code };
        show((state) => ({ revocations: { ...state.revocations, [change.deviceId]: step } }));
      }
    }
  }

  /** Wait on a held change an earlier page sent and still awaits, once per page. */
  #await(change: HeldChange, running: Promise<Sent<unknown> | "held">, key: string): void {
    if (this.#awaited.has(key)) return;
    this.#awaited.add(key);
    const show = this.#on();
    void running.then((sent) => this.#apply(show, change, sent));
  }

  /** What is held for the Host read, as this page shows it: still being sent (an earlier
   * page's: waited on), or not known; a step this page already shows is kept, and one let go
   * (or whose result is known, its record to be let go) is not shown again. */
  #heldState(state: AccessState, held: readonly HeldChange[]): Partial<AccessState> {
    const decisions = { ...state.decisions };
    const decided = { ...state.decided };
    const revocations = { ...state.revocations };
    let invite = state.invite;
    let taken: HeldInvite | null = null;
    for (const change of held) {
      const key = keyOf(change);
      if (this.#known.has(key) || this.#clearing.has(key)) continue;
      const running = this.#port.held.running(change);
      if (decisionOf(change)) {
        const id = change.request.id;
        decided[id] = change.request;
        const now = decisions[id];
        if (now?.step === "deciding" || now?.step === "unknown") continue;
        if (running !== null) this.#await(change, running, key);
        decisions[id] = running !== null ? { step: "deciding", decision: change.kind } : { step: "unknown", decision: change.kind, pending: false, unread: false };
      } else if (change.kind === "invite") {
        // Taken up when this page shows none of its own (made, under way, or another not known):
        // the newest held, the one last asked for; the others are asked about with it.
        if (["none", "refused", "untold"].includes(state.invite.step)) taken = change;
      } else {
        const now = revocations[change.deviceId];
        if (now?.step === "revoking" || now?.step === "unknown") continue;
        if (running !== null) this.#await(change, running, key);
        revocations[change.deviceId] = running !== null ? { step: "revoking" } : { step: "unknown", listed: false, unread: false, attempt: null };
      }
    }
    if (taken !== null) {
      const running = this.#port.held.running(taken);
      if (running !== null) this.#await(taken, running, keyOf(taken));
      invite = running !== null ? { step: "creating" } : { step: "unknown", operation: taken.operation, before: taken.before, pending: false, unread: false, elsewhere: false, missing: false };
    }
    return { decisions, decided, revocations, invite };
  }

  /* The owner's verification */

  /** Lock the protected review (`lock`): hidden now, and nothing a reading begun before brings
   * shows it again. What is held stays held. */
  #lock(lock: LockStep): void {
    this.#epoch += 1;
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#reading = null;
    if (this.#lockTimer !== null) this.#clock.clearTimeout(this.#lockTimer);
    this.#lockTimer = null;
    this.#show({ load: "locked", lock, verifiedUntil: null, requests: [], devices: [], current: false, confirmedAt: null });
  }

  /** Lock it from work begun on a page, while that page is shown. */
  #lockOn(show: Show, lock: LockStep): void {
    if (show({})) this.#lock(lock);
  }

  /** The verification lasts until `endsAt`: locked then, whether any Host answers or not. */
  #lockAt(endsAt: number): void {
    if (this.#lockTimer !== null) this.#clock.clearTimeout(this.#lockTimer);
    const page = this.#page;
    this.#lockTimer = this.#clock.setTimeout(() => {
      this.#lockTimer = null;
      if (page === this.#page) this.#lock("lapsed");
    }, Math.max(0, endsAt - this.#clock.now()));
  }

  /** The verification as it stands (no Host asked), for the owner: false when locked by it (on
   * the page `show` is of, while it is shown). */
  async #verified(show: Show): Promise<boolean> {
    const verification = this.#port.verification;
    if (verification === null) return true;
    let session;
    try {
      session = await verification.state();
    } catch {
      session = { state: "unverified" as const, endsAt: null };
    }
    if (session.state === "verified") {
      if (!show({ verifiedUntil: session.endsAt })) return false;
      this.#lockAt(session.endsAt);
      return true;
    }
    const kept = this.#state.lock;
    this.#lockOn(show, kept === "canceled" || kept === "failed" ? kept : session.state === "lapsed" ? "lapsed" : "needed");
    return false;
  }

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

  /* Reading */

  /** Read the Host: its pairing (with its own ID) and its devices, from the same Host, and what is
   * held for it here; the owner's verification first, asked of no Host. True when this read is
   * what is shown now. */
  async #read(): Promise<boolean> {
    if (!this.#port.allowed || this.#state.load === "forbidden" || this.#state.lock === "verifying") return false;
    const show = this.#on();
    if (!(await this.#verified(show))) return false;
    const epoch = this.#epoch;
    const { signal } = this.#controller;
    // A reading begun before the review locked since shows nothing.
    const shownNow = (change: (state: AccessState) => Partial<AccessState>) => epoch === this.#epoch && show(change);
    await this.#clear();
    try {
      const pairing = await this.#port.pairing(signal);
      const shown = this.#state.hostId;
      if (pairing === "other_host" || (shown !== null && pairing.host_id !== shown)) {
        shownNow(() => ({ load: "elsewhere" }));
        return false;
      }
      const devices = await this.#port.devices(pairing.host_id, signal);
      if (devices === "other_host") {
        shownNow(() => ({ load: "elsewhere" }));
        return false;
      }
      if (devices === "unverified" || devices === "lapsed") {
        // Ended between the two: nothing of it shown until verified again.
        if (shownNow(() => ({ hostId: pairing.host_id }))) this.#lock(devices === "lapsed" ? "lapsed" : "needed");
        return false;
      }
      const held = (await this.#port.held.list()).filter((change) => change.hostId === pairing.host_id);
      return shownNow((state) => ({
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
      shownNow((state) => (this.#forbidden(error) ? { load: "forbidden" } : state.load === "ready" ? { current: false, problem } : { load: "unreadable", problem }));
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
    this.#show({ ...INITIAL, clearing: this.#clearing.size > 0 });
    return this.load();
  }

  /* Invitations */

  async #invite(another: boolean): Promise<void> {
    const hostId = this.#state.hostId;
    const now = this.#state.invite.step;
    // While one is not known, another only when the person asks for it (it ends the current one).
    if (hostId === null || now === "creating" || (now === "unknown" && !another)) return;
    const show = this.#on();
    const page = this.#page;
    if (!(await this.#clear())) {
      show({ invite: { step: "refused", code: "clearing" } });
      return;
    }
    // Replacing the code as last read: the Host refuses it once another was made since.
    const change: HeldChange = { kind: "invite", hostId, operation: this.#newOperation(), before: this.#state.code?.generation ?? null };
    show({ invite: { step: "creating" } });
    let sent;
    try {
      sent = await this.#port.held.send(change, () => this.#port.invite(hostId, change.operation, change.before, UNENDING));
    } catch {
      show({ invite: { step: "refused", code: "storage" } }); // Not written down: not sent
      return;
    }
    await this.#apply(show, change, sent);
    // Its code as the pairing lists it; or the code made since, which it was not to replace.
    if (sent !== "held" && (sent.outcome.outcome === "done" || (sent.outcome.outcome === "refused" && sent.outcome.code === "pairing_code_changed"))) this.#after(page);
  }

  /** P00/P01: make a new invitation (the Host invalidates the one before it). Not while one is
   * held, not known: that one is checked first. */
  invite(): Promise<void> {
    return this.#alone("invite", () => this.#invite(false));
  }

  /** Another invitation while one is not known, asked for and confirmed by the person: it ends
   * the current one and its waiting requests; the one not known can never be made after it,
   * unless it replaced none (a restarted Host has none again): kept, asked about by itself. */
  inviteAnother(): Promise<void> {
    return this.#alone("invite", () => this.#invite(true));
  }

  /** Ask the Host what became of the held invitation `one`, the current code (`seen`) read just
   * before: a result known lets its record go. */
  async #askInvite(one: HeldInvite, seen: string | null): Promise<Asked> {
    let found;
    try {
      found = await this.#port.recover(one.hostId, one.operation, this.#controller.signal);
    } catch {
      return { not: "unread" };
    }
    if (found === "other_host" || (found !== null && typeof found === "object" && found.host_id !== one.hostId)) return { not: "elsewhere" };
    if (found === "unverified" || found === "lapsed") return { not: found };
    if (found !== null && found.state === "pending") return { kept: { pending: true } };
    if (found === null) {
      // No record now proves nothing by itself: it may not have arrived. The code it replaces
      // still current when read before asking: it may still be made (kept). Another one read:
      // that code is never current again, so the Host can never make it; but replacing none
      // proves nothing so (a restarted Host has none again): kept.
      if (one.before === null || seen === one.before) return { kept: { missing: true } };
      await this.#settle(one);
      return { ended: "untold" };
    }
    await this.#settle(one);
    return found.state === "failed" || found.issued === null ? { ended: "not_made" } : { made: found.issued };
  }

  async #checkInvite(): Promise<void> {
    const step = this.#state.invite;
    const hostId = this.#state.hostId;
    if (step.step !== "unknown" || hostId === null) return;
    const show = this.#on();
    const change: HeldInvite = { kind: "invite", hostId, operation: step.operation, before: step.before };
    const running = this.#port.held.running(change);
    if (running !== null) {
      await this.#apply(show, change, await running);
      return;
    }
    // Asked about, never made again: what the Host says of each operation is what settles it.
    const still = (more: Partial<Extract<InviteStep, { step: "unknown" }>>) => show({ invite: { ...step, pending: false, unread: false, elsewhere: false, missing: false, ...more } });
    // The current code read first, then the operations asked about: one made in between is found
    // by the asking, and no record of it after a code other than the one it replaces was read
    // means the Host could not make it any more.
    if (!(await this.#fresh())) {
      if (this.#state.load === "elsewhere") still({ elsewhere: true });
      else if (this.#state.load !== "locked") still({ unread: true });
      return;
    }
    const seen = this.#state.code?.generation ?? null;

    // The shown one first: what stops the asking (no Host, another Host, the verification
    // ended) is said of it, and all stays held.
    const asked = await this.#askInvite(change, seen);
    if ("not" in asked) {
      if (asked.not === "unread") still({ unread: true });
      else if (asked.not === "elsewhere") still({ elsewhere: true });
      else this.#lockOn(show, asked.not === "lapsed" ? "lapsed" : "needed"); // Nothing asked: kept, asked again once verified
      return;
    }

    // Then every other invitation held for this Host, newest first, each by itself: one asked for
    // and confirmed since, made, its answer lost, is found, never hidden behind the one shown;
    // what is not known stays held, asked about again at the next check.
    let held: readonly HeldChange[] = [];
    try {
      held = await this.#port.held.list();
    } catch {
      // Only the shown one asked this time
    }
    const others = held.filter((one): one is HeldInvite => one.kind === "invite" && one.hostId === hostId && one.operation !== change.operation && this.#port.held.running(one) === null && !this.#clearing.has(keyOf(one)));
    const made = "made" in asked ? [{ change, issued: asked.made }] : [];
    const kept: { readonly change: HeldInvite; readonly kept: Extract<Asked, { kept: unknown }>["kept"] }[] = [];
    let stopped: Extract<Asked, { not: unknown }>["not"] | null = null;
    for (const other of [...others].reverse()) {
      const answer = await this.#askInvite(other, seen);
      if ("not" in answer) {
        stopped = answer.not; // Those left kept, asked about again at the next check
        break;
      }
      if ("made" in answer) made.push({ change: other, issued: answer.made });
      if ("kept" in answer) kept.push({ change: other, kept: answer.kept });
    }

    // Shown: the one made last, never by the code read before asking (one may be made since)
    // nor by the order they were asked for. One made while another of them was the Host's code
    // (its `before`) replaced that one; of those none replaced, the latest by the Host's clock.
    const standing = made.filter((one) => !made.some((other) => other.change.before === one.issued.generation));
    const at = (one: (typeof made)[number]) => Date.parse(one.issued.created_at) || 0;
    const last = (standing.length > 0 ? standing : made).reduce<(typeof made)[number] | null>((best, one) => (best === null || at(one) > at(best) ? one : best), null);
    if (last !== null) {
      show({ invite: this.#issued(last.issued) });
      for (const one of made) await this.#settleReplaced(one.change);
    } else if ("kept" in asked) {
      still(asked.kept);
    } else if (kept[0] !== undefined) {
      // The shown one ended unmade: another still not known is shown in its place (the one asked
      // for last).
      const following = kept[0];
      show({ invite: { step: "unknown", operation: following.change.operation, before: following.change.before, pending: false, unread: false, elsewhere: false, missing: false, ...following.kept } });
    } else {
      show({ invite: "ended" in asked && asked.ended === "untold" ? { step: "untold" } : { step: "refused", code: "not_made" } });
    }

    // What stopped the asking about another, said of the page as a reading's would be; what was
    // found stays shown (kept under a lock), the rest held: no Host answered, shown as last
    // confirmed; another Host answered; the verification ended, locked.
    if (stopped === "unread") show((state) => (state.load === "ready" ? { current: false, problem: "The Host didn't answer while another invitation was being checked" } : {}));
    else if (stopped === "elsewhere") show({ load: "elsewhere" });
    else if (stopped !== null) this.#lockOn(show, stopped === "lapsed" ? "lapsed" : "needed");
  }

  /** P18: ask the Host what became of the invitation whose answer was lost, by its operation. */
  checkInvite(): Promise<void> {
    return this.#alone("invite", () => this.#checkInvite());
  }

  /** Back to making one (after it ended, was refused, or the Host knew none). */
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
    const refused = (code: string) => show((state) => ({ decisions: { ...state.decisions, [request.id]: { step: "refused", code } } }));
    if (!(await this.#clear())) {
      refused("clearing");
      return;
    }
    const change: HeldChange = { kind: decision, hostId, request };
    show((state) => ({ decisions: { ...state.decisions, [request.id]: { step: "deciding", decision } }, decided: { ...state.decided, [request.id]: request } }));
    let sent;
    try {
      sent = await this.#port.held.send<unknown>(change, () => (decision === "approve" ? decides.approve(request, UNENDING) : decides.reject(request, UNENDING)));
    } catch {
      refused("storage");
      return;
    }
    await this.#apply(show, change, sent);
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
    if (step.step === "unknown") await this.#settle({ kind: step.decision, hostId, request });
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
    if (now?.step !== "unknown" && !(await this.#clear())) {
      show((state) => ({ revocations: { ...state.revocations, [deviceId]: { step: "refused", code: "clearing" } } }));
      return;
    }
    show((state) => ({ revocations: { ...state.revocations, [deviceId]: { step: "revoking" } } }));
    let sent;
    try {
      sent = await this.#port.held.send(change, () => this.#port.revoke(deviceId, hostId, UNENDING));
    } catch {
      // Not written down: not sent. One held already stays as it was (not known).
      show((state) => ({ revocations: { ...state.revocations, [deviceId]: now?.step === "unknown" ? now : { step: "refused", code: "storage" } } }));
      return;
    }
    await this.#apply(show, change, sent, now?.step === "unknown" && now.listed);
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
      if (this.#state.load !== "locked") show(reading({ ...step, unread: true }));
      return;
    }
    if (this.#state.devices.some((device) => device.id === deviceId)) {
      show(reading({ step: "unknown", listed: true, unread: false, attempt: null })); // Proves nothing either way
      return;
    }
    await this.#settle({ kind: "revoke", hostId, deviceId });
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
    if (this.#lockTimer !== null) this.#clock.clearTimeout(this.#lockTimer);
    this.#lockTimer = null;
    this.#running.clear();
    this.#awaited.clear();
    this.#known.clear();
    this.#clearing.clear();
    this.#reading = null;
    this.#state = this.#port.allowed ? INITIAL : { ...INITIAL, load: "forbidden" };
  }
}
