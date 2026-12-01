import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import type { AppServices } from "./app-services";
import type { ConnectionSupervisor } from "./connection/connection-supervisor";
import { connectionState, type ConnectionState } from "./connection/connection-view";
import type { HostRegistry, RegistrySnapshot } from "./hosts/host-registry";
import type { PairingService, PairingStep } from "./pairing/pairing";

const ServicesContext = createContext<AppServices | null>(null);

/**
 * The App's services for the screens below it: made once, the saved Hosts loaded, the chosen
 * Host supervised, and a pairing request kept from an earlier run waited for again. Unmounted,
 * supervision stops; nothing on a Host does.
 */
export function AppServicesProvider({
  children,
  make,
}: {
  readonly children: ReactNode;
  /** Makes the services, once: the composition is the root layout's, not this module's. */
  readonly make: () => AppServices;
}) {
  const [services] = useState(make);
  useEffect(() => {
    let mounted = true;
    services.registry
      .load()
      .then(async () => {
        if (!mounted) return;
        services.supervisor.start();
        const kept = services.registry.snapshot().hosts.find((host) => host.pairing === "kept");
        if (kept !== undefined) await services.pairing.resume(kept.id);
      })
      // A load that failed shows in the registry's snapshot (its state and failure).
      .catch(() => undefined);
    return () => {
      mounted = false;
      services.supervisor.stop();
    };
  }, [services]);
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): AppServices {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error("useServices needs an AppServicesProvider above it");
  return services;
}

/** The connection to the chosen Host, axis by axis; rendered again when it changes. */
export function useConnection(supervisor: ConnectionSupervisor): ConnectionState {
  const view = useSyncExternalStore(supervisor.subscribe, supervisor.snapshot, supervisor.snapshot);
  return connectionState(view);
}

/** The registry's current list, for a component; it renders again on each change. */
export function useHostRegistry(registry: HostRegistry): RegistrySnapshot {
  return useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot);
}

/** The current pairing's step, and whether a new one waits for it; rendered again when either
 * changes. */
export function usePairing(pairing: PairingService): { step: PairingStep; queued: boolean } {
  const step = useSyncExternalStore(pairing.subscribe, pairing.snapshot, pairing.snapshot);
  const queued = useSyncExternalStore(pairing.subscribe, pairing.queued, pairing.queued);
  return { step, queued: queued !== null };
}
