/**
 * Restarting a saved Host from the App: what it stops said and confirmed first, asked once, then
 * the same Host followed until it runs what was installed; starting the Avatar is its own step.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { RestartScreen } from "../../../../screens/settings/hosts/host/RestartScreen";
import { useServices, useSnapshot } from "../../../../services/react";
import { hostRestart } from "../../../../services/hosts/host/host-restart";

export default function HostRestart() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} />;
}

function Shown({ managed }: { readonly managed: ReturnType<typeof useManagedHost> }) {
  const entry = managed.entry!;
  const connection = managed.connection!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const restart = useMemo(() => hostRestart(entry, services), [entry.id, entry.credential.generation, services]);
  const state = useSnapshot(restart);
  const [needed, setNeeded] = useState<boolean | null>(null);
  useEffect(() => {
    restart.start();
    const reading = new AbortController();
    services.connections
      .of(entry.id)
      .operate((client, signal) => client.setupParts({ signal }), { signal: reading.signal })
      .then(
        (parts) => setNeeded(parts.environment?.restart_required ?? false),
        () => setNeeded(null),
      );
    return () => {
      reading.abort();
      restart.leave();
    };
  }, [restart, services, entry.id]);
  const avatar = connection.avatar;
  const active = avatar.freshness !== "unknown" && (avatar.value.state === "running" || avatar.value.state === "starting" || avatar.value.state === "stopping");
  return (
    <RestartScreen
      entry={entry}
      connection={connection}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      state={state}
      needed={needed}
      avatarActive={active}
      onRestart={() => void restart.ask({ stopAvatar: active })}
      onCheck={() => {
        services.connections.of(entry.id).refresh();
        void restart.check();
      }}
      onRecheck={() => restart.recheck()}
      onDone={() => {
        void restart.done();
        navigate.replace(paths.hostSetup(entry.id));
      }}
      onStart={() => {
        void restart.done();
        navigate.replace(paths.hostAvatarStart(entry.id));
      }}
      onBack={() => navigate.replace(paths.hostSetup(entry.id))}
    />
  );
}
