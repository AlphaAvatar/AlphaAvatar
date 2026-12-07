import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { paths, useNavigate } from "../../components/shell/navigation";
import { hostWindowBridge, type HostInfo } from "../../platform/desktop";
import { HostRequestScreen } from "../../screens/settings/hosts/host/access/request/HostRequestScreen";
import { HostWindow } from "../../services/pairing/host-window";

/**
 * The Host's local authorization window: opened by the Host's own application, which gives its
 * page the bridge. Anywhere else (any browser, the native App) there is none, and the page decides
 * nothing. Each page shown has its own window service, left with the page: a decision it began is
 * the native side's, which a page shown again takes up; a result that arrives after it left is
 * shown on no other.
 */
export default function HostRequestPage() {
  const navigate = useNavigate();
  const bridge = useMemo(() => hostWindowBridge(), []);
  const window = useMemo(() => new HostWindow(bridge), [bridge]);
  const step = useSyncExternalStore(window.subscribe, window.snapshot, window.snapshot);
  const [host, setHost] = useState<HostInfo | null>(null);
  useEffect(() => {
    void window.load();
    let shown = true;
    void bridge?.host().then((read) => shown && setHost(read), () => undefined);
    return () => {
      shown = false;
      window.leave();
    };
  }, [bridge, window]);
  return <HostRequestScreen step={step} actions={window} host={host} onOpenApp={() => navigate.replace(paths.welcome)} onHome={bridge === null ? undefined : () => navigate.replace(paths.hostApp)} />;
}
