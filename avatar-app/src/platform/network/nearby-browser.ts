/**
 * Hosts announced on this device's network (DNS-SD, `_alphaavatar._tcp`; KD-63), as this platform
 * finds them: candidates only. A name, an address and a host_id announced are anyone's to claim:
 * a Host found here still proves its identity by its signed document and pairs as at any address
 * (its code, its owner's approval). Finding grants nothing and fetches nothing.
 *
 * A browser finds none (it cannot browse DNS-SD). The desktop application browses through its
 * window's bridge, the iOS build through its native module (`nearby.native.ts`): both by the
 * transport module's `browse` (Network.framework's NWBrowser).
 */
import type { NativeTransportModule } from "../../../modules/alphaavatar-transport";
import { randomKey } from "../crypto/random";

/** One Host announced: its name there, the host_id it announced (null when none, or none of
 * this form), and the address it was found at (`https://<ip>:<port>`; null when not resolved). */
export interface NearbyFound {
  readonly name: string;
  readonly hostId: string | null;
  readonly address: string | null;
}

/** What a browse finds now: `ready` (browsing), `blocked` (the system's Local Network setting
 * refuses this App), `failed` (`problem`). */
export interface NearbyView {
  readonly state: "ready" | "blocked" | "failed";
  readonly problem: string | null;
  readonly found: readonly NearbyFound[];
}

/** Browsing this device's network: `browse` starts one, telling `listener` each change, until
 * the function it answers is called. */
export interface NearbyBrowser {
  browse(listener: (view: NearbyView) => void): () => void;
}

/** Browsing through `module`'s `browse`; null when it has none (an older build, Expo Go). Each
 * browse is its own, by ID: its events are its own only. */
export function browserOver(module: NativeTransportModule | null): NearbyBrowser | null {
  if (module?.browse === undefined || module.endBrowse === undefined) return null;
  return {
    browse(listener) {
      const id = randomKey(12);
      // Listened to before it starts.
      const subscription = module.addListener("onNearby", (event) => {
        if (event.id === id) listener({ state: event.state, problem: event.problem, found: event.found });
      });
      module.browse!(id);
      return () => {
        subscription.remove();
        module.endBrowse!(id);
      };
    },
  };
}
