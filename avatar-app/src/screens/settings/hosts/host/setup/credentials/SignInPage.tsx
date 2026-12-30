/**
 * The sign-in page bound to its controller (`CredentialSignIn`), as its route shows it: its state
 * read as it moves, each action of the page the controller's own, taken up as the page is shown
 * and left (nothing canceled) as it is left; the approval link opened in this device's browser,
 * whether it opened said to the page; and onward only once its end was let go here.
 */
import { useEffect } from "react";
import { Linking } from "react-native";

import type { CredentialSignIn } from "../../../../../../services/hosts/host/setup/credentials/credential-sign-in";
import { useSnapshot } from "../../../../../../services/react";
import type { HostPageProps } from "../../page";
import { SignInScreen } from "./SignInScreen";

export interface SignInPageProps extends HostPageProps {
  readonly signIn: CredentialSignIn;
  /** Opened from a Setup under way: going on returns to it. */
  readonly inSetup: boolean;
  /** Opened to connect at once (a Setup's credentials step). */
  readonly opening?: "start";
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  /** The details typed by hand instead (the credentials page's manual entry). */
  readonly onManual: () => void;
  /** Its credentials saved, its end let go here: onward (the Setup under way, else the credentials). */
  readonly onFinished: () => void;
  readonly onBack: () => void;
}

export function SignInPage({ signIn, inSetup, opening, onReconnect, onManual, onFinished, onBack, ...page }: SignInPageProps) {
  const state = useSnapshot(signIn);
  useEffect(() => {
    signIn.open();
    return () => signIn.leave();
  }, [signIn]);
  // Onward only once let go: not let go (this device could not write it), the page says so.
  const onward = (then: () => void) => () => void signIn.done().then(() => (signIn.snapshot().asked.step === "idle" ? then() : undefined));
  return (
    <SignInScreen
      {...page}
      bundle={signIn.bundle}
      method={signIn.method}
      state={state}
      inSetup={inSetup}
      opening={opening}
      onRead={() => void signIn.read()}
      onReadHistory={() => void signIn.readHistory()}
      onStart={() => void signIn.start()}
      onOpen={(link) => Linking.openURL(link).then(
        () => true,
        () => false,
      )}
      onReadStep={() => void signIn.readStep()}
      onPick={(project) => signIn.pick(project)}
      onChoose={() => void signIn.choose()}
      onCancel={() => void signIn.cancel()}
      onCheck={() => void signIn.checkAsked()}
      onDone={() => void signIn.done()}
      onCleanUp={(forget) => void signIn.cleanUp(forget)}
      onRetryCleanup={() => void signIn.retryCleanup()}
      onReadAfterForget={() => void signIn.afterForgotten()}
      onKeepLetGo={() => void signIn.keepLetGo()}
      onStopTracking={() => void signIn.stopTracking()}
      onReadCurrent={() => void signIn.readCurrent()}
      onNewAction={() => void signIn.newAction()}
      onReconnect={onReconnect}
      onManual={onManual}
      onCheckCredentials={onward(onBack)}
      onFinished={onward(onFinished)}
      onBack={onBack}
    />
  );
}
