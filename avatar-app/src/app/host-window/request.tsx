import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { paths, useNavigate } from "../../components/shell/navigation";
import { useText } from "../../i18n";
import { hostWindowBridge, type HostInfo } from "../../platform/desktop";
import { HostRequestScreen } from "../../screens/settings/hosts/host/access/window/request/HostRequestScreen";
import { HostWindow } from "../../services/hosts/host/access/window/host-window";

/**
 * The Host's local authorization window: opened by the Host's own application, which gives its
 * page the bridge. Anywhere else (any browser, the native App) there is none, and the page decides
 * nothing. Each page shown has its own window service, left with the page: a decision it began is
 * the native side's, which a page shown again takes up; a result that arrives after it left is
 * shown on no other. Opened for a request Devices & access lists (`?request=`), it shows that one,
 * and goes back there.
 */
export default function HostRequestPage() {
  const navigate = useNavigate();
  const w = useText().hostWindow;
  const { request } = useLocalSearchParams<{ request?: string }>();
  const focus = request ?? null;
  const bridge = useMemo(() => hostWindowBridge(), []);
  const window = useMemo(() => new HostWindow(bridge, { focus }), [bridge, focus]);
  const step = useSyncExternalStore(window.subscribe, window.snapshot, window.snapshot);
  // The request's own Host, set with each step shown; the application's name for it is read again
  // whenever that changes, and used only when it names the same Host.
  const target = window.target();
  const [host, setHost] = useState<HostInfo | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    void window.load();
    return () => window.leave();
  }, [window]);
  useEffect(() => {
    let shown = true;
    void bridge?.host().then((read) => shown && setHost(read), () => undefined);
    return () => {
      shown = false;
    };
  }, [bridge, target, asked]);
  const home = focus === null ? { label: w.backToHost, path: paths.hostApp } : { label: w.backToAccess, path: paths.hostDevices };
  return (
    <HostRequestScreen
      step={step}
      actions={window}
      host={host}
      target={target}
      onCheckAgain={() => {
        // Everything the page decides by, read again: a decision held first, then the request
        // and the Host it is from; and the application's name for this computer's Host.
        void window.load();
        setAsked((count) => count + 1);
      }}
      onOpenApp={() => navigate.replace(paths.welcome)}
      onDevices={bridge === null ? undefined : () => navigate.replace(paths.hostDevicesList)}
      home={bridge === null ? undefined : { label: home.label, onPress: () => navigate.replace(home.path) }}
    />
  );
}
