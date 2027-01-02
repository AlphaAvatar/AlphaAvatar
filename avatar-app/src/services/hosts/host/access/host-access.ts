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
 *   and a check reads the Host, asks about every one, each by its operation, then reads the
 *   Host's code again: of those made, the one that code is, is current (a code is never current
 *   again: the others ended); never by a code read before, the Host's clock or the order asked
 *   for. Until such a reading, a made one is shown not confirmed, and all stay held. Those not
 *   known stay held and counted (`heldInvites`); meanwhile no other is made by itself. Asking
 *   about another stopped (no Host, another Host, the verification ended) is said of the page as
 *   a failed reading is; what was found stays.
 * - An invitation is said current or ended only by the Host's code as of after it was had: the
 *   Host's answer making it, or a reading begun since; a code read before says nothing of it.
 *   The code shown is replaced only by a newer fact (`compare`): each reading's and each
 *   answer's placed in the page's own order of events, from its asking to its answer; one wholly
 *   before another is older, and overlapping ones are told apart by the codes (a code is never
 *   current again; none can be again, after a restart: then nothing tells, and the invitation is
 *   said not confirmed). A made invitation's record is kept until a reading begun after its
 *   answer says what became of it; after a change, the Host is read by such a reading, never by
 *   one already under way. Requests made with an invitation since replaced are never shown as
 *   waiting (`standing`).
 * - A decision whose result is not known is read by its request (`decision`), never made again;
 *   still pending says nothing. Meanwhile other requests can be seen, not decided (Figma O71).
 * - A request is decided here only as this way may (`mayDecide`: a device, those made with an
 *   invitation; one made at the Host's own computer is its own user's): any other is shown, and
 *   nothing is sent for it. A change refused as not this device's (`forbidden`) ends that change
 *   as refused; whether this device still may manage access is the reading after it's to say.
 * - What this device may do is the Host's to say as it reads, never what this device saved of its
 *   own access: a reading refused as not this device's is `forbidden`, one whose credential the
 *   Host refused is `revoked`. A change is sent only while what is shown is the Host as read now
 *   (not as last confirmed after a reading that failed, the review not ended), read recently
 *   enough to stand for it (else read again first), the request still waiting and not expired,
 *   the device still listed (`not_current`, `expired`, `gone` otherwise, nothing sent). A form or a confirmation left open while a reading failed sends
 *   nothing either. Reading again as the person asks is said as a reading (`reading`) until its
 *   answer; what failed is kept as the Host's code (`problem`), the page's words its own.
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
import { randomKey } from "../../../../platform/crypto";
import type { Clock } from "../../../../platform/environment";
import { systemClock } from "../../../../platform/environment";
import { HostError, InvitationError, parseInvitation, reachesOtherDevices, type DeviceView, type IssuedCode, type PairingCode, type PairingRequest } from "../../../../protocol";
import { keyOf, type HeldChange, type Sent } from "./held-changes";
import type { AccessPort } from "./ports";

/** How often the page reads the Host again while it is shown. */
const POLL_MS = 4_000;
/** How long what was read stands for the Host now, for a change sent from it: older (its
 * readings stalled), the Host is read again first. */
const FRESH_MS = 10_000;
/** Changes are sent on a signal no page ends: a page left does not cut one short. */
const UNENDING = new AbortController().signal;

export type InviteStep =
  | { readonly step: "none" }
  | { readonly step: "creating" }
  /** P02: made here, or found made by asking (`operation`, what made it); `link` its
   * invitation, which names a route another device can use. `confirmed`: the Host's code
   * (`code`) is known as of after it was had (a reading begun since, or the Host's own answer
   * making it); only then is it said current or ended, before not confirmed yet. */
  | { readonly step: "shown"; readonly issued: IssuedCode; readonly link: string; readonly operation: string; readonly confirmed: boolean }
  /** Made (its creation confirmed, `operation` what made it), but naming no route another device
   * can use: said so, not offered (`problem`: `no_route`, with the Host's own words, `detail`;
   * `local_only`; `unreadable`). Its result is known: its record is let go at the reading after,
   * as a shown one's is, and it is never counted as an invitation not settled beside itself; one
   * whose creation is not known stays `unknown` and is read back. */
  | { readonly step: "unreachable"; readonly problem: "no_route" | "local_only" | "unreadable"; readonly detail: string | null; readonly operation: string }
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

/** What became of the invitation shown, as the pairing's code says now; `unconfirmed`: no code
 * read since it was had says yet. */
export type InvitationState = "active" | "expired" | "replaced" | "used" | "invalidated" | "unconfirmed";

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
  /** `forbidden`: this device may not manage access (P08); `revoked`: the Host refused this
   * device's credential (its access revoked): nothing it showed before is shown, a new invitation
   * needed; `unreadable`: the Host could not be read, and nothing is shown of it (`problem`);
   * `elsewhere`: another Host answers this computer now; `locked`: the owner's verification is
   * needed (`lock`). */
  readonly load: "reading" | "ready" | "unreadable" | "forbidden" | "revoked" | "elsewhere" | "locked";
  readonly lock: LockStep | null;
  /** When the owner's verification ends (ms), while it lasts: the protected review is shown
   * until then only. */
  readonly verifiedUntil: number | null;
  /** Whether what is shown is what the Host said at the last read; false after one that failed
   * (`problem`: the Host's code, or `unreachable`), what is shown being as confirmed at
   * `confirmedAt`. */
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
  /** Invitations held for this Host whose result is not settled, apart from the one `invite`
   * is: each asked about at the next check (`checkInvite`); meanwhile no other is made unless
   * asked for and confirmed. */
  readonly heldInvites: number;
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
  heldInvites: 0,
  decisions: {},
  decided: {},
  revocations: {},
};

/** What became of the invitation `shown`, as the pairing's `code` says at `now`: said only once
 * that code is known as of after it was had (its expiry, the Host's own time, aside). */
export function invitationState(shown: Extract<InviteStep, { step: "shown" }>, code: PairingCode | null, now: number): InvitationState {
  const { issued } = shown;
  if (!shown.confirmed) return now >= Date.parse(issued.expires_at) ? "expired" : "unconfirmed";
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

/** The Host's code as its answer making `issued` gives it. */
function codeOf(issued: IssuedCode): PairingCode {
  return { created_at: issued.created_at, expires_at: issued.expires_at, generation: issued.generation, state: issued.state };
}

/** A fact of the Host's code, placed in a page's own order of events: `asked` when its request
 * went, `told` when its answer came; `before`: for the answer making an invitation, the code it
 * replaced. */
interface CodeFact {
  readonly asked: number;
  readonly told: number;
  readonly generation: string | null;
  readonly before?: string | null;
}

/** How `fact` stands to `known` (none known: newer). Wholly after or before it in the page's own
 * order of events: said by that. Overlapping (an invitation's answer and a reading), by the codes,
 * a code never being current again: reading the made one, in any state, is from after it was
 * made; reading the one it replaced is from before, unless that is none, which a restarted Host
 * has again (`unknown`: nothing tells); reading another, or none when it replaced one, is from
 * after. Two answers: one made while the other was current came after it. Never by the Host's
 * clock or the order things were asked for. */
function compare(fact: CodeFact, known: CodeFact | null): "newer" | "older" | "unknown" {
  if (known === null || fact.asked > known.told) return "newer";
  if (fact.told < known.asked) return "older";
  const answer = fact.before !== undefined ? fact : known;
  const other = answer === fact ? known : fact;
  if (answer.before === undefined) return "newer"; // Two readings: one at a time, never overlapping
  if (other.before !== undefined) return fact.before === known.generation ? "newer" : known.before === fact.generation ? "older" : "unknown";
  const after = other.generation === answer.generation ? true : other.generation !== answer.before ? true : answer.before === null ? null : false;
  if (after === null) return "unknown";
  return (fact === other) === after ? "newer" : "older";
}

/** Whether a waiting `request` can still be decided as far as the Host's `code` tells: one made
 * with an invitation only while that invitation is the Host's code (another made, or none, ended
 * it and its requests); this computer's own, whatever the code. */
function standing(request: PairingRequest, code: PairingCode | null): boolean {
  return request.kind !== "invitation" || request.generation === code?.generation;
}

/** How many invitations in `held` are other than the one `invite` is (`skip`: their result known
 * here, or under way). */
function heldBeside(held: readonly HeldChange[], invite: InviteStep, skip: (change: HeldChange) => boolean): number {
  // The one the page shows is never beside itself: not known, shown, or made with no route.
  const own = invite.step === "unknown" || invite.step === "shown" || invite.step === "unreachable" ? invite.operation : null;
  return held.filter((change) => change.kind === "invite" && change.operation !== own && !skip(change)).length;
}

/** What the Host says of a held invitation asked about by its operation: still not known (and
 * why), made, or ended unmade; or the Host itself could not be asked (`not`). */
type Asked =
  | { readonly kept: { readonly pending?: true; readonly missing?: true } }
  | { readonly made: IssuedCode }
  | { readonly ended: "not_made" | "untold" }
  | { readonly not: AskStop };

/** Why the Host could not be asked: no Host answered, another did, the verification ended. */
type AskStop = "unread" | "elsewhere" | "unverified" | "lapsed";

/** An invitation known made: what made it, and its held record (none: let go already). */
interface Made {
  readonly issued: IssuedCode;
  readonly operation: string;
  readonly change: HeldInvite | null;
}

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
  /** This page's own order of events, for its facts of the Host's code. */
  #events = 0;
  /** The fact the code shown (`code`) is: replaced by one no older only (`notOlder`). */
  #codeFact: CodeFact | null = null;
  /** When each invitation sent here went (by key), for the fact its answer is. */
  readonly #asked = new Map<string, number>();

  constructor(port: AccessPort, { clock = systemClock, newOperation = () => randomKey(16) }: { readonly clock?: Clock; readonly newOperation?: () => string } = {}) {
    this.#port = port;
    this.#clock = clock;
    this.#newOperation = newOperation;
    this.#state = INITIAL;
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

  /** Whether `request` may be decided on this page at all, by its kind as this way may (a device:
   * those made with an invitation; one made at the Host's own computer is decided there). */
  mayDecide(request: PairingRequest): boolean {
    return this.#port.decides?.kinds.includes(request.kind) ?? false;
  }

  /** What became of the invitation made here, as the pairing's code says at `now`; null: none
   * is shown. */
  invitation(now: number): InvitationState | null {
    const step = this.#state.invite;
    return step.step === "shown" ? invitationState(step, this.#state.code, now) : null;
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

  /** The Host refused this device's credential: its access is revoked, never a connection lost. */
  #revoked(error: unknown): boolean {
    return error instanceof HostError && error.kind === "unauthorized";
  }

  /** What is shown may be acted on: the Host as read now (not as last confirmed after a reading
   * that failed), the owner's review not ended. */
  #current(): boolean {
    const state = this.#state;
    return state.load === "ready" && state.current && (state.verifiedUntil === null || this.#clock.now() < state.verifiedUntil);
  }

  /** Before a change is sent: what is shown is current, read recently enough to stand for the
   * Host now, else read again first (this device still let read it, the same Host). False:
   * nothing is to be sent. */
  async #confirmed(): Promise<boolean> {
    if (!this.#current()) return false;
    const at = this.#state.confirmedAt;
    if (at !== null && this.#clock.now() - at < FRESH_MS) return true;
    return (await this.#fresh()) && this.#current();
  }

  /** Read again after a change, while the page it was made on is shown (and not refused: this
   * device's access refused stays said until the page is left): a reading begun after its
   * answer, never one under way, begun before. */
  #after(page: number): void {
    if (page === this.#page && this.#state.load !== "forbidden") void this.#fresh();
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

  #issued(issued: IssuedCode, operation: string, confirmed: boolean): InviteStep {
    const link = issued.invitation;
    if (link === null) return { step: "unreachable", problem: "no_route", detail: issued.invitation_problem, operation };
    try {
      if (!reachesOtherDevices(parseInvitation(link))) return { step: "unreachable", problem: "local_only", detail: null, operation };
    } catch (error) {
      return { step: "unreachable", problem: "unreadable", detail: error instanceof InvitationError ? error.message : null, operation };
    }
    return { step: "shown", issued, link, operation, confirmed };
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
    const kept = change.kind === "invite" && outcome.outcome === "done"; // Let go once read (`#read`)
    if (sent.settled) this.#known.add(keyOf(change));
    else if (known && !kept) {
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
      return;
    }

    // Refused as not this device's to do (`forbidden`): that change was not done, said of it like
    // any refusal; whether this device may still manage access is the Host's to say at the reading
    // after it (P08 then), never taken from one refusal.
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
      case "invite": {
        if (outcome.outcome !== "done") {
          show({ invite: outcome.outcome === "unknown" ? { step: "unknown", operation: change.operation, before: change.before, pending: false, unread: false, elsewhere: false, missing: false } : { step: "refused", code: outcome.code } });
          return;
        }
        // The Host's answer making it: its code then, replacing `before`. Kept until a reading
        // after it says what became of it (`#read`), unless one read already says so.
        // Sent by an earlier page: before anything read here.
        const issued = outcome.value as IssuedCode;
        const fact: CodeFact = { asked: this.#asked.get(keyOf(change)) ?? 0, told: (this.#events += 1), generation: issued.generation, before: change.before };
        this.#asked.delete(keyOf(change));
        const order = compare(fact, this.#codeFact);
        // Newer: the Host's code, the requests made with any other code ended by it. Older: what
        // was read since says what became of it. Unknown: not confirmed, its record kept, until a
        // reading begun after this answer (`#after`).
        const shown = show((state) => ({
          invite: this.#issued(issued, change.operation, order !== "unknown"),
          ...(order === "newer" ? { code: codeOf(issued), requests: state.requests.filter((request) => standing(request, codeOf(issued))) } : {}),
        }));
        if (shown && order === "newer") this.#codeFact = fact;
        if (shown && order === "older") await this.#settle(change);
        await this.#settleReplaced(change);
        return;
      }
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
      } else if (change.kind === "revoke") {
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
    const heldInvites = heldBeside(held, invite, (change) => this.#known.has(keyOf(change)) || this.#clearing.has(keyOf(change)) || this.#port.held.running(change) !== null);
    return { decisions, decided, revocations, invite, heldInvites };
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
    if (this.#state.load === "forbidden" || this.#state.lock === "verifying") return false;
    const show = this.#on();
    if (!(await this.#verified(show))) return false;
    const epoch = this.#epoch;
    const { signal } = this.#controller;
    // A reading begun before the review locked since shows nothing.
    const shownNow = (change: (state: AccessState) => Partial<AccessState>) => epoch === this.#epoch && show(change);
    await this.#clear();
    // The invitation shown as this reading begins: had before it, its code is read now.
    const began = this.#state.invite;
    try {
      const asked = (this.#events += 1);
      const pairing = await this.#port.pairing(signal);
      const told = (this.#events += 1);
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
      // Its code shown unless a fact no older is (an invitation's answer since, say): an older
      // reading never takes the place of what was learned after it.
      const fact: CodeFact = { asked, told, generation: pairing.code?.generation ?? null };
      const known = this.#codeFact;
      const order = compare(fact, known);
      const applied = shownNow((state) => {
        const taken = this.#heldState(state, held);
        const code = order === "newer" ? pairing.code : state.code;
        let invite: InviteStep = taken.invite ?? state.invite;
        if (invite === began && began.step === "shown" && !began.confirmed) invite = { ...began, confirmed: true };
        // Overlapping the answer making the one shown, nothing tells whether it is still current.
        if (order === "unknown" && invite.step === "shown" && invite.issued.generation === known?.generation) invite = { ...invite, confirmed: false };
        return {
        ...taken,
        invite,
        load: "ready",
        lock: null,
        current: true,
        confirmedAt: this.#clock.now(),
        problem: null,
        hostId: pairing.host_id,
        ...(order === "newer" ? { code: pairing.code } : {}),
        // Those an invitation made since ended never shown as waiting again.
        requests: pairing.requests.filter((request) => request.state === "pending" && standing(request, code)),
        devices,
        };
      });
      if (applied && order === "newer") this.#codeFact = fact;
      // The invitation made as it began (shown, or made with no route another device can use):
      // what became of it is read now, its record let go.
      if (applied && (began.step === "shown" || began.step === "unreachable")) await this.#letGo(began.operation, pairing.host_id);
      return applied;
    } catch (error) {
      if (signal.aborted) return false;
      const problem = error instanceof HostError ? (error.detail.code ?? error.kind) : "unreachable";
      // Read before: kept, said to be as last confirmed, not as the Host now.
      // Its access revoked: nothing it showed before is kept (no list, no control), whatever was read.
      shownNow((state) => (this.#revoked(error) ? { load: "revoked", requests: [], devices: [], current: false } : this.#forbidden(error) ? { load: "forbidden" } : state.load === "ready" ? { current: false, problem } : { load: "unreadable", problem }));
      return false;
    }
  }

  /** Read the Host now (a read under way is that read): true when it was read. */
  load(): Promise<boolean> {
    this.#reading ??= this.#read().finally(() => (this.#reading = null));
    return this.#reading;
  }

  /** Read again as the person asks, after a reading failed: said as a reading until its answer
   * (nothing of what was shown acted on meanwhile), then as the Host answers. */
  retry(): Promise<boolean> {
    const load = this.#state.load;
    if (load === "unreadable" || (load === "ready" && !this.#state.current)) this.#show({ load: "reading" });
    return this.#fresh();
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
    this.#codeFact = null;
    this.#asked.clear();
    this.#show({ ...INITIAL, clearing: this.#clearing.size > 0 });
    return this.load();
  }

  /* Invitations */

  async #invite(another: boolean): Promise<void> {
    const hostId = this.#state.hostId;
    const now = this.#state.invite.step;
    // While one is not known (shown, made but not confirmed current, or held beside it), another
    // only when the person asks for it (it ends the current one).
    const step = this.#state.invite;
    const unsettled = now === "unknown" || (step.step === "shown" && !step.confirmed) || this.#state.heldInvites > 0;
    if (hostId === null || now === "creating" || (unsettled && !another)) return;
    const show = this.#on();
    const page = this.#page;
    // Confirmed again first: a reading begun now, which may find one held meanwhile (then that one).
    if (!(await this.#confirmed())) {
      show({ invite: { step: "refused", code: "not_current" } });
      return;
    }
    const read = this.snapshot(); // As read now
    const found = read.invite;
    if (read.hostId !== hostId || found.step === "creating" || (!another && (found.step === "unknown" || (found.step === "shown" && !found.confirmed) || read.heldInvites > 0))) return;
    if (!(await this.#clear())) {
      show({ invite: { step: "refused", code: "clearing" } });
      return;
    }
    // Replacing the code as last read: the Host refuses it once another was made since.
    const change: HeldChange = { kind: "invite", hostId, operation: this.#newOperation(), before: this.#state.code?.generation ?? null };
    show({ invite: { step: "creating" } });
    let sent;
    try {
      sent = await this.#port.held.send(change, () => {
        this.#asked.set(keyOf(change), (this.#events += 1));
        return this.#port.invite(hostId, change.operation, change.before, UNENDING);
      });
    } catch {
      show({ invite: { step: "refused", code: "storage" } }); // Not written down: not sent
      return;
    }
    await this.#apply(show, change, sent);
    // Its code as the pairing lists it; or the code made since, which it was not to replace.
    if (sent !== "held" && (sent.outcome.outcome === "done" || (sent.outcome.outcome === "refused" && ["pairing_code_changed", "forbidden"].includes(sent.outcome.code)))) this.#after(page);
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
    if (found.state === "failed" || found.issued === null) {
      await this.#settle(one);
      return { ended: "not_made" };
    }
    return { made: found.issued }; // Kept until a reading says which made one is current
  }

  /** Let go the invitation held for `hostId` as `operation`, if any: what became of it is read. */
  async #letGo(operation: string, hostId: string): Promise<void> {
    let held: readonly HeldChange[];
    try {
      held = await this.#port.held.list();
    } catch {
      return; // Let go at a reading after
    }
    const change = held.find((one) => one.kind === "invite" && one.hostId === hostId && one.operation === operation);
    if (change !== undefined) await this.#settle(change);
  }

  /** How many invitations held for `hostId` the page does not show, as stored now. */
  async #countHeld(show: Show, hostId: string): Promise<void> {
    let held: readonly HeldChange[];
    try {
      held = await this.#port.held.list();
    } catch {
      return; // Counted again at the next reading
    }
    const mine = held.filter((change) => change.hostId === hostId);
    show((state) => ({ heldInvites: heldBeside(mine, state.invite, (change) => this.#known.has(keyOf(change)) || this.#clearing.has(keyOf(change)) || this.#port.held.running(change) !== null) }));
  }

  async #checkInvite(): Promise<void> {
    const hostId = this.#state.hostId;
    const step = this.#state.invite;
    if (hostId === null || step.step === "creating") return;
    const show = this.#on();
    const own: HeldInvite | null = step.step === "unknown" ? { kind: "invite", hostId, operation: step.operation, before: step.before } : null;
    if (own !== null) {
      const running = this.#port.held.running(own);
      if (running !== null) {
        await this.#apply(show, own, await running);
        return;
      }
    }
    // Asked about, never made again: what the Host says of each operation is what settles it.
    const still = (more: Partial<Extract<InviteStep, { step: "unknown" }>>) => {
      if (step.step === "unknown") show({ invite: { ...step, pending: false, unread: false, elsewhere: false, missing: false, ...more } });
    };
    // The current code read first, then the operations asked about: one made in between is found
    // by the asking, and no record of it after a code other than the one it replaces was read
    // means the Host could not make it any more.
    if (!(await this.#fresh())) {
      if (this.#state.load === "elsewhere") still({ elsewhere: true });
      else if (this.#state.load !== "locked") still({ unread: true });
      return;
    }
    const seen = this.#state.code?.generation ?? null;

    // Every invitation held for this Host, each by its operation: the page's own first, then the
    // others, newest first (one asked for and confirmed since, made, its answer lost, is found,
    // never hidden behind the one shown). The one shown is known made: not asked again.
    let held: readonly HeldChange[] = [];
    try {
      held = await this.#port.held.list();
    } catch {
      // Only the page's own asked this time
    }
    const shown = step.step === "shown" ? step : null;
    const invites = held.filter((one): one is HeldInvite => one.kind === "invite" && one.hostId === hostId && this.#port.held.running(one) === null && !this.#clearing.has(keyOf(one)));
    const others = invites.filter((one) => one.operation !== own?.operation && one.operation !== shown?.operation).reverse();
    const made: Made[] = shown !== null ? [{ issued: shown.issued, operation: shown.operation, change: invites.find((one) => one.operation === shown.operation) ?? null }] : [];
    const kept: { readonly change: HeldInvite; readonly kept: Extract<Asked, { kept: unknown }>["kept"] }[] = [];
    let ownAsked: Asked | null = null;
    let stopped: AskStop | null = null;
    for (const one of own !== null ? [own, ...others] : others) {
      const answer = await this.#askInvite(one, seen);
      if (one === own) ownAsked = answer;
      if ("not" in answer) {
        stopped = answer.not; // Those left held, asked about again at the next check
        break;
      }
      if ("made" in answer) made.push({ issued: answer.made, operation: one.operation, change: one });
      if ("kept" in answer) kept.push({ change: one, kept: answer.kept });
    }
    if (ownAsked !== null && "not" in ownAsked) {
      // The page's own not asked: said of it; all held (asked again once verified, when locked).
      if (ownAsked.not === "unread") still({ unread: true });
      else if (ownAsked.not === "elsewhere") still({ elsewhere: true });
      else this.#lockOn(show, ownAsked.not === "lapsed" ? "lapsed" : "needed");
      return;
    }

    // Made: which one is current is told only by the Host's code read after the asking (a code
    // is never current again: the others have ended, their records let go then). Never by a code
    // read before (one may be made since), the Host's clock or the order asked for. Without that
    // reading (the asking stopped, or the reading failed), all stay held, the one shown said not
    // confirmed yet.
    if (made.length > 0) {
      const read = stopped === null && (await this.#fresh());
      const code = this.#state.code?.generation ?? null;
      const chosen = (read ? made.find((one) => one.issued.generation === code) : undefined) ?? made[0]!;
      show({ invite: this.#issued(chosen.issued, chosen.operation, read) });
      for (const one of made) {
        if (one.change === null) continue;
        await this.#settleReplaced(one.change);
        if (read) await this.#settle(one.change);
      }
    } else if (ownAsked !== null && "kept" in ownAsked) {
      still(ownAsked.kept);
    } else if (own !== null && kept[0] !== undefined) {
      // The page's own ended unmade: another still not known is shown in its place (the one asked
      // for last).
      const following = kept[0];
      show({ invite: { step: "unknown", operation: following.change.operation, before: following.change.before, pending: false, unread: false, elsewhere: false, missing: false, ...following.kept } });
    } else if (ownAsked !== null && "ended" in ownAsked) {
      show({ invite: ownAsked.ended === "untold" ? { step: "untold" } : { step: "refused", code: "not_made" } });
    }

    // What stopped the asking about another, said of the page as a reading's would be; the rest
    // held, counted, asked about again at the next check: no Host answered, shown as last
    // confirmed; another Host answered; the verification ended, locked.
    if (stopped === "unread") show((state) => (state.load === "ready" ? { current: false, problem: "unreachable" } : {}));
    else if (stopped === "elsewhere") show({ load: "elsewhere" });
    else if (stopped !== null) this.#lockOn(show, stopped === "lapsed" ? "lapsed" : "needed");
    await this.#countHeld(show, hostId);
  }

  /** P18: read the Host, then ask what became of every invitation held for it (each by its
   * operation; the one shown first), then read again for which made one is current. Asks
   * nothing to be made. */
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
    if (decides === null || hostId === null || !this.mayDecide(request) || !this.decidable(request.id) || (now !== undefined && now.step !== "refused")) return;
    const show = this.#on();
    const page = this.#page;
    const refused = (code: string) => show((state) => ({ decisions: { ...state.decisions, [request.id]: { step: "refused", code } } }));
    const expired = () => this.#clock.now() >= Date.parse(request.expires_at);
    if (expired()) return void refused("expired");
    // Confirmed again first: a reading begun now, the request still waiting there and not expired.
    if (!(await this.#confirmed())) return void refused("not_current");
    if (!this.#state.requests.some((one) => one.id === request.id)) return void refused("gone");
    if (expired()) return void refused("expired");
    if (!this.decidable(request.id)) return;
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
    // Confirmed again first: a reading begun now, the device still listed (gone: what was asked;
    // one held already is settled so).
    if (!(await this.#confirmed())) {
      show((state) => ({ revocations: { ...state.revocations, [deviceId]: now?.step === "unknown" ? now : { step: "refused", code: "not_current" } } }));
      return;
    }
    if (!this.#state.devices.some((device) => device.id === deviceId)) {
      if (now?.step === "unknown") await this.#settle(change);
      show((state) => ({ revocations: { ...state.revocations, [deviceId]: { step: "revoked" } } }));
      return;
    }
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
    this.#state = INITIAL;
  }
}
