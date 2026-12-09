import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { PageHeading } from "../../components/content/blocks";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell } from "../../components/shell/shell";
import { hostWindowBridge, type HostWindowBridge } from "../../platform/desktop";
import { textOut } from "../../platform/share";
import { AccessScreen, type AccessFrame } from "../../screens/settings/hosts/host/access/devices/AccessScreen";
import { useNow } from "../../screens/settings/hosts/host/now";
import { HostAccess } from "../../services/access/host-access";
import { ownerPort } from "../../services/access/ports";
import { useAccess, useServices } from "../../services/react";

/** This computer's Host's devices, in its application's own window: read as its own user, a
 * protected review shown, and an invitation or a revocation sent, only while the system's
 * verification of whoever is at this computer lasts (verified here, or on the recovery page);
 * requests decided on the window's request page. The Host's name is the application's only while
 * it names the Host the page shows (`host_id`): another's is never put on this one. */
function OwnerAccess({ bridge, start }: { readonly bridge: HostWindowBridge; readonly start: "home" | "invite" }) {
  const navigate = useNavigate();
  const now = useNow(1000);
  const out = useMemo(() => textOut(), []);
  const { changes } = useServices();
  const access = useMemo(() => new HostAccess(ownerPort(bridge, changes.scope("owner"))), [bridge, changes]);
  const state = useAccess(access);
  // The window shown again: the verification is told again first (it may have ended while hidden).
  useEffect(() => bridge.shown(() => void access.load()), [bridge, access]);
  // The application's name for the Host, read again whenever the page shows another Host.
  const [read, setRead] = useState<{ readonly name: string; readonly hostId: string | null } | null>(null);
  const shownHost = state.hostId;
  useEffect(() => {
    let shown = true;
    void bridge.host().then((found) => shown && setRead({ name: found.name, hostId: found.hostId }), () => undefined);
    return () => {
      shown = false;
    };
  }, [bridge, shownHost]);
  const name = read !== null && shownHost !== null && read.hostId === shownHost ? read.name : "this computer's Host";
  const home = () => navigate.replace(paths.hostApp);
  const frame = ({ footer, children }: AccessFrame): ReactNode => (
    <Shell
      section="host_window"
      location={{ title: "AlphaAvatar Host / Devices & access", subtitle: `${name} · On this computer` }}
      leave={{ label: "Back to AlphaAvatar Host", icon: "back", onPress: home }}
      close={{ label: "Close", onPress: () => bridge.close() }}
      footer={footer}
    >
      {children}
    </Shell>
  );
  return (
    <AccessScreen
      state={state}
      access={access}
      host={name}
      now={now}
      out={out}
      frame={frame}
      start={start}
      onReview={(id) => navigate.replace(paths.hostRequestOf(id))}
      onRecover={() => navigate.replace(paths.hostRecovery)}
      onBack={home}
    />
  );
}

export default function HostDevicesPage() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const bridge = useMemo(() => hostWindowBridge(), []);
  if (bridge === null) {
    return (
      <Shell section="host_window" location={{ title: "AlphaAvatar Host / Devices & access" }}>
        <PageHeading eyebrow="This computer" title="Open AlphaAvatar on this computer" lead="This Host's devices are managed in the AlphaAvatar desktop app, which has the operating system verify whoever uses this computer. Nothing can be changed here." />
      </Shell>
    );
  }
  return <OwnerAccess bridge={bridge} start={view === "invite" ? "invite" : "home"} />;
}
