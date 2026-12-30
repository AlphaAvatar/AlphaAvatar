/**
 * Reconnecting after the Host refused a request as it stopped or restarted (`host_stopping`):
 * nothing of it started, and nothing is sent again until the person reviews it once the same
 * Host answers again. Only a check of the Host begun after the person asked to reconnect, and
 * ended, counts (`ConnectionView.checks`): one under way when they asked never stands for it,
 * whatever it had shown by then, and one under way since is waited out to its end, so what it
 * reads after the identity (the Host's status, its configurations) is read first. Returned means
 * that check reached the Host and verified it as the saved one (its signed identity, read by that
 * check).
 */
import type { ConnectionView } from "./connection-view";

/** The checks of the Host begun when the person asked to reconnect: the next to begin counts. */
export interface ReconnectMark {
  readonly begun: number;
}

/** Waiting for a check begun after the person asked to end; the same Host reached and verified
 * by it; or it ended without (not reached, or not verified as the saved Host). */
export type Reconnected = "waiting" | "returned" | "failed";

export function markReconnect(view: ConnectionView): ReconnectMark {
  return { begun: view.checks.begun };
}

/** Where reconnecting stands by `view`: by the last check that ended, once one begun after `mark`
 * has. */
export function reconnectStep(mark: ReconnectMark, view: ConnectionView): Reconnected {
  const ended = view.checks.ended;
  if (ended === null || ended.number <= mark.begun) return "waiting";
  const identity = view.identity;
  const verified = identity.freshness === "current" && identity.value.state === "verified" && identity.at >= ended.from;
  return view.link.state === "reachable" && verified ? "returned" : "failed";
}
