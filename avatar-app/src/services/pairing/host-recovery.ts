/**
 * Devices & access in the Host's own application (Figma Onboarding O60–O68, O72): recovering
 * access on this computer when every authorized client is lost. Whoever uses this computer is
 * verified by the operating system (the native side keeps that verification for a short while,
 * a page never asserts it); then the Host's own user opens the local window for one request,
 * for a limited time, which a browser on this computer asks in. Nothing here removes devices,
 * resets the Host's identity or its home: lost devices keep their access until removed (stage
 * 2), and revoking the last of them never opens a window by itself.
 */
import type { HostWindowBridge, LocalChange } from "../../platform/desktop";
import type { LocalWindow, PairingRequest, PairingView } from "../../protocol";

export type RecoveryStep =
  /** Not the Host's application: nothing can be verified or opened here. */
  | { readonly step: "unavailable" }
  /** O60: owner verification required. */
  | { readonly step: "entry" }
  /** O61: the system's prompt is open. */
  | { readonly step: "verifying" }
  /** O68: the prompt was cancelled; still locked. */
  | { readonly step: "canceled" }
  /** O67: the system did not verify; still locked. */
  | { readonly step: "not_verified" }
  /** O62: verified on this computer; what to restore. */
  | { readonly step: "verified" }
  /** O63: the Host is opening the window. */
  | { readonly step: "opening" }
  /** O64: open for one request until `window.expires_at`; `waiting`: one received. */
  | { readonly step: "open"; readonly window: LocalWindow; readonly waiting: PairingRequest | null }
  | { readonly step: "closing" }
  /** O72: closed, as the Host confirmed; `waiting`: a request received still to decide. */
  | { readonly step: "closed"; readonly waiting: PairingRequest | null }
  /** O65: its time ended with no request taken. */
  | { readonly step: "expired" }
  /** O66: opening or closing had no reliable answer: read again, never done again blindly. */
  | { readonly step: "unknown"; readonly doing: "open" | "close"; readonly unread: boolean }
  /** The Host refused the change (as its code says). */
  | { readonly step: "refused"; readonly code: string };

/** The local request waiting in the window, as the Host's own user reads it. */
function waitingIn(view: PairingView): PairingRequest | null {
  return view.requests.find((request) => request.kind === "local" && request.state === "pending") ?? null;
}

export class HostRecovery {
  readonly #bridge: HostWindowBridge | null;
  #step: RecoveryStep;
  /** Advanced by each page leaving: a result for an earlier one is dropped. */
  #page = 0;
  /** The operation under way, if any: none begins beside it. */
  #running: Promise<void> | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(bridge: HostWindowBridge | null) {
    this.#bridge = bridge;
    this.#step = bridge === null ? { step: "unavailable" } : { step: "entry" };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): RecoveryStep => this.#step;

  #show(step: RecoveryStep): void {
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  /** The page this work began on; showing `step` only while it is still that page's. */
  #on(): (step: RecoveryStep) => boolean {
    const page = this.#page;
    return (step) => {
      if (page !== this.#page) return false;
      this.#show(step);
      return true;
    };
  }

  /** Run `work` unless an operation is under way, which another never overlaps. */
  #alone(work: () => Promise<void>): Promise<void> {
    if (this.#running !== null) return this.#running;
    const running = work();
    this.#running = running;
    const ended = () => {
      if (this.#running === running) this.#running = null;
    };
    void running.then(ended, ended);
    return running;
  }

  /** What a change ended as: the window the Host has now, else why not. */
  #changed(show: (step: RecoveryStep) => boolean, doing: "open" | "close", changed: LocalChange, view: PairingView | null): void {
    switch (changed.outcome) {
      case "done": {
        const waiting = view === null ? null : waitingIn(view);
        if (doing === "open" && changed.window !== null && changed.window.reopened) show({ step: "open", window: changed.window, waiting });
        else show({ step: "closed", waiting });
        return;
      }
      case "not_verified":
        // The verification lapsed (the native side keeps it a short while): locked again.
        show({ step: "entry" });
        return;
      case "refused":
        show({ step: "refused", code: changed.code });
        return;
      case "unknown":
        show({ step: "unknown", doing, unread: false });
        return;
    }
  }

  async #verify(): Promise<void> {
    const bridge = this.#bridge;
    const step = this.#step.step;
    if (bridge === null || !["entry", "canceled", "not_verified", "expired"].includes(step)) return;
    const show = this.#on();
    show({ step: "verifying" });
    let verified;
    try {
      verified = await bridge.verify();
    } catch {
      verified = "not_verified" as const;
    }
    show({ step: verified === "verified" ? "verified" : verified });
  }

  /** O60, O65, O67, O68: verify the person at this computer. */
  verify(): Promise<void> {
    return this.#alone(() => this.#verify());
  }

  /** O61: end the system's prompt (nothing is opened). */
  cancelVerification(): void {
    if (this.#step.step === "verifying") void this.#bridge?.cancelAuthentication().catch(() => undefined);
  }

  async #change(doing: "open" | "close"): Promise<void> {
    const bridge = this.#bridge;
    const step = this.#step.step;
    if (bridge === null || (doing === "open" ? step !== "verified" : step !== "open")) return;
    const show = this.#on();
    show({ step: doing === "open" ? "opening" : "closing" });
    let changed: LocalChange;
    try {
      changed = doing === "open" ? await bridge.openLocal() : await bridge.closeLocal();
    } catch {
      changed = { outcome: "unknown" };
    }
    const view = changed.outcome === "done" ? await bridge.pairing().catch(() => null) : null;
    this.#changed(show, doing, changed, view);
  }

  /** O62 → O63: open the local window for one browser request on this computer. */
  allowBrowser(): Promise<void> {
    return this.#alone(() => this.#change("open"));
  }

  /** O64: close the window before its time; a request received stays to be decided. */
  closeWindow(): Promise<void> {
    return this.#alone(() => this.#change("close"));
  }

  async #check(): Promise<void> {
    const bridge = this.#bridge;
    const step = this.#step;
    if (bridge === null || !["open", "unknown", "closed"].includes(step.step)) return;
    const show = this.#on();
    let view;
    try {
      view = await bridge.pairing();
    } catch {
      if (step.step === "unknown") show({ ...step, unread: true });
      return;
    }
    const window = view.local_window;
    const waiting = waitingIn(view);
    if (window !== null && window.reopened && waiting === null) {
      // Open, as the Host has it (a close not known did not happen).
      show({ step: "open", window, waiting: null });
    } else if (waiting !== null) {
      // A request came in: it waits for a decision whatever the window does now.
      show(step.step === "open" && window !== null ? { step: "open", window, waiting } : { step: "closed", waiting });
    } else if (step.step === "open") {
      // Gone with no request taken: its time ended (closing is this page's own, said apart).
      show({ step: "expired" });
    } else {
      // Not open now, as the Host has it: the change asked for did not leave one open.
      show({ step: "closed", waiting: null });
    }
  }

  /** O64, O66, O72: read the window and its request as the Host has them now. */
  check(): Promise<void> {
    return this.#alone(() => this.#check());
  }

  /** Back to the entry (O60), locked again as far as this page goes. */
  back(): void {
    if (this.#running === null) this.#show({ step: "entry" });
  }

  /** The page left: whatever is still under way for it shows nothing when it ends. */
  leave(): void {
    this.#page += 1;
    this.#running = null;
    this.#step = this.#bridge === null ? { step: "unavailable" } : { step: "entry" };
  }
}
