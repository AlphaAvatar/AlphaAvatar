/**
 * Devices & access in the Host's own application (Figma Host Access O60–O68, O72, O73): recovering
 * access on this computer when every authorized client is lost. Whoever uses this computer is
 * verified by the operating system (the native side keeps that verification for a short while,
 * a page never asserts it); then the Host's own user opens the local window for one request,
 * for a limited time, which a browser on this computer asks in. Nothing here removes devices,
 * resets the Host's identity or its home: lost devices keep their access until removed (stage
 * 2), and revoking the last of them never opens a window by itself.
 *
 * Each open or close is an operation of an ID made here, and what became of it is read by that
 * ID (`localOperation`): one reading of the window as it is now proves nothing of an operation
 * whose answer was lost (it may still wait for the Host's decision lock), and a window gone says
 * how it went (its request approved, its time up, closed). A Host restarted keeps no record of an
 * operation: that is said as such, never as "closed" or "no client was approved".
 *
 * What is shown of the window is what the Host returned, never what was asked of it: a close the
 * Host answered with the window still open (the first authorization's window, which this action
 * never closes, or one whose request waits) shows it open. An approval is history: whether its
 * device still has access is read apart (`decision`), and not said when it could not be read.
 *
 * Every change and every reading is meant for one Host (its `host_id`): the native side reaches
 * whichever Host answers this computer's socket at each call, and another may have taken the
 * place of the one shown. The page's Host is read once the operator is verified; each operation
 * is bound to it before it is sent (a close, to the Host of the window it closes), and another
 * Host answering refuses, having done nothing (`other_host`). So another Host's window is never
 * changed, its "no such operation" is never taken for the first Host's, and the operation stays,
 * checked again once its own Host answers (`another_host`); another Host's devices never say an
 * approval's access was removed (`other_host`).
 */
import { randomKey } from "../../../../../../platform/crypto";
import type { HostWindowBridge, LocalChange } from "../../../../../../platform/desktop";
import type { LocalOperation, LocalWindow, PairingRequest } from "../../../../../../protocol";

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
  /** O64: open, as the Host returned it: one it reopened, for one request until
   * `window.expires_at`; or the first authorization's (`reopened` false: no end, closed only once
   * a device holds `pair`). `waiting`: one received. `operation`: the open's or close's, by which
   * what became of it is read; `kept`: a close the Host answered with the window still open. */
  | { readonly step: "open"; readonly window: LocalWindow; readonly waiting: PairingRequest | null; readonly operation: string; readonly kept: boolean }
  | { readonly step: "closing" }
  /** O72: closed, as the Host confirmed; `waiting`: a request received still to decide. */
  | { readonly step: "closed"; readonly waiting: PairingRequest | null; readonly operation: string }
  /** O65: its time ended. Whether a request entered it before (and how that was decided) is read
   * by `operation` again, never assumed: an approval may still be being recorded. */
  | { readonly step: "expired"; readonly operation: string }
  /** The window's request was decided, or ended: as the Host's record of it says (approved,
   * rejected, withdrawn, expired, invalidated). Never taken for the window's expiry. `window`: the
   * window as the Host returned it. `access`, for an approval: a device holds its access now
   * (`current`), none does (`gone`: revoked since, by the owner or by the client itself), or that
   * could not be read (`unchecked`); null for a request not approved. */
  | {
      readonly step: "decided";
      readonly request: PairingRequest;
      readonly window: LocalWindow | null;
      readonly operation: string;
      readonly access: "current" | "gone" | "unchecked" | "other_host" | null;
    }
  /** Another Host than the one the operation was made on answered for it (another Host runs
   * here now): nothing of its answer is taken; read again by the operation. */
  | { readonly step: "another_host"; readonly operation: string }
  /** O66: opening or closing had no reliable answer: read again by its operation, never done
   * again. `pending`: the Host has it, still waiting for its decision lock (it will be done);
   * `unread`: the last check could not reach the Host either. */
  | { readonly step: "unknown"; readonly doing: "open" | "close"; readonly unread: boolean; readonly pending: boolean; readonly operation: string }
  /** The Host keeps no record of the operation (it restarted since, or never received it):
   * whether it was done, and whether a client was approved meanwhile, cannot be told. */
  | { readonly step: "untold"; readonly doing: "open" | "close" }
  /** The Host refused the change (as its code says), or it ended without being done
   * (`not_done`). */
  | { readonly step: "refused"; readonly code: string };

/** The window as the Host returned it, for an operation of `kind`: open is open, whatever was
 * asked of it. */
function windowStep(kind: "open" | "close", window: LocalWindow | null, waiting: PairingRequest | null, operation: string): RecoveryStep {
  if (window !== null && window.ended === null) return { step: "open", window, waiting, operation, kept: kind === "close" };
  if (window?.ended === "expired") return { step: "expired", operation };
  return { step: "closed", waiting, operation };
}

/** What an operation's record says, as this page shows it: one reading of the window as it is
 * now is never taken for what an operation did. An approval's current access is read after. */
function outcomeOf(found: LocalOperation): RecoveryStep {
  const { operation, kind, window, request } = found;
  if (found.state === "pending") return { step: "unknown", doing: kind, unread: false, pending: true, operation };
  if (found.state === "failed") return { step: "refused", code: "not_done" };
  // The window's request decided (or ended): that, whatever the window did since.
  if (request !== null && request.state !== "pending") return { step: "decided", request, window, operation, access: null };
  return windowStep(kind, window, request, operation);
}

const APPROVED: readonly PairingRequest["state"][] = ["approved", "completed"];

export class HostRecovery {
  readonly #bridge: HostWindowBridge | null;
  /** A new operation's ID: 16 random bytes, base64url (22 characters), as the Host takes one. */
  readonly #newOperation: () => string;
  #step: RecoveryStep;
  /** Advanced by each page leaving: a result for an earlier one is dropped. */
  #page = 0;
  /** The operation under way, if any: none begins beside it. */
  #running: Promise<void> | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(bridge: HostWindowBridge | null, newOperation: () => string = () => randomKey(16)) {
    this.#bridge = bridge;
    this.#newOperation = newOperation;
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

  /** The Host the page shows, as read once the operator was verified: what is opened is its. */
  #target: string | null = null;
  /** Each operation's Host, bound before it was sent. */
  readonly #hosts = new Map<string, string>();
  /** What each operation made here was: an open or a close. */
  readonly #kinds = new Map<string, "open" | "close">();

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

  /** What `found` says, an approval's current access read too: whether a device holds the
   * credential it approved now; not said when that cannot be read. */
  async #outcome(bridge: HostWindowBridge, found: LocalOperation, host: string): Promise<RecoveryStep> {
    if (found.host_id !== host) return { step: "another_host", operation: found.operation }; // Never another's
    const step = outcomeOf(found);
    if (step.step !== "decided" || !APPROVED.includes(step.request.state)) return step;
    try {
      const decided = await bridge.decision(step.request.id, step.request.credential_sha256, host);
      // Another Host's devices say nothing of this approval: not confirmed, never "removed".
      if (decided === "other_host" || decided.host_id !== host) return { ...step, access: "other_host" };
      return { ...step, access: decided.device !== null ? "current" : "gone" };
    } catch {
      return { ...step, access: "unchecked" };
    }
  }

  /** What a change answered: read by its operation, as the Host has it now; else (that read not
   * answered) what the change itself said of the window. */
  async #changed(bridge: HostWindowBridge, show: (step: RecoveryStep) => boolean, doing: "open" | "close", operation: string, host: string, changed: LocalChange, kept: string | null): Promise<void> {
    switch (changed.outcome) {
      case "done": {
        let found: LocalOperation | null | "other_host" | undefined;
        try {
          found = await bridge.localOperation(operation, host);
        } catch {
          found = undefined;
        }
        if (found === null) show({ step: "untold", doing });
        else if (found === "other_host") show({ step: "another_host", operation });
        else if (found !== undefined) show(await this.#outcome(bridge, found, host));
        else show(windowStep(doing, changed.window, null, operation));
        return;
      }
      case "not_verified":
        // The verification lapsed (the native side keeps it a short while): locked again.
        show({ step: "entry" });
        return;
      case "refused":
        // Another Host answers here: nothing was changed anywhere. A close leaves the window it
        // was for, read again by its own operation once its Host answers.
        if (changed.code === "other_host" && kept !== null) show({ step: "another_host", operation: kept });
        else show({ step: "refused", code: changed.code });
        return;
      case "unknown":
        show({ step: "unknown", doing, unread: false, pending: false, operation });
        return;
    }
  }

  async #verify(): Promise<void> {
    const bridge = this.#bridge;
    const step = this.#step.step;
    if (bridge === null || !["entry", "canceled", "not_verified", "untold"].includes(step)) return;
    const show = this.#on();
    show({ step: "verifying" });
    let verified;
    try {
      verified = await bridge.verify();
    } catch {
      verified = "not_verified" as const;
    }
    // The Host shown, read now that the operator is verified: what is opened is its.
    if (verified === "verified") {
      try {
        this.#target = (await bridge.host()).hostId;
      } catch {
        this.#target = null;
      }
    }
    show({ step: verified === "verified" ? "verified" : verified });
  }

  /** O60, O67, O68, O73: verify the person at this computer. */
  verify(): Promise<void> {
    return this.#alone(() => this.#verify());
  }

  /** O61: end the system's prompt (nothing is opened). */
  cancelVerification(): void {
    if (this.#step.step === "verifying") void this.#bridge?.cancelAuthentication().catch(() => undefined);
  }

  async #change(doing: "open" | "close"): Promise<void> {
    const bridge = this.#bridge;
    const step = this.#step;
    if (bridge === null || (doing === "open" ? step.step !== "verified" : step.step !== "open")) return;
    // Bound before it is sent: an open to the Host shown, a close to the Host of the window shown.
    const window = step.step === "open" ? step.operation : null;
    const host = window !== null ? this.#hosts.get(window) : this.#target;
    const show = this.#on();
    if (host === undefined || host === null) {
      show({ step: "refused", code: "host_unavailable" }); // No Host read to send it to
      return;
    }
    show({ step: doing === "open" ? "opening" : "closing" });
    // Its ID made here: whatever becomes of the answer, the Host is asked about this very one.
    const operation = this.#newOperation();
    this.#kinds.set(operation, doing);
    this.#hosts.set(operation, host);
    let changed: LocalChange;
    try {
      changed = doing === "open" ? await bridge.openLocal(operation, host) : await bridge.closeLocal(operation, host);
    } catch {
      changed = { outcome: "unknown" };
    }
    await this.#changed(bridge, show, doing, operation, host, changed, window);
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
    if (bridge === null || !("operation" in step)) return;
    const host = this.#hosts.get(step.operation);
    if (host === undefined) return;
    const show = this.#on();
    let found: LocalOperation | null | "other_host";
    try {
      found = await bridge.localOperation(step.operation, host);
    } catch {
      if (step.step === "unknown") show({ ...step, unread: true });
      return;
    }
    // Its own Host's "no such operation" only: another Host's answer keeps it to check again.
    if (found === "other_host") show({ step: "another_host", operation: step.operation });
    else if (found === null) show({ step: "untold", doing: this.#kinds.get(step.operation) ?? "open" });
    else show(await this.#outcome(bridge, found, host));
  }

  /** O64, O65, O66, O72, and a decided request: read what became of the operation, and of its
   * window and request (an approval's current access too), as the Host has them now. */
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
    this.#hosts.clear();
    this.#kinds.clear();
    this.#target = null;
    this.#running = null;
    this.#step = this.#bridge === null ? { step: "unavailable" } : { step: "entry" };
  }
}
