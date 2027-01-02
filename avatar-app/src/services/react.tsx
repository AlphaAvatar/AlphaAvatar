import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { AccessState, HostAccess } from "./hosts/host/access/host-access";
import type { AccessSwitch, SwitchState } from "./hosts/host/access/remote/access-switch";
import type { HostRemoteAccess, RemoteAccessState } from "./hosts/host/access/remote/remote-access";
import type { BorrowedConnections } from "./hosts/host/connection/connection-pool";
import type { BorrowedSupervisor } from "./hosts/host/connection/connection-supervisor";
import { connectionState, type ConnectionState, type ConnectionView } from "./hosts/host/connection/connection-view";
import { markReconnect, reconnectStep, type ReconnectMark, type Reconnected } from "./hosts/host/connection/reconnect";
import type { BorrowedLocalHost, LocalHostStep } from "./hosts/add/this-computer/local-host";
import type { BorrowedRegistry, RegistrySnapshot } from "./hosts/host-registry";
import type { BorrowedNearby, NearbyState } from "./hosts/add/nearby/nearby";
import type { AvatarControlState, HostAvatar } from "./hosts/host/avatar/avatar-control";
import type { BorrowedPairing, PairingStep } from "./hosts/add/pairing/pairing";
import type { BorrowedPreferences, PreferencesSnapshot } from "./preferences/app-preferences";
import type { BorrowedSaveModes, SaveModeStep } from "./hosts/host/connection/save-mode/save-mode";
import type { AppRuntime, AppServices } from "./runtime";

// Setup's form and draft as the pages read them: pure functions over the Host's answer and the
// person's draft, the same the editor's service decides with.
export { changeAt, changedIn, empty, formValue, replacing, shownValue, switching, undecided } from "./hosts/host/setup/edit/draft";
export { fieldAtLocation, groupOf, keyOf, locationOf, masked, sectionNodes, serviceKey, writtenAt } from "./hosts/host/setup/edit/form-model";
export { endedAs } from "./hosts/host/operations/operation-tracker";
export { basisOf, writtenOf } from "./hosts/host/setup/credentials/host-credentials";
export { signInEnded, signInEntry } from "./hosts/host/setup/credentials/credential-sign-in";
export type { CredentialSignInState, SignInEntry, SignInOrigin } from "./hosts/host/setup/credentials/credential-sign-in";
export type { CredentialEdit, CredentialNeed, HostCredentialsState } from "./hosts/host/setup/credentials/host-credentials";
export { restartShown } from "./hosts/host/host-restart";
export type { HostRestartState, RestartNeed } from "./hosts/host/host-restart";
export { checkRun, repairAt, startChanged } from "./hosts/host/setup/first/bundle-setup";
export type { AvatarRead, BundleSetupState, CheckRun } from "./hosts/host/setup/first/bundle-setup";
export type { FlowStage, SetupFlow } from "./hosts/host/setup/edit/drafts";
export type { Reconnected } from "./hosts/host/connection/reconnect";

const ServicesContext = createContext<AppServices | null>(null);

/**
 * The runtime's services, for the screens below: they borrow them. The runtime is started here
 * (once: starting again waits for the same start) and never closed here: it lives as long as
 * its JS runtime does, so screens coming and going, this provider unmounting, or rendering
 * twice in development end nothing, on this device or on a Host.
 */
export function AppServicesProvider({ children, runtime }: { readonly children: ReactNode; readonly runtime: AppRuntime }) {
  useEffect(() => {
    // A start that fails ends what it began; the saved Hosts' snapshot says why.
    runtime.start().catch(() => undefined);
  }, [runtime]);
  return <ServicesContext.Provider value={runtime.services}>{children}</ServicesContext.Provider>;
}

export function useServices(): AppServices {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error("useServices needs an AppServicesProvider above it");
  return services;
}

/** The connection to the chosen Host, axis by axis; rendered again when it changes. */
export function useConnection(supervisor: BorrowedSupervisor): ConnectionState {
  const view = useSyncExternalStore(supervisor.subscribe, supervisor.snapshot, supervisor.snapshot);
  return connectionState(view);
}

/** Each Host's own connection (`ids`: the saved Hosts shown), axis by axis; rendered again when
 * any of them changes. */
export function useConnections(connections: BorrowedConnections, ids: readonly string[]): Readonly<Record<string, ConnectionState>> {
  const key = ids.join("\n");
  const kept = useRef<{ key: string; views: readonly ConnectionView[]; states: Record<string, ConnectionState> } | null>(null);
  const subscribe = useCallback(
    (listener: () => void) => {
      const offs = key.split("\n").filter(Boolean).map((id) => connections.of(id).subscribe(listener));
      return () => offs.forEach((off) => off());
    },
    [connections, key],
  );
  const snapshot = useCallback(() => {
    const shown = key.split("\n").filter(Boolean);
    const views = shown.map((id) => connections.of(id).snapshot());
    const last = kept.current;
    if (last !== null && last.key === key && last.views.every((view, at) => view === views[at])) return last.states;
    const states = Object.fromEntries(shown.map((id, at) => [id, connectionState(views[at]!)]));
    kept.current = { key, views, states };
    return states;
  }, [connections, key]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** This computer's Host, as the desktop application finds it. */
export function useLocalHost(localHost: BorrowedLocalHost): LocalHostStep {
  return useSyncExternalStore(localHost.subscribe, localHost.snapshot, localHost.snapshot);
}

/** A part of remote access switched where devices are invited (KD-63); rendered again on each
 * change. */
export function useSwitch(control: AccessSwitch): SwitchState {
  return useSyncExternalStore(control.subscribe, control.snapshot, control.snapshot);
}

/** What this network announces, while a page watches it (`nearby.watch`); rendered again on each
 * change. */
export function useNearby(nearby: BorrowedNearby): NearbyState {
  return useSyncExternalStore(nearby.subscribe, nearby.snapshot, nearby.snapshot);
}

/** The registry's current list, for a component; it renders again on each change. */
export function useHostRegistry(registry: BorrowedRegistry): RegistrySnapshot {
  return useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot);
}

/** The current pairing's step, and whether a new one waits for it; rendered again when either
 * changes. */
export function usePairing(pairing: BorrowedPairing): { step: PairingStep; queued: boolean } {
  const step = useSyncExternalStore(pairing.subscribe, pairing.snapshot, pairing.snapshot);
  const queued = useSyncExternalStore(pairing.subscribe, pairing.queued, pairing.queued);
  return { step, queued: queued !== null };
}

/** Devices & access of one Host, while its page shows it: read now and again while it is,
 * everything it began dropped when it leaves. */
export function useAccess(access: HostAccess): AccessState {
  useEffect(() => {
    access.start();
    return () => access.leave();
  }, [access]);
  return useSyncExternalStore(access.subscribe, access.snapshot, access.snapshot);
}

/** A Host's Avatar start and stop while its page is shown: what this App asked before taken up,
 * the waiting stopped (nothing canceled) when the page goes. */
/** What a page's own controller holds now (a Setup editor, a file, a repair), redrawn as it
 * changes. */
/** Reconnecting after a request the Host refused as it stopped or restarted, while the page shows
 * it (`refused`: which request, null when none; another, or none, starts anew): not asked yet
 * (`idle`), then as the checks of the Host begun after the person asked say, once one ended
 * (`reconnect.ts`). `reconnect` asks again (a check that ended without the Host waits anew);
 * `back` stops waiting, back to the refusal. */
export function useReconnect(connection: ConnectionView, onReconnect: () => void, refused: string | null): { readonly step: "idle" | Reconnected; readonly reconnect: () => void; readonly back: () => void } {
  const [kept, setKept] = useState<{ readonly refused: string; readonly mark: ReconnectMark } | null>(null);
  const mark = kept !== null && refused !== null && kept.refused === refused ? kept.mark : null;
  // Adjusted as it renders, from what it shows now: another request (or none) forgets the mark.
  if (kept !== null && mark === null) setKept(null);
  const reconnect = useCallback(() => {
    if (refused !== null) setKept({ refused, mark: markReconnect(connection) });
    onReconnect();
  }, [connection, onReconnect, refused]);
  const back = useCallback(() => setKept(null), []);
  return { step: mark === null ? "idle" : reconnectStep(mark, connection), reconnect, back };
}

export function useSnapshot<T>(store: { readonly subscribe: (listener: () => void) => () => void; readonly snapshot: () => T }): T {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

export function useAvatarControl(control: HostAvatar): AvatarControlState {
  useEffect(() => {
    control.start();
    return () => control.leave();
  }, [control]);
  return useSyncExternalStore(control.subscribe, control.snapshot, control.snapshot);
}

/** A Host's remote access while its page is shown: read now and again, left when it goes. */
export function useRemoteAccess(remote: HostRemoteAccess): RemoteAccessState {
  useEffect(() => {
    remote.start();
    return () => remote.leave();
  }, [remote]);
  return useSyncExternalStore(remote.subscribe, remote.snapshot, remote.snapshot);
}

/** This App's preferences (its language, chosen and saved); rendered again when they change. */
export function usePreferences(preferences: BorrowedPreferences): PreferencesSnapshot {
  return useSyncExternalStore(preferences.subscribe, preferences.snapshot, preferences.snapshot);
}

/** Where one Host's save-mode move stands; rendered again when it changes. */
export function useSaveMode(saveModes: BorrowedSaveModes, id: string): SaveModeStep {
  const read = useCallback(() => saveModes.of(id), [saveModes, id]);
  return useSyncExternalStore(saveModes.subscribe, read, read);
}
