/** Whether the platform lets this App reach a device on its local network: `denied` only when
 * the platform says so; `allowed` once it let a connection through; `unknown` when it cannot
 * tell (no answer in time, say), never taken for either. */
export type LocalNetworkAccess = "allowed" | "denied" | "unknown";

/** None here (a browser): no such setting to tell of. */
export function localNetworkCheck(): ((address: string) => Promise<LocalNetworkAccess>) | null {
  return null;
}
