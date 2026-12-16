import { useLocalSearchParams } from "expo-router";
import { useEffect } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { RelayPermissionScreen } from "../../../../screens/settings/hosts/host/access/relay/RelayPermissionScreen";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { useServices } from "../../../../services/react";

/** This device's relay use for a saved Host (KD-63): saved on this device only, nothing sent to
 * the Host. This computer's Host is reached by the application's link, never through a relay:
 * it has no such choice. */
export default function HostRelayUse() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { registry, client } = useServices();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const now = useNow();
  const local = managed.entry?.local === true;
  useEffect(() => {
    if (local) navigate.replace(paths.host(id));
  }, [id, local, navigate]);
  if (managed.entry === null || managed.connection === null || local) return <HostMissing list={managed.list} />;
  return (
    <RelayPermissionScreen
      key={managed.entry.id}
      entry={managed.entry}
      connection={managed.connection}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onAllow={async (allowed) => {
        await registry.allowRelay(id, allowed);
      }}
      onUp={() => navigate.replace(paths.hostRemote(id))}
    />
  );
}
