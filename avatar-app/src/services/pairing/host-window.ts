/**
 * The Host's local authorization window (Figma Onboarding O30–O40, O50, O51), as a service its
 * pages show: the first device's request waiting on this computer, decided by whoever uses it.
 * The window runs inside the Host's own application, which gives it the bridge
 * (`platform/host-window`): its native side authenticates the operator and records the decision
 * through the Host's local socket, naming the request as shown. Here, each outcome stays apart:
 * authentication cancelled or failed decides nothing (back to the review, or said so); a result
 * not known is read again from the Host (`pairing.decision`), never decided again; and a page
 * left takes no result that arrives after it (`leave`).
 */
import type { HostWindowBridge, HostWindowOutcome } from "../../platform/host-window";
import type { PairingRequest } from "../../protocol";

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
  /** The Host recorded the approval: the device is the Host's; whether that device then
   * confirmed it, and saved it, is the device's to say. */
  | { readonly step: "approved"; readonly request: PairingRequest; readonly deviceId: string }
  | { readonly step: "rejected"; readonly request: PairingRequest }
  | { readonly step: "not_verified"; readonly request: PairingRequest }
  /** The Host refused the decision: the request decided, ended or changed meanwhile. */
  | { readonly step: "refused"; readonly request: PairingRequest; readonly code: string }
  /** No reliable answer: `check` reads what became of the same request. `unread`: the last
   * check could not reach the Host either. */
  | { readonly step: "unknown"; readonly request: PairingRequest; readonly decision: "approve" | "reject"; readonly unread: boolean }
  /** The request is not approved and no longer there to decide (it ended, was withdrawn, or the
   * Host restarted before deciding it); `state` as the Host still has it, if it does. */
  | { readonly step: "ended"; readonly request: PairingRequest; readonly state: string | null }
  /** The Host could not be read. */
  | { readonly step: "unreadable" };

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
  #step: HostWindowStep;
  /** Advanced by each page leaving: a result for an earlier one is dropped. */
  #page = 0;
  readonly #listeners = new Set<() => void>();

  constructor(bridge: HostWindowBridge | null) {
    this.#bridge = bridge;
    this.#step = bridge === null ? { step: "unavailable" } : { step: "reading" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): HostWindowStep => this.#step;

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

  /** The local request waiting, as the Host's own user reads it. */
  async #pending(): Promise<PairingRequest | null | "unreadable"> {
    try {
      const view = await this.#bridge!.pairing();
      return view.requests.find((request) => request.kind === "local" && request.state === "pending") ?? null;
    } catch {
      return "unreadable";
    }
  }

  /** Read the request waiting to be decided. */
  async load(): Promise<void> {
    if (this.#bridge === null) return;
    const show = this.#on();
    show({ step: "reading" });
    const found = await this.#pending();
    if (found === "unreadable") show({ step: "unreadable" });
    else show(found === null ? { step: "none" } : { step: "review", request: found, canceled: false, changed: false });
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
        show({ step: "unknown", request, decision, unread: false });
        return;
    }
  }

  async #decide(decision: "approve" | "reject"): Promise<void> {
    const step = this.#step;
    // From the review; approving again also from a failed authentication (nothing was decided).
    const from = step.step === "review" || (decision === "approve" && step.step === "not_verified");
    if (this.#bridge === null || !from) return;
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
              recording,
            )
          : await this.#bridge.reject(request.id);
    } catch {
      decided = { outcome: "unknown" };
    }
    this.#decided(show, request, decision, decided);
  }

  /** Approve the request reviewed, as shown: the native side authenticates and records it. */
  async approve(): Promise<void> {
    await this.#decide("approve");
  }

  async reject(): Promise<void> {
    await this.#decide("reject");
  }

  /** What became of the request decided, its result not known or refused: read from the Host
   * by its ID and credential hash, never decided again. A device holding its credential is its
   * approval (kept after a restart, when the request is gone); a request still pending is
   * reviewed again (as it is now); neither is no approval. */
  async check(): Promise<void> {
    const step = this.#step;
    if (this.#bridge === null || (step.step !== "unknown" && step.step !== "refused")) return;
    const { request } = step;
    const show = this.#on();
    let found;
    try {
      found = await this.#bridge.decision(request.id, request.credential_sha256);
    } catch {
      // Still not known: it stays so, said so.
      if (step.step === "unknown") show({ ...step, unread: true });
      return;
    }
    const now = found.request;
    if (found.device !== null) {
      show({ step: "approved", request: now ?? request, deviceId: found.device.id });
    } else if (now !== null && now.state === "rejected") {
      show({ step: "rejected", request: now });
    } else if (now !== null && now.state === "pending") {
      show({ step: "review", request: now, canceled: false, changed: !same(request, now) });
    } else {
      show({ step: "ended", request, state: now?.state ?? null });
    }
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
    this.#step = this.#bridge === null ? { step: "unavailable" } : { step: "reading" };
  }
}
