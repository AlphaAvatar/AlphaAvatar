/**
 * Reconnecting after the Host refused a request as it stopped or restarted (`host_stopping`):
 * nothing of it started, and nothing is sent again until the person reviews it once the same
 * Host answers again. Only a check of the Host that ends after the person asked to reconnect
 * counts: a result already shown when they asked, or the one of a check already under way then
 * (begun before they asked), never stands for it. Returned means that check reached the Host and
 * verified it as the saved one (its signed identity, checked again then).
 */
import type { ConnectionView } from "./connection-view";

/** The check of the Host seen when the person asked to reconnect, and whether one was under way
 * then (its result is waited out, then the next one counts). */
export interface ReconnectMark {
  readonly checkedAt: number | null;
  readonly busy: boolean;
}

/** Waiting for a check that ends after the person asked; the same Host reached and verified by
 * it; or that check ended without (not reached, or not verified as the saved Host). */
export type Reconnected = "waiting" | "returned" | "failed";

export function markReconnect(view: ConnectionView): ReconnectMark {
  return { checkedAt: view.link.checkedAt, busy: view.checking };
}

/** Where reconnecting stands by `view`, and the mark to keep: a check under way when asked ended,
 * its result passed over, the next one awaited. */
export function reconnectStep(mark: ReconnectMark, view: ConnectionView): { readonly mark: ReconnectMark; readonly step: Reconnected } {
  const at = view.link.checkedAt;
  if (at === null || (mark.checkedAt !== null && at <= mark.checkedAt)) return { mark, step: "waiting" };
  if (mark.busy) return { mark: { checkedAt: at, busy: false }, step: "waiting" };
  const identity = view.identity;
  const verified = identity.freshness === "current" && identity.value.state === "verified" && (mark.checkedAt === null || identity.at > mark.checkedAt);
  if (view.link.state === "reachable" && verified) return { mark, step: "returned" };
  return { mark, step: view.checking ? "waiting" : "failed" };
}
