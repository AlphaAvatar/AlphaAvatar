import { useLocalSearchParams } from "expo-router";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostConnectionScreen } from "../../../../screens/settings/hosts/host/overview/connection/HostConnectionScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost, useStillShowing } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { useServices } from "../../../../services/react";

export default function HostConnection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor, registry, client, localHost } = useServices();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const showing = useStillShowing(id);
  const now = useNow();
  if (managed.entry === null || managed.connection === null) return <HostMissing list={managed.list} />;
  return (
    <HostConnectionScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onRefresh={supervisor.refresh.bind(supervisor)}
      onDevicesAndAccess={() => void localHost.devicesAndAccess()}
      onConnected={async (connected) => {
        await registry.setConnected(id, connected);
      }}
      onSaveMode={client.sessionSecrets && !managed.entry.local ? () => navigate.replace(paths.hostSaveMode(id)) : undefined}
      onForget={async () => {
        // Forgetting, once admitted, ends; going on to the Hosts is this page's only while it
        // still shows this Host (it does, saying it is gone, unless left meanwhile).
        await registry.forget(id);
        if (showing(id)) navigate.replace(paths.hosts);
      }}
      onAddRoute={async (address) => {
        await registry.addRoute(id, address);
      }}
      onRemoveRoute={async (address) => {
        await registry.removeRoute(id, address);
      }}
    />
  );
}
