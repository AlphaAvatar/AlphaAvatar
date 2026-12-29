/**
 * A configuration set up from the App, step by step (Setup · first use: B0, BName, BCheck,
 * BUnknown, BDefault; adding later: MStep, MCheck, MChecked; then REnabled and the start): created
 * with its name and Avatar ID, installing, enabling and starting nothing; its features and models
 * and its credentials on their own pages, each returning here; then checked as saved and, only
 * once its own check passed and nothing it read was saved since, made the default; the Host
 * restarted where what was installed needs it; and the Avatar's start reviewed on the Avatar page.
 * Where it stands is kept on this device: left, or the App or the Host restarted, it goes on at
 * the same step. A result not known is read before anything is asked again; nothing is repeated
 * on its own.
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { FactCard, Notice, PageHeading } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import type { BundleSetupState, FlowStage } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";

/** A bundle's name as the Host takes one. */
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** The steps of a Setup, in order. */
const STEPS: readonly FlowStage[] = ["settings", "credentials", "check", "restart", "start"];

export interface BundleSetupProps extends HostPageProps {
  readonly state: BundleSetupState;
  readonly onCreate: (name: string, avatarId: string) => void;
  readonly onRecheck: () => void;
  /** Open a bundle's saved settings, outside this Setup (a name taken). */
  readonly onEdit: (bundle: string) => void;
  /** Its features and models, returning here once saved. */
  readonly onFeatures: () => void;
  /** Its credentials, returning here. */
  readonly onCredentials: () => void;
  readonly onAdvance: (stage: FlowStage) => void;
  readonly onCheck: () => void;
  readonly onCheckAsked: () => void;
  readonly onStopCheck: () => void;
  readonly onNewCheck: () => void;
  readonly onEnable: () => void;
  readonly onReadDefault: () => void;
  readonly onReadRestart: () => void;
  readonly onRestart: () => void;
  /** Finished: the Avatar's start reviewed on the Avatar page. */
  readonly onStart: () => void;
  readonly onDrop: () => void;
  readonly onBack: () => void;
}

export function BundleSetupScreen(props: BundleSetupProps) {
  const t = useText().first;
  const { entry, state } = props;
  const host = entry.name;
  const [name, setName] = useState("");
  const [avatarId, setAvatarId] = useState<string | null>(null);
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };
  const later: ButtonProps = { label: t.leave, onPress: props.onBack };

  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={title} lead={t.context(host)} />
        {state.kept ? null : <Notice>{t.notKept}</Notice>}
        {body}
      </View>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[]) => <FactCard outlined fact={{ caption: host, title, lines: [...lines] }} />;

  const creation = state.creation;
  if (creation.state === "creating") return shell(t.creating, fact(t.creating, [t.createLine]), [back]);
  if (creation.state === "taken") {
    return shell(t.takenTitle, fact(t.takenTitle, [t.taken(creation.name, creation.free), t.nameNote, t.takenLine]), [
      { label: t.createFree(creation.free), primary: true, onPress: () => props.onCreate(creation.free, avatarId === null || avatarId === creation.name ? creation.free : avatarId) },
      { label: t.openSaved, onPress: () => props.onEdit(creation.name) },
    ]);
  }
  if (creation.state === "refused") return shell(t.refusedTitle, fact(t.refusedTitle, [creation.message]), [back]);
  if (creation.state === "unknown") return shell(t.unknownTitle, fact(t.unknownTitle, [t.unknownLine]), [{ label: t.checkStatus, primary: true, onPress: props.onRecheck }, back]);
  if (creation.state === "none") {
    const id = avatarId ?? name;
    const valid = NAME.test(name) && id.trim() !== "";
    return shell(
      t.title,
      <View style={styles.stack}>
        <Field label={t.name} value={name} note={t.nameNote} problem={name === "" || NAME.test(name) ? null : t.nameNote} onChange={setName} />
        <Field label={t.avatarId} value={id} note={t.avatarIdNote} onChange={setAvatarId} />
        <RowGroup>
          <InfoRow label={t.next} value={t.nextLine} />
          <InfoRow label={t.createLine} value="" />
        </RowGroup>
      </View>,
      [{ label: t.create, primary: true, disabled: !valid, onPress: () => props.onCreate(name, id) }, { label: t.notNow, onPress: props.onBack }],
    );
  }

  const flow = state.flow;
  const bundle = creation.name;
  if (flow === null) return shell(t.continueTitle(bundle), fact(t.continueTitle(bundle), [t.checkingLine]), [back]);

  // Its own check, as the Host answers it, before anything new.
  const asked = state.asked;
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") {
    return shell(t.checkingTitle, fact(t.checkingTitle, [t.checkLine(bundle), t.checkingLine]), [{ label: t.checkResult, primary: true, onPress: props.onCheckAsked }, later]);
  }
  if (asked.step === "storage") return shell(t.storageTitle, fact(t.storageTitle, [t.storageLine]), [{ label: t.readAgain, primary: true, onPress: props.onCheckAsked }, back]);
  if (asked.step === "unknown") {
    if (asked.final) return shell(t.endTitle, fact(t.endTitle, [t.endLine]), [{ label: t.stopTracking, primary: true, onPress: props.onStopCheck }, later]);
    return shell(t.pendingTitle, fact(t.pendingTitle, [t.pendingLine]), [{ label: t.checkStatus, primary: true, onPress: props.onCheckAsked }, back]);
  }
  if (asked.step === "refused") return shell(t.notStartedTitle, fact(t.notStartedTitle, [t.notStartedLine(asked.code)]), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  if (flow.stopped !== null) return shell(t.stoppedTitle, fact(t.stoppedTitle, [t.stoppedLine]), [{ label: t.newCheck, primary: true, onPress: props.onNewCheck }, back]);

  // What its check that ended said; passed, enabled.
  const check = state.check;
  if (check !== null && check.state === "refused") {
    return shell(t.failedTitle, fact(t.failedTitle, [t.failedLine, ...(check.detail === null ? [] : [check.detail])]), [{ label: t.editSettings, primary: true, onPress: props.onFeatures }, { label: t.checkAgain, onPress: props.onCheck }]);
  }
  if (check !== null && check.state === "untold") return shell(t.untoldTitle, fact(t.untoldTitle, [t.untoldLine(check.detail ?? "")]), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  if (check !== null && check.state === "summary") return shell(t.summaryTitle, fact(t.summaryTitle, [t.summaryLine(check.ended)]), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  const enabling = state.enabling;
  if (enabling.state === "setting") return shell(t.enableTitle, fact(t.enableTitle, [t.checkingLine]), [later]);
  if (enabling.state === "changed") return shell(t.changedTitle, fact(t.changedTitle, [t.changedLine]), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  if (enabling.state === "failed") {
    return shell(t.defaultFailedTitle(bundle), fact(t.defaultFailedTitle(bundle), [enabling.before === null ? t.defaultFailedNone : t.defaultFailedLine]), [
      { label: t.setDefault, primary: true, onPress: props.onEnable },
      { label: enabling.before === null ? t.later : t.keepDefault, onPress: props.onBack },
    ]);
  }
  if (enabling.state === "unknown") return shell(t.pendingTitle, fact(t.pendingTitle, [t.defaultUnknownLine]), [{ label: t.checkStatus, primary: true, onPress: props.onReadDefault }, back]);
  if (flow.stage === "check" && flow.checked !== null) {
    // Its own check passed, kept; enabling it is the person's next step (MChecked).
    return shell(t.passedTitle(bundle), fact(t.passedTitle(bundle), [t.passedLine(bundle)]), [{ label: t.enable(bundle), primary: true, onPress: props.onEnable }, { label: t.keepDefault, onPress: props.onBack }]);
  }

  // Enabled: the Host's restart where it needs one, then the start.
  const restart = state.restart;
  if (flow.stage === "restart" || flow.stage === "start") {
    if (restart.state === "reading") return shell(t.enabledTitle(bundle), fact(t.enabledTitle(bundle), [t.restartReading]), [back]);
    if (restart.state === "failed") return shell(t.enabledTitle(bundle), fact(t.enabledTitle(bundle), [t.restartUnread, restart.message]), [{ label: t.readAgain, primary: true, onPress: props.onReadRestart }, back]);
    if (restart.needed) return shell(t.enabledTitle(bundle), fact(t.enabledTitle(bundle), [t.enabledLine, t.restartFirst]), [{ label: t.reviewRestart, primary: true, onPress: props.onRestart }, { label: t.later, onPress: props.onBack }]);
    return shell(t.enabledTitle(bundle), fact(t.enabledTitle(bundle), [t.enabledLine]), [{ label: t.startAvatar, primary: true, onPress: props.onStart }, back]);
  }

  // Its steps, where it stands: each the person's to take, in order.
  const at = STEPS.indexOf(flow.stage);
  const status = (step: FlowStage) => (STEPS.indexOf(step) < at ? t.stepDone : step === flow.stage ? t.stepNow : t.stepLater);
  const line = flow.stage === "settings" ? t.settingsLine : flow.stage === "credentials" ? t.credentialsLine : t.checkLine(bundle);
  const actions: ButtonProps[] =
    flow.stage === "settings"
      ? [{ label: t.chooseFeatures, primary: true, onPress: props.onFeatures }, { label: t.continueStep, onPress: () => props.onAdvance("credentials") }]
      : flow.stage === "credentials"
        ? [{ label: t.credentials, primary: true, onPress: props.onCredentials }, { label: t.continueStep, onPress: () => props.onAdvance("check") }]
        : [{ label: t.checkAndEnable, primary: true, onPress: props.onCheck }, { label: t.credentials, onPress: props.onCredentials }, { label: t.chooseFeatures, onPress: props.onFeatures }];
  return shell(
    flow.origin === "new" && flow.stage === "settings" ? t.createdTitle : t.continueTitle(bundle),
    <View style={styles.stack}>
      {fact(t.stepNames[flow.stage] ?? flow.stage, [line])}
      <SettingsGroup title={t.steps}>
        <RowGroup>
          {STEPS.map((step) => (
            <InfoRow key={step} label={t.stepNames[step] ?? step} value={status(step)} />
          ))}
        </RowGroup>
      </SettingsGroup>
    </View>,
    [...actions, { label: t.dropSetup, onPress: props.onDrop }],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
