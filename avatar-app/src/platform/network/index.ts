/** The device's network, as far as the platform tells it (`network-state`), this platform's way
 * of telling it (`device-network`), and whether it lets this App reach its local network
 * (`local-network`). */
export { deviceNetwork } from "./device-network";
export { localNetworkOf, type LocalNetwork, type LocalNetworkAccess } from "./local-network";
export { modulePath, unchangingNetwork, watchedNetwork, type DeviceNetwork, type NetworkKind, type NetworkState } from "./network-state";
