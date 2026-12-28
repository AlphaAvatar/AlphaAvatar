import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { PageHeading } from "../../components/content/blocks";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell } from "../../components/shell/shell";
import { useText } from "../../i18n";
import { hostWindowBridge, type HostWindowBridge } from "../../platform/desktop";
import { useNow } from "../../screens/settings/hosts/host/now";
import { HostRemoteScreen, type HostRemoteFrame } from "../../screens/settings/hosts/host/access/window/remote/HostRemoteScreen";
import { ownerPort } from "../../services/hosts/host/access/ports";
import { AccessSwitch } from "../../services/hosts/host/access/remote/access-switch";
import { useServices } from "../../services/react";

/** Access on this Mac: this computer's Host's remote access, in its application's own window
 * (KD-63 K5): read and changed as its own user through the window's bridge, only while the
 * system's verification of whoever is at this computer lasts (a change verifies first when none
 * does), its changes kept under the window's own scope. The Host's name is the application's only
 * while it names the Host read (`host_id`). */
function OwnerRemote({ bridge }: { readonly bridge: HostWindowBridge }) {
  const navigate = useNavigate();
  const w = useText().hostWindow;
  const o = useText().remote.owner;
  const now = useNow(1000);
  const { changes } = useServices();
  const port = useMemo(() => ownerPort(bridge, changes.scope("owner")), [bridge, changes]);
  const [read, setRead] = useState<{ readonly name: string; readonly hostId: string | null } | null>(null);
  // A change verifies whoever is at this computer first, unless a verification lasts already.
  const verify = useMemo(
    () => async () => {
      const session = await bridge.session().catch(() => null);
      return session?.state === "verified" ? ("verified" as const) : bridge.verify();
    },
    [bridge],
  );
  const remote = useMemo(() => new AccessSwitch(port, () => read?.hostId ?? null, { verify }), [port, read, verify]);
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
  // One back at the top: from a setting's own page to the list, from the list to Access.
  const frame = ({ inner, up, footer, children }: HostRemoteFrame): ReactNode => (
    <Shell
      section="host_window"
      location={{ title: `${w.hostApp} / ${inner ?? o.title}`, subtitle: w.onThisComputer(name) }}
      leave={up === undefined ? { label: o.back, icon: "back", onPress: () => navigate.replace(paths.hostDevices) } : { label: o.title, icon: "back", onPress: up }}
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
