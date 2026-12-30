/**
 * A first Setup's fifth step, its credentials (Setup · 05 Credentials, and its states KeyReading,
 * KeyReadFail, KeyWriting, KeyLogin, KeyUnknown, KeyLocal, KeyOffline, KeyIdentity, KeyManual,
 * KeyNoCloud, KeyRequired): the service a sign-in fills first, in its own group with its own
 * actions (connect or enter manually; with credentials saved, use them, manage them, or change the
 * project), then the model services the bundle's parts read, each by the service its module names
 * and the parts reading it. Saved is never "signed in": values stay hidden, and saved credentials
 * say the sign-in may have ended. A connection that does not reach the Host, a Host not verified,
 * what this device keeps not read, or a request still held or not known, comes first: nothing is
 * offered over it but what looks at it.
 */
import { StyleSheet, View } from "react-native";

import { Body, GroupActions, PageHeading } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText } from "../../../../../../i18n";
import type { FormPart, NeededCredential } from "../../../../../../protocol";
import { signInEntry, type CredentialSignInState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";

export interface CredentialsStepProps extends HostPageProps {
  readonly bundle: string;
  /** The sign-in that can fill the bundle's credentials, as read (null: not read yet). */
  readonly signIn: CredentialSignInState | null;
  /** Connect: the sign-in page, what connecting does said first. */
  readonly onConnect: () => void;
  /** Another project: the sign-in page, its replacing the saved credentials confirmed apart. */
  readonly onChangeProject: () => void;
  /** What a sign-in left, or a request held or not known, looked at on the sign-in page. */
  readonly onReviewSignIn: () => void;
  /** Read the sign-in and this device's record again. */
  readonly onReadAgain: () => void;
  /** The credentials page: enter, replace or remove values. */
  readonly onCredentials: () => void;
  readonly onCheck: () => void;
  readonly onBackToModels: () => void;
  readonly onReconnect: () => void;
  /** The Host's identity, checked on its connection page. */
  readonly onCheckHost: () => void;
  readonly onLeave: () => void;
}

/** What the step shows first, before anything is offered. */
type Shown = "offline" | "identity" | "checking" | "readFail" | "local" | "writing" | "login" | "unknown" | "manual" | "noCloud" | "none" | "saved";

function shownOf(props: CredentialsStepProps): Shown {
  const { connection, signIn } = props;
  if (connection.link.state === "unreachable") return "offline";
  if (connection.identity.freshness === "current" && connection.identity.value.state === "changed") return "identity";
  if (signIn === null) return "checking";
  const entry = signInEntry(signIn);
  if (entry === "checking") return "checking";
  if (entry === "unread") return signIn.offer.state === "failed" ? "readFail" : "local";
  if (entry === "attention") {
    const { asked, history, offer, kept } = signIn;
    if (!kept || history.state !== "read") return "local";
    if (asked.step === "sending" || asked.step === "accepted") return "writing";
    if (asked.step === "unknown" || asked.step === "storage") return "unknown";
    if (history.stopped !== null || (offer.state === "read" && offer.pending.length > 0)) return "login";
    return "unknown";
  }
  return entry === "absent" ? "noCloud" : entry;
}

/** Each variable once: the first reading of it the Host listed. */
function byName(needs: readonly NeededCredential[]): NeededCredential[] {
  const seen = new Map<string, NeededCredential>();
  for (const need of needs) if (!seen.has(need.name)) seen.set(need.name, need);
  return [...seen.values()];
}

export function CredentialsStep(props: CredentialsStepProps) {
  const text = useText();
  const t = text.guided;
  const { language } = useLanguage();
  const { entry, bundle, signIn } = props;
  const host = entry.name;
  const offer = signIn?.offer.state === "read" ? signIn.offer : null;
  const needs = offer === null ? [] : byName(offer.needs);
  const parts: readonly FormPart[] = offer?.parts ?? [];
  const method = offer?.method ?? null;
  const service = method?.name ?? t.notSetUp;
  const kind = shownOf(props);

  // What a reading part does, as its module names it; the parts reading a credential, listed.
  const useOf = (location: string) => {
    const part = parts.find((one) => one.location === location);
    if (part === undefined) return location;
    return localized(part.shown.use, language) ?? localized(part.shown.title, language) ?? part.title;
  };
  const usesOf = (need: NeededCredential) => t.uses([...new Set(need.readers.map(useOf))]);
  const signedIn = needs.filter((need) => need.sign_in != null);
  const services = needs.filter((need) => need.sign_in == null);
  const missing = services.filter((need) => need.required && need.state !== "set");

  const shell = (children: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={entry} page="setup" inner={t.stepNames.credentials} up={props.onLeave} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={t.stepTitle(5, t.stepNames.credentials!)} lead={t.stepOf(5, 5, bundle)} />
        {children}
      </View>
    </HostShell>
  );
  const leave: ButtonProps = { label: t.leaveSetup, onPress: props.onLeave };
  // A state looked at before anything else: its group, one row, and the one way on.
  const first = (group: string, title: string, line: string, action: ButtonProps | null) =>
    shell(
      <SettingsGroup title={group}>
        <RowGroup>
          <SettingRow label={title} detail={line} />
        </RowGroup>
        {action !== null ? <GroupActions actions={[{ ...action, primary: true }]} /> : null}
      </SettingsGroup>,
      [leave],
    );

  if (kind === "offline") return first(t.keyOffline, t.keyOfflineTitle(host), t.keyOfflineLine, { label: t.reconnect, onPress: props.onReconnect });
  if (kind === "identity") return first(t.keyIdentity, t.keyIdentityTitle(host), t.keyIdentityLine, { label: t.checkHost, onPress: props.onCheckHost });
  if (kind === "checking") return first(t.keyChecking, t.keyCheckingTitle(host), t.keyCheckingLine, null);
  if (kind === "readFail") return first(t.keyReadFail, t.keyReadFailTitle, t.keyReadFailLine(host), { label: t.tryAgain, onPress: props.onReadAgain });
  if (kind === "local") return first(t.keyLocal, t.keyLocalTitle, t.keyLocalLine, { label: t.readRecord, onPress: props.onReadAgain });
  if (kind === "writing") return first(t.keyWriting, t.keyWritingTitle, t.keyWritingLine(host), { label: t.viewChange, onPress: props.onReviewSignIn });
  if (kind === "login") return first(t.keyLogin(service), t.keyLoginTitle, t.keyLoginLine, { label: t.checkSignIn, onPress: props.onReviewSignIn });
  if (kind === "unknown") return first(t.keyUnknown, t.keyUnknownTitle, t.keyUnknownLine, { label: t.checkResult, onPress: props.onReviewSignIn });

  // The model services, each by its service, how it stands and what reads it.
  const serviceRows = services.map((need) => {
    const state = need.state === "set" ? "set" : need.required ? "missing" : "optional";
    const detail = state === "missing" ? `${t.serviceState.missing} · ${t.requiredFor(usesOf(need))}` : `${t.serviceState[state]} · ${usesOf(need)}`;
    return <SettingRow key={need.name} label={need.service ?? need.name} detail={detail} />;
  });
  const manage = <SettingRow key="manage" label={t.manageCredentials} detail={t.manageLine(bundle)} onPress={props.onCredentials} />;
  const modelGroup = (withManage: boolean) =>
    services.length > 0 || withManage ? (
      <SettingsGroup title={t.modelServices}>
        <RowGroup>
          {serviceRows}
          {withManage ? manage : null}
        </RowGroup>
      </SettingsGroup>
    ) : null;
  const back: ButtonProps = { label: t.backToModels, onPress: props.onBackToModels };
  const required = missing[0] ?? null;
  const add: ButtonProps | null = required === null ? null : { label: t.addKey(required.service ?? required.name), primary: true, onPress: props.onCredentials };

  if (kind === "noCloud") {
    return shell(
      <>
        {modelGroup(true)}
        <Body>{required === null ? t.choicesKept : t.addRequired(required.service ?? required.name)}</Body>
      </>,
      required === null ? [{ label: t.continue, primary: true, onPress: props.onCheck }, back] : [add!, back],
    );
  }
  if (kind === "manual" && offer?.saved !== true) {
    return shell(
      <>
        <SettingsGroup title={t.groupState(service, t.notSetUp)}>
          <RowGroup>
            <SettingRow label={t.saveOn(host)} detail={t.manualLine} />
          </RowGroup>
          <GroupActions actions={[{ label: t.enterManually, primary: true, onPress: props.onCredentials }]} />
        </SettingsGroup>
        {modelGroup(true)}
        <Body>{t.choicesKept}</Body>
      </>,
      [back],
    );
  }
  if (kind === "none") {
    return shell(
      <>
        <SettingsGroup title={t.groupState(service, t.notSetUp)}>
          <RowGroup>
            <SettingRow label={t.saveOn(host)} detail={t.requiredForCalls} />
          </RowGroup>
          <GroupActions actions={[{ label: t.connect(service), primary: true, onPress: props.onConnect }, { label: t.enterManually, onPress: props.onCredentials }]} />
        </SettingsGroup>
        {modelGroup(true)}
        <Body>{t.choicesKept}</Body>
      </>,
      [back],
    );
  }
  // Saved (LCreds): each value configured, never shown; the project changed from its own row where
  // signing in is offered; a required model service missing comes first (KeyRequired).
  if (required !== null) {
    return shell(
      <>
        <SettingsGroup title={t.groupState(service, t.configuredState)}>
          <RowGroup>
            <SettingRow label={t.savedOn(host)} detail={t.noChangesNeeded} />
          </RowGroup>
        </SettingsGroup>
        {modelGroup(false)}
        <Body>{t.addRequired(required.service ?? required.name)}</Body>
      </>,
      [add!, back],
    );
  }
  return shell(
    <>
      <SettingsGroup title={t.groupState(service, t.configuredState)}>
        <RowGroup>
          {signedIn.map((need) => (
            <SettingRow key={need.name} label={t.credentialRoles[need.sign_in!.role] ?? need.name} detail={need.state === "set" ? t.configuredState : t.notSetUp} />
          ))}
          {kind === "saved" ? <SettingRow label={t.changeProject} detail={t.mayBeSignedOut(host)} onPress={props.onChangeProject} /> : null}
        </RowGroup>
        <GroupActions actions={[{ label: t.useExisting, primary: true, onPress: props.onCheck }, { label: t.manageCredentials, onPress: props.onCredentials }]} />
      </SettingsGroup>
      {modelGroup(false)}
      <Body>{t.changingNote}</Body>
    </>,
    [back],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
