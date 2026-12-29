/**
 * A configuration set up from the App, step by step (Setup · first use: B0, BName, BSteps,
 * BCheck, BUnknown, BCheckFailed, BSummary, BRefused, BChanged, BEnd, BStopped, BStoreFail,
 * BRead, BReadFail, BNew, BStorage, MChecked, BDefault, BNoDefault, BEnablePending,
 * BEnableReadFail, REnabled, RReading, RUnread, RReady; a request refused as the Host stops:
 * HStopping, HReturn): created with its name and Avatar ID, installing, enabling and starting
 * nothing; its features and models and its credentials on their own pages, each returning here;
 * then checked as saved and, once its own check passed, enabled as the person chooses, the Host
 * comparing the files that check read; the Host restarted where what was installed needs it, its
 * environment read before the start is offered; and the start reviewed on the Avatar page. Where
 * it stands is kept on this device: left, or the App or the Host restarted, it goes on at the same
 * step; a record this device cannot read is said so and read again, and a save it could not make
 * stops the step that needed it. A result not known is read before anything is asked again;
 * nothing is repeated on its own.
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
  /** After a check stopped unknown: read its settings again (BRead), then confirm a new check. */
  readonly onReadAgain: () => void;
  readonly onNotNow: () => void;
  readonly onNewCheck: () => void;
  readonly onEnable: () => void;
  /** Keep the current default (the Setup kept, checked, to enable later). */
  readonly onKeepDefault: () => void;
  readonly onReadDefault: () => void;
  /** Read again what this device keeps of the Setup, and take it up where it stands. */
  readonly onReopen: () => void;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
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
  // A request refused as the Host stopped: reconnecting asked (HStopping → HReturn).
  const [reconnecting, setReconnecting] = useState(false);
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };
  const later: ButtonProps = { label: t.leave, onPress: props.onBack };

  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={title} lead={t.context(host)} />
        {state.unsaved ? <Notice>{t.notKept}</Notice> : null}
        {body}
      </View>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[]) => <FactCard outlined fact={{ caption: host, title, lines: [...lines] }} />;
  const page = (title: string, lines: readonly string[], actions: readonly ButtonProps[]) => shell(title, fact(title, lines), actions);

  const creation = state.creation;
  if (creation.state === "creating") return page(t.creating, [t.createLine], [back]);
  if (creation.state === "taken") {
    return page(t.takenTitle, [t.taken(creation.name, creation.free), t.nameNote, t.takenLine], [
      { label: t.createFree(creation.free), primary: true, onPress: () => props.onCreate(creation.free, avatarId === null || avatarId === creation.name ? creation.free : avatarId) },
      { label: t.openSaved, onPress: () => props.onEdit(creation.name) },
    ]);
  }
  if (creation.state === "refused") return page(t.refusedTitle, [creation.message], [back]);
  if (creation.state === "unknown") return page(t.unknownTitle, [t.unknownLine], [{ label: t.checkStatus, primary: true, onPress: props.onRecheck }, back]);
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

  // What this device keeps of it comes first (BStorage).
  const flow = state.flow;
  const bundle = creation.name;
  if (state.record === "failed") return page(t.storageTitle, t.storageLines, [{ label: t.readAgain, primary: true, onPress: props.onReopen }, later]);
  if (flow === null) {
    // Not begun: being read, or a new Setup this device could not keep (nothing asked under it).
    if (state.record === "reading") return page(t.continueTitle(bundle), [t.readingRecord], [back]);
    return page(t.continueTitle(bundle), [t.notKept], [{ label: t.tryAgain, primary: true, onPress: props.onReopen }, back]);
  }

  // Its own check, as the Host answers it, before anything new.
  const asked = state.asked;
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") return page(t.checkingTitle, t.checkingLines(bundle), [{ label: t.checkResult, primary: true, onPress: props.onCheckAsked }, later]);
  if (asked.step === "storage") return page(t.storeTitle, [t.storeLine], [{ label: t.readAgain, primary: true, onPress: props.onCheckAsked }, back]);
  if (asked.step === "unknown") {
    if (asked.final && state.unsaved) return page(t.storeFailTitle, t.storeFailLines, [{ label: t.stopTracking, primary: true, onPress: props.onStopCheck }, later]);
    if (asked.final) return page(t.endTitle, t.endLines(host, bundle), [{ label: t.stopTracking, primary: true, onPress: props.onStopCheck }, later]);
    return page(t.pendingTitle, t.pendingLines(host, bundle), [{ label: t.checkResult, primary: true, onPress: props.onCheckAsked }, back]);
  }
  if (asked.step === "refused" && asked.code === "host_stopping") {
    // Refused as the Host stopped or restarted: nothing started, nothing sent again on its own.
    if (reconnecting && props.connection.link.state === "reachable") return page(t.returnedTitle(host), t.returnedLines(bundle), [{ label: t.reviewRequest, primary: true, onPress: props.onCheck }, back]);
    return page(t.stoppingTitle, t.stoppingLines(bundle), [
      {
        label: t.reconnect,
        primary: true,
        onPress: () => {
          setReconnecting(true);
          props.onReconnect();
        },
      },
      later,
    ]);
  }
  if (asked.step === "refused") return page(t.notStartedTitle, t.notStartedLines(asked.code), [{ label: t.tryAgain, primary: true, onPress: props.onCheck }, back]);

  // A check stopped unknown: read its settings again, then a new check only as confirmed.
  if (flow.stopped !== null) {
    if (state.reread === "reading") return page(t.readingTitle, t.readingLines(host, bundle), [{ label: t.readAgain, primary: true, onPress: props.onReadAgain }, later]);
    if (state.reread === "failed") return page(t.readFailTitle, t.readFailLines(bundle), [{ label: t.readAgain, primary: true, onPress: props.onReadAgain }, back]);
    if (state.reread === "read") return page(t.newTitle, t.newLines(bundle), [{ label: t.newCheck, primary: true, onPress: props.onNewCheck }, { label: t.notNow, onPress: props.onNotNow }]);
    return page(t.stoppedTitle, t.stoppedLines(bundle), [{ label: t.readSettings, primary: true, onPress: props.onReadAgain }, back]);
  }

  // What its check that ended said.
  const check = state.check;
  if (check !== null && check.state === "refused") return page(t.failedTitle, [...t.failedLines, ...(check.detail === null ? [] : [check.detail])], [{ label: t.reviewSettings, primary: true, onPress: props.onFeatures }, { label: t.checkAgain, onPress: props.onCheck }]);
  if (check !== null && check.state === "untold") return page(t.untoldTitle, [t.untoldLine(check.detail ?? "")], [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  if (check !== null && check.state === "summary") return page(t.summaryTitle, t.summaryLines(host, bundle, check.ended), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  if (check !== null && check.state === "passed" && flow.checked === null && asked.step === "ended") {
    // Passed, its result not kept on this device: kept on trying again, the check not sent again.
    return page(t.unkeptTitle, [t.unkeptLine], [{ label: t.tryAgain, primary: true, onPress: props.onReopen }, back]);
  }

  // Enabling it, as the person chose.
  const enabling = state.enabling;
  if (enabling.state === "setting") return page(t.enableTitle, [t.enablingLine], [later]);
  if (enabling.state === "changed") return page(t.changedTitle, t.changedLines(bundle), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, { label: t.viewSettings, onPress: props.onFeatures }]);
  if (enabling.state === "failed") {
    if (enabling.before === null) return page(t.defaultFailedTitle(bundle), t.noDefaultLines(bundle), [{ label: t.retryEnabling, primary: true, onPress: props.onEnable }, { label: t.continueSetup, onPress: props.onKeepDefault }]);
    return page(t.defaultFailedTitle(bundle), t.defaultFailedLines, [{ label: t.setDefault, primary: true, onPress: props.onEnable }, { label: t.keepDefault, onPress: props.onKeepDefault }]);
  }
  if (enabling.state === "unknown") return page(t.enablePendingTitle(bundle), t.enablePendingLines(host, bundle), [{ label: t.checkStatus, primary: true, onPress: props.onReadDefault }, later]);
  if (enabling.state === "unconfirmed") return page(t.enableReadFailTitle, t.enableReadFailLines(host, bundle, enabling.current), [{ label: t.checkAgain, primary: true, onPress: props.onReadDefault }, later]);
  if (flow.stage === "check" && flow.checked !== null) {
    // Its own check passed, kept: enabling it, or keeping the default unchanged, is the person's
    // choice (MChecked), as it finished and as it is taken up again.
    return page(t.passedTitle(bundle), t.passedLines(bundle), [{ label: t.enable(bundle), primary: true, onPress: props.onEnable }, { label: t.keepUnchanged, onPress: props.onKeepDefault }]);
  }

  // Enabled: the Host's restart where it needs one, its environment read before the start.
  const restart = state.restart;
  if (flow.stage === "restart" || flow.stage === "start") {
    if (restart.state === "reading") return page(t.envReadingTitle, t.envReadingLines(host, bundle), [{ label: t.readAgain, primary: true, onPress: props.onReadRestart }, back]);
    if (restart.state === "failed") return page(t.envUnreadTitle, t.envUnreadLines(bundle), [{ label: t.readAgain, primary: true, onPress: props.onReadRestart }, back]);
    if (restart.needed) return page(t.enabledTitle(bundle), [t.enabledLine, t.restartFirst], [{ label: t.reviewRestart, primary: true, onPress: props.onRestart }, { label: t.later, onPress: props.onBack }]);
    return page(t.envReadyTitle, t.envReadyLines(bundle), [{ label: t.reviewStart, primary: true, onPress: props.onStart }, back]);
  }

  // Its steps (BSteps): each the person's to take, in order.
  const at = STEPS.indexOf(flow.stage);
  const status = (step: FlowStage) => {
    if (STEPS.indexOf(step) < at) return t.stepDone;
    if (step === flow.stage) return t.stepCurrent(t.stepActions[step] ?? step);
    if (step === "restart") return t.stepIfNeeded;
    return step === "start" ? t.stepConfirmLater : t.stepLater;
  };
  const actions: ButtonProps[] =
    flow.stage === "settings"
      ? [{ label: t.chooseFeatures, primary: true, onPress: props.onFeatures }, { label: t.continueStep, onPress: () => props.onAdvance("credentials") }]
      : flow.stage === "credentials"
        ? [{ label: t.credentials, primary: true, onPress: props.onCredentials }, { label: t.continueStep, onPress: () => props.onAdvance("check") }]
        : [{ label: t.checkSettings, primary: true, onPress: props.onCheck }, { label: t.credentials, onPress: props.onCredentials }, { label: t.chooseFeatures, onPress: props.onFeatures }];
  return shell(
    flow.origin === "new" && flow.stage === "settings" ? t.createdTitle : t.continueTitle(bundle),
    <View style={styles.stack}>
      <SettingsGroup title={t.steps}>
        <RowGroup>
          {STEPS.map((step) => (
            <InfoRow key={step} label={t.stepNames[step] ?? step} value={status(step)} />
          ))}
        </RowGroup>
      </SettingsGroup>
      <Notice>{t.stepsNote(bundle)}</Notice>
    </View>,
    [...actions, { label: t.dropSetup, onPress: props.onDrop }],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
