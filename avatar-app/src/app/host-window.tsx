import { useEffect, useMemo, useSyncExternalStore } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { hostWindowBridge } from "../platform/host-window";
import { HostWindowScreen } from "../screens/onboarding/pairing/host-window/HostWindowScreen";
import { HostWindow } from "../services/pairing/host-window";

/**
 * The Host's local authorization window: opened by the Host's own application, which gives its
 * page the bridge. Anywhere else (any browser, the native App) there is none, and the page decides
 * nothing. Each page shown has its own window service, left with the page: a result that arrives
 * after it is shown on no other.
 */
export default function HostWindowPage() {
  const navigate = useNavigate();
  const window = useMemo(() => new HostWindow(hostWindowBridge()), []);
  const step = useSyncExternalStore(window.subscribe, window.snapshot, window.snapshot);
  useEffect(() => {
    void window.load();
    return () => window.leave();
  }, [window]);
  return <HostWindowScreen step={step} actions={window} onOpenApp={() => navigate.replace(paths.welcome)} />;
}
