import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import { modulePath, unchangingNetwork, type DeviceNetwork } from "./network-state";


/** iOS: the path the native module's `NWPathMonitor` reports; a build without the module
 * (Expo Go): `unknown`. */
export function deviceNetwork(): DeviceNetwork {
  const module = nativeTransportModule();
  return module === null ? unchangingNetwork() : modulePath(module);
}
