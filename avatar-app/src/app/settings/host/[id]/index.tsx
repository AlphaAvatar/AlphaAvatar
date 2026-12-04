import { useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostMissing } from "../../../../screens/settings/host/HostMissing";
import { HostOverviewScreen } from "../../../../screens/settings/host/overview/HostOverviewScreen";
import { useManagedHost } from "../../../../screens/settings/host/managed";
import { useNow } from "../../../../screens/settings/host/now";
import { useServices } from "../../../../services/react";

export default function HostOverview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor, pairing } = useServices();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const now = useNow();
  if (managed.entry === null || managed.connection === null) return <HostMissing loading={managed.list.state !== "ready" && managed.list.state !== "failed"} />;
  const entryId = managed.entry.id;
  return (
    <HostOverviewScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      web={Platform.OS === "web"}
      problem={managed.problem}
      onRefresh={supervisor.refresh.bind(supervisor)}
      onContinuePairing={() => {
        void pairing.resume(entryId);
        navigate.go(paths.pair());
      }}
    />
  );
}
