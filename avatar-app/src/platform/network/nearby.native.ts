import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import { browserOver, type NearbyBrowser } from "./nearby-browser";

export type { NearbyBrowser, NearbyFound, NearbyResolution, NearbyView } from "./nearby-browser";

/** iOS: the native module's browse (Network.framework's NWBrowser; `nearby-browser`). */
export function nearbyOf(): NearbyBrowser | null {
  return browserOver(nativeTransportModule());
}
