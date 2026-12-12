import { useLocalSearchParams } from "expo-router";

import { HostSetupScreen } from "../../../../screens/settings/hosts/host/setup/HostSetupScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { useServices } from "../../../../services/react";

export default function HostSetup() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor, client, localHost } = useServices();
  const managed = useManagedHost(id);
  const now = useNow();
  if (managed.entry === null || managed.connection === null) return <HostMissing list={managed.list} />;
  return (
    <HostSetupScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onRefresh={supervisor.refresh.bind(supervisor)}
      onDevicesAndAccess={() => void localHost.devicesAndAccess()}
    />
  );
}
