import { appActivity } from "../platform/activity";
import { platformTransport } from "../platform/http";
import { ConnectionSupervisor } from "./connection-supervisor";
import type { HostRegistry } from "./host-registry";

/** Supervision of the registry's chosen Host over this platform's Host transport (none on iOS
 * until its native transport, step 5), paused while the App is not in use. */
export function createConnectionSupervisor(registry: HostRegistry): ConnectionSupervisor {
  return new ConnectionSupervisor({
    registry,
    transport: platformTransport(),
    activity: appActivity(),
  });
}
