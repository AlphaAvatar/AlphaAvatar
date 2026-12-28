import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { paths, useNavigate } from "../../components/shell/navigation";
import { useText } from "../../i18n";
import { hostWindowBridge } from "../../platform/desktop";
import { HostRecoveryScreen } from "../../screens/settings/hosts/host/access/window/recovery/HostRecoveryScreen";
import { HostRecovery } from "../../services/hosts/host/access/window/recovery/host-recovery";

/** Devices & access in the Host application: recovering access on this computer. Opened from
 * the window's Access on this Mac (`next=remote`), once verified it offers going back there (that
 * page reads again); Review devices is always the devices. */
export default function HostRecoveryPage() {
  const { next } = useLocalSearchParams<{ next?: string }>();
  const navigate = useNavigate();
  const bridge = useMemo(() => hostWindowBridge(), []);
  const recovery = useMemo(() => new HostRecovery(bridge), [bridge]);
  const step = useSyncExternalStore(recovery.subscribe, recovery.snapshot, recovery.snapshot);
  const w = useText().hostWindow;
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    void bridge?.host().then((read) => shown && setName(read.name), () => undefined);
    return () => {
      shown = false;
      recovery.leave();
    };
  }, [bridge, recovery]);
  return (
    <HostRecoveryScreen
      step={step}
      actions={recovery}
      host={name ?? w.thisComputerName}
      onReview={() => navigate.replace(paths.hostRequest)}
      onDevices={(invite) => navigate.replace(invite ? paths.hostInvite : paths.hostDevicesList)}
      onReturn={next === "remote" ? () => navigate.replace(paths.hostRemoteAccess) : undefined}
      onHome={() => navigate.replace(paths.hostApp)}
      onClose={() => bridge?.close()}
    />
  );
}
