import { desktopBridge } from "../desktop/app-window";
import { modulePath, unchangingNetwork, watchedNetwork, type DeviceNetwork } from "./network-state";


/** The Web: online or not (`navigator.onLine`, the `online` and `offline` events); a browser
 * does not tell the kind of a network. Without a window (a test, a worker): `unknown`. */
export function deviceNetwork(): DeviceNetwork {
  // The desktop application's App window: the path its native side watches, as on iOS.
  const desktop = desktopBridge();
  if (desktop !== null) return modulePath(desktop.transport);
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
