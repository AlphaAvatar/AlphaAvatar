import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { PageHeading } from "../../components/content/blocks";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell } from "../../components/shell/shell";
import { useText } from "../../i18n";
import { hostWindowBridge, type HostWindowBridge } from "../../platform/desktop";
import { useNow } from "../../screens/settings/hosts/host/now";
import { HostRemoteScreen, type HostRemoteFrame } from "../../screens/settings/hosts/host/access/window/remote/HostRemoteScreen";
import { ownerPort } from "../../services/access/ports";
import { AccessSwitch } from "../../services/access/remote/access-switch";
import { useServices } from "../../services/react";

/** This computer's Host's remote access, in its application's own window (KD-63 K5): read and
 * changed as its own user through the window's bridge, only while the system's verification of
 * whoever is at this computer lasts, its changes kept under the window's own scope. The Host's
 * name is the application's only while it names the Host read (`host_id`). */
function OwnerRemote({ bridge }: { readonly bridge: HostWindowBridge }) {
  const navigate = useNavigate();
  const w = useText().hostWindow;
  const o = useText().remote.owner;
  const now = useNow(1000);
  const { changes } = useServices();
  const port = useMemo(() => ownerPort(bridge, changes.scope("owner")), [bridge, changes]);
  const [read, setRead] = useState<{ readonly name: string; readonly hostId: string | null } | null>(null);
  const remote = useMemo(() => new AccessSwitch(port, () => read?.hostId ?? null), [port, read]);
  const state = useSyncExternalStore(remote.subscribe, remote.snapshot, remote.snapshot);
  useEffect(() => {
    let shown = true;
    void bridge.host().then((found) => shown && setRead({ name: found.name, hostId: found.hostId }), () => undefined);
    return () => {
      shown = false;
    };
  }, [bridge]);
  // Read while shown, again when the window is shown after being hidden.
  useEffect(() => (read?.hostId ? remote.watch() : undefined), [remote, read]);
  useEffect(() => bridge.shown(() => void remote.load()), [bridge, remote]);
  const name = read?.name ?? w.unnamedHost;
  const frame = ({ footer, children }: HostRemoteFrame): ReactNode => (
    <Shell
      section="host_window"
      location={{ title: `${w.hostApp} / ${o.title}`, subtitle: w.onThisComputer(name) }}
      leave={{ label: o.back, icon: "back", onPress: () => navigate.replace(paths.hostDevices) }}
      close={{ label: w.close, onPress: () => bridge.close() }}
      footer={footer}
    >
      {children}
    </Shell>
  );
  return <HostRemoteScreen state={state} actions={remote} host={name} now={now} onVerify={() => navigate.replace(paths.hostRecoveryForRemote)} frame={frame} />;
}

export default function HostRemotePage() {
  const bridge = useMemo(() => hostWindowBridge(), []);
  const w = useText().hostWindow;
  if (bridge === null) {
    return (
      <Shell section="host_window" location={{ title: w.accessTitle }}>
        <PageHeading eyebrow={w.thisComputer} title={w.openHere} lead={w.accessUnavailable} />
      </Shell>
    );
  }
  return <OwnerRemote bridge={bridge} />;
}
