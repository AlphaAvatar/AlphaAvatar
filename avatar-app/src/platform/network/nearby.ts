import { desktopBridge } from "../desktop/app-window";
import { browserOver, type NearbyBrowser } from "./nearby-browser";

export type { NearbyBrowser, NearbyFound, NearbyResolution, NearbyView } from "./nearby-browser";

/** The desktop application's browse (its window's bridge); none in a browser, which cannot browse
 * DNS-SD (`nearby-browser`). */
export function nearbyOf(): NearbyBrowser | null {
  return browserOver(desktopBridge()?.transport ?? null);
}
