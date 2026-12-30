/**
 * A configuration set up on a saved Host from the App, step by step: created (no `bundle`), or
 * a Setup under way of `bundle` taken up where it stands (one begun for it where none is kept).
 * Its features and models, credentials and the Host's restart are their own pages, each opened in
 * this one's place and returning to it; its start is reviewed on the Avatar page. At its
 * credentials step, the sign-in that fills the bundle's credentials is read here (as the sign-in
 * page reads it) to offer connecting, using what is saved or changing the project, or to look
 * first at what an earlier sign-in left.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { BundleSetupScreen } from "../../../../../screens/settings/hosts/host/setup/first/BundleSetupScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices, useSnapshot } from "../../../../../services/react";
import { credentialSignIn, type CredentialSignInState } from "../../../../../services/hosts/host/setup/credentials/credential-sign-in";
import { bundleSetup } from "../../../../../services/hosts/host/setup/first/bundle-setup";

/** No sign-in read (no bundle yet). */
const NONE = { subscribe: () => () => undefined, snapshot: (): CredentialSignInState | null => null };

export default function HostSetupNew() {
  const { id, bundle, from } = useLocalSearchParams<{ id: string; bundle?: string; from?: string }>();
  const managed = useManagedHost(id);
  const finished = from === "settings" || from === "credentials" ? from : null;
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle || null} from={finished} />;
}

function Shown({ managed, bundle, from }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string | null; readonly from: "settings" | "credentials" | null }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const setup = useMemo(() => bundleSetup(entry, bundle, services), [entry.id, entry.credential.generation, bundle, services]);
  const state = useSnapshot(setup);
  // A Setup kept goes on where it stands, moved past the step its other page finished (`from`).
  useEffect(() => {
    setup.open(from);
    return () => setup.leave();
  }, [setup, from]);
  const name = state.flow?.bundle ?? (state.creation.state === "created" ? state.creation.name : null);
  // The sign-in its credentials step offers, the method the bundle's credentials name.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const signIn = useMemo(() => (name === null ? null : credentialSignIn(entry, name, null, services)), [entry.id, entry.credential.generation, name, services]);
  const signInState = useSnapshot(signIn ?? NONE);
  const atCredentials = state.flow?.stage === "credentials";
  useEffect(() => {
    if (signIn === null || !atCredentials) return;
    signIn.open();
    return () => signIn.leave();
  }, [signIn, atCredentials]);
  // To the sign-in page, returning here (`start`: what connecting does said first); its method
  // not read yet, the credentials page, which lists it.
  const toSignIn = (start: boolean) => {
    if (name === null) return;
    const method = signIn?.method ?? "";
    navigate.replace(method === "" ? paths.hostSetupCredentials(entry.id, name, true) : paths.hostSetupSignIn(entry.id, name, method, true, start));
  };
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
      onCreate={(created, avatarId) => void setup.create(created, avatarId)}
      onRecheck={() => void setup.recheck()}
      onEdit={(saved) => navigate.go(paths.hostSetupEdit(entry.id, saved))}
      onFeatures={() => name !== null && navigate.replace(paths.hostSetupEdit(entry.id, name, undefined, true))}
      onCredentials={() => name !== null && navigate.replace(paths.hostSetupCredentials(entry.id, name, true))}
      signIn={atCredentials ? signInState : null}
      onConnect={() => toSignIn(true)}
      onChangeProject={() => toSignIn(true)}
      onReviewSignIn={() => toSignIn(false)}
      onAdvance={(stage) => void setup.advance(stage)}
      onCheck={() => void setup.check()}
      onCheckAsked={() => void setup.checkAsked()}
      onStopCheck={() => void setup.stopCheck()}
      onReadAgain={() => void setup.readAgain()}
      onNotNow={() => setup.notNow()}
      onNewCheck={() => void setup.newCheck()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onEnable={() => void setup.enable()}
      onSaveRefusal={() => void setup.saveRefusal()}
      onKeepDefault={() => void setup.keepDefault().then((kept) => kept && navigate.replace(paths.hostSetup(entry.id)))}
      onReopen={() => setup.open(from)}
      onReadDefault={() => void setup.readDefault()}
      onStopEnable={() => void setup.stopEnable()}
      onSaveEnabled={() => void setup.saveEnabled()}
      onContinueEnabled={() => void setup.continueEnabled()}
      onRecover={() => void setup.recover()}
      onKeepMoved={() => void setup.keepMoved().then((kept) => kept && navigate.replace(paths.hostSetup(entry.id)))}
      onReviewCheck={() => void setup.reviewCheck()}
      onReviewEnable={() => setup.reviewEnable()}
      onReviewCreate={() => setup.reviewCreate()}
      canDrop={setup.canFinish()}
      onReadRestart={() => void setup.readRestart()}
      onRestart={() => name !== null && navigate.replace(paths.hostRestart(entry.id, name))}
      onStart={() => void setup.finish().then((done) => done && navigate.replace(paths.hostAvatarStart(entry.id)))}
      onDrop={() =>
        setup.finish().then((done) => {
          if (done) navigate.replace(paths.hostSetup(entry.id));
          return done;
        })
      }
      onBack={() => navigate.replace(paths.hostSetup(entry.id))}
    />
  );
}
