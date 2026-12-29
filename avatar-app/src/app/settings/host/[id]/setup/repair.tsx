/**
 * A saved Host's repair after an update: how it says its last update ended, each bundle it names
 * checked again here, each setting at fault opened in the form or its file's text.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { RepairScreen } from "../../../../../screens/settings/hosts/host/setup/repair/RepairScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices, useSnapshot } from "../../../../../services/react";
import { repairOf } from "../../../../../services/hosts/host/setup/repair/repair";

export default function HostSetupRepair() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} />;
}

function Shown({ managed }: { readonly managed: ReturnType<typeof useManagedHost> }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const repair = useMemo(() => repairOf(entry, services), [entry.id, entry.credential.generation, services]);
  const state = useSnapshot(repair);
  useEffect(() => {
    repair.open();
    return () => repair.leave();
  }, [repair]);
  return (
    <RepairScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      state={state}
      onRead={() => void repair.read()}
      onCheck={(bundle) => void repair.check(bundle)}
      onCheckAsked={() => void repair.checkAsked()}
      onDone={() => void repair.done()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onForm={(bundle, location) => navigate.go(paths.hostSetupEdit(entry.id, bundle, location))}
      onFile={(bundle, file, line) => navigate.go(paths.hostSetupFile(entry.id, file, { line, bundle }))}
      onAvatar={() => navigate.replace(paths.hostAvatar(entry.id))}
      onBack={() => navigate.replace(paths.hostSetup(entry.id))}
    />
  );
}
