/**
 * The sign-in page bound to its controller (`CredentialSignIn`), as its route shows it: its state
 * read as it moves, each action of the page the controller's own, taken up as the page is shown
 * and left (nothing canceled) as it is left; the approval link opened in this device's browser,
 * whether it opened said to the page; and back to where its request was asked from (as written
 * down with it) only once its end was let go here.
 */
import { useEffect } from "react";
import { Linking } from "react-native";

import type { CredentialSignIn } from "../../../../../../services/hosts/host/setup/credentials/credential-sign-in";
import { useSnapshot, type SignInOrigin } from "../../../../../../services/react";
import type { HostPageProps } from "../../page";
import { SignInScreen } from "./SignInScreen";

export interface SignInPageProps extends HostPageProps {
  readonly signIn: CredentialSignIn;
  /** Opened to connect at once (a Setup's credentials step). */
  readonly opening?: "start";
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  /** The details typed by hand instead (the credentials page's manual entry), as asked from
   * `origin`. */
  readonly onManual: (origin: SignInOrigin) => void;
  /** Back where the request was asked from: a first Setup's credentials step (read again, nothing
   * checked), else the credentials; its end let go here first (`onFinished`), or nothing held
   * (`onBack`). */
  readonly onFinished: (origin: SignInOrigin) => void;
  readonly onBack: (origin: SignInOrigin) => void;
  /** Leave for now: nothing canceled, the request held as it stands. */
  readonly onLeave: () => void;
}

export function SignInPage({ signIn, opening, onReconnect, onManual, onFinished, onBack, onLeave, ...page }: SignInPageProps) {
  const state = useSnapshot(signIn);
  useEffect(() => {
    signIn.open();
    return () => signIn.leave();
  }, [signIn]);
  // Where the request held here was asked from (as written down with it), else this page's own.
  const origin = signIn.origin;
  // Onward only once let go: not let go (this device could not write it), the page says so.
  const onward = (then: () => void) => () => signIn.done().then(() => (signIn.snapshot().asked.step === "idle" ? then() : undefined));
  const finished = () => signIn.finish().then((to) => (to === null ? undefined : onFinished(to)));
  return (
    <SignInScreen
      {...page}
      bundle={origin.bundle}
      method={signIn.method}
      state={state}
      inSetup={origin.from === "setup"}
      opening={opening}
      onRead={() => signIn.read()}
      onReadHistory={() => signIn.readHistory()}
      onStart={() => signIn.start()}
      onOpen={(link) => Linking.openURL(link).then(
        () => true,
        () => false,
      )}
      onReadStep={() => signIn.readStep()}
      onPick={(project) => signIn.pick(project)}
      onChoose={() => signIn.choose()}
      onCancel={() => signIn.cancel()}
      onCheck={() => signIn.checkAsked()}
      onDone={() => signIn.done()}
      onCleanUp={(forget) => signIn.cleanUp(forget)}
      onRetryCleanup={() => signIn.retryCleanup()}
      onReadAfterForget={() => signIn.afterForgotten()}
      onKeepLetGo={() => signIn.keepLetGo()}
      onStopTracking={() => signIn.stopTracking()}
      onReadCurrent={() => signIn.readCurrent()}
      onNewAction={() => signIn.newAction()}
      onReconnect={onReconnect}
      onManual={() => onManual(origin)}
      onCheckCredentials={onward(() => onManual(origin))}
      onFinished={finished}
      onBack={() => onBack(origin)}
      onLeave={onLeave}
    />
  );
}
