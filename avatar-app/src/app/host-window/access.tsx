import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { PageHeading } from "../../components/content/blocks";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell } from "../../components/shell/shell";
import { useText } from "../../i18n";
import { hostWindowBridge, type HostWindowBridge } from "../../platform/desktop";
import { textOut } from "../../platform/share";
import { AccessScreen, type AccessFrame } from "../../screens/settings/hosts/host/access/devices/AccessScreen";
import { useNow } from "../../screens/settings/hosts/host/now";
import { HostAccess } from "../../services/hosts/host/access/host-access";
import { ownerPort } from "../../services/hosts/host/access/ports";
import { AccessSwitch } from "../../services/hosts/host/access/remote/access-switch";
import { useAccess, useServices, useSwitch } from "../../services/react";

/** This computer's Host's devices, in its application's own window: read as its own user, a
 * protected review shown, and an invitation or a revocation sent, only while the system's
 * verification of whoever is at this computer lasts (verified here, or on the recovery page);
 * requests decided on the window's request page. The Host's name is the application's only while
 * it names the Host the page shows (`host_id`): another's is never put on this one. */
function OwnerAccess({ bridge, start }: { readonly bridge: HostWindowBridge; readonly start: "home" | "invite" | "devices" }) {
  const navigate = useNavigate();
  const w = useText().hostWindow;
  const now = useNow(1000);
  const out = useMemo(() => textOut(), []);
  const { changes } = useServices();
  const port = useMemo(() => ownerPort(bridge, changes.scope("owner")), [bridge, changes]);
  const access = useMemo(() => new HostAccess(port), [port]);
  const state = useAccess(access);
  // Devices on this network, offered when an invitation reaches no other device (KD-63): this
  // computer's Host, its owner verified, as the window's other changes.
  const nearby = useMemo(() => new AccessSwitch(port, () => access.snapshot().hostId), [port, access]);
  const switched = useSwitch(nearby);
  const unreachable = state.invite.step === "unreachable";
  useEffect(() => {
    if (unreachable) void nearby.load();
  }, [nearby, unreachable]);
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
  const name = read !== null && shownHost !== null && read.hostId === shownHost ? read.name : w.unnamedHost;
  const home = () => navigate.replace(paths.hostApp);
  // One back at the top: from a view of the page's own to its list, from the list to the Host
  // application's page.
  // Back named for where it goes: a view of Access's own, or Access itself.
  const frame = ({ inner, up, parent, footer, children }: AccessFrame): ReactNode => (
    <Shell
      section="host_window"
      location={{ title: inner === undefined ? w.accessTitle : `${w.hostApp} / ${inner}`, subtitle: w.onThisComputer(name) }}
      leave={up === undefined ? { label: w.backToHost, icon: "back", onPress: home } : { label: parent ?? w.backToAccess, icon: "back", onPress: up }}
      close={{ label: w.close, onPress: () => bridge.close() }}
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
      onRemote={() => navigate.replace(paths.hostRemoteAccess)}
      nearby={{ state: switched, allow: () => void nearby.set("nearby", true), check: () => void nearby.checkOriginal(), reload: () => void nearby.load() }}
    />
  );
}

export default function HostDevicesPage() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const bridge = useMemo(() => hostWindowBridge(), []);
  const w = useText().hostWindow;
  if (bridge === null) {
    return (
      <Shell section="host_window" location={{ title: w.accessTitle }}>
        <PageHeading eyebrow={w.thisComputer} title={w.openHere} lead={w.accessUnavailable} />
      </Shell>
    );
  }
  return <OwnerAccess bridge={bridge} start={view === "invite" ? "invite" : view === "devices" ? "devices" : "home"} />;
}
