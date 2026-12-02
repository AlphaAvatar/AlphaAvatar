import { nativeTransportModule } from "../../modules/alphaavatar-transport";
import { unchangingNetwork, watchedNetwork, type DeviceNetwork, type NetworkKind } from "./network-state";

export { unchangingNetwork, watchedNetwork } from "./network-state";
export type { DeviceNetwork, NetworkKind, NetworkState } from "./network-state";

const KINDS: readonly string[] = ["wifi", "wired", "cellular", "none", "unknown"];

/** iOS: the path the native module's `NWPathMonitor` reports; a build without the module
 * (Expo Go): `unknown`. */
export function deviceNetwork(): DeviceNetwork {
  const module = nativeTransportModule();
  if (module === null) return unchangingNetwork();
  const kind = (): NetworkKind => {
    const told = module.networkKind();
    return KINDS.includes(told) ? (told as NetworkKind) : "unknown";
  };
  return watchedNetwork(kind, (changed) => {
    const subscription = module.addListener("onNetworkChange", changed);
    return () => subscription.remove();
  });
}
