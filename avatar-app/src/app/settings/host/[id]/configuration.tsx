import { useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { HostConfigurationScreen } from "../../../../screens/settings/host/configuration/HostConfigurationScreen";
import { HostMissing } from "../../../../screens/settings/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/host/managed";
import { useNow } from "../../../../screens/settings/host/now";
import { useServices } from "../../../../services/react";

export default function HostConfiguration() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor } = useServices();
  const managed = useManagedHost(id);
  const now = useNow();
  if (managed.entry === null || managed.connection === null) return <HostMissing loading={managed.list.state !== "ready" && managed.list.state !== "failed"} />;
  return (
    <HostConfigurationScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      web={Platform.OS === "web"}
      problem={managed.problem}
      onRefresh={supervisor.refresh.bind(supervisor)}
    />
  );
}
