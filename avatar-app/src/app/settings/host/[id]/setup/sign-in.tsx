/**
 * A saved Host's credentials filled by signing in to their service there (`method`): signed in on
 * the Host, approved on this device, the project chosen and confirmed here, then saved on that
 * Host; a request not known read back, never sent again.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";
import { Linking } from "react-native";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { SignInScreen } from "../../../../../screens/settings/hosts/host/setup/credentials/SignInScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices, useSnapshot } from "../../../../../services/react";
import { credentialSignIn } from "../../../../../services/hosts/host/setup/credentials/credential-sign-in";

export default function HostSetupSignIn() {
  const { id, bundle, method, setup } = useLocalSearchParams<{ id: string; bundle: string; method: string; setup?: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null || !bundle || !method ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle} method={method} inSetup={setup === "1"} />;
}

function Shown({ managed, bundle, method, inSetup }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string; readonly method: string; readonly inSetup: boolean }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const signIn = useMemo(() => credentialSignIn(entry, bundle, method, services), [entry.id, entry.credential.generation, bundle, method, services]);
  const state = useSnapshot(signIn);
  useEffect(() => {
    signIn.open();
    return () => signIn.leave();
  }, [signIn]);
  const credentials = () => navigate.replace(paths.hostSetupCredentials(entry.id, bundle, inSetup));
  return (
    <SignInScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      bundle={bundle}
      method={method}
      state={state}
      inSetup={inSetup}
      onRead={() => void signIn.read()}
      onStart={() => void signIn.start()}
      onOpen={(link) => void Linking.openURL(link).catch(() => undefined)}
      onReadStep={() => void signIn.readStep()}
      onPick={(project) => signIn.pick(project)}
      onChoose={() => void signIn.choose()}
      onCancel={() => void signIn.cancel()}
      onCheck={() => void signIn.checkAsked()}
      onDone={() => void signIn.done()}
      onCleanUp={(forget) => void signIn.cleanUp(forget)}
      onStopTracking={() => void signIn.stopTracking()}
      onReadCurrent={() => void signIn.readCurrent()}
      onNewAction={() => void signIn.newAction()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onManual={credentials}
      // Its credentials saved: the Setup of this bundle, moved on past them; else the credentials.
      onFinished={() => void signIn.done().then(() => (inSetup ? navigate.replace(paths.hostSetupNew(entry.id, bundle, "credentials")) : credentials()))}
      onBack={credentials}
    />
  );
}
