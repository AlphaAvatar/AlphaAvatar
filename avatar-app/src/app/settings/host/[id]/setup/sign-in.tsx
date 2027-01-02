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
import { credentialSignIn, type SignInOrigin } from "../../../../../services/hosts/host/setup/credentials/credential-sign-in";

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
  const from = inSetup ? "setup" : "credentials";
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const signIn = useMemo(() => credentialSignIn(entry, bundle, method, from, services), [entry.id, entry.credential.generation, bundle, method, from, services]);
  // Where its request was asked from: a first Setup's credentials step (its Setup taken up where it
  // stands, its credentials read again there, nothing checked), else the bundle's credentials.
  const back = (origin: SignInOrigin) => navigate.replace(origin.from === "setup" ? paths.hostSetupNew(entry.id, origin.bundle) : paths.hostSetupCredentials(entry.id, origin.bundle));
  return (
    <SignInPage
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => navigate.replace(paths.hostAccess(entry.id))}
      signIn={signIn}
      opening={opening}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onManual={(origin) => navigate.replace(paths.hostSetupCredentials(entry.id, origin.bundle, origin.from === "setup"))}
      onFinished={back}
      onBack={back}
      // Leaving for now: this Host's Setup, where its Setups under way and its requests are taken up.
      onLeave={() => navigate.replace(paths.hostSetup(entry.id))}
    />
  );
}
