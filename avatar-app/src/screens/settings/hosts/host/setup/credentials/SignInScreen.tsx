/**
 * A bundle's credentials filled by signing in to their service on the chosen Host (Setup ·
 * Credentials, the connection pages: CEntry, CNoKey, CUnsupported, CStart, CPrepare, CLink,
 * COpenFail, CWait, COther, CLoading, CProjects, CReview, CReplace, CKeep, CSaving, CReady, CSession,
 * CKey, CBrowserCancel, CExpired, CNone, CDenied, CFail, CCleanDone, CCleanFail, CCleanWait,
 * CCancel, CStopping, CCancelled, CCancelLeft, CQuery, CUnknown, CEnd, CStopFail, CStopped,
 * CReadFail, CCurrent, CReadOnly, CNew, CStore, CHistory, CHistoryFail, CLeft, CForget, CForgotten,
 * CSignOut, CExited, CResolved; a request refused as the Host stops: HStopping, HConnecting,
 * HReconnectFail, HReturn). Each page's facts are field rows in one card under the bundle's name
 * (a row marked "›" opens what it names), what to know under it, then its actions.
 *
 * What connecting does is said first; once asked, the Host gets a sign-in link, which this device
 * opens at a press of its own (or shares with another device the person controls; a browser that
 * does not open is said, the link kept); the projects the account can use are listed here, the one
 * chosen confirmed with what its key is and where it is saved, and replacing saved credentials
 * confirmed apart; the Host then creates one key, saves it with the server and ends its temporary
 * sign-in. Every end says how it ended and, apart from that, what it left as the Host says it (a
 * cancel is not a key removed nor a sign-out confirmed), with a check to retry where something is
 * left. A request whose result no reading can tell is tracked until the person stops, its result
 * kept unknown, and nothing new is asked until this device's record of it is read and the Host's
 * current credentials read; what earlier sign-ins left is listed whole, checked again, or let go
 * all together as shown and confirmed. The service is named as the Host names it.
 */
import { useState } from "react";
import { Share, View } from "react-native";

import { Body, FactCard, Notice, PageHeading, type Activity, Stack } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import type { SignInCard } from "../../../../../../i18n/messages/host/setup/en";
import { signInEnded, useReconnect, type CredentialSignInState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";

export interface SignInProps extends HostPageProps {
  readonly bundle: string;
  readonly method: string;
  readonly state: CredentialSignInState;
  readonly onRead: () => Promise<unknown>;
  /** This device's record of earlier sign-ins, read again. */
  readonly onReadHistory: () => Promise<unknown>;
  readonly onStart: () => Promise<unknown>;
  /** Open the page to approve the sign-in at, on this device: whether it opened. */
  readonly onOpen: (link: string) => Promise<boolean>;
  readonly onReadStep: () => Promise<unknown>;
  readonly onPick: (project: string | null) => void;
  readonly onChoose: () => Promise<unknown>;
  readonly onCancel: () => Promise<unknown>;
  readonly onCheck: () => Promise<unknown>;
  readonly onDone: () => Promise<unknown>;
  /** What earlier sign-ins left checked again, letting go of those named (as shown, confirmed). */
  readonly onCleanUp: (forget: readonly string[]) => Promise<unknown>;
  /** What the ended request left checked again, its shown end let go first. */
  readonly onRetryCleanup: () => Promise<unknown>;
  /** Follow-up stopped: kept unknown here, the end let go, the Host's credentials read. */
  readonly onReadAfterForget: () => Promise<unknown>;
  /** The unknown of records a check let go kept here again, where it could not be. */
  readonly onKeepLetGo: () => Promise<unknown>;
  readonly onStopTracking: () => Promise<unknown>;
  readonly onReadCurrent: () => Promise<unknown>;
  /** A new action confirmed after one stopped unknown: then connecting is offered again. */
  readonly onNewAction: () => Promise<unknown>;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  /** The details typed by hand instead (the credentials page's manual entry). */
  readonly onManual: () => void;
  /** Its end let go, then the credentials page, to check what is saved there. */
  readonly onCheckCredentials: () => Promise<unknown>;
  /** Asked from a Setup under way (as its request says, else as opened): going on returns to its
   * credentials step. */
  readonly inSetup?: boolean;
  /** Opened to connect at once (a Setup's credentials step): what connecting does is said first
   * (CStart), wherever nothing earlier is to be looked at first. */
  readonly opening?: "start";
  /** Its end let go here first (this device's record of it; only that, again, where it could not
   * be written), then back to where it was asked from: the Setup under way's credentials step,
   * read again, nothing checked; else the credentials. Nothing moves where it is not let go. */
  readonly onFinished: () => Promise<unknown>;
  /** Back to where it was asked from, nothing held here. */
  readonly onBack: () => void;
  /** Leave for now: this Host's Setup, the request held here and on the Host as it stands. */
  readonly onLeave: () => void;
}

/** What the person is confirming or looking at on this page, before anything is sent. */
type Local = "none" | "start" | "opened" | "openFailed" | "other" | "cancel" | "replace" | "keep" | "end" | "new" | "reconnected" | "forget";

type Cleanup = Readonly<Record<string, string>>;
type Rows = readonly (readonly [string, string])[];
/** A row of the card that opens what it names (Figma's "›"), placed after the field rows or at `at`. */
type Link = { readonly label: string; readonly detail: string; readonly onPress: () => unknown; readonly at?: number };
type Pending = Extract<CredentialSignInState["offer"], { readonly state: "read" }>["pending"][number];

/** What leaves nothing to do: done, kept as saved, never needed, or let go as the person asked. */
const SETTLED = new Set(["not_needed", "confirmed", "kept", "forgotten"]);
/** A sign-out not confirmed: not known, kept signed in for its key, or not readable. */
const SIGNED_IN = new Set(["unknown", "held", "unreadable"]);

/** `shown` with `rows` after its own, and another note where one is given. */
const extended = (shown: SignInCard, rows: Rows, note?: string): SignInCard => ({ rows: [...shown.rows, ...rows], note: note ?? shown.note });
/** The end of a record's ID, naming it beside its project. */
const tailOf = (operation: string) => operation.slice(-4);

export function SignInScreen(props: SignInProps) {
  const text = useText();
  const t = text.signIn;
  const { entry, state, bundle } = props;
  const host = entry.name;
  const asked = state.asked;
  const offer = state.offer;
  // The service's name, as the Host gives it (its method's name until that is read).
  const service = offer.state === "read" && offer.method !== null ? offer.method.name : props.method;
  const refused = asked.step === "refused" && asked.code === "host_stopping" ? "sign_in" : null;
  const reconnect = useReconnect(props.connection, props.onReconnect, refused);
  const [local, setLocal] = useState<Local>(props.opening === "start" ? "start" : "none");
  const to = (next: Local) => () => setLocal(next);
  const later: ButtonProps = { label: t.leave, onPress: props.onLeave };
  const away: ButtonProps = { label: t.leaveAway, onPress: props.onLeave };
  const manual: ButtonProps = { label: t.enterDetails, onPress: props.onManual };
  const backToSetup: ButtonProps = { label: props.inSetup === true ? t.backToSetup : t.backToKeys, onPress: props.onBack };
  // An end shown: let go here first, then back where it was asked from (the page's top back too).
  const finish: ButtonProps = { label: t.backToKeys, primary: true, onPress: props.onFinished };
  const ending = { up: props.onFinished };
  const earlier: ButtonProps = { label: t.earlierSignIns, onPress: props.onDone };

  // What an action's own request under way is said as, on its button (the controls' general
  // words for the others).
  const w = t.working;
  const words = new Map<string, string>([
    [t.checkAgain, w.checking],
    [t.checkRequest, w.checking],
    [t.checkResults, w.checking],
    [t.checkOriginal, w.checking],
    [t.retryStatus, w.checking],
    [t.retryLocal, w.saving],
    [t.backToKeys, w.saving],
    [t.retryChecks, w.checking],
    [t.refresh, w.reading],
    [t.readAgain, w.reading],
    [t.readLeft, w.reading],
    [t.readCurrent, w.reading],
    [t.readCredentials, w.reading],
    [t.requestLink, w.requesting],
    [t.openBrowser, w.opening],
    [t.openAgain, w.opening],
    [t.saveOn(host), w.saving],
    [t.replace, w.saving],
    [t.retrySaving, w.saving],
    [t.cancelConnection, w.canceling],
  ]);
  const worded = (action: ButtonProps): ButtonProps => (action.working !== undefined ? action : { ...action, working: words.get(action.label) });
  // The page's top back: where it was asked from while nothing is held here, else leaving for now
  // (`up`: an end shown, let go first, as its own button does).
  type Extra = { readonly up?: () => unknown; readonly activity?: Activity };
  const upOf = (extra: Extra) => extra.up ?? (asked.step === "idle" ? props.onBack : props.onLeave);
  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[], extra: Extra = {}) => (
    <HostShell entry={entry} page="setup" inner={t.title(service)} up={upOf(extra)} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions: actions.map(worded) }}>
      <Stack>
        <PageHeading title={title} lead={t.context(host, bundle)} activity={extra.activity} />
        {body}
      </Stack>
    </HostShell>
  );
  // The page's facts: field rows in one card under the bundle's name, a hairline between two, a
  // row that opens what it names among them; what to know under the card.
  const page = (title: string, shown: SignInCard, actions: readonly ButtonProps[], links: readonly Link[] = [], extra: Extra = {}) => {
    const rows: { readonly key: string; readonly label: string; readonly detail: string; readonly onPress?: () => void }[] = shown.rows.map(([label, detail], index) => ({ key: `${index}:${label}`, label, detail }));
    for (const link of links) rows.splice(link.at ?? rows.length, 0, { key: `link:${link.label}`, label: link.label, detail: link.detail, onPress: link.onPress });
    return shell(
      title,
      <View style={{ gap: space.md }}>
        <SettingsGroup title={bundle}>
          <RowGroup>
            {rows.map((row) => (
              <SettingRow key={row.key} label={row.label} detail={row.detail} onPress={row.onPress} />
            ))}
          </RowGroup>
        </SettingsGroup>
        {shown.note !== "" ? <Body>{shown.note}</Body> : null}
      </View>,
      actions,
      extra,
    );
  };

  const keyShown = (key: string | undefined) => (key === undefined ? t.keyShown.unknown! : (t.keyShown[key] ?? key));
  const sessionShown = (session: string | undefined) => (session === undefined ? t.sessionShown.unknown! : (t.sessionShown[session] ?? session));
  // A record of an earlier sign-in, as its row says it: its project, the end of its ID and its state.
  const recordRow = (operation: string, project: string | null | undefined, readable: boolean, key: string | undefined, session: string | undefined): readonly [string, string] => [
    project ?? (readable ? t.earlierSignIn : t.unreadableRecord),
    t.recordOf(tailOf(operation), !readable ? t.recordUnreadable : (t.resolvedState(key ?? "", session ?? "") ?? t.recordState(key ?? "", session ?? ""))),
  ];
  const pendingRow = (one: Pending) => recordRow(one.operation, one.project, one.readable, one.left?.key, one.left?.session);
  // A record on its own row, its project and the end of its ID its label (CMixed, CHeld, COne).
  const namedOf = (operation: string, project: string | null | undefined, readable: boolean) => t.recordLabel(project ?? (readable ? t.earlierSignIn : t.unreadableRecord), tailOf(operation));
  const cardState = (key: string | undefined, session: string | undefined): string => {
    if (key === "forgotten" || session === "forgotten") return t.cardState.letGo;
    if (session === "held") return t.cardState.held;
    if (key === "kept" && session === "confirmed") return t.cardState.resolved;
    if (key === "kept" && SIGNED_IN.has(session ?? "")) return t.cardState.keptUnsettled;
    if (key === "unknown") return t.cardState.unknown;
    return t.recordState(key ?? "", session ?? "");
  };

  // A request refused as the Host stopped (HStopping), reviewed once the same Host answers.
  if (refused !== null) {
    const shown = stoppedPage(reconnect.step, { host, request: t.requestConnect(service), kept: t.keptNoKey, next: t.nextConnect, back: t.backToSetup, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onDone, onLater: props.onLeave, t: text.stopping });
    return shell(shown.title, <FactCard outlined fact={{ caption: host, title: shown.title, lines: [...shown.lines] }} />, shown.actions);
  }
  // An end shown being let go on this device (CUpdating): only leaving; or one whose letting go
  // could not be written (CLocal): that alone written again, the original result kept, nothing
  // asked of the Host; once written, back where it was asked from.
  if (asked.step !== "idle" && "settling" in asked && asked.settling === true) return page(t.updatingTitle, t.updatingCard, [later], [], { activity: "run" });
  if (asked.step === "storage" && asked.finishing !== undefined) return page(t.localTitle, t.localCard, [{ label: t.retryLocal, primary: true, onPress: props.onFinished }, later], [], { activity: "failed" });
  // What this device keeps of the request could not be written or read (CStore).
  if (asked.step === "storage" || (asked.step === "refused" && asked.code === "unsaved")) {
    return page(t.storeTitle, t.storeCard(host), [{ label: t.retrySaving, primary: true, onPress: asked.step === "storage" ? props.onCheck : props.onDone }, later]);
  }
  // Read back, the Host's record proves it never arrived: nothing ran, and nothing is sent again;
  // connecting again is a new sign-in, asked as the person asks (CNotReceived).
  if (asked.step === "refused" && asked.code === "never_accepted") return page(t.notReceivedTitle, t.notReceivedCard(host), [{ label: t.connectAgain, primary: true, onPress: props.onDone }, manual]);
  if (asked.step === "refused") return page(t.failTitle, t.failCard(host, service, asked.code), [{ label: t.connectAgain, primary: true, onPress: props.onDone }, manual]);

  // Its result not known: read back by the original request alone (CQuery), or not read now
  // (CReadError); once no reading can tell, tracked until the person stops (CUnknown, CEnd,
  // CStopFail), its result kept unknown. Reading again never signs in, saves or cancels again.
  if (asked.step === "unknown") {
    if (!asked.final && asked.why === "unreadable") return page(t.readErrorTitle, t.readErrorCard(host), [{ label: t.retryStatus, primary: true, onPress: props.onCheck }, later], [], { activity: "failed" });
    if (!asked.final) return page(t.queryTitle, t.queryCard(t.waitingReply), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, later], [], { activity: "unknown" });
    if (!state.kept) return page(t.stopFailTitle, t.stopFailCard, [{ label: t.retrySaving, primary: true, onPress: props.onStopTracking }, { label: t.keepTracking, onPress: to("none") }]);
    if (local === "end") {
      const stop = () => props.onStopTracking().finally(() => setLocal("none"));
      return page(t.endTitle, t.endCard(host, service), [{ label: t.stopTracking, primary: true, onPress: stop }, { label: t.keepTracking, onPress: to("none") }]);
    }
    return page(t.unknownTitle, t.unknownCard(host), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, { label: t.stopTracking, onPress: to("end") }], [], { activity: "unknown" });
  }

  // How it ended, as the Host says it.
  const ended = signInEnded(asked);
  if (ended !== null && asked.step === "ended" && asked.change === "cleanup") {
    // A check asked from here: settled only where its result says each record is; one that failed
    // or was interrupted, or whose result is not kept, is never taken for settled (CCleanFail).
    const cleanups = ended.result?.cleanups;
    const items = Array.isArray(cleanups) ? (cleanups as readonly Readonly<Record<string, unknown>>[]) : null;
    if (ended.state !== "succeeded" || items === null) {
      const reason = ended.state === "succeeded" ? t.cleanupNotKept : ended.code === "interrupted" ? t.cleanupInterrupted : t.cleanupStopped(ended.code);
      const projects = offer.state === "read" ? [...new Set(offer.pending.map((one) => one.project).filter((one): one is string => typeof one === "string"))].join(", ") : "";
      return page(t.cleanFailTitle, extended(t.cleanFailCard(host, projects, keyShown("unknown"), sessionShown("unknown")), [[t.cleanupReason, reason]]), [{ label: t.checkRequest, primary: true, onPress: props.onRetryCleanup }, earlier]);
    }
    const n = items.length;
    // A full answer listing none (CEmpty): never a proof that an earlier key or session is gone.
    if (n === 0) return page(t.cleanupNoneTitle, t.cleanupNoneCard(host, bundle), [finish], [], ending);
    const rows = items.map((one) => recordRow(String(one.operation), typeof one.project === "string" ? one.project : null, one.readable !== false, typeof one.key === "string" ? one.key : undefined, typeof one.session === "string" ? one.session : undefined));
    const forgotten = items.some((one) => one.forgotten === true || one.key === "forgotten" || one.session === "forgotten");
    const left = items.some((one) => one.home === "kept" || (one.readable === false && one.forgotten !== true));
    // Records let go: their unknown kept on this device before anything else; not written, the
    // result stays as it is and nothing more is asked.
    if (forgotten && !state.kept) return page(t.storeTitle, extended({ rows, note: "" }, t.letGoUnsavedCard(host).rows, t.letGoUnsavedCard(host).note), [{ label: t.retrySaving, primary: true, onPress: props.onKeepLetGo }, later]);
    const named = items.map((one): readonly [string, string] => [namedOf(String(one.operation), typeof one.project === "string" ? one.project : null, one.readable !== false), one.readable === false ? t.recordUnreadable : cardState(typeof one.key === "string" ? one.key : undefined, typeof one.session === "string" ? one.session : undefined)]);
    const isLetGo = (one: Readonly<Record<string, unknown>>) => one.forgotten === true || one.key === "forgotten" || one.session === "forgotten";
    const projectsOf = (some: readonly Readonly<Record<string, unknown>>[]) => some.map((one) => (typeof one.project === "string" ? one.project : t.earlierSignIn)).join(", ");
    if (forgotten && left) {
      // CMixed: some let go, others still left (another device's, say); the let-go ones kept
      // unknown first (by the controller), the others checked again.
      const others = items.filter((one) => !isLetGo(one));
      const retry: ButtonProps = { label: others.length === 1 ? t.checkNamed(projectsOf(others)) : t.retryChecks, primary: true, onPress: props.onRetryCleanup };
      return page(t.mixedTitle(others.length), { rows: named, note: t.mixedNote(host, service, projectsOf(others), projectsOf(items.filter(isLetGo))) }, [retry, { label: t.reviewStopping, onPress: props.onDone }], [{ label: host, detail: t.backToSetupRow, onPress: props.onBack }]);
    }
    if (forgotten) {
      // Follow-up stopped (CForgotten): never confirmed; the Host's credentials read before more.
      const confirmed = items.every((one) => one.readable !== false && (one.session === "confirmed" || one.session === "not_needed"));
      return page(t.forgottenTitle(n), extended({ rows, note: "" }, t.forgottenCard(host, service, n, t.forgottenSessions(n, confirmed)).rows, t.forgottenCard(host, service, n, "").note), [{ label: t.readCurrent, primary: true, onPress: props.onReadAfterForget }, away]);
    }
    if (left) {
      const only = n === 1 && items[0]!.readable !== false ? items[0]! : null;
      const project = typeof only?.project === "string" ? only.project : "";
      const retry: ButtonProps = { label: t.checkRequest, primary: true, onPress: props.onRetryCleanup };
      // CHeld: its sign-in kept to find its key, said as such.
      if (only !== null && only.session === "held") return page(t.heldTitle, { rows: [named[0]!, [t.sessionLabel, t.heldSession]], note: t.heldNote(host) }, [retry, { label: t.reviewStopping, onPress: props.onDone }], [{ label: host, detail: t.backToSetupRow, onPress: props.onBack }]);
      if (only !== null && only.key === "unknown" && only.session === "confirmed") return page(t.exitedTitle(service), t.exitedCard(host), [retry, away]);
      if (only !== null && only.key === "unknown") return page(t.cleanFailTitle, t.cleanFailCard(host, project, keyShown("unknown"), sessionShown(String(only.session))), [retry, earlier]);
      if (only !== null && SIGNED_IN.has(String(only.session))) return page(t.signOutTitle, t.signOutCard(host, service, keyShown(String(only.key))), [{ label: t.retrySignOut, primary: true, onPress: props.onRetryCleanup }, earlier]);
      return page(t.leftTitle, { rows, note: t.leftCard(n).note }, [{ label: t.retryChecks, primary: true, onPress: props.onRetryCleanup }, earlier]);
    }
    // Every record settled, an earlier result still unknown here (CMixedDone): the Host's
    // credentials read before anything new.
    const history = state.history;
    if (history.state === "read" && history.stopped !== null) {
      const earlier = history.stopped.records ?? [];
      const rows: (readonly [string, string])[] = [...named];
      for (const one of earlier) rows.push([namedOf(one.operation, one.project, true), t.cardState.letGo]);
      if (earlier.length === 0) rows.push([t.earlierOperation, t.outcomeUnknown]);
      rows.push([host, t.readCurrentFirst]);
      const unknownNames = earlier.length > 0 ? earlier.map((one) => one.project ?? t.earlierSignIn).join(", ") : t.theEarlierOne;
      return page(t.mixedDoneTitle, { rows, note: t.mixedDoneNote(host, service, projectsOf(items), unknownNames) }, [{ label: t.readCredentials, primary: true, onPress: props.onReadAfterForget }, away]);
    }
    // Every record settled (CResolved): what is saved checked on the credentials page.
    return page(t.resolvedTitle(n), extended({ rows, note: "" }, t.resolvedCard(host, bundle, n).rows, t.resolvedCard(host, bundle, n).note), [{ label: t.checkCredentials, primary: true, onPress: props.onCheckCredentials }, { ...finish, primary: false }], [], ending);
  }
  if (ended !== null) {
    const result = ended.result;
    const project = ((result?.project ?? {}) as { readonly name?: string; readonly url?: string }).name ?? "";
    const cleanup = result === null ? null : ((result.cleanup ?? {}) as Cleanup);
    const again: ButtonProps = { label: t.connectAgain, onPress: props.onDone };
    const unsettled = cleanup !== null && ([cleanup.key, cleanup.session].some((one) => one !== undefined && !SETTLED.has(one)) || cleanup.home === "kept");
    const check: ButtonProps = { label: t.checkResults, primary: true, onPress: props.onRetryCleanup };
    // How it ended, and apart from that what it left: checked again where anything is left, read
    // again where its result is not kept.
    const ended_ = (title: string, shown: SignInCard, actions: readonly ButtonProps[], extra: Extra = {}) => {
      if (cleanup === null) return page(title, extended(shown, [[t.leftLabel, t.leftNotKept]]), [{ label: t.readLeft, primary: true, onPress: props.onDone }, later]);
      if (!unsettled) return page(title, shown, actions, [], extra);
      const rows: (readonly [string, string])[] = [[t.sessionLabel, sessionShown(cleanup.session)]];
      if (cleanup.home === "kept") rows.push([t.homeLabel, t.homeKept(host)]);
      return page(title, extended(shown, rows, `${shown.note} ${t.leftNote}`), [check, earlier]);
    };
    // Saved however it ended: the Host holds the key it made (a cancel during its sign-out, say).
    if (ended.state === "succeeded" || cleanup?.key === "kept") {
      // Saved (CReady, CSession): back to the credentials, where it was asked from; a sign-out not
      // confirmed is retried on its own, the saved credentials as they are.
      if (cleanup === null) return page(t.savedTitle, t.savedLeftCard(host, project), [finish, { label: t.readLeft, onPress: props.onDone }], [], ending);
      if (cleanup.session !== undefined && SIGNED_IN.has(cleanup.session)) {
        // CSession: its temporary sign-in opens the earlier requests (the end let go first).
        const link: Link = { label: t.sessionLabel, detail: cleanup.session === "unknown" ? t.sessionPending : sessionShown(cleanup.session), onPress: props.onDone };
        return page(t.savedTitle, t.sessionCard(host, project), [finish, { label: t.retrySignOut, onPress: props.onRetryCleanup }], [link], ending);
      }
      return page(t.savedTitle, t.readyCard(host, bundle, project), [finish], [], ending);
    }
    // Its key made, its saving not confirmed (CKey): checked again, never made again.
    if (ended.code === "credentials_unknown" && (cleanup === null || cleanup.key === "unknown")) {
      const rows: Rows = cleanup === null ? [[t.leftLabel, t.leftNotKept]] : [[t.sessionLabel, sessionShown(cleanup.session)]];
      return page(t.keyTitle, extended(t.keyCard(host, project), rows), [{ label: t.checkSave, primary: true, onPress: props.onRetryCleanup }, away]);
    }
    if (ended.code === "interrupted") return page(t.queryTitle, t.queryCard(t.endedRestart), [{ label: t.checkAgain, primary: true, onPress: props.onDone }, later], [], { activity: "interrupted" });
    if (ended.state === "canceled") {
      // A cancel is said apart from what it left (CCancelLeft): never a key removed or a sign-out
      // confirmed unless the Host says so (CCancelled, CCleanDone).
      if (cleanup === null) return page(t.cancelLeftTitle, t.cancelLeftCard(host, project, t.leftNotKept, t.leftNotKept), [{ label: t.readLeft, primary: true, onPress: props.onDone }, later]);
      if (unsettled) return page(t.cancelLeftTitle, t.cancelLeftCard(host, project, keyShown(cleanup.key), sessionShown(cleanup.session)), [check, earlier]);
      if (cleanup.key === "confirmed") return page(t.cleanDoneTitle, t.cleanDoneCard(host, project, service, sessionShown(cleanup.session)), [finish, manual], [], ending);
      return page(t.canceledTitle, t.canceledCard(host, sessionShown(cleanup.session)), [finish, manual], [], ending);
    }
    // A key it made and did not keep: removed (CCleanDone), or what became of it not confirmed.
    if (cleanup?.key === "confirmed") return ended_(t.cleanDoneTitle, t.cleanDoneCard(host, project, service, sessionShown(cleanup.session)), [finish, manual], ending);
    if (cleanup?.key === "unknown") return page(t.cleanFailTitle, t.cleanFailCard(host, project, keyShown("unknown"), sessionShown(cleanup.session)), [{ label: t.checkRequest, primary: true, onPress: props.onRetryCleanup }, earlier]);
    if (ended.code === "sign_in_denied") return ended_(t.browserCancelTitle, t.browserCancelCard(host, service), [finish, again], ending);
    if (ended.code === "sign_in_expired") return ended_(t.expiredTitle, t.expiredCard(host, service), [{ ...again, primary: true }, manual]);
    // Ended with the sign-in (CNone, CDenied): connect again or type the details, never a refresh
    // of a sign-in already over.
    if (ended.code === "no_projects") return ended_(t.noneTitle, t.noneCard(host, bundle, service), [{ ...again, primary: true }, manual]);
    if (ended.code === "permission_denied") return ended_(t.deniedTitle, t.deniedCard(host, bundle, service), [{ ...again, primary: true }, manual]);
    const reason = asked.step === "ended" ? (asked.operation?.error?.message ?? null) : null;
    return ended_(t.failTitle, t.failCard(host, service, reason), [{ ...again, primary: true }, manual]);
  }

  // Under way: a check of what earlier sign-ins left (CCleanWait); or getting the link (CPrepare),
  // waiting for the approval, choosing, saving.
  if ((asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") && asked.change === "cleanup") {
    const projects = offer.state === "read" ? [...new Set(offer.pending.map((one) => one.project).filter((one): one is string => typeof one === "string"))].join(", ") : "";
    // Followed as it moves (CCleanWait); its tracking interrupted, read back by the person.
    if (asked.step === "accepted" && asked.stale) return page(t.interruptedTitle, t.interruptedCard, [{ label: t.checkOriginal, primary: true, onPress: props.onCheck }, later], [], { activity: "interrupted" });
    return page(t.cleaningTitle, t.cleaningCard(host, projects), [{ ...away, primary: true }], [], { activity: "read" });
  }
  // The original request read back (the page shown again, the App restarted): nothing sent, only
  // leaving (CReading); sending it: getting the link (CPrepare).
  if (asked.step === "reading") return page(t.readingOriginalTitle, t.readingOriginalCard(host), [{ ...later, primary: true }], [], { activity: "read" });
  if (asked.step === "sending") return page(t.prepareTitle, t.prepareCard(host, service), [{ ...later, primary: true }], [], { activity: "run" });
  if (asked.step === "accepted") {
    const operation = asked.operation;
    const phase = operation.phase;
    const read = state.step.state === "read" ? state.step.step : null;
    const cancel: ButtonProps = { label: t.cancelConnection, onPress: to("cancel") };
    // Its tracking interrupted (the last reading of it failed): no longer shown as under way, only
    // read back by the original request (CInterrupted), never a sign-in asked again.
    if (asked.stale) return page(t.interruptedTitle, t.interruptedCard, [{ label: t.checkOriginal, primary: true, onPress: props.onCheck }, later], [], { activity: "interrupted" });
    if (operation.state === "cancel_requested") return page(t.stoppingTitle, t.stoppingCard(host), [{ ...away, primary: true }], [], { activity: "run" });
    if (local === "cancel") {
      // Asked to stop: this page, its button under way, until the Host answered.
      const confirmed = () => props.onCancel().finally(() => setLocal("none"));
      return page(t.cancelTitle, t.cancelCard(host), [{ label: t.cancelConnection, primary: true, onPress: confirmed }, { label: t.goBack, onPress: to("opened") }]);
    }
    // Its step (the link, the projects) read as it moves on; not read, read again here alone.
    if ((phase === "signing_in" || phase === "choosing") && state.step.state === "failed") return page(t.readErrorTitle, t.readErrorCard(host), [{ label: t.retryStatus, primary: true, onPress: props.onReadStep }, later], [], { activity: "failed" });
    if (phase === "signing_in") {
      const link = read?.link ?? null;
      if (link === null) return page(t.prepareTitle, t.prepareCard(host, service), [{ ...later, primary: true }, cancel], [], { activity: "run" });
      // Opened at a press of its own (a browser opens a page only then); one that did not open
      // is said, the same link kept to open again or use on another device.
      const opened = () => props.onOpen(link).then((done) => setLocal(done ? "opened" : "openFailed"));
      const share = () => Share.share({ message: link }).catch(() => undefined);
      if (local === "other") return page(t.otherTitle, t.otherCard(host), [{ label: t.share, primary: true, onPress: share }, { label: t.returnToSetup, onPress: to("opened") }]);
      if (local === "openFailed") return page(t.openFailedTitle, t.openFailedCard(host), [{ label: t.openAgain, primary: true, onPress: opened }, { label: t.otherDevice, onPress: to("other") }]);
      if (local === "opened") {
        const links: Link[] = [
          { label: t.reopen[0], detail: t.reopen[1], onPress: opened },
          { label: t.shareRow[0], detail: t.shareRow[1], onPress: to("other") },
        ];
        return page(t.waitTitle, t.waitCard(host, service), [{ ...later, primary: true }, cancel], links, { activity: "wait" });
      }
      return page(t.linkTitle(service), t.linkCard(host), [{ label: t.openBrowser, primary: true, onPress: opened }, { label: t.otherDevice, onPress: to("other") }], [], { activity: "wait" });
    }
    if (phase === "choosing") {
      const projects = read?.projects ?? null;
      if (projects === null) return page(t.loadingTitle, t.loadingCard(host, service), [{ ...later, primary: true }, cancel], [], { activity: "read" });
      const picked = projects.find((one) => one.id === state.picked) ?? null;
      const who = read?.account?.email ?? read?.account?.name ?? null;
      if (picked !== null && read !== null) {
        const failed: Rows = state.choice.state === "failed" ? [[t.choiceRefused, t.choiceFailed(state.choice.code)]] : [];
        const sending = state.choice.state === "sending";
        // The kind of key made, as the Host's sign-in says it, and what that means for the account.
        const kind = offer.state === "read" ? (offer.method?.key_kind ?? null) : null;
        // Saved credentials it would replace: confirmed apart (CReplace), or kept (CKeep).
        const replaces = (read.existing ?? []).some((one) => one.source !== null);
        if (local === "keep") {
          const keep = () => props.onCancel().finally(() => setLocal("none"));
          return page(t.keepTitle, t.keepCard(host), [{ label: t.keepExisting, primary: true, onPress: keep }, { label: t.goBack, onPress: to("replace") }]);
        }
        if (local === "replace") return page(t.replaceTitle, extended(t.replaceCard(host, bundle, picked.name, kind === "personal"), failed), [{ label: t.replace, primary: true, disabled: sending, onPress: props.onChoose }, { label: t.keepCurrent, onPress: to("keep") }]);
        const save = replaces ? to("replace") : props.onChoose;
        const note = kind === null ? t.reviewNoteAny(host) : (t.reviewNote[kind]?.(host) ?? t.reviewNoteAny(host));
        return page(t.reviewTitle, extended(t.reviewCard(host, bundle, picked.name, picked.url, note), failed), [{ label: t.saveOn(host), primary: true, disabled: sending, onPress: save }, { label: t.chooseAnother, onPress: () => props.onPick(null) }]);
      }
      return shell(
        t.projectsTitle,
        <View style={{ gap: space.lg }}>
          {who !== null ? <Notice>{t.account(who)}</Notice> : null}
          <RowGroup>
            {projects.map((one) => (
              <SettingRow key={one.id} label={one.name} detail={one.url} onPress={() => props.onPick(one.id)} />
            ))}
          </RowGroup>
          <Notice>{t.projectsLead}</Notice>
        </View>,
        [{ label: t.refresh, onPress: props.onReadStep }, cancel],
      );
    }
    const project = read?.projects?.find((one) => one.id === read.chosen)?.name ?? "";
    return page(t.savingTitle, t.savingCard(host, project), [later], [], { activity: "run" });
  }

  // Nothing asked from here.
  if (offer.state === "reading") return page(t.reading, t.readingCard(host), [backToSetup], [], { activity: "read" });
  if (offer.state === "failed") return page(t.readFailed, t.readFailedCard(offer.message), [{ label: t.readAgain, primary: true, onPress: props.onRead }, manual]);

  // This device's record of earlier sign-ins, read first: while it is read, or when it cannot be,
  // nothing is asked (CHistory, CHistoryFail).
  const history = state.history;
  if (history.state !== "read") {
    if (history.state === "reading") return page(t.historyReading, t.historyReadingCard(host), [away], [], { activity: "read" });
    return page(t.historyFailedTitle, t.historyFailedCard(host), [{ label: t.readAgain, primary: true, onPress: props.onReadHistory }, away], [], { activity: "failed" });
  }

  // An earlier one whose results stay unknown: the Host's current credentials read before a new
  // action (CStopped, CCurrent, CReadOnly, CNew).
  if (history.stopped !== null) {
    if (!state.kept) return page(t.newFailTitle, t.newFailCard, [{ label: t.tryAgain, primary: true, onPress: props.onNewAction }, later]);
    const current = state.current;
    if (local === "new" && current.state === "read") {
      const again = () => {
        setLocal("start");
        return props.onNewAction();
      };
      return page(t.newTitle, t.newCard(host, service), [{ label: t.newConnection, primary: true, onPress: again }, manual]);
    }
    if (current.state === "read") {
      const review: ButtonProps = { label: t.reviewNew, primary: true, onPress: to("new") };
      if (current.complete) return page(t.currentTitle, t.currentCard(host, bundle), [review, later], [{ label: t.savedCredentials, detail: t.useSaved, onPress: props.onBack, at: 1 }]);
      return page(t.readOnlyTitle, t.readOnlyCard(host, bundle, service), [review, later]);
    }
    if (current.state === "failed" && local !== "reconnected") {
      // CReadFail: nothing changes until the same Host is verified; then back to reading it.
      const again = () => {
        props.onReconnect();
        setLocal("reconnected");
      };
      return page(t.verifyTitle(host), t.verifyCard(host), [{ label: t.reconnect, primary: true, onPress: again }, later]);
    }
    return page(t.stoppedTitle, t.stoppedCard(host, service), [{ label: t.readCurrent, primary: true, disabled: current.state === "reading", onPress: props.onReadCurrent }, later]);
  }

  // What earlier sign-ins left (CLeft), listed whole: checked again, or their follow-up stopped
  // all together, the confirmation showing every record it lets go (CForget).
  if (offer.pending.length > 0) {
    const pending = offer.pending;
    const n = pending.length;
    const rows = pending.map(pendingRow);
    if (local === "forget") {
      const shown = pending.map((one) => one.operation);
      const confirmed = () => props.onCleanUp(shown).finally(() => setLocal("none"));
      const actions: readonly ButtonProps[] = [{ label: t.forget(n), primary: true, onPress: confirmed }, { label: t.goBack, onPress: to("none") }];
      // COne: the one record, its key and sign-out as they stand.
      if (n === 1) {
        const one = pending[0]!;
        const row: readonly [string, string] = [namedOf(one.operation, one.project, one.readable), one.readable ? cardState(one.left?.key, one.left?.session) : t.recordUnreadable];
        return page(t.forgetTitle(1), extended({ rows: [row], note: "" }, t.forgetOneCard(host, service).rows, t.forgetOneCard(host, service).note), actions);
      }
      return page(t.forgetTitle(n), extended({ rows, note: "" }, t.forgetCard(host, service, n).rows, t.forgetCard(host, service, n).note), actions);
    }
    // CHeld: one earlier sign-in kept signed in to find its key, said as such.
    const only = n === 1 && pending[0]!.readable && pending[0]!.left?.session === "held" ? pending[0]! : null;
    if (only !== null) {
      return page(t.heldTitle, { rows: [[namedOf(only.operation, only.project, true), t.cardState.held], [t.sessionLabel, t.heldSession]], note: t.heldNote(host) }, [{ label: t.checkRequest, primary: true, onPress: () => props.onCleanUp([]) }, { label: t.reviewStopping, onPress: to("forget") }], [{ label: host, detail: t.backToSetupRow, onPress: props.onBack }]);
    }
    return page(t.leftTitle, { rows, note: t.leftCard(n).note }, [{ label: t.retryChecks, primary: true, onPress: () => props.onCleanUp([]) }, { label: t.reviewStopping, onPress: to("forget") }], [{ label: host, detail: t.pendingRow(n), onPress: props.onBack }]);
  }

  // Connecting offered (CEntry, CNoKey), explained once asked (CStart); or not here (CUnsupported).
  const method = offer.method;
  if (method === null || !method.available || offer.fills === null) {
    return page(t.unsupportedTitle, t.unsupportedCard(host, service, method?.reason ?? null), [{ ...manual, primary: true }, { label: t.useSaved, onPress: props.onBack }]);
  }
  if (local === "start") return page(t.startTitle, t.startCard(host), [{ label: t.requestLink, primary: true, onPress: props.onStart }, { label: t.back, onPress: to("none") }]);
  if (offer.saved) return page(t.title(service), t.entryCard(host, bundle, service), [{ label: t.connect, primary: true, onPress: to("start") }, manual], [{ label: t.savedDetails, detail: t.useSaved, onPress: props.onBack, at: 1 }]);
  return page(t.title(service), t.noKeyCard(host, bundle, service), [{ label: t.connect, primary: true, onPress: to("start") }, manual]);
}
