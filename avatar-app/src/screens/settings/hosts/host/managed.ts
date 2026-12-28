import { useCallback, useEffect, useRef, useState } from "react";

import { about, pendingState } from "../../../../components/host/facts";
import { useText } from "../../../../i18n";
import type { ConnectionState } from "../../../../services/hosts/host/connection/connection-view";
import type { HostEntry, RegistrySnapshot } from "../../../../services/hosts/host-registry";
import { useConnection, useHostRegistry, useServices } from "../../../../services/react";

export interface ManagedHost {
  readonly list: RegistrySnapshot;
  /** The saved Host the page names; null while the list is not read (loading, or it could not
   * be read: then whether the Host is saved here is unknown), or when there is none by that ID. */
  readonly entry: HostEntry | null;
  /** Its connection: the supervisor's state when it is about this Host, else every fact unknown. */
  readonly connection: ConnectionState | null;
  /** Why it could not be made the Host Settings manages. */
  readonly problem: string | null;
  /** Choose it again, after `problem`. */
  readonly retry: () => void;
}

/**
 * The Host a Settings page manages, by its ID in the page's path. Opening the page makes it the
 * registry's chosen Host, which is what Settings manages and what supervision checks: the choice
 * of a management target, and nothing else (no session, task or capability follows it). The
 * choice is the page's only while it shows this Host: leaving it (or another Host's page taking
 * its place) aborts a choice not written yet, which the registry checks under its storage lock.
 * Facts are taken only from a supervisor's state about this Host: a late state of the Host
 * managed before is never shown as this one's.
 */
export function useManagedHost(id: string): ManagedHost {
  const { registry, supervisor } = useServices();
  const list = useHostRegistry(registry);
  const state = useConnection(supervisor);
  const h = useText().host;
  const [failed, setFailed] = useState<{ readonly id: string; readonly attempt: number; readonly error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const entry = list.hosts.find((host) => host.id === id) ?? null;
  const known = entry !== null;

  useEffect(() => {
    if (list.state !== "ready" || !known || list.selectedId === id) return;
    const owned = new AbortController();
    registry.select(id, { signal: owned.signal }).catch((error: unknown) => {
      if (!owned.signal.aborted) setFailed({ id, attempt, error });
    });
    return () => owned.abort();
  }, [attempt, id, known, list.selectedId, list.state, registry]);

  // A failure of this attempt to choose this Host, while it is still not the chosen one.
  // Said in the page's language: what storage reported, where it did; the service's own message
  // is English data.
  const storage = failed === null ? null : ((failed.error as { readonly storage?: keyof typeof h.facts.storage | null } | null)?.storage ?? null);
  const problem = failed !== null && failed.id === id && failed.attempt === attempt && list.selectedId !== id ? h.notChosen(storage === null ? null : h.facts.storage[storage]) : null;
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const connection = entry === null ? null : about(state, entry) ? state : pendingState(entry, { checking: problem === null });
  return { list, entry, connection, problem, retry };
}

/**
 * Whether what a page started for Host `id` may still act on the page when it ends: the page is
 * still there, showing that Host. A Host forgotten from its own page leaves the page in place
 * (showing it is gone), so going on to the Hosts then is the page's; leaving it, or opening
 * another Host's page in its place, ends that.
 */
export function useStillShowing(id: string): (forId: string) => boolean {
  const showing = useRef<{ mounted: boolean; id: string }>({ mounted: true, id });
  useEffect(() => {
    showing.current.id = id;
  }, [id]);
  useEffect(() => {
    const current = showing.current;
    current.mounted = true;
    return () => {
      current.mounted = false;
    };
  }, []);
  return useCallback((forId: string) => showing.current.mounted && showing.current.id === forId, []);
}
