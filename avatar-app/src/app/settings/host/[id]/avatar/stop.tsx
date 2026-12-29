/**
 * Reviewing a stop of a saved Host's Avatar before anything is sent; confirmed, it is asked
 * once (written down first), and the Avatar page follows what the Host answers.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { AvatarReviewScreen } from "../../../../../screens/settings/hosts/host/avatar/AvatarScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { avatarControl } from "../../../../../services/hosts/host/avatar/avatar-control";
import { useAvatarControl, useServices } from "../../../../../services/react";

export default function HostAvatarStop() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} />;
}

function Shown({ managed }: { readonly managed: ReturnType<typeof useManagedHost> }) {
  const entry = managed.entry!;
  const connection = managed.connection!;
  const services = useServices();
  const { client, localHost } = services;
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const control = useMemo(() => avatarControl(entry, services), [entry.id, entry.credential.generation, services]);
  const state = useAvatarControl(control);
  const back = () => navigate.replace(paths.hostAvatar(entry.id));
  // Sent and answered (or taken up from before): followed on the Avatar page, which reads it back;
  // leaving here stops only this page's waiting. A refusal stays here, said where it was asked.
  const away = state.step === "accepted" || state.step === "unknown" || state.step === "ended" || state.step === "storage";
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when what was asked is answered
  useEffect(() => (away ? back() : undefined), [away]);
  return (
    <AvatarReviewScreen
      entry={entry}
      connection={connection}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void localHost.devicesAndAccess()}
      change="stop"
      control={state}
      onKeep={back}
      onDone={() => void control.done().then(back)}
      onReview={() => void control.done()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onConfirm={() => {
        // The run as reviewed: another run started meanwhile is never stopped by it.
        const run = connection.avatar.freshness === "unknown" ? null : connection.avatar.value.run;
        if (run !== null) void control.ask("stop", { run: run.id });
      }}
    />
  );
}
