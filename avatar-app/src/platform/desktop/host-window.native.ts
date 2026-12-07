import type { HostWindowBridge } from "./host-window";

export type { HostWindowBridge, HostWindowOutcome, ShownRequest } from "./host-window";

/** The native App is never the Host's window: no bridge. */
export function hostWindowBridge(): HostWindowBridge | null {
  return null;
}
