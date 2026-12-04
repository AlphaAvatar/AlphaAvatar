import { useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { HostConnectionScreen } from "../../../../screens/settings/host/connection/HostConnectionScreen";
import { HostMissing } from "../../../../screens/settings/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/host/managed";
import { useNow } from "../../../../screens/settings/host/now";
import { useServices } from "../../../../services/react";

export default function HostConnection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor, registry } = useServices();
  const managed = useManagedHost(id);
  const now = useNow();
  if (managed.entry === null || managed.connection === null) return <HostMissing loading={managed.list.state !== "ready" && managed.list.state !== "failed"} />;
  return (
    <HostConnectionScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      web={Platform.OS === "web"}
      problem={managed.problem}
      onRefresh={supervisor.refresh.bind(supervisor)}
      onForget={() => registry.forget(id)}
      onAddRoute={async (address) => {
        await registry.addRoute(id, address);
      }}
      onRemoveRoute={async (address) => {
        await registry.removeRoute(id, address);
      }}
    />
  );
}
