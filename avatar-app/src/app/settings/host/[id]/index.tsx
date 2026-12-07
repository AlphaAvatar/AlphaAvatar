import { useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { HostOverviewScreen } from "../../../../screens/settings/hosts/host/overview/HostOverviewScreen";
import { useServices } from "../../../../services/react";

export default function HostOverview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor, pairing, localHost } = useServices();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const now = useNow();
  if (managed.entry === null || managed.connection === null) return <HostMissing list={managed.list} />;
  const entryId = managed.entry.id;
  return (
    <HostOverviewScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      web={Platform.OS === "web"}
      problem={managed.problem}
      onRetry={managed.retry}
      onRefresh={supervisor.refresh.bind(supervisor)}
      onContinuePairing={() => {
        void pairing.resume(entryId);
        navigate.go(paths.pair());
      }}
      onDevicesAndAccess={() => void localHost.devicesAndAccess()}
    />
  );
}
