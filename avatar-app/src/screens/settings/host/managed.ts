import { useEffect, useState } from "react";

import { about, pendingState } from "../../../components/host/facts";
import type { ConnectionState } from "../../../services/connection/connection-view";
import type { HostEntry, RegistrySnapshot } from "../../../services/hosts/host-registry";
import { useConnection, useHostRegistry, useServices } from "../../../services/react";

export interface ManagedHost {
  readonly list: RegistrySnapshot;
  /** The saved Host the page names; null when there is none by that ID (forgotten, or not loaded). */
  readonly entry: HostEntry | null;
  /** Its connection: the supervisor's state when it is about this Host, else every fact unknown. */
  readonly connection: ConnectionState | null;
  /** Why it could not be made the Host Settings manages. */
  readonly problem: string | null;
}

/**
 * The Host a Settings page manages, by its ID in the page's path. Opening the page makes it the
 * registry's chosen Host, which is what Settings manages and what supervision checks: the choice
 * of a management target, and nothing else (no session, task or capability follows it). Facts
 * are taken only from a supervisor's state about this Host: a late state of the Host managed
 * before is never shown as this one's.
 */
export function useManagedHost(id: string): ManagedHost {
  const { registry, supervisor } = useServices();
  const list = useHostRegistry(registry);
  const state = useConnection(supervisor);
  const [failed, setFailed] = useState<{ readonly id: string; readonly message: string } | null>(null);
  const entry = list.hosts.find((host) => host.id === id) ?? null;
  const known = entry !== null;

  useEffect(() => {
    if (list.state !== "ready" || !known || list.selectedId === id) return;
    let live = true;
    registry.select(id).catch((error: unknown) => {
      if (live) setFailed({ id, message: error instanceof Error ? error.message : "It could not be chosen" });
    });
    return () => {
      live = false;
    };
  }, [id, known, list.selectedId, list.state, registry]);

  // A failure to choose this Host, while it is still not the chosen one.
  const problem = failed !== null && failed.id === id && list.selectedId !== id ? failed.message : null;
  const connection = entry === null ? null : about(state, entry) ? state : pendingState(entry);
  return { list, entry, connection, problem };
}
