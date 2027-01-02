import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { RelayPermissionScreen } from "../../../../screens/settings/hosts/host/access/relay/RelayPermissionScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { HostRemoteAccess } from "../../../../services/hosts/host/access/remote/remote-access";
import type { ConnectionState } from "../../../../services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../../../services/hosts/host-registry";
import { useRemoteAccess, useServices } from "../../../../services/react";

/** This device's relay use for a saved Host (KD-63), opened from its Connection details or its
 * Remote access, and Back to the one it came from (Remote access when opened directly). Its choice
 * is saved on this device only, nothing sent to the Host; the Host's relay service is said as the
 * Host's status says it, read over this device's own connection like Remote access reads it. */
function RelayUsePage({ entry, connection, problem, onRetry, from }: { readonly entry: HostEntry; readonly connection: ConnectionState; readonly problem: string | null; readonly onRetry: () => void; readonly from: "connection" | "remote" }) {
  const { registry, client, connections, evidence } = useServices();
  const navigate = useNavigate();
  const now = useNow();
  const { id } = entry;
  const remote = useMemo(
    () => new HostRemoteAccess(() => registry.snapshot().hosts.find((host) => host.id === id) ?? entry, connections.of(id), evidence, { device: client.deviceName, browser: client.kind === "browser" }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the saved Host is read each time it is asked
    [client, connections, evidence, id, registry],
  );
  const state = useRemoteAccess(remote);
  return (
    <RelayPermissionScreen
      entry={entry}
      connection={connection}
      status={state.status}
      now={now}
      client={client}
      page={from === "connection" ? "connection" : "access"}
      problem={problem}
      onRetry={onRetry}
      onAllow={async (allowed) => {
        await registry.allowRelay(id, allowed);
      }}
      onUp={() => navigate.replace(from === "connection" ? paths.hostConnection(id) : paths.hostRemote(id, "other"))}
    />
  );
}

export default function HostRelayUse() {
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const local = managed.entry?.local === true;
  // This computer's Host is reached by the application's link, never through a relay: back where
  // this page was opened from (its Connection, or its remote access, in the application's window).
  useEffect(() => {
    if (local) navigate.replace(from === "connection" ? paths.hostConnection(id) : paths.hostRemote(id));
  }, [from, id, local, navigate]);
  if (managed.entry === null || managed.connection === null || local) return <HostMissing list={managed.list} />;
  return <RelayUsePage key={managed.entry.id} entry={managed.entry} connection={managed.connection} problem={managed.problem} onRetry={managed.retry} from={from === "connection" ? "connection" : "remote"} />;
}
