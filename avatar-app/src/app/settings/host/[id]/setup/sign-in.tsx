/**
 * A saved Host's credentials filled by signing in to their service there (`method`): signed in on
 * the Host, approved on this device, the project chosen and confirmed here, then saved on that
 * Host; a request not known read back, never sent again.
 */
import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { SignInPage } from "../../../../../screens/settings/hosts/host/setup/credentials/SignInPage";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices } from "../../../../../services/react";
import { credentialSignIn } from "../../../../../services/hosts/host/setup/credentials/credential-sign-in";

export default function HostSetupSignIn() {
  const { id, bundle, method, setup, start } = useLocalSearchParams<{ id: string; bundle: string; method: string; setup?: string; start?: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null || !bundle || !method ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle} method={method} inSetup={setup === "1"} opening={start === "1" ? "start" : undefined} />;
}

function Shown({ managed, bundle, method, inSetup, opening }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string; readonly method: string; readonly inSetup: boolean; readonly opening?: "start" }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const signIn = useMemo(() => credentialSignIn(entry, bundle, method, services), [entry.id, entry.credential.generation, bundle, method, services]);
  const credentials = () => navigate.replace(paths.hostSetupCredentials(entry.id, bundle, inSetup));
  return (
    <SignInPage
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      signIn={signIn}
      inSetup={inSetup}
      opening={opening}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onManual={credentials}
      // Its credentials saved: the Setup of this bundle, at its credentials step; else the credentials.
      // Finished from a Setup (CReady, CSession): back to its credentials step, read again there,
      // the rest it needs handled there; never moved on or checked from here.
      onFinished={() => (inSetup ? navigate.replace(paths.hostSetupNew(entry.id, bundle)) : credentials())}
      onBack={credentials}
    />
  );
}
