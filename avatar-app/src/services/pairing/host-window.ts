/**
 * The Host's local authorization window (Figma Onboarding O30–O40, O50, O51), as a service its
 * pages show: the first device's request waiting on this computer, decided by whoever uses it.
 * The window runs inside the Host's own application, which gives it the bridge
 * (`platform/host-window`): its native side authenticates the operator and records the decision
 * through the Host's local socket, naming the request as shown. Here, each outcome stays apart:
 * authentication cancelled or failed decides nothing (back to the review, or said so); a result
 * not known is read again from the Host, never decided again blindly.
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
  | { readonly step: "review"; readonly request: PairingRequest; readonly canceled: boolean }
  /** The operating system authenticates whoever uses this computer, then the Host records it. */
  | { readonly step: "deciding"; readonly request: PairingRequest; readonly decision: "approve" | "reject" }
  | { readonly step: "approved"; readonly request: PairingRequest; readonly deviceId: string }
  | { readonly step: "rejected"; readonly request: PairingRequest }
  | { readonly step: "not_verified"; readonly request: PairingRequest }
  /** The Host refused the decision: the request decided, ended or changed meanwhile. */
  | { readonly step: "refused"; readonly request: PairingRequest; readonly code: string }
  /** No reliable answer: `check` reads the same request again. */
  | { readonly step: "unknown"; readonly request: PairingRequest }
  /** The request read again is no longer there to decide (the Host restarted, it ended). */
  | { readonly step: "ended"; readonly request: PairingRequest; readonly state: string | null }
  /** The Host could not be read. */
  | { readonly step: "unreadable" };

export class HostWindow {
  readonly #bridge: HostWindowBridge | null;
  #step: HostWindowStep;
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

  /** The local request waiting, as the Host's own user reads it; `wanted`: that one, by ID. */
  async #read(wanted: string | null): Promise<PairingRequest | null | "unreadable"> {
    try {
      const view = await this.#bridge!.pairing();
      const local = view.requests.filter((request) => request.kind === "local");
      return (wanted === null ? local.find((request) => request.state === "pending") : local.find((request) => request.id === wanted)) ?? null;
    } catch {
      return "unreadable";
    }
  }

  /** Read the request waiting to be decided. */
  async load(): Promise<void> {
    if (this.#bridge === null) return;
    this.#show({ step: "reading" });
    const found = await this.#read(null);
    if (found === "unreadable") this.#show({ step: "unreadable" });
    else this.#show(found === null ? { step: "none" } : { step: "review", request: found, canceled: false });
  }

  #decided(request: PairingRequest, decided: HostWindowOutcome): void {
    switch (decided.outcome) {
      case "approved":
        this.#show({ step: "approved", request, deviceId: decided.deviceId });
        return;
      case "rejected":
        this.#show({ step: "rejected", request });
        return;
      case "canceled":
        this.#show({ step: "review", request, canceled: true }); // Nothing decided
        return;
      case "not_verified":
        this.#show({ step: "not_verified", request });
        return;
      case "refused":
        this.#show({ step: "refused", request, code: decided.code });
        return;
      case "unknown":
        this.#show({ step: "unknown", request });
        return;
    }
  }

  /** Approve the request reviewed, as shown: the native side authenticates and records it. */
  async approve(): Promise<void> {
    const step = this.#step;
    if (this.#bridge === null || step.step !== "review") return;
    const { request } = step;
    this.#show({ step: "deciding", request, decision: "approve" });
    let decided: HostWindowOutcome;
    try {
      decided = await this.#bridge.approve(request.id, {
        comparisonCode: request.comparison_code,
        credentialSha256: request.credential_sha256,
        scopes: request.scopes,
      });
    } catch {
      decided = { outcome: "unknown" };
    }
    this.#decided(request, decided);
  }

  async reject(): Promise<void> {
    const step = this.#step;
    if (this.#bridge === null || step.step !== "review") return;
    const { request } = step;
    this.#show({ step: "deciding", request, decision: "reject" });
    let decided: HostWindowOutcome;
    try {
      decided = await this.#bridge.reject(request.id);
    } catch {
      decided = { outcome: "unknown" };
    }
    this.#decided(request, decided);
  }

  /** A result not known, or a refusal: the same request read again, as the Host has it now. */
  async check(): Promise<void> {
    const step = this.#step;
    if (this.#bridge === null || (step.step !== "unknown" && step.step !== "refused")) return;
    const { request } = step;
    const found = await this.#read(request.id);
    if (found === "unreadable") return; // Still not known: it stays as it is.
    if (found !== null && (found.state === "approved" || found.state === "completed") && found.device_id !== null) {
      this.#show({ step: "approved", request: found, deviceId: found.device_id });
    } else if (found !== null && found.state === "rejected") {
      this.#show({ step: "rejected", request: found });
    } else if (found !== null && found.state === "pending") {
      this.#show({ step: "review", request: found, canceled: false });
    } else {
      this.#show({ step: "ended", request, state: found?.state ?? null });
    }
  }
}
