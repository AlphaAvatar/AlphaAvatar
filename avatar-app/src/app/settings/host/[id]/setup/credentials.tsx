/**
 * A saved Host's credentials, as a bundle's parts read them: each added, replaced or removed on
 * that Host once confirmed, a change not known read back, never sent again.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { CredentialsScreen } from "../../../../../screens/settings/hosts/host/setup/credentials/CredentialsScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices, useSnapshot } from "../../../../../services/react";
import { hostCredentials } from "../../../../../services/hosts/host/setup/credentials/host-credentials";

export default function HostSetupCredentials() {
  const { id, bundle, setup } = useLocalSearchParams<{ id: string; bundle: string; setup?: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null || !bundle ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle} inSetup={setup === "1"} />;
}

function Shown({ managed, bundle, inSetup }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string; readonly inSetup: boolean }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const credentials = useMemo(() => hostCredentials(entry, bundle, services), [entry.id, entry.credential.generation, bundle, services]);
  const state = useSnapshot(credentials);
  useEffect(() => {
    credentials.open();
    return () => credentials.leave();
  }, [credentials]);
  return (
    <CredentialsScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      bundle={bundle}
      state={state}
      inSetup={inSetup}
      onRead={() => void credentials.read()}
      onEdit={(edit) => credentials.edit(edit)}
      onWrite={(set, remove) => void credentials.write(set, remove)}
      onCheck={() => void credentials.check()}
      onDone={() => void credentials.done()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onStop={() => void credentials.stop()}
      onKeep={() => void credentials.keep()}
      onSignIn={(method) => navigate.replace(paths.hostSetupSignIn(entry.id, bundle, method, inSetup))}
      // Its credentials gone through: the Setup of this bundle, moved on to its check (begun there
      // where none is kept); the Setup keeps that itself, and says when it cannot.
      onCheckSettings={() => navigate.replace(paths.hostSetupNew(entry.id, bundle, "credentials"))}
      onBack={() => navigate.replace(inSetup ? paths.hostSetupNew(entry.id, bundle) : paths.hostSetup(entry.id))}
    />
  );
}
