import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import { nativeTransport } from "./native-transport";
import type { HttpTransport } from "./types";

/**
 * iOS: the App's native transport (URLSession; modules/alphaavatar-transport). React Native's
 * own fetch is never used for a Host: it follows redirects before they can be refused. A build
 * without the module (Expo Go) has none: Hosts are then unsupported, and nothing is sent.
 */
export function platformTransport(): HttpTransport | null {
  const module = nativeTransportModule();
  return module === null ? null : nativeTransport(module);
}
