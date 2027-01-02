/**
 * A configuration set up from the App (Setup · first use): created with its name and Avatar ID,
 * installing, enabling and starting nothing (BName); its five steps each the route's own page
 * (`renderStep`: 01 Parts to 05 Credentials, "Step n of 5"); then its check, each item as the
 * Host reports it, a count and a bar only once the total is known, nothing advanced by time; every
 * end of that check with a way on, an item that needs attention repaired at the step holding it
 * (BCheck, BUnknown, BCheckFailed, BSummary, BRefused, BChanged, BEnd, BStoreFail, BStopped, BRead,
 * BReadFail, BNew, BStorage); enabled as the person chooses once its own check passed, the Host
 * comparing the files that check read (MChecked, BDefault, BNoDefault, BEnablePending,
 * BEnableReadFail; an enable not known: AUnavailable, AEnd, AStopFail, AStopped, ARead, AReadFail,
 * AActive, ACurrent, AConfirm; enabled, its progress not kept: ASaveFail, ARecover, ARecoverFail,
 * AChanged; an enable refused, that result not kept here, saved again only); the Host's
 * environment and the Avatar read before the start (RReading), the Host restarted where it needs
 * one, the start confirmed once (RStart) and followed as the Host answers it (RStartWait,
 * RStartEnd, RStartStopped, RStartStopFail, RStartRead, RStartReadFail); found running, shown as it
 * runs. Where it stands is kept on this device: left, or the App or the Host restarted, it goes on
 * at the same step; a record this device cannot read is said so and read again, and a save it
 * could not make stops the step that needed it. A result not known is read before anything is
 * asked again; nothing is repeated on its own. A request refused as the Host stopped is reviewed
 * again where it is confirmed only once a check of the Host that ended after the person asked to
 * reconnect verified the same Host (HStopping, HConnecting, HReconnectFail, HReturn). Stopping
 * this setup is confirmed first (BDrop, BDropFail).
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading, Stack, type Activity } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useLanguage, useText, type Language, type Messages } from "../../../../../../i18n";
import type { CheckItem } from "../../../../../../protocol";
import type { FlowStage, Reached } from "../../../../../../services/hosts/host/setup/edit/drafts";
import { checkRun, endedAs, startChanged, useReconnect, type BundleSetupState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";
import { CheckRunBody, checkTitle } from "./CheckRun";

/** A bundle's name as the Host takes one. */
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** The five steps, each a page of its own (the route's). */
const STEPS: readonly FlowStage[] = ["parts", "install", "capabilities", "models", "credentials"];

export interface BundleSetupProps extends HostPageProps {
  readonly state: BundleSetupState;
  readonly onCreate: (name: string, avatarId: string) => void;
  readonly onRecheck: () => void;
  /** Open a bundle's saved settings, outside this Setup (a name taken). */
  readonly onEdit: (bundle: string) => void;
  /** A step's own page (01 to 05), the route's to draw. */
  readonly renderStep: (stage: FlowStage) => ReactNode;
  /** Whether something here repairs a check that needs attention (`repairAt`): a service whose
   * address no setting here types is checked again, nothing else. */
  readonly repairable: (item: CheckItem) => boolean;
  /** A check that needs attention, repaired where it is: the step or the field that holds it. */
  readonly onRemedy: (item: CheckItem) => void;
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
  /** Read the Host again before the start (its environment, the Avatar's state). */
  readonly onReadBeforeStart: () => void;
  /** Start the Avatar, as confirmed once. */
  readonly onStartAvatar: () => void;
  /** Stop tracking a start no reading can tell (its unknown result kept first). */
  readonly onStopStart: () => void;
  /** A start that ended without succeeding, shown: let go, the Host read again. */
  readonly onStartShown: () => void;
  /** The Avatar as it runs, on its page (the Setup finished, or found running). */
  readonly onOpenAvatar: () => void;
  /** Finish again on this device a Setup whose start succeeded: its success kept, its request
   * and record let go; the Host asked nothing. */
  readonly onFinishStarted: () => void;
  /** Stop this setup, as confirmed: true once its record on this device is gone. */
  readonly onDrop: () => Promise<boolean>;
  readonly onBack: () => void;
}

/** How one check ended, in words (`passed`: what passing it says): as the Host reported it, what it
 * said beside a failure; not reported (`undefined`), `missing`, never taken for passed. */
function resultOf(result: Pick<CheckItem, "state" | "reason" | "detail"> | undefined, g: Messages["guided"], passed: string, missing: string): string {
  if (result === undefined) return missing;
  if (result.state === "passed") return passed;
  if (result.state === "skipped" && result.reason === "unchanged") return g.unchanged;
  return [g.checkStates[result.state] ?? result.state, result.state === "failed" ? result.detail : null].filter((part): part is string => part !== null && part !== "").join(" · ");
}

/** The parts a check ran, in words: each passed (or kept unchanged), those that need attention by
 * name, else not run. None listed: no parts only where its configuration loaded (the Host lists
 * each part once it has), else not checked, never taken for none. */
function partsOf(items: readonly CheckItem[], g: Messages["guided"], language: Language): string {
  const parts = items.filter((item) => item.scope === "part");
  if (parts.length === 0) return items.some((item) => item.scope === "configuration" && item.state === "passed") ? g.noParts : g.notChecked;
  const failed = parts.filter((item) => item.state === "failed");
  if (failed.length > 0) return g.partsAttention(failed.length, parts.length, failed.map((item) => checkTitle(item, language, g)).join(", "));
  const passed = parts.every((item) => item.state === "passed" || (item.state === "skipped" && item.reason === "unchanged"));
  return passed ? g.partsPassed(parts.length) : (g.checkStates.skipped ?? "skipped");
}

export function BundleSetupScreen(props: BundleSetupProps) {
  const text = useText();
  const { language } = useLanguage();
  const t = text.first;
  const g = text.guided;
  const { entry, state } = props;
  const host = entry.name;
  const [name, setName] = useState("");
  const [avatarId, setAvatarId] = useState<string | null>(null);
  // Confirming, on this page: stopping an enable's tracking (AEnd), a new enable after it
  // (AConfirm), stopping this setup (BDrop, and BDropFail where that could not be kept).
  const [ending, setEnding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dropping, setDropping] = useState<"no" | "asked" | "failed">("no");
  // A check that ended: every result shown, not only what needs attention (and back to those).
  const [all, setAll] = useState(false);
  // What a check's results cover (CheckScope), from the results that ended (its settings' row) or
  // a finished Setup's facts (its network connection's), back to them as they were shown.
  const [details, setDetails] = useState(false);
  // A request refused as the Host stopped or restarted, while it is shown: reconnecting to it.
  const refused = state.creation.state === "refused" && state.creation.code === "host_stopping" ? "create" : state.asked.step === "refused" && state.asked.code === "host_stopping" ? "check" : state.enabling.state === "stopping" ? "enable" : null;
  const reconnect = useReconnect(props.connection, props.onReconnect, refused);
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };
  const later: ButtonProps = { label: t.leave, onPress: props.onBack };

  // `lead`: what it is about under its title (the Host, else as given: the Host and the bundle).
  // `activity`: what its work is doing, beside the title (App / Settings / Activity).
  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[], lead: string = t.context(host), activity?: Activity) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <Stack>
        <PageHeading title={title} lead={lead} activity={activity} />
        {state.unsaved ? <Notice>{t.notKept}</Notice> : null}
        {body}
      </Stack>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[]) => <FactCard outlined fact={{ caption: host, title, lines: [...lines] }} />;
  const page = (title: string, lines: readonly string[], actions: readonly ButtonProps[], activity?: Activity) => shell(title, fact(title, lines), actions, t.context(host), activity);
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
  // A page drawn as rows of what was read, in one card under the Host, what to know under it.
  const rows = (pairs: readonly (readonly [string, string])[], note: string, title: string, actions: readonly ButtonProps[], activity?: Activity) =>
    shell(
      title,
      <View style={styles.stack}>
        <SettingsGroup title={host}>
          <RowGroup>
            {pairs.map(([label, value]) => (
              <SettingRow key={label} label={label} detail={value} />
            ))}
          </RowGroup>
        </SettingsGroup>
        <Body>{note}</Body>
      </View>,
      actions,
      t.context(host),
      activity,
    );
  // Stopping this setup, confirmed: its guidance on this device ends, nothing on the Host changes.
  const drop = () => props.onDrop().then((done) => (done ? undefined : setDropping("failed")));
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
  // A check's network connection, as it reached the services its parts reach (a connection only).
  const network = (reached: Reached | null) => (reached === null ? g.servicesUnknown : reached.total === 0 ? g.noServices : reached.passed === reached.total ? g.reachableOnly : g.servicesReached(reached.passed, reached.total));
  // What results cover (CheckScope), under `caption`, each row apart, from the results of the check
  // it opened from; what is not known said so. Back to the results as they were shown.
  const scopePage = (caption: string, scope: readonly (readonly [string, string])[], note: string) =>
    shell(
      g.checkDetails,
      <View style={styles.stack}>
        <SettingsGroup title={caption}>
          <RowGroup>
            {scope.map(([label, value]) => (
              <SettingRow key={label} label={label} detail={value} />
            ))}
          </RowGroup>
        </SettingsGroup>
        <Body>{note}</Body>
      </View>,
      [{ label: g.backToResults, primary: true, onPress: () => setDetails(false) }, back],
      g.hostAndBundle(host, bundle),
    );
  if (state.record === "failed") return page(t.storageTitle, t.storageLines, [{ label: t.readAgain, primary: true, onPress: props.onReopen }, later]);
  // Started as the Host confirmed: the Setup finished, never a start again. Just now: the Avatar
  // as that start left it; earlier: how it runs now is the Avatar page's. Its finish on this
  // device not done (its success or its record not kept, its request not let go): said so, done
  // again as asked, asking the Host nothing.
  if (state.started !== null) {
    // Anything of its start still held here (read back, not known, or not let go) leaves it unfinished.
    const unfinished = state.unsaved || (state.asked.step !== "idle" && state.asked.change === "start");
    const now = state.started === "now";
    // Its record on this device not cleared (RRecord): its success said, what is left this
    // device's alone, retried as asked (read back first where its request is), never a start.
    if (unfinished) {
      const record: (readonly [string, string])[] = [
        [g.startResult, g.startSuccessful],
        [g.configuration, bundle],
        [g.setupRecord, g.recordNotCleared],
      ];
      return rows(record, g.recordNote, g.startedTitle, [{ label: g.retryCleanup, primary: true, onPress: props.onFinishStarted }, { label: g.viewRunning, onPress: props.onOpenAvatar }]);
    }
    // Finished (RActive): each fact apart, none standing for another: the settings as checked,
    // the network connection then (a connection taken, never a key, a model or a call), the
    // Avatar as it runs, and its call, which nothing the Host reports shows: not yet verified.
    const reached = state.reached === null ? g.servicesUnknown : state.reached.total === 0 ? g.noServices : state.reached.passed === state.reached.total ? g.reachableLastCheck : g.servicesReached(state.reached.passed, state.reached.total);
    // As read from the Host now, never taken from the start's success alone.
    const read = now && state.avatar.state === "read" ? state.avatar.avatar.state : null;
    const running = read === null ? g.startedBySetup : g.avatarIn(g.avatarStates[read] ?? read, bundle);
    const facts: (readonly [string, string])[] = [
      [g.settingsCheck, g.passedLastCheck],
      [g.services, reached],
      [g.avatarStatus, running],
      [g.call, g.notYetVerified],
    ];
    const note = [g.callNote, ...(read === null ? [g.startedEarlierLine] : [])].join(" ");
    // The Avatar as read now.
    // Its network connection's (Network connection · Details): the settings as checked, the network
    // as reached then (DNS, TCP and TLS alone), the Avatar as read now; the call nothing reports.
    if (details) return scopePage(g.scopeCaption, [[g.settingsCheck, g.settingsValid], [g.services, network(state.reached)], [g.avatarStatus, running]], g.scopeNote);
    return shell(
      read === "running" ? g.runningTitle : g.startedTitle,
      <View style={styles.stack}>
        <SettingsGroup title={host}>
          <RowGroup>
            {facts.map(([label, value]) => (label === g.services ? <SettingRow key={label} label={g.servicesDetails} detail={value} onPress={() => setDetails(true)} /> : <SettingRow key={label} label={label} detail={value} />))}
          </RowGroup>
        </SettingsGroup>
        <Body>{note}</Body>
      </View>,
      [{ label: g.openAvatar, primary: true, onPress: props.onOpenAvatar }],
      g.hostAndBundle(host, bundle),
    );
  }
  if (flow === null) {
    // Not begun: being read, or a new Setup this device could not keep (nothing asked under it).
    if (state.record === "reading") return page(t.continueTitle(bundle), [t.readingRecord], [back]);
    return page(t.continueTitle(bundle), [t.notKept], [{ label: t.tryAgain, primary: true, onPress: props.onReopen }, back]);
  }

  // A step of its own: its page, the route's, unless what this Setup asked is under way or held.
  const asked = state.asked;
  if (STEPS.includes(flow.stage) && asked.step === "idle") return <>{props.renderStep(flow.stage)}</>;

  // Its own start, as the Host answers it (the start stage's).
  if (asked.step !== "idle" && asked.change === "start") return startPage();

  // Its own check, as the Host answers it, before anything new: each check as it is reported.
  const run = checkRun(asked);
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") {
    return shell(g.checkingTitle(bundle), <CheckRunBody run={run} rechecking={state.rechecking} bundle={bundle} />, [{ label: g.leaveForNow, onPress: props.onBack }]);
  }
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
  if (check !== null && check.state === "refused") {
    // Each check that needs attention, with what repairs it where something here does: the step
    // or the field that holds it.
    const failed = run.items.filter((item) => item.state === "failed");
    const first = failed.find((item) => props.repairable(item)) ?? null;
    // A service's server at fault: its address edited where it is written (BCheckFailed).
    const server = first !== null && first.kind === "reachability" && first.remedy === "settings";
    const repair: ButtonProps[] = first === null ? [] : [{ label: server ? g.editServer : (g.remedies[first.remedy!] ?? g.remedies.settings!), primary: true, onPress: () => props.onRemedy(first) }];
    // Why each service was not checked, as it is: an address edited here, the Host's network (a
    // fixed address, or one no setting here types), a connection this Host can't check here
    // (BUnverified: only checked again), or what the parts reach not read.
    const services = failed.filter((item) => item.kind === "reachability");
    const unreached = services.filter((item) => item.reason === "unreachable");
    const unverified = services.filter((item) => item.reason === "unverifiable");
    const notes = [
      unreached.some((item) => item.remedy === "settings" && props.repairable(item)) ? g.serviceRepairNote : null,
      unreached.some((item) => item.remedy !== "settings" || !props.repairable(item)) ? g.networkNote(host) : null,
      unverified.length > 0 ? g.unverifiedNote(host) : null,
      services.some((item) => item.reason !== "unreachable" && item.reason !== "unverifiable") ? g.unreadNote : null,
      failed.length > services.length ? g.validationOnly : null,
    ].filter((note): note is string => note !== null);
    const shown = all ? run.items : run.items.filter((item) => item.state === "failed" || item.state === "skipped");
    if (details) {
      // From its settings' row (Settings · Details): its configuration, its parts and the
      // credentials they need, as this check reported each.
      const configuration = run.items.find((item) => item.scope === "configuration");
      const credentials = run.items.find((item) => item.scope === "credentials");
      return scopePage(
        g.settingsCaption,
        [
          [g.configuration, resultOf(configuration, g, g.settingsValid, g.notChecked)],
          [g.partsNeeded, partsOf(run.items, g, language)],
          [g.checkItems.credentials!, resultOf(credentials, g, g.checkStates.passed!, g.notChecked)],
        ],
        g.validationOnly,
      );
    }
    const body =
      failed.length > 0 ? (
        <View style={styles.stack}>
          <Body>{g.failedLine(failed.length)}</Body>
          <CheckRunBody run={run} items={shown} rechecking={false} bundle={bundle} details={{ scope: "configuration", label: g.settingsDetails, onPress: () => setDetails(true) }} more={{ label: all ? g.issuesOnly : g.allResults, onPress: () => setAll(!all) }} />
          {notes.map((note) => (
            <Body key={note}>{note}</Body>
          ))}
        </View>
      ) : (
        fact(t.failedTitle, [...t.failedLines, ...(check.detail === null ? [] : [check.detail])])
      );
    const title = failed.length === 0 ? t.failedTitle : unverified.length === failed.length ? g.unverifiedTitle : g.failedTitle(bundle);
    // Checked again: its results shown as each new check's are, what needs attention first.
    const again = () => (setAll(false), setDetails(false), props.onCheck());
    return shell(title, body, repair.length > 0 ? [...repair, { label: g.checkAgain, onPress: again }] : [{ label: g.checkAgain, primary: true, onPress: again }, back]);
  }
  // Ended without saying whether it passed: checked again, or back to the steps to look.
  if (check !== null && check.state === "untold") return page(t.untoldTitle, [t.untoldLine(check.detail ?? "")], [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, { label: g.backToCredentials, onPress: () => props.onAdvance("credentials") }, back]);
  if (check !== null && check.state === "summary") return page(t.summaryTitle, t.summaryLines(host, bundle, check.ended), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, back]);
  if (check !== null && check.state === "passed" && flow.checked === null && asked.step === "ended") {
    // Passed, its result not kept on this device: kept on trying again, the check not sent again.
    return page(t.unkeptTitle, [t.unkeptLine], [{ label: t.tryAgain, primary: true, onPress: props.onReopen }, back]);
  }

  // Enabling it, as the person chose.
  const enabling = state.enabling;
  if (enabling.state === "setting") return page(t.enableTitle, [t.enablingLine], [later], "run");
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
  if (enabling.state === "changed") return page(t.changedTitle, t.changedLines(bundle), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, { label: t.viewSettings, onPress: () => props.onAdvance("models") }]);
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
    // choice (MChecked), as it finished and as it is taken up again; what its results cover from
    // its settings and models' row (Settings & models · Details), the Avatar not started by it.
    const { reached, results } = flow.checked;
    if (details) {
      // Its configuration and its models and packages as that check reported them (kept with it;
      // a record kept before they were says they are not known), and its network as reached.
      const of = (scope: "configuration" | "models", passed: string) => (results === null ? g.notKeptHere : resultOf(results.find((one) => one.scope === scope), g, passed, g.notChecked));
      return scopePage(
        g.modelsCaption,
        [
          [g.configuration, of("configuration", g.settingsValid)],
          [g.checkItems.models!, of("models", g.checkStates.passed!)],
          [g.services, network(reached)],
        ],
        g.scopeNote,
      );
    }
    return shell(
      t.passedTitle(bundle),
      <View style={styles.stack}>
        {fact(t.passedTitle(bundle), t.passedLines(bundle))}
        {/* Its network connection as reached then, apart from the validation: every service
            reached, as no check passes otherwise. */}
        <RowGroup>
          <SettingRow label={g.modelsDetails} detail={g.checkStates.passed} onPress={() => setDetails(true)} />
          {reached === null || reached.total === 0 ? null : <SettingRow label={g.services} detail={g.servicesReached(reached.passed, reached.total)} />}
        </RowGroup>

        <Body>{g.enableNote(bundle)}</Body>
      </View>,
      [{ label: t.enable(bundle), primary: true, onPress: props.onEnable }, { label: t.keepUnchanged, onPress: props.onKeepDefault }],
    );
  }

  // Enabled: the Host's restart where it needs one, its environment and the Avatar read before the
  // start (RReading), then its one confirmation (RStart); found running, the Avatar as it runs.
  const restart = state.restart;
  if (flow.stage === "restart" || flow.stage === "start") return startPage();

  // Checking, nothing asked yet (left before it began): checked as the person asks; stopping this
  // setup confirmed first.
  if (dropping !== "no" && (props.canDrop || dropping === "failed")) return dropPage(bundle);
  return page(t.continueTitle(bundle), [g.validationOnly], [{ label: t.checkSettings, primary: true, onPress: props.onCheck }, { label: g.backToCredentials, onPress: () => props.onAdvance("credentials") }, ...(props.canDrop ? [{ label: t.dropSetup, onPress: () => setDropping("asked") }] : [])]);

  /** The start stage: the Host's restart where it needs one; the environment and the Avatar read
   * (RReading); one confirmation (RStart); the start as the Host answers it (RStartWait,
   * RStartEnd, RStartStopFail); a start no longer tracked (RStartStopped, RStartRead,
   * RStartReadFail); the Avatar found running. */
  function startPage(): ReactNode {
    const avatar = state.avatar;
    const leaveNow: ButtonProps = { label: g.leaveForNow, onPress: props.onBack };
    const earlier: readonly (readonly [string, string])[] = flow!.startStopped !== null ? [[g.previousStart, g.unknownStopped]] : [];

    // The start this Setup asked, as the Host answers it.
    if (asked.step !== "idle" && asked.change === "start") {
      if (asked.step === "storage") return page(t.storeTitle, [t.storeLine], [{ label: t.readAgain, primary: true, onPress: props.onCheckAsked }, leaveNow]);
      if (asked.step === "unknown" && asked.final) {
        if (state.unsaved) return rows([[g.onThisDevice, g.saveFailed], [g.previousStart, g.resultUnknown], [g.avatar, g.mayBeRunning]], g.startStopFailNote, g.startStopFailTitle, [{ label: g.retrySaving, primary: true, onPress: props.onStopStart }, leaveNow]);
        return rows([[g.startRequest, g.noLongerAvailable], [g.avatar, g.mayBeRunning], [g.onThisDevice, g.staysUnknown]], g.startEndNote(host), g.startEndTitle, [{ label: g.stopTracking, primary: true, onPress: props.onStopStart }, leaveNow]);
      }
      if (asked.step === "refused" && asked.code === "host_stopping") return stopped(t.requestStart(bundle), t.keptDefault, t.nextStart, props.onStartShown);
      // A file saved after its check: checked again before any start, never started over it.
      if (startChanged(asked)) return rows([[g.startRequest, g.configurationChanged]], g.startChangedNote, g.startFailedTitle, [{ label: g.checkAgain, primary: true, onPress: props.onStartShown }, leaveNow]);
      if (asked.step === "refused") return rows([[g.startRequest, g.startRefused(asked.code)]], g.startFailedNote, g.startFailedTitle, [{ label: g.readAgain, primary: true, onPress: props.onStartShown }, leaveNow]);
      if (asked.step === "ended" && endedAs(asked) !== "succeeded") {
        const ended = endedAs(asked);
        const message = asked.operation?.error?.message ?? asked.summary?.error?.message ?? (ended === null ? "" : (g.startEnded[ended] ?? ended));
        return rows([[g.startRequest, message]], g.startFailedNote, g.startFailedTitle, [{ label: g.readAgain, primary: true, onPress: props.onStartShown }, leaveNow]);
      }
      // Sent, read back or under way: followed as it goes (nothing to press to see it move); its
      // following interrupted, or not known yet: the same request checked again, never sent anew.
      const following = asked.step === "sending" || asked.step === "reading" || (asked.step === "accepted" && !asked.stale);
      const waitRows: readonly (readonly [string, string])[] = [[g.startRequest, g.waitingFor(host)], [g.avatar, g.notConfirmed], [g.configuration, bundle]];
      if (following) return rows(waitRows, g.startWaitNote, g.startWaitTitle, [{ ...leaveNow, primary: true }], asked.step === "reading" ? "read" : "run");
      return rows(waitRows, g.startWaitNote, g.startWaitTitle, [{ label: g.checkAgain, primary: true, onPress: props.onCheckAsked }, leaveNow], asked.step === "accepted" ? "interrupted" : "unknown");
    }

    // A start no longer tracked: the Host read only as asked; the earlier result stays unknown.
    if (flow!.startStopped !== null && avatar.state === "none") {
      return rows([[g.previousStart, g.resultUnknown], [g.avatar, g.checkCurrentState], [g.configuration, bundle]], g.startStoppedNote(host), g.startStoppedTitle, [{ label: g.checkCurrent, primary: true, onPress: props.onReadBeforeStart }, leaveNow]);
    }
    if (avatar.state === "reading" || avatar.state === "none" || restart.state === "reading") {
      if (flow!.startStopped !== null) return rows([...earlier, [g.host, g.verifying], [g.avatar, g.readingState]], g.startReadNote(bundle), g.startReadTitle(host), [leaveNow]);
      return rows([[g.configuration, g.enabled(bundle)], [g.host, g.readingEnvironment], [g.avatar, g.readingAvatar]], g.beforeNote, g.readingHost(host), [{ label: g.backToSetup, onPress: props.onBack }]);
    }
    if (avatar.state === "failed" || restart.state === "failed") {
      if (flow!.startStopped !== null) return rows([...earlier, [g.host, g.checkThisHost(host)], [g.avatar, g.avatarUnread]], g.startReadFailNote, g.startReadFailTitle, [{ label: g.readAgain, primary: true, onPress: props.onReadBeforeStart }, leaveNow]);
      return rows([[g.configuration, g.enabled(bundle)], [g.host, restart.state === "failed" ? g.environmentUnread : g.environmentReady], [g.avatar, avatar.state === "failed" ? g.avatarUnread : g.readingAvatar]], g.startReadFailNote, g.startReadFailTitle, [{ label: g.readAgain, primary: true, onPress: props.onReadBeforeStart }, leaveNow]);
    }
    const running = avatar.state === "read" ? avatar.avatar.state : null;
    if (running === null || restart.state !== "read") return rows([[g.configuration, g.enabled(bundle)], [g.host, g.readingEnvironment], [g.avatar, g.readingAvatar]], g.beforeNote, g.readingHost(host), [{ label: g.backToSetup, onPress: props.onBack }]);
    if (running !== "stopped" && running !== "failed") {
      return rows([...earlier, [g.avatar, g.avatarStates[running] ?? running], [g.configuration, g.enabled(bundle)]], g.runningLine(bundle), running === "running" ? g.runningTitle : g.readingHost(host), [{ label: g.openAvatar, primary: true, onPress: props.onOpenAvatar }, { label: g.readAgain, onPress: props.onReadBeforeStart }]);
    }
    if (restart.needed) return page(t.enabledTitle(bundle), [t.enabledLine, t.restartFirst], [{ label: t.reviewRestart, primary: true, onPress: props.onRestart }, { label: t.later, onPress: props.onBack }]);
    // Ready, and stopped: its one confirmation (RStart).
    return rows([...earlier, [g.configuration, g.enabled(bundle)], [g.host, g.environmentReady], [g.avatar, g.avatarStates[running] ?? running]], g.startNote(host), g.startTitle(bundle), [{ label: g.startAvatar, primary: true, onPress: props.onStartAvatar }, { label: g.notNow, onPress: props.onBack }]);
  }
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
