/** The device's network, as far as the platform tells it (`network-state`), this platform's way
 * of telling it (`device-network`), whether it lets this App reach its local network
 * (`local-network`), and the Hosts announced on it (`nearby`). */
export { deviceNetwork } from "./device-network";
export { localNetworkOf, type LocalNetwork, type LocalNetworkAccess } from "./local-network";
export { nearbyOf, type NearbyBrowser, type NearbyFound, type NearbyResolution, type NearbyView } from "./nearby";
export { modulePath, unchangingNetwork, watchedNetwork, type DeviceNetwork, type NetworkKind, type NetworkState } from "./network-state";
