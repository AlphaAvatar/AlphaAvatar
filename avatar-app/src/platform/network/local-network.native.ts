import { nativeTransportModule } from "../../../modules/alphaavatar-transport";
import { randomKey } from "../crypto/random";
import type { LocalNetwork, LocalNetworkAccess } from "./local-network";

export type { LocalNetwork, LocalNetworkAccess } from "./local-network";

/** How long the system is given to say now (its alert, the first time, may still be up). */
const CHECK_MS = 3_000;

/** An address's host and port, as a TCP connection takes them; null for one that is not a URL. */
function endpointOf(address: string): { readonly host: string; readonly port: number } | null {
  try {
    const url = new URL(address);
    const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
    return { host: url.hostname.replace(/^\[|\]$/g, ""), port };
  } catch {
    return null;
  }
}

/** iOS: its Local Network privacy setting, as the native module's connections find it (TN3179).
 * A build without that (Expo Go, an older one) has none. */
export function localNetworkOf(): LocalNetwork | null {
  const module = nativeTransportModule();
  if (module?.localNetwork === undefined || module.watchLocalNetwork === undefined || module.endLocalNetwork === undefined) return null;
  return {
    async check(address) {
      const endpoint = endpointOf(address);
      if (endpoint === null) return "unknown";
      try {
        const said = await module.localNetwork!(endpoint.host, endpoint.port, CHECK_MS);
        return said === "allowed" || said === "blocked" ? (said as LocalNetworkAccess) : "unknown";
      } catch {
        return "unknown";
      }
    },
    // Listened to before it starts; ended (natively) only while it has not ended itself.
    watch(address, allowed) {
      const endpoint = endpointOf(address);
      if (endpoint === null) return () => undefined;
      const id = randomKey(16);
      let open = true;
      const subscription = module.addListener("onLocalNetwork", (end) => {
        if (end.id !== id || !open) return;
        open = false;
        subscription.remove();
        if (end.said === "allowed") allowed();
      });
      try {
        module.watchLocalNetwork!(id, endpoint.host, endpoint.port);
      } catch {
        open = false;
        subscription.remove();
      }
      return () => {
        if (!open) return;
        open = false;
        subscription.remove();
        module.endLocalNetwork!(id);
      };
    },
  };
}
