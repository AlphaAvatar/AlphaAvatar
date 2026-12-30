/**
 * A configuration set up from the App, step by step (Setup · first use: B0, BName, BSteps,
 * BCheck, BUnknown, BCheckFailed, BSummary, BRefused, BChanged, BEnd, BStopped, BStoreFail,
 * BRead, BReadFail, BNew, BStorage, MChecked, BDefault, BNoDefault, BEnablePending,
 * BEnableReadFail, REnabled, RReading, RUnread, RReady; a request refused as the Host stops:
 * HStopping, HConnecting, HReconnectFail, HReturn, shared with the Host's other pages; an enable
 * not known: AUnavailable, AEnd, AStopFail, AStopped, ARead, AReadFail, AActive, ACurrent,
 * AConfirm; enabled, its progress not kept: ASaveFail, ARecover, ARecoverFail, AChanged; stopping
 * this setup: BDrop, BDropFail; an enable refused, that result not kept here, saved again only): created with its name and Avatar ID, installing, enabling and starting
 * nothing; its features and models and its credentials on their own pages, each returning here;
 * then checked as saved and, once its own check passed, enabled as the person chooses, the Host
 * comparing the files that check read; the Host restarted where what was installed needs it, its
 * environment read before the start is offered; and the start reviewed on the Avatar page. Where
 * it stands is kept on this device: left, or the App or the Host restarted, it goes on at the same
 * step; a record this device cannot read is said so and read again, and a save it could not make
 * stops the step that needed it. A result not known is read before anything is asked again;
 * nothing is repeated on its own. A request refused as the Host stopped is reviewed again where it
 * is confirmed only once a check of the Host that ended after the person asked to reconnect
 * verified the same Host.
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import { signInEntry, useReconnect, type BundleSetupState, type CredentialSignInState, type FlowStage } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";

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
  /** The sign-in that can fill its credentials, as it stands (null: none read for it). */
  readonly signIn?: CredentialSignInState | null;
  /** Connect at once: the sign-in page, what it does said first, returning here. */
  readonly onConnect?: () => void;
  /** Another project: the sign-in page, its replacing the saved credentials confirmed apart. */
  readonly onChangeProject?: () => void;
  /** What an earlier sign-in left, or a result unknown, looked at first (the sign-in page). */
  readonly onReviewSignIn?: () => void;
  readonly onAdvance: (stage: FlowStage) => void;
  readonly onCheck: () => void;
  readonly onCheckAsked: () => void;
  readonly onStopCheck: () => void;
  /** After a check stopped unknown: read its settings again (BRead), then confirm a new check. */
  readonly onReadAgain: () => void;
  readonly onNotNow: () => void;
  readonly onNewCheck: () => void;
  readonly onEnable: () => void;
  /** An enable refused, that result not kept on this device: save it again only (nothing sent). */
  readonly onSaveRefusal: () => void;
  /** Keep the current default (the Setup kept, checked, to enable later). */
  readonly onKeepDefault: () => void;
  readonly onReadDefault: () => void;
  /** Stop tracking an enable no reading confirmed (its unknown result kept), as confirmed (AEnd). */
  readonly onStopEnable: () => void;
  /** Tracking stopped, this bundle read as the default (AActive): on with the Setup. */
  readonly onContinueEnabled: () => void;
  /** Enabled, the step after it not kept: save it again, or read the Host again only. */
  readonly onSaveEnabled: () => void;
  readonly onRecover: () => void;
  /** Enabled once, the default another since (AChanged): keep it, the Setup kept to enable later. */
  readonly onKeepMoved: () => void;
  /** A request refused as the Host stopped, reviewed once reconnected: back to the steps, the
   * passed check or the name, where it is confirmed again. */
  readonly onReviewCheck: () => void;
  readonly onReviewEnable: () => void;
  readonly onReviewCreate: () => void;
  /** Whether this setup may be stopped now (nothing of its own held or tracked). */
  readonly canDrop: boolean;
  /** Read again what this device keeps of the Setup, and take it up where it stands. */
  readonly onReopen: () => void;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  readonly onReadRestart: () => void;
  readonly onRestart: () => void;
  /** Finished: the Avatar's start reviewed on the Avatar page. */
  readonly onStart: () => void;
  /** Stop this setup, as confirmed: true once its record on this device is gone. */
  readonly onDrop: () => Promise<boolean>;
  readonly onBack: () => void;
}

export function BundleSetupScreen(props: BundleSetupProps) {
  const text = useText();
  const t = text.first;
  const { entry, state } = props;
  const host = entry.name;
  const [name, setName] = useState("");
  const [avatarId, setAvatarId] = useState<string | null>(null);
  // Confirming, on this page: stopping an enable's tracking (AEnd), a new enable after it
  // (AConfirm), stopping this setup (BDrop, and BDropFail where that could not be kept).
  const [ending, setEnding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dropping, setDropping] = useState<"no" | "asked" | "failed">("no");
  // A request refused as the Host stopped or restarted, while it is shown: reconnecting to it.
  const refused = state.creation.state === "refused" && state.creation.code === "host_stopping" ? "create" : state.asked.step === "refused" && state.asked.code === "host_stopping" ? "check" : state.enabling.state === "stopping" ? "enable" : null;
  const reconnect = useReconnect(props.connection, props.onReconnect, refused);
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
  // A page drawn as field rows in one card under the bundle's name, what to know under it.
  const fields = (title: string, bundle: string, shown: { readonly rows: readonly (readonly [string, string])[]; readonly note: string }, actions: readonly ButtonProps[]) =>
    shell(
      title,
      <View style={styles.stack}>
        <SettingsGroup title={bundle}>
          <RowGroup>
            {shown.rows.map(([label, value], index) => (
              <SettingRow key={`${index}:${label}`} label={label} detail={value} />
            ))}
          </RowGroup>
        </SettingsGroup>
        <Body>{shown.note}</Body>
      </View>,
      actions,
    );
  // Stopping this setup, confirmed: its guidance on this device ends, nothing on the Host changes.
  const drop = () => void props.onDrop().then((done) => (done ? undefined : setDropping("failed")));
  const dropPage = (bundle: string) =>
    dropping === "failed"
      ? page(t.dropFailTitle, t.dropFailLines(host, bundle), [{ label: t.continueSetup, primary: true, onPress: () => setDropping("no") }, { label: t.tryStopAgain, onPress: drop }])
      : page(t.dropTitle, t.dropLines(host, bundle), [{ label: t.keepSettingUp, primary: true, onPress: () => setDropping("no") }, { label: t.dropSetup, onPress: drop }]);
  // A request refused as the Host stopped or restarted (the Host's shared pages for it).
  const stopped = (request: string, kept: string, next: string, onReview: () => void) => {
    const shown = stoppedPage(reconnect.step, { host, request, kept, next, back: t.backToSetup, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview, onLater: props.onBack, t: text.stopping });
    return page(shown.title, shown.lines, shown.actions);
  };

  const creation = state.creation;
  if (creation.state === "creating") return page(t.creating, [t.createLine], [back]);
  if (creation.state === "taken") {
    return page(t.takenTitle, [t.taken(creation.name, creation.free), t.nameNote, t.takenLine], [
      { label: t.createFree(creation.free), primary: true, onPress: () => props.onCreate(creation.free, avatarId === null || avatarId === creation.name ? creation.free : avatarId) },
      { label: t.openSaved, onPress: () => props.onEdit(creation.name) },
    ]);
  }
  if (creation.state === "refused" && creation.code === "host_stopping") return stopped(t.requestCreate(creation.name), t.keptName, t.nextCreate, props.onReviewCreate);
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
  // Refused as the Host stopped or restarted: nothing started; reviewed on its steps once the same
  // Host is verified again, never sent again on its own.
  if (asked.step === "refused" && asked.code === "host_stopping") return stopped(t.requestCheck(bundle), t.keptSettings, t.nextCheck, props.onReviewCheck);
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
  if (enabling.state === "refusalUnsaved") {
    // Refused, as the Host answered; that not kept here, saving it again comes before anything
    // the refusal allows (checking, enabling or keeping the default), and sends nothing (ARefuseSave).
    return fields(t.refuseSaveTitle, bundle, t.refuseSaveCard(host, bundle), [{ label: t.retrySaving, primary: true, onPress: props.onSaveRefusal }, later]);
  }
  if (enabling.state === "stopping") return stopped(t.requestEnable(bundle), t.keptDefault, t.nextEnable, props.onReviewEnable);
  if (enabling.state === "enabled") {
    // Enabled as the Host confirmed: never offered again, its next step kept or saved again.
    if (enabling.kept) return page(t.saveFailTitle, [t.enabledSavingLine], [later]);
    return page(t.saveFailTitle, t.saveFailLines(host, bundle), [{ label: t.retrySaving, primary: true, onPress: props.onSaveEnabled }, { label: t.checkStatus, onPress: props.onRecover }]);
  }
  if (enabling.state === "recovering") return page(t.recoverTitle, t.recoverLines(host, bundle), [{ label: t.readAgain, primary: true, onPress: props.onRecover }, later]);
  if (enabling.state === "recoverFailed") return page(t.recoverFailTitle, t.recoverFailLines(host, bundle), [{ label: t.readAgain, primary: true, onPress: props.onRecover }, later]);
  if (enabling.state === "moved") return page(t.movedTitle, t.movedLines(host, bundle, enabling.current), [{ label: t.keepCurrent, primary: true, onPress: props.onKeepMoved }, { label: t.readAgain, onPress: props.onRecover }]);
  if (enabling.state === "changed") return page(t.changedTitle, t.changedLines(bundle), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, { label: t.viewSettings, onPress: props.onFeatures }]);
  if (enabling.state === "failed") {
    if (enabling.before === null) return page(t.defaultFailedTitle(bundle), t.noDefaultLines(bundle), [{ label: t.retryEnabling, primary: true, onPress: props.onEnable }, { label: t.continueSetup, onPress: props.onKeepDefault }]);
    return page(t.defaultFailedTitle(bundle), t.defaultFailedLines, [{ label: t.setDefault, primary: true, onPress: props.onEnable }, { label: t.keepDefault, onPress: props.onKeepDefault }]);
  }
  // Not known: read again; tracking stopped only as confirmed (AEnd), its stop kept first.
  if (ending && (enabling.state === "unavailable" || enabling.state === "unconfirmed")) {
    return page(t.endEnableTitle, t.endEnableLines(host), [
      {
        label: t.stopTracking,
        primary: true,
        onPress: () => {
          setEnding(false);
          props.onStopEnable();
        },
      },
      { label: t.keepTracking, onPress: () => setEnding(false) },
    ]);
  }
  const stopEnable: ButtonProps = { label: t.stopTracking, onPress: () => setEnding(true) };
  if (enabling.state === "unknown") return page(t.enablePendingTitle(bundle), t.enablePendingLines(host, bundle), [{ label: t.checkStatus, primary: true, onPress: props.onReadDefault }, later]);
  if (enabling.state === "unavailable") return page(t.unavailableTitle, t.unavailableLines(host), [{ label: t.readAgain, primary: true, onPress: props.onReadDefault }, stopEnable]);
  if (enabling.state === "unconfirmed") return page(t.enableReadFailTitle, t.enableReadFailLines(enabling.current), [{ label: t.checkAgain, primary: true, onPress: props.onReadDefault }, stopEnable]);
  if (enabling.state === "stopUnsaved") return page(t.stopFailTitle, t.stopFailLines(host, bundle), [{ label: t.retrySaving, primary: true, onPress: props.onStopEnable }, later]);
  if (enabling.state === "stopped") {
    // No longer tracked, its result unknown still: the Host read first, only as asked; then this
    // bundle the default goes on as chosen, or another kept, or a new enable confirmed (compared
    // against the check's files by the Host).
    // Its check let go since (a file saved after it): checked again first, before any new enable,
    // the earlier result kept unknown (ARecheck); nothing of the Host needs reading for that.
    if (flow.checked === null) return fields(t.recheckTitle(bundle), bundle, t.recheckCard(bundle), [{ label: t.checkSettings, primary: true, onPress: props.onCheck }, { label: t.keepUnchanged, onPress: props.onKeepDefault }]);
    const readAgain: ButtonProps = { label: t.readAgain, primary: true, onPress: props.onReadDefault };
    if (enabling.reading) return page(t.readDefaultTitle, t.readDefaultLines(host, bundle), [readAgain, later]);
    if (enabling.failed) return page(t.readDefaultFailTitle, t.readDefaultFailLines(host, bundle), [readAgain, later]);
    if (enabling.current === undefined) return page(t.trackingStoppedTitle, t.trackingStoppedLines(host, bundle), [{ label: t.readCurrent, primary: true, onPress: props.onReadDefault }, later]);
    if (enabling.current === bundle) return page(t.activeTitle(bundle), t.activeLines(host, bundle), [{ label: t.continueSetup, primary: true, onPress: props.onContinueEnabled }, back]);
    const current = enabling.current;
    if (confirming && flow.checked !== null) {
      return page(t.confirmTitle(bundle), t.confirmLines(host, bundle, current), [
        {
          label: t.enable(bundle),
          primary: true,
          onPress: () => {
            setConfirming(false);
            props.onEnable();
          },
        },
        { label: t.notNowEnable, onPress: () => setConfirming(false) },
      ]);
    }
    return page(t.currentTitle, t.currentLines(host, bundle, current), [
      { label: t.reviewActivation, primary: true, onPress: () => setConfirming(true) },
      { label: t.keepUnchanged, onPress: props.onKeepDefault },
    ]);
  }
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

  // Its steps (BSteps): each the person's to take, in order; stopping it confirmed first.
  if (dropping !== "no" && (props.canDrop || dropping === "failed")) return dropPage(bundle);
  const at = STEPS.indexOf(flow.stage);
  const status = (step: FlowStage) => {
    if (STEPS.indexOf(step) < at) return t.stepDone;
    if (step === flow.stage) return t.stepCurrent(t.stepActions[step] ?? step);
    if (step === "restart") return t.stepIfNeeded;
    return step === "start" ? t.stepConfirmLater : t.stepLater;
  };
  // The credentials step's sign-in (L0, LCreds): connecting offered only where nothing earlier is
  // to be looked at first and nothing is saved; saved credentials used or their project changed;
  // being read, a result unknown or something an earlier sign-in left: looked at first.
  const signIn = flow.stage === "credentials" && props.signIn ? props.signIn : null;
  const entryKind = signIn === null ? "absent" : signInEntry(signIn);
  const service = signIn !== null && signIn.offer.state === "read" && signIn.offer.method !== null ? signIn.offer.method.name : t.callsLabel;
  const connecting: { readonly value: string; readonly note: string; readonly actions: ButtonProps[] } | null =
    entryKind === "checking"
      ? { value: t.signInChecking, note: t.signInCheckingNote, actions: [later] }
      : entryKind === "attention"
        ? { value: t.signInAttention, note: t.signInAttentionNote, actions: [{ label: t.checkService(service), primary: true, onPress: () => props.onReviewSignIn?.() }, later] }
        : entryKind === "none"
          ? { value: t.signInNone, note: t.signInNoneNote, actions: [{ label: t.connectService(service), primary: true, onPress: () => props.onConnect?.() }, { label: t.enterDetails, onPress: props.onCredentials }] }
          : entryKind === "saved"
            ? { value: t.signInSaved(host), note: t.signInSavedNote(service), actions: [{ label: t.useExisting, primary: true, onPress: () => props.onAdvance("check") }, { label: t.manageCredentials, onPress: props.onCredentials }] }
            : entryKind === "manual"
              ? { value: t.signInManual, note: t.signInManualNote(host), actions: signIn?.offer.state === "read" && signIn.offer.saved ? [{ label: t.useExisting, primary: true, onPress: () => props.onAdvance("check") }, { label: t.enterDetails, onPress: props.onCredentials }] : [{ label: t.enterDetails, primary: true, onPress: props.onCredentials }, { label: t.continueStep, onPress: () => props.onAdvance("check") }] }
              : null;
  const actions: ButtonProps[] =
    flow.stage === "settings"
      ? [{ label: t.chooseFeatures, primary: true, onPress: props.onFeatures }, { label: t.continueStep, onPress: () => props.onAdvance("credentials") }]
      : connecting !== null
        ? connecting.actions
        : flow.stage === "credentials"
          ? [{ label: t.credentials, primary: true, onPress: props.onCredentials }, { label: t.continueStep, onPress: () => props.onAdvance("check") }]
          : [{ label: t.checkSettings, primary: true, onPress: props.onCheck }];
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
      {connecting !== null ? (
        <SettingsGroup title={t.credentials}>
          <RowGroup>
            {entryKind === "saved" ? (
              // LCreds: the project changed from its own row, its replacing confirmed apart.
              <SettingRow label={t.changeProject} detail={connecting.value} onPress={() => props.onChangeProject?.()} />
            ) : (
              <>
                <SettingRow label={service} detail={connecting.value} />
                <SettingRow label={t.keysSavedLabel} detail={t.keysSavedOn(host)} />
              </>
            )}
          </RowGroup>
          <Body>{connecting.note}</Body>
        </SettingsGroup>
      ) : null}
      <Notice>{t.stepsNote(bundle)}</Notice>
    </View>,
    [...actions, ...(props.canDrop ? [{ label: t.dropSetup, onPress: () => setDropping("asked") }] : [])],
  );

}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
