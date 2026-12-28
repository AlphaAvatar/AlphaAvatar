/**
 * A configuration set up on a saved Host from the App: created (no `bundle`), or one created
 * checked and enabled (`bundle`); its features, installation, models and credentials on their
 * own pages in between.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { BundleSetupScreen } from "../../../../../screens/settings/hosts/host/setup/first/BundleSetupScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices, useSnapshot } from "../../../../../services/react";
import { bundleSetup } from "../../../../../services/hosts/host/setup/first/bundle-setup";

export default function HostSetupNew() {
  const { id, bundle } = useLocalSearchParams<{ id: string; bundle?: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle || null} />;
}

function Shown({ managed, bundle }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string | null }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const setup = useMemo(() => bundleSetup(entry, bundle, services), [entry.id, entry.credential.generation, bundle, services]);
  const state = useSnapshot(setup);
  const [restartNeeded, setRestartNeeded] = useState<boolean | null>(null);
  const enabled = state.enabling.state === "enabled";
  useEffect(() => {
    setup.open();
    return () => setup.leave();
  }, [setup]);
  // Once enabled, whether the Host must restart before the Avatar uses what was installed.
  useEffect(() => {
    if (!enabled) return;
    const reading = new AbortController();
    services.connections
      .of(entry.id)
      .operate((client, signal) => client.setupParts({ signal }), { signal: reading.signal })
      .then(
        (parts) => setRestartNeeded(parts.environment?.restart_required ?? false),
        () => setRestartNeeded(null),
      );
    return () => reading.abort();
  }, [enabled, services, entry.id]);
  return (
    <BundleSetupScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      state={state}
      restartNeeded={restartNeeded}
      onCreate={(name, avatarId) => void setup.create(name, avatarId)}
      onRecheck={() => void setup.recheck()}
      onEdit={(name) => navigate.go(paths.hostSetupEdit(entry.id, name))}
      onCredentials={(name) => navigate.go(paths.hostSetupCredentials(entry.id, name))}
      onCheck={() => void setup.check()}
      onCheckAsked={() => void setup.checkAsked()}
      onEnable={() => void setup.enable()}
      onRestart={() => navigate.go(paths.hostRestart(entry.id))}
      onAvatar={() => navigate.replace(paths.hostAvatar(entry.id))}
      onBack={() => navigate.replace(paths.hostSetup(entry.id))}
    />
  );
}
