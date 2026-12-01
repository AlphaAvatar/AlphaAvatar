import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { createAppServices, type AppServices } from "../services/app-services";
import type { PairingService, PairingStep } from "../services/pairing";

const ServicesContext = createContext<AppServices | null>(null);

/**
 * The App's services for the screens below it: made once, the saved Hosts loaded, the chosen
 * Host supervised, and a pairing request kept from an earlier run waited for again. Unmounted,
 * supervision stops; nothing on a Host does.
 */
export function AppServicesProvider({
  children,
  make = createAppServices,
}: {
  readonly children: ReactNode;
  readonly make?: () => AppServices;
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

/** The current pairing's step, and whether a new one waits for it; rendered again when either
 * changes. */
export function usePairing(pairing: PairingService): { step: PairingStep; queued: boolean } {
  const step = useSyncExternalStore(pairing.subscribe, pairing.snapshot, pairing.snapshot);
  const queued = useSyncExternalStore(pairing.subscribe, pairing.queued, pairing.queued);
  return { step, queued: queued !== null };
}
