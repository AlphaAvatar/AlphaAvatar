/**
 * A saved Host's Avatar: its state as its connection reads it, and the start or stop this App
 * asked of it, taken up when the page is shown again; leaving stops only the waiting.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { AvatarScreen } from "../../../../../screens/settings/hosts/host/avatar/AvatarScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { avatarControl } from "../../../../../services/hosts/host/avatar/avatar-control";
import { useAvatarControl, useServices } from "../../../../../services/react";

export default function HostAvatar() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} />;
}

function Shown({ managed }: { readonly managed: ReturnType<typeof useManagedHost> }) {
  const entry = managed.entry!;
  const services = useServices();
  const { client, localHost } = services;
  const navigate = useNavigate();
  const now = useNow();
  // One control per saved Host and its credential: another is another page.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const control = useMemo(() => avatarControl(entry, services), [entry.id, entry.credential.generation, services]);
  const state = useAvatarControl(control);
  // Not read back (or followed) for want of the connection: read again each time it reaches the
  // Host, as reading sends nothing; asking again stays the Host's record's to prove.
  const reached = managed.connection!.link.state === "reachable" ? managed.connection!.link.lastReachableAt : null;
  const waiting = (state.step === "unknown" && state.why === "unreadable") || (state.step === "accepted" && state.stale) || state.step === "storage";
  useEffect(() => {
    if (reached !== null && waiting) void control.check();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per time the connection reaches it
  }, [reached, control]);
  return (
    <AvatarScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void localHost.devicesAndAccess()}
      control={state}
      onCheck={() => void control.check()}
      onDone={() => void control.done()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onReviewStart={() => {
        // After a failure shown: let it go first; one this device could not let go stays shown.
        void control.done().then(() => (control.snapshot().step === "idle" ? navigate.replace(paths.hostAvatarStart(entry.id)) : undefined));
      }}
      onReviewStop={() => navigate.replace(paths.hostAvatarStop(entry.id))}
      onSetup={() => navigate.replace(paths.hostSetup(entry.id))}
    />
  );
}
