import type { HostEntry, RegistrySnapshot } from "./host-registry";

/**
 * Whether a saved Host answers now. Nothing asks yet: connection supervision is step 4 (plan
 * §13.14), so it stays `unknown`, never a guess from what was saved.
 */
export type LinkState = "unknown";

/** A saved Host with each axis apart: saved (it is in the list), its credential, its identity,
 * and whether it answers. */
export interface HostView extends HostEntry {
  readonly link: LinkState;
}

export function hostViews(snapshot: RegistrySnapshot): HostView[] {
  return snapshot.hosts.map((host) => ({ ...host, link: "unknown" }));
}
