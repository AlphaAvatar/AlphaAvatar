import { appActivity } from "../platform/activity";
import { platformTransport } from "../platform/http";
import { randomKey, sha256Hex } from "../platform/random";
import { ConnectionSupervisor } from "./connection/connection-supervisor";
import { createHostRegistry } from "./hosts/create-host-registry";
import type { HostRegistry } from "./hosts/host-registry";
import { PairingService } from "./pairing/pairing";

/** The App's services over this platform: one registry of saved Hosts, one Host transport
 * (the browser's fetch; on iOS the native one), the chosen Host's supervision and pairing. */
export interface AppServices {
  readonly registry: HostRegistry;
  readonly supervisor: ConnectionSupervisor;
  readonly pairing: PairingService;
}

export function createAppServices(): AppServices {
  const registry = createHostRegistry();
  const transport = platformTransport();
  const activity = appActivity();
  return {
    registry,
    supervisor: new ConnectionSupervisor({ registry, transport, activity }),
    pairing: new PairingService({ registry, transport, activity, newKey: randomKey, sha256: sha256Hex }),
  };
}
