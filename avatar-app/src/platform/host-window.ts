import type { PairingDecision, PairingView } from "../protocol";

/** What the Host's local authorization window was asked to decide, as its native side says it.
 * `canceled` (the operator cancelled the system's authentication) and `not_verified` (it failed)
 * decide nothing; `refused`: the Host refused the decision (another request than the one shown,
 * one decided or ended meanwhile); `unknown`: no reliable answer came, and what the Host decided
 * is read again. */
export type HostWindowOutcome =
  | { readonly outcome: "approved"; readonly deviceId: string }
  | { readonly outcome: "rejected" }
  | { readonly outcome: "canceled" }
  | { readonly outcome: "not_verified" }
  | { readonly outcome: "refused"; readonly code: string }
  | { readonly outcome: "unknown" };

/** A request as the window showed it: what the native side compares with the request it reads
 * itself before approving it. */
export interface ShownRequest {
  readonly comparisonCode: string;
  readonly credentialSha256: string;
  readonly scopes: readonly string[];
}

/**
 * The bridge to the Host's own application: given only to its own pages, which it serves itself
 * (never from the network), inside its window. Its native side calls the Host through its local
 * socket, as the Host's own user. Approving, it reads the request itself, has the operating system
 * authenticate whoever uses this computer, reads the request again, checks it is the one shown,
 * still pending, and approves it naming it in full: a page passes no "authenticated" mark, and
 * none is taken from it.
 */
export interface HostWindowBridge {
  /** The Host's pairing as its own user reads it. */
  pairing(): Promise<PairingView>;
  /** What became of a request, named by its ID and the credential hash shown: the request while
   * the Host still has it, the device holding that credential if any (`pairing.decision`). Read
   * after a result not known; never a decision made again. */
  decision(requestId: string, credentialSha256: string): Promise<PairingDecision>;
  /** `recording`, said once the system authenticated the operator and the Host is recording the
   * approval (until then it is authenticating). */
  approve(requestId: string, shown: ShownRequest, recording?: () => void): Promise<HostWindowOutcome>;
  reject(requestId: string): Promise<HostWindowOutcome>;
  /** Close the window: the requesting browser or App, wherever it is, goes on by itself. */
  close(): void;
}

/** The Host window's bridge, where the page runs inside the Host's application; null in any
 * other browser, where these pages say to open the Host on this computer. (The application, and
 * its native side, are not part of this checkout yet: none is given until they are.) */
export function hostWindowBridge(): HostWindowBridge | null {
  return null;
}
