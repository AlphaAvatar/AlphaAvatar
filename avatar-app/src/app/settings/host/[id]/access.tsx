import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, type ReactNode } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { textOut } from "../../../../platform/share";
import { AccessScreen, type AccessFrame } from "../../../../screens/settings/hosts/host/access/devices/AccessScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { HostShell } from "../../../../screens/settings/shells";
import { HostAccess } from "../../../../services/hosts/host/access/host-access";
import { devicePort } from "../../../../services/hosts/host/access/ports";
import { AccessSwitch } from "../../../../services/hosts/host/access/remote/access-switch";
import type { HostEntry } from "../../../../services/hosts/host-registry";
import { useAccess, useServices, useSwitch } from "../../../../services/react";

/** A remote Host's Access, over this device's own connection to it (its supervisor in
 * the pool: choosing it to manage disconnects no other Host). Its access to this Host decides
 * what can be done, and the Host checks it again on every call. Changes sent from here are kept
 * under its saved entry, whatever page comes and goes. */
function RemoteAccess({ entry, problem, onRetry }: { readonly entry: HostEntry; readonly problem: string | null; readonly onRetry: () => void }) {
  const { connections, changes } = useServices();
  const navigate = useNavigate();
  const now = useNow(1000);
  const out = useMemo(() => textOut(), []);
  // One service per Host and its access here: another Host (its verified identity), or access
  // changed, is another page, read anew; nothing of the one before carried over.
  const { id, credential } = entry;
  const grant = `${entry.identity.hostId ?? ""} ${credential.deviceId ?? ""} ${credential.scopes.join(" ")}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `grant` stands for the credential read
  const port = useMemo(() => devicePort(entry, connections.of(id), changes.scope(id)), [changes, connections, id, grant]);
  const access = useMemo(() => new HostAccess(port), [port]);
  const state = useAccess(access);
  // Devices on this network, offered when an invitation reaches no other device (KD-63).
  const nearby = useMemo(() => new AccessSwitch(port, () => access.snapshot().hostId), [port, access]);
  const switched = useSwitch(nearby);
  // Read once here: the Host's remote connections said as read (and a change of them not known yet
  // taken up), again when an invitation reaches no other device.
  const unreachable = state.invite.step === "unreachable";
  // (Its Host is known once Access has read it: read then.)
  const hostId = state.hostId;
  useEffect(() => {
    if (hostId !== null) void nearby.load();
  }, [nearby, unreachable, hostId]);
  // No Back of its own: the page's path goes up to the Host's Overview, and from a view of its
  // own (a request, a device, the invitation) to its list.
  const frame = ({ inner, up, parent, home, footer, children }: AccessFrame): ReactNode => (
    <HostShell entry={entry} page="access" inner={inner} up={up} parent={parent} home={home} problem={problem} onRetry={onRetry} footer={footer}>
      {children}
    </HostShell>
  );
  return (
    <AccessScreen
      state={state}
      access={access}
      host={entry.name}
      now={now}
      out={out}
      frame={frame}
      onConnection={() => navigate.replace(paths.hostConnection(id))}
      onRemote={(view) => navigate.go(paths.hostRemote(id, view))}
      onHosts={() => navigate.replace(paths.hosts)}
      nearby={{ state: switched, allow: () => void nearby.set("nearby", true), check: () => void nearby.checkOriginal(), reload: () => void nearby.load() }}
    />
  );
}

export default function HostAccessPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigate = useNavigate();
  const { localHost } = useServices();
  const managed = useManagedHost(id);
  const local = managed.entry?.local === true;
  // This computer's Host is managed in the application's own window, never from here.
  useEffect(() => {
    if (!local) return;
    void localHost.devicesAndAccess();
    navigate.replace(paths.host(id));
  }, [id, local, localHost, navigate]);
  if (managed.entry === null || local) return <HostMissing list={managed.list} />;
  return <RemoteAccess key={managed.entry.id} entry={managed.entry} problem={managed.problem} onRetry={managed.retry} />;
}
