/**
 * The Host's local authorization window (Figma Onboarding O30–O40, O50, O51), as a service its
 * pages show: the first device's request waiting on this computer, or the request Devices &
 * access opened it for (`focus`: one made with an invitation, say), decided by whoever uses it.
 * The window runs inside the Host's own application, which gives it the bridge
 * (`platform/desktop/host-window`): its native side authenticates the operator and records the decision
 * through the Host's local socket, naming the request as shown. Here, each outcome stays apart:
 * authentication cancelled or failed decides nothing (back to the review, or said so); a result
 * not known is read again from the Host (`pairing.decision`), never decided again; and a page
 * left takes no result that arrives after it (`leave`).
 *
 * Every decision, and every reading of what became of it, is the Host's the request came from
 * (its `host_id`, kept with a decision held, across a window closed and the application
 * restarted): the native side reaches whichever Host answers this computer's socket, and another
 * one answering refuses, having done nothing. Its answer never ends a decision held, never
 * clears what it is recovered from, and is never taken for that Host's history lost. A decision
 * kept from before Hosts were named is ended only by its request's own records, never by a Host
 * that has none.
 *
 * While a decision's result is not known, a newer request waiting is shown beside it, to be seen
 * only (Figma O71): nothing else is decided until that result is, and the decision held stays
 * what the window recovers.
 */
import type { HostWindowBridge, HostWindowOutcome } from "../../../../../platform/desktop";
import type { PairingRequest } from "../../../../../protocol";

/** Each step of the window, as its pages show it. */
export type HostWindowStep =
  /** Not the Host's application: these pages say to open it on this computer. */
  | { readonly step: "unavailable" }
  | { readonly step: "reading" }
  /** No first device's request waits. */
  | { readonly step: "none" }
  /** `canceled`: the operator cancelled authentication, nothing decided; `changed`: the request
   * read again is not as it was shown (to be reviewed again before anything). */
  | { readonly step: "review"; readonly request: PairingRequest; readonly canceled: boolean; readonly changed: boolean }
  /** The operating system authenticates whoever uses this computer (`authenticating`), then the
   * Host records the decision (`recording`); a rejection is only recorded. */
  | { readonly step: "deciding"; readonly request: PairingRequest; readonly decision: "approve" | "reject"; readonly stage: "authenticating" | "recording" }
  /** The Host recorded the approval. `deviceId`: the device holding its access now; null when
   * the request's record says approved but no device holds that access any more (revoked since,
   * by itself or by another device). Whether the requesting device confirmed it, and saved it,
   * is that device's to say. */
  | { readonly step: "approved"; readonly request: PairingRequest; readonly deviceId: string | null }
  | { readonly step: "rejected"; readonly request: PairingRequest }
  | { readonly step: "not_verified"; readonly request: PairingRequest }
  /** The Host refused the decision: the request decided, ended or changed meanwhile. */
  | { readonly step: "refused"; readonly request: PairingRequest; readonly code: string }
  /** No reliable answer: `check` reads what became of the same request. `unread`: the last
   * check could not reach the Host either; `pending`: it found the request still waiting, which
   * proves nothing (the decision may still be being recorded), so it is checked again, never
   * decided again; `elsewhere`: another Host answered the last check (the decision is kept for
   * its own); `unbound`: kept from before Hosts were named, and the last check found nothing of
   * it, which says nothing either (kept, checked again). */
  | {
      readonly step: "unknown";
      readonly request: PairingRequest;
      readonly decision: "approve" | "reject";
      readonly unread: boolean;
      readonly pending: boolean;
      readonly elsewhere: boolean;
      readonly unbound: boolean;
      /** Another request waiting on the same Host meanwhile: shown, never decided until this
       * result is known. */
      readonly newer: PairingRequest | null;
    }
  /** The request ended without an approval, as the Host's record of it says (`state`: expired,
   * withdrawn, invalidated). */
  | { readonly step: "ended"; readonly request: PairingRequest; readonly state: string }
  /** The Host keeps no record of the request (it restarted) and no device holds its access now:
   * whether it was approved before cannot be told. */
  | { readonly step: "untold"; readonly request: PairingRequest }
  /** The Host could not be read. */
  | { readonly step: "unreadable" };

/** Steps showing what was read or decided, read again when told to: never one under way
 * (`reading`, `deciding`) nor a result not known (read first, by its own Host). */
const SETTLED: readonly HostWindowStep["step"][] = ["none", "unreadable", "review", "approved", "rejected", "not_verified", "refused", "ended", "untold"];

/** The same request as shown: what the Host compares approving it. */
function same(shown: PairingRequest, found: PairingRequest): boolean {
  return (
    shown.comparison_code === found.comparison_code &&
    shown.credential_sha256 === found.credential_sha256 &&
    shown.scopes.join(" ") === found.scopes.join(" ")
  );
}

export class HostWindow {
  readonly #bridge: HostWindowBridge | null;
  /** The request this page was opened for, or the application said waits, if any; else the
   * first device's waiting here. */
  #focus: string | null;
  #step: HostWindowStep;
  /** Advanced by each page leaving: a result for an earlier one is dropped. */
  #page = 0;
  /** The operation under way (a read, a decision), if any: none overlaps it, so an older answer
   * never arrives over a newer state. */
  #running: { readonly kind: "read" | "decide"; readonly done: Promise<void> } | null = null;
  /** A decision met another one the native side holds: this page reads again to show it. */
  #reread = false;
  /** The Host the request shown is (or its decision held was made on): every decision and
   * reading of it is meant for that Host only. Null: none could be read, or a decision kept from
   * before Hosts were named. */
  #host: string | null = null;
  readonly #listeners = new Set<() => void>();
  /** Its page's subscription to the native side's changes, ended with the page. */
  #unsubscribe: (() => void) | null = null;
  #unwaiting: (() => void) | null = null;
  #unshown: (() => void) | null = null;

  constructor(bridge: HostWindowBridge | null, { focus = null }: { readonly focus?: string | null } = {}) {
    this.#bridge = bridge;
    this.#focus = focus;
    this.#step = bridge === null ? { step: "unavailable" } : { step: "reading" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): HostWindowStep => this.#step;

  /** The Host the request shown is (or its decision held was made on), from the answer that
   * showed it: the one its page names, never one read apart. Null: none read, or a decision kept
   * from before Hosts were named. */
  readonly target = (): string | null => this.#host;

  #show(step: HostWindowStep): void {
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  /** The page this work began on; showing `step` only while it is still that page's. */
  #on(): (step: HostWindowStep) => boolean {
    const page = this.#page;
    return (step) => {
      if (page !== this.#page) return false;
      this.#show(step);
      return true;
    };
  }

  /** Run `work` unless an operation is under way: a read (a load, a check) asked again during a
   * read is that read; anything else meanwhile is not taken (never a decision beside another
   * operation, nor a read during a decision). */
  #alone(kind: "read" | "decide", work: () => Promise<void>): Promise<void> {
    const running = this.#running;
    if (running !== null) return running.kind === "read" && kind === "read" ? running.done : Promise.resolve();
    const made = { kind, done: work() };
    this.#running = made;
    const ended = () => {
      if (this.#running === made) this.#running = null;
    };
    void made.done.then(ended, ended);
    return made.done;
  }

  /** The request waiting (the one this page was opened for, else the first device's), as the
   * Host's own user reads it, and the Host that answered: both from the one answer, so that a
   * request is never taken for another Host's. `besides`: a request not to take (one whose
   * decision is held), any waiting other than it. */
  async #pending(besides: string | null = null): Promise<{ readonly request: PairingRequest | null; readonly hostId: string } | "unreadable"> {
    const wanted = (request: PairingRequest) =>
      request.state === "pending" && (besides !== null ? request.id !== besides : this.#focus !== null ? request.id === this.#focus : request.kind === "local");
    try {
      const view = await this.#bridge!.pairing();
      return { request: view.requests.find(wanted) ?? null, hostId: view.host_id };
    } catch {
      return "unreadable";
    }
  }

  /** Another request waiting on the Host a decision held was made on, to be seen only. */
  async #newer(held: PairingRequest, host: string | null): Promise<PairingRequest | null> {
    if (host === null) return null; // A decision kept from before Hosts were named: whose would it be?
    const found = await this.#pending(held.id);
    return found !== "unreadable" && found.hostId === host ? found.request : null;
  }

  /** Read again what waits besides the decision held whose result is not known. */
  async #readNewer(): Promise<void> {
    const step = this.#step;
    if (step.step !== "unknown") return;
    const show = this.#on();
    const newer = await this.#newer(step.request, this.#host);
    const now = this.#step;
    if (now.step === "unknown" && now.request === step.request && now.newer?.id !== newer?.id) show({ ...now, newer });
  }

  async #load(): Promise<void> {
    const bridge = this.#bridge;
    if (bridge === null) return;
    const page = this.#page;
    const show = this.#on();
    show({ step: "reading" });
    // A decision the native side holds comes first: begun on a page closed since, or before the
    // application restarted. Its request is never offered for a decision again meanwhile.
    let held;
    try {
      held = await bridge.held();
    } catch {
      show({ step: "unreadable" });
      return;
    }
    if (held !== null && held.phase === "unknown") {
      this.#host = held.hostId;
      const newer = await this.#newer(held.request, held.hostId);
      show({ step: "unknown", request: held.request, decision: held.decision, unread: false, pending: false, elsewhere: false, unbound: false, newer });
      return;
    }
    if (held !== null) {
      this.#host = held.hostId;
      const { request, decision } = held;
      show({ step: "deciding", request, decision, stage: held.phase === "recording" ? "recording" : "authenticating" });
      let decided: HostWindowOutcome;
      try {
        decided = await bridge.outcome();
      } catch {
        decided = { outcome: "unknown" };
      }
      this.#decided(show, request, decision, decided);
      return;
    }
    // The request and the Host it is read from, in one answer: a decision of it is meant for
    // that Host only.
    const found = await this.#pending();
    if (found === "unreadable") {
      show({ step: "unreadable" });
      return;
    }
    const { request, hostId } = found;
    if (page !== this.#page) return;
    this.#host = hostId; // Before it is shown: the page names the Host of the request it shows
    show(request === null ? { step: "none" } : { step: "review", request, canceled: false, changed: false });
  }

  /** What this window shows is another Host's, as one now answering here said refusing a
   * decision of it: read again, whichever Host answers now. */
  #elsewhere(): boolean {
    const step = this.#step;
    return step.step === "refused" && step.code === "other_host";
  }

  /** A request the application says waits, while this window shows another, or none: read
   * again, unless something is under way here (a reading, a decision), or a result not known is
   * shown, which is read first (`#load` takes the decision held before any request). */
  readonly #waiting = (requestId: string): void => {
    const step = this.#step;
    if ("request" in step && step.request.id === requestId && !this.#elsewhere()) return;
    if (SETTLED.includes(step.step)) {
      // The window was brought up for the first device's request: that one is shown now.
      if (this.#focus !== requestId) this.#focus = null;
      void this.load();
    }
    else if (step.step === "unknown") void this.#alone("read", () => this.#readNewer());
  };

  /** The window shown again, its page kept: read again, unless something is under way here or a
   * result not known is shown (read first, by its own Host). */
  readonly #shown = (): void => {
    if (SETTLED.includes(this.#step.step)) void this.load();
    else if (this.#step.step === "unknown") void this.#alone("read", () => this.#readNewer());
  };

  /** Read what this window has to show: a decision the native side holds, else the request
   * waiting to be decided. Read again when the native side says something changed while none
   * waits, or that another request waits than the one shown: the window's page is kept while
   * it is hidden, so it follows the request by its ID, not by being loaded again. */
  load(): Promise<void> {
    if (this.#bridge !== null && this.#unsubscribe === null) {
      this.#unsubscribe = this.#bridge.subscribe(() => {
        const { step } = this.#step;
        if (step === "none" || step === "unreadable" || this.#elsewhere()) void this.load();
      });
      this.#unwaiting = this.#bridge.waiting(this.#waiting);
      this.#unshown = this.#bridge.shown(this.#shown);
    }
    return this.#alone("read", () => this.#load());
  }

  #decided(show: (step: HostWindowStep) => boolean, request: PairingRequest, decision: "approve" | "reject", decided: HostWindowOutcome): void {
    switch (decided.outcome) {
      case "approved":
        show({ step: "approved", request, deviceId: decided.deviceId });
        return;
      case "rejected":
        show({ step: "rejected", request });
        return;
      case "canceled":
        show({ step: "review", request, canceled: true, changed: false }); // Nothing decided
        return;
      case "not_verified":
        show({ step: "not_verified", request });
        return;
      case "refused":
        show({ step: "refused", request, code: decided.code });
        return;
      case "unknown":
        show({ step: "unknown", request, decision, unread: false, pending: false, elsewhere: false, unbound: false, newer: null });
        return;
      case "busy":
        // Another decision is held (another window began it): that one is shown instead.
        show({ step: "reading" });
        this.#reread = true;
        return;
    }
  }

  async #decide(decision: "approve" | "reject"): Promise<void> {
    const step = this.#step;
    // From the review; approving again also from a failed authentication (nothing was decided).
    const from = step.step === "review" || (decision === "approve" && step.step === "not_verified");
    const host = this.#host;
    if (this.#bridge === null || !from || host === null) return;
    const { request } = step;
    const show = this.#on();
    show({ step: "deciding", request, decision, stage: decision === "approve" ? "authenticating" : "recording" });
    const recording = () => {
      if (this.#step.step === "deciding" && this.#step.request === request) show({ step: "deciding", request, decision, stage: "recording" });
    };
    let decided: HostWindowOutcome;
    try {
      decided =
        decision === "approve"
          ? await this.#bridge.approve(
              request.id,
              { comparisonCode: request.comparison_code, credentialSha256: request.credential_sha256, scopes: request.scopes },
              host,
              recording,
            )
          : await this.#bridge.reject(request.id, host);
    } catch {
      decided = { outcome: "unknown" };
    }
    this.#decided(show, request, decision, decided);
  }

  /** After a decision that met another one held: read again, to show that one. */
  async #then(done: Promise<void>): Promise<void> {
    await done;
    if (!this.#reread) return;
    this.#reread = false;
    await this.load();
  }

  /** Approve the request reviewed, as shown: the native side authenticates and records it. */
  approve(): Promise<void> {
    return this.#then(this.#alone("decide", () => this.#decide("approve")));
  }

  reject(): Promise<void> {
    return this.#then(this.#alone("decide", () => this.#decide("reject")));
  }

  /** End the system's authentication prompt under way: nothing is decided. */
  cancelAuthentication(): void {
    const step = this.#step;
    if (step.step === "deciding" && step.stage === "authenticating") void this.#bridge?.cancelAuthentication().catch(() => undefined);
  }

  async #check(): Promise<void> {
    const step = this.#step;
    // Refused by another Host than the request's: nothing was decided; read again as it is now.
    if (this.#elsewhere()) return this.#load();
    if (this.#bridge === null || (step.step !== "unknown" && step.step !== "refused")) return;
    const { request } = step;
    const host = this.#host;
    const show = this.#on();
    let found;
    try {
      found = await this.#bridge.decision(request.id, request.credential_sha256, host);
    } catch {
      // Still not known: it stays so, said so.
      if (step.step === "unknown") show({ ...step, unread: true, pending: false, elsewhere: false, unbound: false });
      return;
    }
    const newer = step.step === "unknown" && found !== "other_host" ? await this.#newer(request, host) : null;
    if (found === "other_host") {
      // Another Host answers here now: nothing of it is taken, the decision held is kept.
      if (step.step === "unknown") show({ ...step, unread: false, pending: false, elsewhere: true, unbound: false, newer: null });
      return;
    }
    const now = found.request;
    const settled = () => void this.#bridge?.settled(request.id, host).catch(() => undefined);
    if (found.device !== null) {
      if (show({ step: "approved", request: now ?? request, deviceId: found.device.id })) settled();
    } else if (now === null && host === null) {
      // Kept from before Hosts were named, and nothing found of it: whichever Host answered
      // may not be the one it was made on. Kept; nothing is concluded from it.
      if (step.step === "unknown") show({ ...step, unread: false, pending: false, elsewhere: false, unbound: true, newer });
    } else if (now === null) {
      if (show({ step: "untold", request })) settled();
    } else if (now.state === "approved" || now.state === "completed") {
      if (show({ step: "approved", request: now, deviceId: null })) settled(); // Approved; its access gone since
    } else if (now.state === "rejected") {
      if (show({ step: "rejected", request: now })) settled();
    } else if (now.state === "pending" && step.step === "unknown") {
      // A decision whose result is unknown may still be being recorded: still waiting, the
      // request is checked again, and nothing about it is decided again from here.
      show({ ...step, unread: false, pending: true, elsewhere: false, unbound: false, newer });
    } else if (now.state === "pending") {
      // Refused, nothing was recorded: reviewed again, as the request is now.
      if (show({ step: "review", request: now, canceled: false, changed: !same(request, now) })) settled();
    } else {
      if (show({ step: "ended", request: now, state: now.state })) settled();
    }
  }

  /** What became of the request decided, its result not known or refused: read from the Host
   * by its ID and credential hash, never decided again. Two facts, each said as it is: the
   * request's record (its history: approved, rejected, pending, ended) while the Host keeps it,
   * and the device holding its access now. A device is an approval that stands; a record saying
   * approved without one is an approval whose access is gone; neither (a Host restarted) tells
   * nothing of before. Still pending tells nothing after a result not known (a decision may still
   * be being recorded): it stays to be checked; only after a refusal (nothing recorded) is it
   * reviewed again. A check that cannot reach the Host leaves the result unknown. */
  check(): Promise<void> {
    return this.#alone("read", () => this.#check());
  }

  /** Back to the review of the same request, after authentication was cancelled or failed
   * (nothing was decided). */
  review(): void {
    const step = this.#step;
    if (step.step !== "not_verified" && !(step.step === "review" && step.canceled)) return;
    this.#show({ step: "review", request: step.request, canceled: false, changed: false });
  }

  /** Close the Host window (its application's), whatever it shows: nothing is decided by it. */
  close(): void {
    this.#bridge?.close();
  }

  /** The page left: whatever is still under way for it shows nothing when it ends. */
  leave(): void {
    this.#page += 1;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#unwaiting?.();
    this.#unwaiting = null;
    this.#unshown?.();
    this.#unshown = null;
    this.#reread = false;
    this.#host = null;
    this.#running = null; // The next page's operations do not wait for this one's
    this.#step = this.#bridge === null ? { step: "unavailable" } : { step: "reading" };
  }
}
