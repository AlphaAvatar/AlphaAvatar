import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, type ReactNode } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { RemoteAccessScreen, type RemoteFrame, type RemoteView } from "../../../../screens/settings/hosts/host/access/remote/RemoteAccessScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { HostShell } from "../../../../screens/settings/shells";
import { HostRemoteAccess } from "../../../../services/hosts/host/access/remote/remote-access";
import type { ConnectionState } from "../../../../services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../../../services/hosts/host-registry";
import { useRemoteAccess, useServices } from "../../../../services/react";

/** A remote Host's Remote access, over this device's own connection to it (its supervisor in the
 * pool). Read by any paired device; changed by one holding `pair`, which the Host checks again.
 * A change sent from here is kept under its saved entry, whatever page comes and goes. */
function RemotePage({ entry, connection, problem, onRetry, start }: { readonly entry: HostEntry; readonly connection: ConnectionState; readonly problem: string | null; readonly onRetry: () => void; readonly start: RemoteView }) {
  const { connections, changes, evidence, client, registry } = useServices();
  const navigate = useNavigate();
  const now = useNow(1000);
  const { id, credential } = entry;
  const grant = `${credential.deviceId ?? ""} ${credential.scopes.join(" ")}`;
  const remote = useMemo(
    // The saved Host as it is now, each time it is asked: its routes follow its documents.
    () => new HostRemoteAccess(() => registry.snapshot().hosts.find((host) => host.id === id) ?? entry, connections.of(id), changes.scope(id), evidence, { device: client.deviceName, browser: client.kind === "browser" }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `grant` stands for the credential read
    [changes, client, connections, evidence, id, grant, registry],
  );
  const state = useRemoteAccess(remote);
  // Up from the page goes to Access; from Connection facts, back to the page.
  const frame = ({ inner, up, parent, footer, children }: RemoteFrame): ReactNode => (
    <HostShell entry={entry} page="access" inner={inner} up={up ?? (() => navigate.replace(paths.hostAccess(id)))} parent={parent} problem={problem} onRetry={onRetry} footer={footer}>
      {children}
    </HostShell>
  );
  // Opened on the Host's relay service from Access: Back from it returns there.
  const exit = start === "relay" ? () => navigate.replace(paths.hostAccess(id)) : undefined;
  return <RemoteAccessScreen entry={entry} state={state} remote={remote} connection={connection} now={now} frame={frame} onRelayUse={() => navigate.replace(paths.hostRelay(id, "remote"))} start={start} onExit={exit} />;
}

export default function HostRemoteAccessPage() {
  const { id, view } = useLocalSearchParams<{ id: string; view?: string }>();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const local = managed.entry?.local === true;
  // This computer's Host is managed in the application's own window, never from here.
  useEffect(() => {
    if (local) navigate.replace(paths.host(id));
  }, [id, local, navigate]);
  if (managed.entry === null || managed.connection === null || local) return <HostMissing list={managed.list} />;
  return <RemotePage key={managed.entry.id} entry={managed.entry} connection={managed.connection} problem={managed.problem} onRetry={managed.retry} start={view === "relay" || view === "other" ? view : "main"} />;
}
