/**
 * The Host's local authorization window (Figma Onboarding O30–O32, O35–O37, O50, O51; Host
 * Access O71, O73): the first device's request on this computer, or one Access opened it for
 * (a device invited), reviewed and decided by whoever uses it, inside the Host's own application.
 * Each page says only what the Host recorded: an approval is the Host's decision; the requesting
 * client confirming it, and saving its access, are its own steps, which this window does not see.
 * Without the application's bridge (any other browser), it decides nothing and says where it works.
 */
import { useState } from "react";

import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { useLayout } from "../../../../../../../components/shell/layout";
import { Shell } from "../../../../../../../components/shell/shell";
import { useText, type Messages } from "../../../../../../../i18n";
import type { PairingRequest } from "../../../../../../../protocol";
import type { HostInfo } from "../../../../../../../services/hosts/host/access/window/home/host-home";
import type { HostWindowStep } from "../../../../../../../services/hosts/host/access/window/host-window";

export interface HostWindowActions {
  load(): Promise<void>;
  approve(): Promise<void>;
  reject(): Promise<void>;
  check(): Promise<void>;
  review(): void;
  cancelAuthentication(): void;
  close(): void;
}

type Text = Messages["hostWindow"]["request"];

interface Page {
  readonly title: string;
  readonly lead?: string;
  readonly facts?: readonly FactModel[];
  readonly notes?: readonly { readonly title: string; readonly text: string }[];
  readonly notice?: string;
  readonly status?: string;
  readonly actions?: readonly ButtonProps[];
  /** The request, whose details can be shown. */
  readonly request?: PairingRequest;
}

function code(comparison: string): string {
  return `${comparison.slice(0, 3)} ${comparison.slice(3)}`;
}

function short(request: PairingRequest): string {
  return `${request.id.slice(0, 8)}…`;
}

function details(request: PairingRequest, r: Text): FactModel[] {
  return [
    { caption: r.request, title: short(request), code: request.id, lines: [r.made(request.created_at), r.ends(request.expires_at)] },
    { caption: r.credential, title: request.fingerprint, lines: [r.credentialLine] },
  ];
}

/** The Host as this page names it: the request's own (`target`, from the answer that showed it),
 * named as the application says only when the application names that same Host (`host`, matched
 * by the caller); otherwise its ID, its name not confirmed, never said to be verified. */
function hostCard(host: HostInfo | null, target: string | null, r: Text): FactModel {
  if (host !== null && target !== null) return { caption: r.host, title: `${host.name} · ${target.slice(0, 8)}`, lines: [r.verified] };
  if (target !== null) return { caption: r.host, title: r.hostId(target.slice(0, 8)), tone: "waiting", lines: [r.unnamed] };
  return { caption: r.host, title: r.thisHost, tone: "waiting", lines: [r.unknownHost] };
}

function pageOf(step: Exclude<HostWindowStep, { step: "unavailable" }>, actions: HostWindowActions, host: HostInfo | null, target: string | null, w: Messages["hostWindow"], onCheckAgain?: () => void, onDevices?: () => void): Page {
  const r = w.request;
  const name = host?.name ?? r.thisHostShort;
  const back: ButtonProps = { label: r.returnToApp, onPress: () => actions.close(), primary: true };
  const devices: readonly ButtonProps[] = onDevices === undefined ? [] : [{ label: r.reviewDevices, onPress: onDevices }];
  switch (step.step) {
    case "reading":
      return { title: r.reading, status: w.reading };

    case "unreadable":
      return { title: w.unreadable, lead: r.unreadableLead, actions: [{ label: w.tryAgain, onPress: () => void actions.load(), primary: true }] };

    case "none":
      return { title: r.none, lead: r.noneLead, actions: [{ label: r.checkAgain, onPress: () => void actions.load(), primary: true }] };

    case "review": {
      const { request } = step;
      if (step.canceled) {
        // O35
        return {
          title: r.canceled,
          lead: r.canceledLead,
          facts: [{ caption: r.information, title: r.stillPending, lines: [r.stillPendingLine] }],
          notes: [{ title: r.notWithdrawn, text: r.notWithdrawnLine }],
          actions: [{ label: r.review, onPress: () => actions.review(), primary: true }],
          request,
        };
      }
      if (target !== null && host === null) {
        // P03, its Host not confirmed: the request's Host is not the one the application names
        // (or none was read). Nothing is decided until it is.
        return {
          title: r.checkHost,
          lead: r.checkHostLead,
          facts: [hostCard(host, target, r), { caption: r.device, title: `“${request.device_name}”`, lines: [r.stillWaiting] }],
          actions: onCheckAgain === undefined ? [] : [{ label: w.tryAgain, onPress: onCheckAgain, primary: true }],
          request,
        };
      }
      // O30
      return {
        title: r.allow(name),
        lead: request.kind === "local" ? r.allowLocal : r.allowInvited,
        notice: step.changed ? r.changed : undefined,
        facts: [
          { caption: r.code, title: code(request.comparison_code), lines: [r.codeLine], testID: "comparison-code" },
          hostCard(host, target, r),
          request.kind === "local" ? { caption: r.client, title: r.clientTitle(request.device_name), lines: [r.clientLine] } : { caption: r.device, title: `“${request.device_name}”`, lines: [r.deviceLine] },
          ...request.scopes.map((scope): FactModel => {
            const said = scope === "manage" ? r.manage : scope === "pair" ? r.pair : { title: scope, line: r.otherScope };
            return { caption: r.access, title: said.title, lines: [said.line] };
          }),
        ],
        notes: [{ title: r.untilRevoked, text: r.untilRevokedLine }],
        actions: [
          { label: r.approve, onPress: () => void actions.approve(), primary: true },
          { label: r.reject, onPress: () => void actions.reject() },
        ],
        request,
      };
    }

    case "deciding": {
      const { request } = step;
      if (step.decision === "reject") return { title: r.recordingRejection, lead: r.recordingRejectionLead(short(request)), status: r.recordingStatus, request };
      if (step.stage === "authenticating") {
        // O31: the system's prompt is the operating system's; this page only waits for it.
        // "Reopen system prompt" waits for the application to offer it.
        return {
          title: r.verify,
          lead: r.verifyLead(host?.name ?? null),
          facts: [
            { caption: r.waiting, title: r.promptOpen, tone: "waiting", lines: [r.promptOpenLine] },
            { caption: r.systemAuth, title: r.systemAuthTitle, lines: [r.systemAuthLine] },
            { caption: r.decision, title: r.decisionTitle, lines: [r.decisionLine] },
          ],
          notes: [{ title: r.twoChecks, text: r.twoChecksLine }],
          status: r.authStatus,
          actions: [{ label: r.cancelAuth, onPress: () => actions.cancelAuthentication() }],
          request,
        };
      }
      // O32
      return {
        title: r.recordingApproval,
        lead: r.recordingApprovalLead(name),
        facts: [
          { caption: r.waiting, title: r.pending, tone: "waiting", lines: [r.pendingLine] },
          { caption: r.requested, title: r.requestedTitle, lines: [r.requestedLine] },
        ],
        notes: [{ title: r.underWay, text: r.underWayLine }],
        status: r.recordingStatus,
        request,
      };
    }

    case "approved":
      if (step.deviceId === null) {
        // O37: the Host's record says approved; no device holds that access any more.
        return {
          title: r.removed,
          lead: r.removedLead(name),
          facts: [
            { caption: r.earlier, title: r.approved, lines: [r.record] },
            { caption: r.currentAccess, title: r.removedTitle, tone: "inactive", lines: [r.removedLine] },
          ],
          notes: [{ title: r.nothingToDecide, text: r.removedNote }],
          actions: devices,
          request: step.request,
        };
      }
      // O37: the Host's decision; the client's confirmation and its saving are its own.
      return {
        title: r.approvedTitle,
        lead: r.approvedLead(name),
        facts: [{ caption: r.decision, title: r.approved, tone: "healthy", lines: [r.record] }],
        notes: [{ title: r.next, text: r.nextLine }],
        actions: [back],
        request: step.request,
      };

    case "rejected":
      // O50
      return {
        title: r.rejectedTitle,
        lead: r.rejectedLead(name),
        facts: [{ caption: r.decision, title: r.rejected, lines: [r.rejectedLine(step.request.device_name)] }],
        notes: [{ title: r.noNew, text: r.noNewLine }],
        actions: [back],
        request: step.request,
      };

    case "not_verified":
      // O51
      return {
        title: r.failed,
        lead: r.failedLead,
        facts: [{ caption: r.failedCaption, title: r.noDecision, tone: "failed", lines: [r.failedLine] }],
        notes: [{ title: r.stillPendingNote, text: r.failedNote }],
        actions: [
          { label: r.tryAuth, onPress: () => void actions.approve(), primary: true },
          { label: r.review, onPress: () => actions.review() },
        ],
        request: step.request,
      };

    case "unknown":
      // O36: read again, never decided again; O71: a newer request shown first, view only.
      return {
        title: step.newer === null ? r.unknownTitle : r.newerTitle,
        lead: step.newer === null ? r.unknownLead : r.newerLead,
        notice: step.unread ? r.unread : step.elsewhere ? r.elsewhere : step.unbound ? r.unbound : step.pending ? r.pendingNotice : undefined,
        facts: [
          ...(step.newer === null
            ? []
            : [
                { caption: r.newer, title: `“${step.newer.device_name}”`, lines: [r.newerLine] },
                { caption: r.code, title: code(step.newer.comparison_code), lines: [r.newerCodeLine] },
              ]),
          { caption: step.newer === null ? r.unknown : r.earlierDecision, title: step.newer === null ? r.unknownFact : r.earlierFact, tone: "waiting", lines: [step.newer === null ? r.unknownLine : r.earlierLine] },
          { caption: r.operation, title: r.operationTitle, lines: [r.operationLine] },
        ],
        notes: step.newer === null ? [] : [{ title: r.viewOnly, text: r.viewOnlyLine }],
        actions: [{ label: w.continueChecking, onPress: () => void actions.check(), primary: true }],
        request: step.request,
      };

    case "refused": {
      const titles: Readonly<Record<string, string>> = { other_host: r.otherHost, pairing_mismatch: r.mismatch, pairing_decided: r.decided, not_found: r.notFound };
      return {
        title: titles[step.code] ?? r.notRecorded,
        lead: step.code === "other_host" ? r.otherHostLead : r.notRecordedLead,
        actions: [{ label: r.checkRequest, onPress: () => void actions.check(), primary: true }],
        request: step.request,
      };
    }

    case "ended": {
      // The Host's record of the request says how it ended, without an approval.
      const how: Readonly<Record<string, string>> = { expired: r.expired, withdrawn: r.withdrawn, invalidated: r.invalidated };
      return { title: r.endedTitle, lead: r.ended(how[step.state] ?? r.endedOther), actions: [back], request: step.request };
    }

    case "untold":
      // O73: neither the request's record (the Host restarted) nor a device holding its access:
      // the earlier decision not confirmed, never taken for one not approved.
      return {
        title: r.untold,
        lead: r.untoldLead(name),
        facts: [{ caption: r.earlier, title: r.untoldTitle, tone: "waiting", lines: [r.untoldLine(name)] }],
        notes: [{ title: r.nothingToDecide, text: r.untoldNote }],
        actions: devices,
        request: step.request,
      };
  }
}

export function HostRequestScreen({
  step,
  actions,
  onOpenApp,
  host = null,
  target = null,
  onCheckAgain,
  onDevices,
  home,
}: {
  readonly step: HostWindowStep;
  readonly actions: HostWindowActions;
  readonly onOpenApp: () => void;
  /** This computer's Host, as its application says it (null: not read). */
  readonly host?: HostInfo | null;
  /** The Host the request shown came from, as its answer says (`HostWindow.target`). */
  readonly target?: string | null;
  /** Read again what the page decides by: a decision held, the request and its Host, and the
   * application's name for this computer's Host (it named another, or none). */
  readonly onCheckAgain?: () => void;
  /** This Host's devices (Access): who holds access now. */
  readonly onDevices?: () => void;
  /** Back to the Host application's own page, or its Access (opened from there). */
  readonly home?: { readonly label: string; readonly onPress: () => void };
}) {
  const w = useText().hostWindow;
  const r = w.request;
  const [shown, setShown] = useState(false);
  const { compact } = useLayout();
  // The application's name for the Host only when it is the request's Host (`target`).
  const named = host !== null && target !== null && host.hostId === target ? host : null;
  const location = { title: compact ? r.titleCompact : r.title, subtitle: r.subtitle(named?.name ?? null) };

  if (step.step === "unavailable") {
    // A browser, not the Host's application: nothing here can approve, reject or authenticate.
    return (
      <Shell section="host_window" location={location} footer={{ actions: [{ label: r.openApp, onPress: onOpenApp, primary: true }] }}>
        <PageHeading eyebrow={w.thisComputer} title={w.openHere} lead={r.unavailable} />
      </Shell>
    );
  }

  const page = pageOf(step, actions, named, target, w, onCheckAgain, onDevices);
  const extra: ButtonProps[] = page.request !== undefined ? [{ label: shown ? r.hideDetails : r.details, onPress: () => setShown((open) => !open) }] : [];
  // The page's own actions in its order; showing the request's details after its main action
  // (the task this page is for), before the others.
  const own = page.actions ?? [];
  const lead = own.length > 0 && own[0]!.primary === true ? 1 : 0;
  const facts = [...(page.facts ?? []), ...(shown && page.request !== undefined ? details(page.request, r) : [])];
  const notes = page.notes ?? [];
  return (
    <Shell
      section="host_window"
      location={location}
      leave={home !== undefined ? { label: home.label, icon: "back", onPress: home.onPress } : undefined}
      close={{ label: w.close, onPress: () => actions.close() }}
      banner={page.notice !== undefined ? <Notice>{page.notice}</Notice> : undefined}
      footer={{ status: page.status, actions: [...own.slice(0, lead), ...extra, ...own.slice(lead)] }}
    >
      <PageHeading eyebrow={w.eyebrow} title={page.title} lead={page.lead} />
      {facts.length + notes.length > 0 ? (
        <Panel side={notes.length > 0 ? notes.map((note) => <Note key={note.title} title={note.title}>{note.text}</Note>) : undefined}>
          {facts.map((fact, index) => (
            <FactCard key={`${fact.caption}-${index}`} fact={fact} />
          ))}
        </Panel>
      ) : null}
    </Shell>
  );
}
