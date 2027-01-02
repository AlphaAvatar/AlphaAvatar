import { useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostConnectionScreen, LocalRecordRemoved } from "../../../../screens/settings/hosts/host/overview/connection/HostConnectionScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost, useStillShowing } from "../../../../screens/settings/hosts/host/managed";
import { textOut } from "../../../../platform/share";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { useServices } from "../../../../services/react";

export default function HostConnection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { supervisor, registry, client, localHost } = useServices();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const showing = useStillShowing(id);
  const now = useNow();
  const copy = useMemo(() => textOut().copy, []);
  // This computer's Host, its local record removed from this page (LC04): said here, by its ID.
  const [removed, setRemoved] = useState<string | null>(null);
  if (removed === id) {
    return (
      <LocalRecordRemoved
        onHosts={() => navigate.replace(paths.hosts)}
        onFind={() => {
          void localHost.find();
          navigate.replace(paths.hosts);
        }}
      />
    );
  }
  if (managed.entry === null || managed.connection === null) return <HostMissing list={managed.list} />;
  const { local } = managed.entry;
  // Forgotten, going on is this page's only while it still shows this Host (it does, saying it
  // is gone, unless left meanwhile): to the Hosts; this computer's Host, to what was removed.
  const forgotten = () => {
    if (!showing(id)) return;
    if (local) setRemoved(id);
    else navigate.replace(paths.hosts);
  };
  return (
    <HostConnectionScreen
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onRefresh={supervisor.refresh.bind(supervisor)}
      onDevicesAndAccess={() => navigate.replace(paths.hostAccess(id))}
      onConnected={async (connected) => {
        await registry.setConnected(id, connected);
      }}
      onReread={async () => {
        await registry.reread();
        return registry.snapshot().hosts.find((host) => host.id === id) ?? null;
      }}
      onSaveMode={client.sessionSecrets && !local ? () => navigate.replace(paths.hostSaveMode(id)) : undefined}
      onForget={async () => {
        await registry.forget(id);
        forgotten();
      }}
      onForgotten={forgotten}
      onAddRoute={async (address) => {
        await registry.addRoute(id, address);
      }}
      onRemoveRoute={async (address) => {
        await registry.removeRoute(id, address);
      }}
      onRelayUse={() => navigate.replace(paths.hostRelay(id, "connection"))}
      copy={copy}
    />
  );
}
