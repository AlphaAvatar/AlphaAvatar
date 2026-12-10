import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import type { LocalNetworkAccess } from "./local-network";

export type { LocalNetworkAccess } from "./local-network";

/** How long the system is given to say (its prompt, the first time, may still be up). */
const CHECK_MS = 3_000;

/** iOS: its Local Network privacy setting, for `address`'s host and port, as the native module's
 * connection finds it (`localNetwork`): a build without that (Expo Go, an older one) has none. */
export function localNetworkCheck(): ((address: string) => Promise<LocalNetworkAccess>) | null {
  const module = nativeTransportModule();
  if (module?.localNetwork === undefined) return null;
  const check = (host: string, port: number) => module.localNetwork!(host, port, CHECK_MS);
  return async (address) => {
    let host: string;
    let port: number;
    try {
      const url = new URL(address);
      host = url.hostname.replace(/^\[|\]$/g, "");
      port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
    } catch {
      return "unknown";
    }
    try {
      const said = await check(host, port);
      return said === "allowed" || said === "denied" ? said : "unknown";
    } catch {
      return "unknown";
    }
  };
}
