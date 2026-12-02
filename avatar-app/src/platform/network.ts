import { unchangingNetwork, watchedNetwork, type DeviceNetwork } from "./network-state";

export { unchangingNetwork, watchedNetwork } from "./network-state";
export type { DeviceNetwork, NetworkKind, NetworkState } from "./network-state";

/** The Web: online or not (`navigator.onLine`, the `online` and `offline` events); a browser
 * does not tell the kind of a network. Without a window (a test, a worker): `unknown`. */
export function deviceNetwork(): DeviceNetwork {
  const page = globalThis as { addEventListener?: Window["addEventListener"]; removeEventListener?: Window["removeEventListener"]; navigator?: Navigator };
  const { addEventListener, removeEventListener } = page;
  if (addEventListener === undefined || removeEventListener === undefined) return unchangingNetwork();
  return watchedNetwork(
    () => (page.navigator?.onLine === false ? "none" : "unknown"),
    (changed) => {
      addEventListener.call(page, "online", changed);
      addEventListener.call(page, "offline", changed);
      return () => {
        removeEventListener.call(page, "online", changed);
        removeEventListener.call(page, "offline", changed);
      };
    },
  );
}
