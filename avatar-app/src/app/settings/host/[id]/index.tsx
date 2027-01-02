import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { HostOverviewScreen } from "../../../../screens/settings/hosts/host/overview/HostOverviewScreen";
import { hostRestart } from "../../../../services/hosts/host/host-restart";
import type { HostEntry } from "../../../../services/hosts/host-registry";
import { restartShown, useServices, useSnapshot } from "../../../../services/react";

export default function HostOverview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const managed = useManagedHost(id);
  if (managed.entry === null || managed.connection === null) return <HostMissing list={managed.list} />;
  return <Shown managed={managed} entry={managed.entry} />;
}

function Shown({ managed, entry }: { readonly managed: ReturnType<typeof useManagedHost>; readonly entry: HostEntry }) {
  const services = useServices();
  const { pairing, client } = services;
  const navigate = useNavigate();
  const now = useNow();
  // A restart asked from this device and not confirmed back: shown as such, never the last reading.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const restart = useMemo(() => hostRestart(entry, services), [entry.id, entry.credential.generation, services]);
  const restarting = useSnapshot(restart);
  useEffect(() => {
    restart.start();
    return () => restart.leave();
  }, [restart]);
  return (
    <HostOverviewScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      restart={restartShown(restarting)}
      onContinuePairing={() => {
        void pairing.resume(entry.id);
        navigate.go(paths.pair());
      }}
      onDevicesAndAccess={() => navigate.replace(paths.hostAccess(entry.id))}
    />
  );
}
