/**
 * A bundle's credentials filled by signing in to their service on the chosen Host (Setup ·
 * Credentials, the connection pages: CEntry, CNoKey, CUnsupported, CStart, CLink, CWait, COther,
 * CLoading, CProjects, CReview, CReplace, CKeep, CSaving, CReady, CSession, CSignOut, CBrowserCancel,
 * CExpired, CNone, CDenied, CFail, CCleanDone, CCleanFail, CCancel, CStopping, CCancelled, CQuery,
 * CUnknown, CEnd, CStopFail, CStopped, CReadFail, CCurrent, CReadOnly, CNew, CStore; a request refused as the
 * Host stops: HStopping, HConnecting, HReconnectFail, HReturn). What connecting does is said first;
 * once asked, the Host signs in and this device opens the service's page to approve it (or shares
 * the link with another device the person controls); the projects the account can use are listed
 * here, the one chosen confirmed with where its credentials are saved, and replacing saved ones
 * confirmed apart; the Host then creates one key and saves it with the server, and ends its
 * temporary sign-in. Every end says what it kept and what it left; a request whose result no
 * reading can tell is tracked until the person stops, its result kept unknown, the Host's current
 * credentials read before a new action is confirmed; what an earlier sign-in left is finished or
 * let go as the person asks. The service is named as the Host names it.
 */
import { useState } from "react";
import { Share, View } from "react-native";

import { FactCard, Notice, PageHeading } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { RowGroup, SettingRow } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import { signInEnded, useReconnect, type CredentialSignInState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";

export interface SignInProps extends HostPageProps {
  readonly bundle: string;
  readonly method: string;
  readonly state: CredentialSignInState;
  readonly onRead: () => void;
  readonly onStart: () => void;
  /** Open the page to approve the sign-in at, on this device. */
  readonly onOpen: (link: string) => void;
  readonly onReadStep: () => void;
  readonly onPick: (project: string | null) => void;
  readonly onChoose: () => void;
  readonly onCancel: () => void;
  readonly onCheck: () => void;
  readonly onDone: () => void;
  readonly onCleanUp: (forget: readonly string[]) => void;
  readonly onStopTracking: () => void;
  readonly onReadCurrent: () => void;
  /** A new action confirmed after one stopped unknown: then connecting is offered again. */
  readonly onNewAction: () => void;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  /** The details typed by hand instead (the credentials page's manual entry). */
  readonly onManual: () => void;
  /** Opened from a Setup under way: going on returns to it. */
  readonly inSetup?: boolean;
  /** Its end shown and let go: back to the Setup under way (`inSetup`), else the credentials. */
  readonly onFinished: () => void;
  readonly onBack: () => void;
}

/** What the person is confirming or looking at on this page, before anything is sent. */
type Local = "none" | "start" | "opened" | "other" | "cancel" | "replace" | "keep" | "end" | "letGo" | "new" | "reconnected";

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
  const [local, setLocal] = useState<Local>("none");
  const to = (next: Local) => () => setLocal(next);
  const later: ButtonProps = { label: t.leave, onPress: props.onBack };
  const manual: ButtonProps = { label: t.enterDetails, onPress: props.onManual };
  const backToSetup: ButtonProps = { label: props.inSetup === true ? t.backToSetup : t.backToKeys, onPress: props.onBack };

  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={entry} page="setup" inner={t.title(service)} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={{ gap: space.lg }}>
        <PageHeading title={title} lead={t.context(host, bundle)} />
        {body}
      </View>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[]) => <FactCard outlined fact={{ caption: host, title, lines: [...lines] }} />;
  const page = (title: string, lines: readonly string[], actions: readonly ButtonProps[], rows: readonly { readonly label: string; readonly onPress: () => void }[] = []) =>
    shell(
      title,
      <View style={{ gap: space.lg }}>
        {fact(title, lines)}
        {rows.length > 0 ? (
          <RowGroup>
            {rows.map((row) => (
              <SettingRow key={row.label} label={row.label} onPress={row.onPress} />
            ))}
          </RowGroup>
        ) : null}
      </View>,
      actions,
    );
  const left = (cleanup: unknown) => (cleanup ?? {}) as Readonly<Record<string, string>>;

  // A request refused as the Host stopped (HStopping), reviewed once the same Host answers.
  if (refused !== null) {
    const shown = stoppedPage(reconnect.step, { host, request: t.requestConnect(service), kept: t.keptNoKey, next: t.nextConnect, back: t.backToSetup, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onDone, onLater: props.onBack, t: text.stopping });
    return page(shown.title, shown.lines, shown.actions);
  }
  // What this device keeps of the request could not be written or read (CStore).
  if (asked.step === "storage" || (asked.step === "refused" && asked.code === "unsaved")) {
    return page(t.storeTitle, t.storeLines(host), [{ label: t.retrySaving, primary: true, onPress: asked.step === "storage" ? props.onCheck : props.onDone }, later]);
  }
  if (asked.step === "refused") return page(t.failTitle, t.failLines(host, service, asked.code), [{ label: t.connectAgain, primary: true, onPress: props.onDone }, manual]);

  // Its result not known: read back (CQuery); once no reading can tell, tracked until the person
  // stops (CUnknown, CEnd, CStopFail), its result kept unknown.
  if (asked.step === "unknown") {
    if (!asked.final) return page(t.queryTitle, t.queryLines(host, bundle, t.waitingReply), [{ label: t.checkStatus, primary: true, onPress: props.onCheck }, later]);
    if (!state.kept) return page(t.stopFailTitle, t.stopFailLines, [{ label: t.retrySaving, primary: true, onPress: props.onStopTracking }, { label: t.keepTracking, onPress: to("none") }]);
    if (local === "end") {
      const stop = () => {
        setLocal("none");
        props.onStopTracking();
      };
      return page(t.endTitle, t.endLines(host, service), [{ label: t.stopTracking, primary: true, onPress: stop }, { label: t.keepTracking, onPress: to("none") }]);
    }
    return page(t.unknownTitle, t.unknownLines(host), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, { label: t.stopTracking, onPress: to("end") }]);
  }

  // How it ended, as the Host says it.
  const ended = signInEnded(asked);
  if (ended !== null && asked.step === "ended" && asked.change === "cleanup") {
    const results = ((ended.result?.cleanups ?? []) as readonly Readonly<Record<string, unknown>>[]).map((one) => (one.readable === false ? t.unreadableLine : t.cleanupItem(t.key[String(one.key)] ?? "", t.session[String(one.session)] ?? "")));
    const unsettled = ((ended.result?.cleanups ?? []) as readonly Readonly<Record<string, unknown>>[]).some((one) => one.home === "kept" || (one.readable === false && one.forgotten !== true));
    return page(unsettled ? t.cleanupLeftTitle : t.cleanedTitle, results, [{ label: t.back, primary: true, onPress: props.onDone }]);
  }
  if (ended !== null) {
    const result = ended.result ?? {};
    const project = ((result.project ?? {}) as { readonly name?: string; readonly url?: string }).name ?? "";
    const cleanup = left(result.cleanup);
    const again: ButtonProps = { label: t.connectAgain, onPress: props.onDone };
    // Saved however it ended: the Host holds the key it made (a cancel during its sign-out, say).
    if (ended.state === "succeeded" || cleanup.key === "kept") {
      const finish: ButtonProps = { label: t.continueSetup, primary: true, onPress: props.onFinished };
      if (cleanup.session === "unknown") return page(t.savedTitle, t.sessionLines(host, project), [finish, { label: t.retrySignOut, onPress: () => props.onCleanUp([]) }]);
      return page(t.savedTitle, t.readyLines(host, bundle, project), [finish, backToSetup]);
    }
    if (ended.state === "canceled") return page(t.canceledTitle, t.canceledLines(host), [{ ...backToSetup, primary: true, onPress: props.onDone }, manual]);
    if (ended.code === "interrupted") return page(t.queryTitle, t.queryLines(host, bundle, t.endedRestart), [{ label: t.checkStatus, primary: true, onPress: props.onDone }, later]);
    // A key it made and did not keep: deleted, or its deletion not confirmed.
    if (cleanup.key === "confirmed") return page(t.cleanDoneTitle, t.cleanDoneLines(host, service, project), [{ ...backToSetup, primary: true, onPress: props.onDone }, manual]);
    if (cleanup.key === "unknown") return page(t.cleanFailTitle, t.cleanFailLines(host, project), [{ label: t.checkProject, primary: true, onPress: props.onDone }, later]);
    if (ended.code === "sign_in_denied") return page(t.browserCancelTitle, t.browserCancelLines(host, service), [{ ...backToSetup, primary: true, onPress: props.onDone }, again]);
    if (ended.code === "sign_in_expired") return page(t.expiredTitle, t.expiredLines(host, service), [{ ...again, primary: true }, manual]);
    if (ended.code === "no_projects") return page(t.noneTitle, t.noneLines(host, service), [{ ...again, primary: true }, manual]);
    if (ended.code === "permission_denied") return page(t.deniedTitle, t.deniedLines(host, service), [{ ...again, primary: true }, manual]);
    const reason = asked.step === "ended" ? (asked.operation?.error?.message ?? null) : null;
    return page(t.failTitle, t.failLines(host, service, reason), [{ ...again, primary: true }, manual]);
  }

  // Under way: preparing, waiting for the approval, choosing, saving.
  if (asked.step === "sending" || asked.step === "reading") return page(t.title(service), [...t.startLines(host), t.preparingLine(host)], [later]);
  if (asked.step === "accepted" && asked.change === "cleanup") return page(t.signOutTitle, t.signOutLines(service), [later]);
  if (asked.step === "accepted") {
    const operation = asked.operation;
    const phase = operation.phase;
    const read = state.step.state === "read" ? state.step.step : null;
    const cancel: ButtonProps = { label: t.cancelConnection, onPress: to("cancel") };
    if (operation.state === "cancel_requested") return page(t.stoppingTitle, t.stoppingLines(host), [{ label: t.checkStatus, primary: true, onPress: props.onReadStep }, later]);
    if (local === "cancel") {
      const confirmed = () => {
        setLocal("none");
        props.onCancel();
      };
      return page(t.cancelTitle, t.cancelLines(host, service), [{ label: t.cancelConnection, primary: true, onPress: confirmed }, { label: t.goBack, onPress: to("opened") }]);
    }
    if (phase === "signing_in") {
      const link = read?.link ?? null;
      if (link === null) return page(t.title(service), [...t.startLines(host), t.preparingLine(host)], [{ label: t.checkStatus, primary: true, onPress: props.onReadStep }, cancel]);
      const opened = () => {
        props.onOpen(link);
        setLocal("opened");
      };
      if (local === "other") {
        const share = () => void Share.share({ message: link }).catch(() => undefined);
        return page(t.otherTitle, t.otherLines(host), [{ label: t.share, primary: true, onPress: share }, { label: t.returnToSetup, onPress: to("opened") }]);
      }
      if (local === "opened") return page(t.waitTitle, t.waitLines(host, service), [{ label: t.checkStatus, primary: true, onPress: props.onReadStep }, cancel], [{ label: t.reopen, onPress: opened }, { label: t.shareRow, onPress: to("other") }]);
      return page(t.linkTitle(service), t.linkLines(host), [{ label: t.open(service), primary: true, onPress: opened }, { label: t.otherDevice, onPress: to("other") }]);
    }
    if (phase === "choosing") {
      const projects = read?.projects ?? null;
      if (projects === null) return page(t.loadingTitle, t.loadingLines(host, service), [{ label: t.refresh, primary: true, onPress: props.onReadStep }, cancel]);
      const picked = projects.find((one) => one.id === state.picked) ?? null;
      if (picked !== null && read !== null) {
        const failed = state.choice.state === "failed" ? [t.choiceFailed(state.choice.code)] : [];
        const sending = state.choice.state === "sending";
        // Saved credentials it would replace: confirmed apart (CReplace), or kept (CKeep).
        const replaces = (read.existing ?? []).some((one) => one.source !== null);
        if (local === "keep") {
          const keep = () => {
            setLocal("none");
            props.onCancel();
          };
          return page(t.keepTitle, t.keepLines(host), [{ label: t.keepExisting, primary: true, onPress: keep }, { label: t.goBack, onPress: to("replace") }]);
        }
        if (local === "replace") return page(t.replaceTitle, [...t.replaceLines(host, bundle, picked.name, service), ...failed], [{ label: t.replace, primary: true, disabled: sending, onPress: props.onChoose }, { label: t.keepExisting, onPress: to("keep") }]);
        const save = replaces ? to("replace") : props.onChoose;
        return page(t.reviewTitle, [...t.reviewLines(host, bundle, picked.name, picked.url), ...failed], [{ label: t.saveOn(host), primary: true, disabled: sending, onPress: save }, { label: t.chooseAnother, onPress: () => props.onPick(null) }]);
      }
      const who = read?.account?.email ?? read?.account?.name ?? null;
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
    return page(t.savingTitle, t.savingLines(host, project), [{ label: t.checkStatus, primary: true, onPress: props.onReadStep }, later]);
  }

  // Nothing asked from here.
  if (offer.state === "reading") return page(t.reading, [t.readingLine(host)], [backToSetup]);
  if (offer.state === "failed") return page(t.readFailed, [t.readFailedLine, offer.message], [{ label: t.readAgain, primary: true, onPress: props.onRead }, manual]);

  // An earlier one stopped unknown: the Host's current credentials read before a new action
  // (CStopped, CCurrent, CReadOnly, CNew).
  if (state.stopped !== null) {
    if (local === "new") {
      const again = () => {
        setLocal("start");
        props.onNewAction();
      };
      return page(t.newTitle, t.newLines(host, service), [{ label: t.newConnection, primary: true, onPress: again }, manual]);
    }
    const current = state.current;
    if (current.state === "read") {
      const review: ButtonProps = { label: t.reviewNew, primary: true, onPress: to("new") };
      if (current.complete) return page(t.currentTitle, t.currentLines(host, bundle, service), [review, later], [{ label: t.useSaved, onPress: props.onBack }]);
      return page(t.readOnlyTitle, t.readOnlyLines(host, bundle, service), [review, later]);
    }
    if (current.state === "failed" && local !== "reconnected") {
      // CReadFail: nothing changes until the same Host is verified; then back to reading it.
      const again = () => {
        props.onReconnect();
        setLocal("reconnected");
      };
      return page(t.verifyTitle(host), t.verifyLines(host), [{ label: t.reconnect, primary: true, onPress: again }, later]);
    }
    return page(t.stoppedTitle, t.stoppedLines(host, service), [{ label: t.readCurrent, primary: true, disabled: current.state === "reading", onPress: props.onReadCurrent }, later]);
  }

  // What an earlier sign-in left (CSignOut, CCleanFail), finished or let go as asked.
  if (offer.pending.length > 0) {
    if (local === "letGo") {
      const ids = offer.pending.map((one) => one.operation);
      const confirmed = () => {
        setLocal("none");
        props.onCleanUp(ids);
      };
      return page(t.letGoTitle, t.letGoLines(host, service), [{ label: t.letGo, primary: true, onPress: confirmed }, { label: t.goBack, onPress: to("none") }]);
    }
    const first = offer.pending[0]!;
    const letGo: ButtonProps = { label: t.letGo, onPress: to("letGo") };
    if (first.readable && first.left?.key === "unknown") return page(t.cleanFailTitle, t.cleanFailLines(host, first.project ?? ""), [{ label: t.checkProject, primary: true, onPress: () => props.onCleanUp([]) }, later, letGo]);
    if (!first.readable) return page(t.cleanFailTitle, [t.unreadableLine], [{ label: t.checkProject, primary: true, onPress: () => props.onCleanUp([]) }, later, letGo]);
    return page(t.signOutTitle, t.signOutLines(service), [{ label: t.retrySignOut, primary: true, onPress: () => props.onCleanUp([]) }, later, letGo]);
  }

  // Connecting offered (CEntry, CNoKey), explained once asked (CStart); or not here (CUnsupported).
  const method = offer.method;
  if (method === null || !method.available || offer.fills === null) {
    return page(t.unsupportedTitle, t.unsupportedLines(host, service, method?.reason ?? null), [{ ...manual, primary: true }, { label: t.useSaved, onPress: props.onBack }]);
  }
  if (local === "start") return page(t.title(service), t.startLines(host), [{ label: t.openBrowser, primary: true, onPress: props.onStart }, { label: t.back, onPress: to("none") }]);
  const lines = offer.saved ? t.entryLines(host, bundle, service) : t.noKeyLines(host, bundle, service);
  return page(t.title(service), lines, [{ label: t.connect, primary: true, onPress: to("start") }, manual], offer.saved ? [{ label: t.useSaved, onPress: props.onBack }] : []);
}
