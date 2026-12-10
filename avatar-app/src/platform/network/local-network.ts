/** Whether the platform lets this App reach a device on its local network now: `blocked` when it
 * says it may not (iOS cannot say whether the person decided: its alert may still be up);
 * `allowed` once it let a connection through; `unknown` when it cannot tell (no answer in time,
 * say), never taken for either. */
export type LocalNetworkAccess = "allowed" | "blocked" | "unknown";

/** The platform's Local Network setting, for an address on this network. */
export interface LocalNetwork {
  /** As it stands now. */
  check(address: string): Promise<LocalNetworkAccess>;
  /** `allowed`, once, as soon as the platform lets this App reach `address` (the person allowing
   * it, in the system's alert or in Settings): waited for, never polled. Returns the stop. */
  watch(address: string, allowed: () => void): () => void;
}

/** None here (a browser): no such setting to tell of. */
export function localNetworkOf(): LocalNetwork | null {
  return null;
}
