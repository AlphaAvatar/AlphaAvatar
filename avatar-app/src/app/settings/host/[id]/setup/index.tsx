/**
 * A saved Host's Setup: its saved bundles and default, the running configuration, each saved
 * bundle's editor (a draft kept on this device said so) and the repair after an update.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { canManage } from "../../../../../screens/settings/hosts/host/avatar/AvatarScreen";
import { HostSetupScreen } from "../../../../../screens/settings/hosts/host/setup/HostSetupScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices } from "../../../../../services/react";

export default function HostSetup() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} />;
}

function Shown({ managed }: { readonly managed: ReturnType<typeof useManagedHost> }) {
  const entry = managed.entry!;
  const { client, drafts, connections } = useServices();
  const navigate = useNavigate();
  const now = useNow();
  const scope = useMemo(() => drafts.scope(entry.id, entry.credential.persistence ?? "remembered"), [drafts, entry.id, entry.credential.persistence]);
  const [kept, setKept] = useState<readonly string[]>([]);
  // The Setups under way kept on this device for this Host: each goes on where it stands.
  const [flows, setFlows] = useState<readonly { readonly bundle: string; readonly stage: string; readonly started: { readonly at: number } | null }[]>([]);
  useEffect(() => {
    let shown = true;
    drafts
      .flows(entry.id, entry.credential.persistence ?? "remembered")
      .list()
      .then(
        (found) => shown && setFlows(found.map((one) => ({ bundle: one.bundle, stage: one.stage, started: one.started }))),
        () => undefined,
      );
    return () => {
      shown = false;
    };
  }, [drafts, entry.id, entry.credential.persistence]);
  // The drafts kept on this device, read as the page is shown: one unreadable is the editor's to say.
  useEffect(() => {
    let shown = true;
    scope.bundles().then(
      (bundles) => shown && setKept(bundles),
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, [scope]);
  // Whether the Host reports a restart needed to use what an installation added.
  const [restartNeeded, setRestartNeeded] = useState<boolean | null>(null);
  useEffect(() => {
    const reading = new AbortController();
    connections
      .of(entry.id)
      .operate((client, signal) => client.setupParts({ signal }), { signal: reading.signal })
      .then(
        (parts) => setRestartNeeded(parts.environment?.restart_required ?? false),
        () => setRestartNeeded(null),
      );
    return () => reading.abort();
  }, [connections, entry.id]);
  return (
    <HostSetupScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => navigate.replace(paths.hostAccess(entry.id))}
      drafts={kept}
      editable={canManage({ entry })}
      onEdit={(bundle) => navigate.go(paths.hostSetupEdit(entry.id, bundle))}
      onRepair={() => navigate.go(paths.hostSetupRepair(entry.id))}
      restartNeeded={restartNeeded}
      onRestart={() => navigate.go(paths.hostRestart(entry.id))}
      onNew={() => navigate.go(paths.hostSetupNew(entry.id))}
      flows={flows}
      onContinue={(bundle) => navigate.go(paths.hostSetupNew(entry.id, bundle))}
    />
  );
}
