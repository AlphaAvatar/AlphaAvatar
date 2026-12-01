import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import { nativeTransport } from "./native-transport";
import type { HttpTransport } from "./types";

/**
 * iOS: the App's native transport (URLSession; modules/alphaavatar-transport). React Native's
 * own fetch is never used for a Host: it follows redirects before they can be refused.
 */
export function platformTransport(): HttpTransport | null {
  return nativeTransport(nativeTransportModule());
}
