import { useEffect, useMemo, useSyncExternalStore } from "react";

import { paths, useNavigate } from "../../components/shell/navigation";
import { hostWindowBridge } from "../../platform/desktop";
import { HostHomeScreen } from "../../screens/settings/hosts/host/access/window/home/HostHomeScreen";
import { HostHome } from "../../services/hosts/host/access/window/home/host-home";

/** The Host application's own page: its management service and the ways on from it. */
export default function HostAppPage() {
  const navigate = useNavigate();
  const bridge = useMemo(() => hostWindowBridge(), []);
  const home = useMemo(() => new HostHome(bridge), [bridge]);
  const step = useSyncExternalStore(home.subscribe, home.snapshot, home.snapshot);
  useEffect(() => {
    void home.load();
    return () => home.leave();
  }, [home]);
  return (
    <HostHomeScreen
      step={step}
      actions={home}
      onRecovery={() => navigate.replace(paths.hostRecovery)}
      onReview={() => navigate.replace(paths.hostRequest)}
      onClose={() => bridge?.close()}
    />
  );
}
