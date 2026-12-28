/**
 * Access in the Host application (Figma Host Access O60–O68, O72, O73): verify the person at
 * this computer, then invite a device, review the devices (`AccessScreen`), or allow one browser
 * request here. One back at the top: from recovery's entry to the Host application's page, from a
 * step that holds nothing pending (verified, ended, refused) to recovery's entry. None while an
 * operation or its result is pending (the system's prompt, opening, closing, a window open, a
 * result not known, another Host answering): going back there would drop the operation it is
 * checking, and verifying again would send a new one. The window's Close stays, deciding nothing.
 */
import { useEffect, useState } from "react";

import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { Shell } from "../../../../../../../components/shell/shell";
import { useText, type Messages } from "../../../../../../../i18n";
import type { LocalWindow } from "../../../../../../../protocol";
import type { RecoveryStep } from "../../../../../../../services/hosts/host/access/window/recovery/host-recovery";

export interface HostRecoveryActions {
  verify(): Promise<void>;
  cancelVerification(): void;
  allowBrowser(): Promise<void>;
  closeWindow(): Promise<void>;
  check(): Promise<void>;
  back(): void;
}

type Text = Messages["hostWindow"]["recovery"];

/** Steps with an operation or its result pending: no back from them (see above). */
const PENDING: readonly RecoveryStep["step"][] = ["verifying", "opening", "closing", "open", "unknown", "another_host"];

interface Page {
  readonly title: string;
  readonly lead: string;
  readonly facts?: readonly FactModel[];
  readonly note?: string;
  readonly notice?: string;
  readonly status?: string;
  readonly actions?: readonly ButtonProps[];
}

function remaining(expiresAt: string | null, now: number, r: Text): string {
  if (expiresAt === null) return r.oneRequest;
  const seconds = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return r.oneRequestLeft(`${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`);
}

/** The window as the Host returned it, beside a request decided in it. */
function windowFact(window: LocalWindow | null, host: string, r: Text): FactModel {
  const confirmed = r.windowConfirmed(host);
  if (window === null) return { caption: r.requestWindow, title: r.noWindow, lines: [confirmed] };
  if (window.ended !== null) return { caption: r.requestWindow, title: r.windowEnded[window.ended], lines: [r.noNewRequest, confirmed] };
  if (!window.reopened) return { caption: r.firstWindow, title: r.stillOpen, tone: "running", lines: [r.untilPaired, confirmed] };
  return { caption: r.requestWindow, title: r.tookOne, lines: [r.noNewRequest, confirmed] };
}

/** The window's request, decided or ended, as the Host's record of it says. An approval is
 * history: whether its access stands now is what the Host's devices say, read apart. */
function decidedPage(step: Extract<RecoveryStep, { step: "decided" }>, host: string, actions: HostRecoveryActions, onDevices: (invite: boolean) => void, r: Text): Page {
  const { request, window, access } = step;
  const shown = windowFact(window, host, r);
  const devices: ButtonProps = { label: r.reviewDevices, onPress: () => onDevices(false) };
  if (request.state === "approved" || request.state === "completed") {
    if (access === "unchecked" || access === "other_host") {
      // O37, its current access not read: checked again, never taken for one that stands.
      return {
        title: r.notConfirmedTitle,
        lead: r.notConfirmedLead(host),
        facts: [
          { caption: r.earlier, title: r.approved, lines: [r.decisionRecord] },
          { caption: r.accessNow, title: r.notConfirmed, tone: "waiting", lines: [access === "other_host" ? r.otherHostLine : r.uncheckedLine] },
          shown,
        ],
        note: r.notConfirmedNote,
        actions: [{ label: r.checkAccess, onPress: () => void actions.check(), primary: true }, devices],
      };
    }
    const now: FactModel =
      access === "current"
        ? { caption: r.accessNow, title: r.hasAccess(request.device_name), tone: "healthy", lines: [r.hasAccessLine(host)] }
        : { caption: r.accessNow, title: r.removedSince, tone: "inactive", lines: [r.removedSinceLine] };
    return {
      title: access === "gone" ? r.approvedEarlier : r.approvedTitle,
      lead: r.approvedLead(host, request.device_name),
      facts: [{ caption: r.approved, title: r.approvalRecorded, lines: [r.history] }, now, shown],
      note: access === "gone" ? r.askAgain : undefined,
      actions: access === "gone" ? [devices] : undefined,
    };
  }
  if (request.state === "rejected") return { title: r.rejectedTitle, lead: r.rejectedLead(host, request.device_name), facts: [{ caption: r.rejected, title: r.noAccess, lines: [r.rejectedLine] }, shown] };
  return {
    title: r.endedTitle,
    lead: r.endedLead(request.device_name),
    facts: [{ caption: r.ended, title: r.noAccess, lines: [request.state === "withdrawn" ? r.withdrawn : r.timedOut] }, shown],
  };
}

function pageOf(step: Exclude<RecoveryStep, { step: "unavailable" }>, actions: HostRecoveryActions, host: string, now: number, onReview: () => void, onDevices: (invite: boolean) => void, onReturn: (() => void) | undefined, w: Messages["hostWindow"]): Page {
  const r = w.recovery;
  const verify: ButtonProps = { label: r.verify, onPress: () => void actions.verify(), primary: true };
  const check = (label: string): ButtonProps => ({ label, onPress: () => void actions.check(), primary: true });
  switch (step.step) {
    case "entry":
      return { title: r.entry, lead: r.entryLead, facts: [{ caption: r.owner, title: r.ownerTitle(host), lines: [r.ownerLine] }], note: r.entryNote, actions: [verify] };
    case "verifying":
      // O61: "Reopen system prompt" waits for the application to offer it.
      return {
        title: r.verify,
        lead: r.verifyingLead,
        facts: [{ caption: r.waiting, title: r.verifyingTitle(host), tone: "waiting", lines: [r.noPassword] }],
        note: r.verifyingNote,
        status: r.verifyingStatus,
        actions: [{ label: r.cancel, onPress: actions.cancelVerification }],
      };
    case "canceled":
      return { title: r.canceled, lead: r.canceledLead, facts: [{ caption: r.canceled, title: r.stillLocked, lines: [r.keepAccess] }], note: r.canceledNote };
    case "not_verified":
      return {
        title: r.failed,
        lead: r.failedLead,
        facts: [{ caption: r.failedCaption, title: r.locked, tone: "failed", lines: [r.unchangedLocal] }],
        note: r.failedNote,
        actions: [{ label: w.tryAgain, onPress: () => void actions.verify(), primary: true }],
      };
    case "verified":
      return {
        title: r.verified,
        lead: r.verifiedLead,
        facts: [{ caption: r.verifiedCaption, title: r.ownerTitle(host), tone: "healthy", lines: [r.verifiedLine] }],
        note: r.verifiedNote,
        // Opened from Access on this Mac: back there is its own action (that page reads again);
        // Review devices is always the devices.
        actions: [
          ...(onReturn === undefined ? [{ label: r.invite, onPress: () => onDevices(true), primary: true }] : [{ label: r.backToMac, onPress: onReturn, primary: true }]),
          { label: r.reviewDevices, onPress: () => onDevices(false) },
          { label: r.browser, onPress: () => void actions.allowBrowser() },
          ...(onReturn === undefined ? [] : [{ label: r.invite, onPress: () => onDevices(true) }]),
        ],
      };
    case "opening":
      return { title: r.opening, lead: r.openingLead(host), facts: [{ caption: r.checking, title: r.waitingFor(host), tone: "waiting", lines: [r.noRestart] }], note: r.openingNote, status: r.openingStatus };
    case "open": {
      // The first authorization's window (no device holds `pair` yet): open until one does, and
      // never closed from here (O64-initial); else a window reopened for one request, for a while.
      const first = !step.window.reopened;
      const review: ButtonProps = { label: r.review, onPress: onReview, primary: true };
      return {
        title: step.waiting !== null ? r.arrived : first ? r.initial : r.ready,
        lead: step.waiting !== null ? r.arrivedLead(step.waiting.device_name) : first ? r.initialLead(host) : r.readyLead,
        notice: !step.kept ? undefined : step.waiting !== null ? r.keptWaiting(host) : r.keptFirst(host),
        facts: [
          first
            ? { caption: r.initialCaption, title: r.initialTitle, tone: "running", lines: [r.initialLine(host)] }
            : { caption: r.windowOpen, title: remaining(step.window.expires_at, now, r), tone: "running", lines: [r.windowOpenLine] },
        ],
        note: first ? r.initialNote : r.readyNote,
        actions: step.waiting !== null ? [review] : first ? [check(r.checkForRequest)] : [check(r.checkForRequest), { label: r.closeWindow, onPress: () => void actions.closeWindow() }],
      };
    }
    case "closing":
      return { title: r.closing, lead: r.closingLead(host), status: r.closingStatus };
    case "closed":
      return {
        title: r.closed,
        lead: r.closedLead(host),
        facts: [{ caption: r.closedCaption, title: r.noNewInWindow, lines: [r.windowConfirmed(host)] }],
        note: r.closedNote,
        actions: [step.waiting === null ? check(r.checkResult) : { label: r.review, onPress: onReview, primary: true }],
      };
    case "expired":
      return { title: r.expired, lead: r.expiredLead, facts: [{ caption: r.expiredCaption, title: r.noMoreInWindow, lines: [r.windowConfirmed(host)] }], note: r.expiredNote, actions: [check(r.checkResult)] };
    case "unknown":
      return {
        title: r.unknown,
        lead: step.pending ? r.unknownPending(host) : r.unknownLead(host),
        notice: step.unread ? r.unread : undefined,
        facts: [{ caption: r.unknownCaption, title: r.unknownTitle, tone: "waiting", lines: [r.unknownLine] }],
        note: r.unknownNote,
        actions: [check(w.continueChecking)],
      };
    case "refused":
      return { title: step.code === "other_host" ? r.otherHost : step.code === "host_unavailable" ? r.unavailableHost : r.notMade, lead: step.code === "other_host" ? r.otherHostLead : r.nothingChanged };
    case "decided":
      return decidedPage(step, host, actions, onDevices, r);
    case "another_host":
      return {
        title: r.anotherHost,
        lead: r.anotherHostLead,
        facts: [{ caption: r.notConfirmedCaption, title: r.notUsed, tone: "waiting", lines: [r.notUsedLine] }],
        note: r.anotherHostNote,
        actions: [check(r.checkAgain)],
      };
    case "untold":
      // O73: the earlier result not confirmed; who holds access now is the devices' to say.
      return {
        title: r.untold,
        lead: r.untoldLead(host),
        facts: [{ caption: r.earlier, title: r.untoldTitle, tone: "waiting", lines: [r.untoldLine(host)] }],
        note: r.untoldNote,
        actions: [{ label: r.reviewDevices, onPress: () => onDevices(false) }],
      };
  }
}

export function HostRecoveryScreen({
  step,
  actions,
  host,
  onReview,
  onHome,
  onDevices,
  onReturn,
  onClose,
}: {
  readonly step: RecoveryStep;
  readonly actions: HostRecoveryActions;
  /** This computer's name, as its Host application says it. */
  readonly host: string;
  readonly onReview: () => void;
  readonly onHome: () => void;
  /** This Host's devices (`invite`: inviting one first). */
  readonly onDevices: (invite: boolean) => void;
  /** Opened from Access on this Mac (`next=remote`): going back there once verified. */
  readonly onReturn?: () => void;
  readonly onClose: () => void;
}) {
  const w = useText().hostWindow;
  const r = w.recovery;
  const [now, setNow] = useState(() => Date.now());
  const open = step.step === "open" ? step : null;
  // The countdown, while a window is open; at its end the Host is asked what became of it.
  useEffect(() => {
    if (open === null || open.window.expires_at === null) return undefined;
    const ends = Date.parse(open.window.expires_at);
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= ends) void actions.check();
    }, 1000);
    return () => clearInterval(timer);
  }, [open, actions]);

  const location = { title: w.accessTitle, subtitle: w.onThisComputer(host) };
  if (step.step === "unavailable") {
    return (
      <Shell section="host_window" location={location}>
        <PageHeading eyebrow={w.thisComputer} title={w.openHere} lead={r.unavailable} />
      </Shell>
    );
  }
  const page = pageOf(step, actions, host, now, onReview, onDevices, onReturn, w);
  const pending = PENDING.includes(step.step);
  return (
    <Shell
      section="host_window"
      location={location}
      leave={step.step === "entry" ? { label: w.backToHost, icon: "back", onPress: onHome } : pending ? undefined : { label: r.backToRecovery, icon: "back", onPress: () => actions.back() }}
      close={{ label: w.close, onPress: onClose }}
      banner={page.notice !== undefined ? <Notice>{page.notice}</Notice> : undefined}
      footer={{ status: page.status, actions: page.actions ?? [] }}
    >
      <PageHeading eyebrow={w.eyebrow} title={page.title} lead={page.lead} />
      {(page.facts ?? []).length > 0 || page.note !== undefined ? (
        <Panel side={page.note !== undefined ? <Note title={w.goodToKnow}>{page.note}</Note> : undefined}>
          {(page.facts ?? []).map((fact, index) => (
            <FactCard key={`${fact.caption}-${index}`} fact={fact} />
          ))}
        </Panel>
      ) : null}
    </Shell>
  );
}
