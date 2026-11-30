import { useSyncExternalStore } from "react";

import type { HostEntry, HostRegistry, RegistrySnapshot } from "../services/host-registry";

/**
 * Whether a saved Host answers now. Nothing asks yet: connection supervision is step 4 (plan
 * §13.14), so it stays `unknown`, never a guess from what was saved.
 */
export type LinkState = "unknown";

/** A saved Host with each axis apart: saved (it is in the list), its token, its identity, and
 * whether it answers. */
export interface HostView extends HostEntry {
  readonly link: LinkState;
}

export function hostViews(snapshot: RegistrySnapshot): HostView[] {
  return snapshot.hosts.map((host) => ({ ...host, link: "unknown" }));
}

/** The registry's current list, for a component; it renders again on each change. */
export function useHostRegistry(registry: HostRegistry): RegistrySnapshot {
  return useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot);
}
