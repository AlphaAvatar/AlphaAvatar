/**
 * Reviewing a start of a saved Host's Avatar before anything is sent; confirmed, it is asked
 * once (written down first), and the Avatar page follows what the Host answers.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { AvatarReviewScreen, startInput } from "../../../../../screens/settings/hosts/host/avatar/AvatarScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { avatarControl } from "../../../../../services/hosts/host/avatar/avatar-control";
import { restartNeed } from "../../../../../services/hosts/host/host-restart";
import { useAvatarControl, useServices, useSnapshot } from "../../../../../services/react";

export default function HostAvatarStart() {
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
  // A Host that must restart to use what was installed never starts the Avatar before it does:
  // its restart is reviewed instead. Until it is read not needed (being read, or not read), the
  // start waits; the Host refuses one too (`restart_required`), whoever asks.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const reader = useMemo(() => restartNeed(entry, services), [entry.id, entry.credential.generation, services]);
  const need = useSnapshot(reader);
  useEffect(() => {
    void reader.read();
    return () => reader.leave();
  }, [reader]);
  const needed = need.state === "read" && need.needed;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the restart is known needed
  useEffect(() => (needed && state.step === "idle" ? navigate.replace(paths.hostRestart(entry.id)) : undefined), [needed]);
  const held = need.state === "failed" ? { state: "failed" as const, onRead: () => void reader.read() } : need.state === "reading" || needed ? { state: "reading" as const } : null;
  return (
    <AvatarReviewScreen
      entry={entry}
      connection={connection}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void localHost.devicesAndAccess()}
      change="start"
      control={state}
      held={held}
      onKeep={back}
      onDone={() => void control.done().then(back)}
      onReview={() => {
        // Reviewed again only once the environment is read again (whether a restart is needed).
        void control.done();
        void reader.read();
      }}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onConfirm={() => {
        // The bundle as reviewed, named and bound to its revision: one saved after, even once the
        // Host accepted the start, fails it before anything runs.
        const input = startInput(connection);
        if (input.kind === "ready" && need.state === "read" && !need.needed) void control.ask("start", { target: input.name, revision: input.revision });
      }}
    />
  );
}
