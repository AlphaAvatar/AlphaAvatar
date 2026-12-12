/**
 * The Host's local authorization window (Figma Onboarding O30–O32, O35–O37, O50, O51; Host
 * Access O71): the first device's request on this computer, or one Devices & access opened it for
 * (a device invited), reviewed and decided by whoever uses it, inside the
 * Host's own application. Each page says only what the Host recorded: an approval is the Host's
 * decision; the requesting client confirming it, and saving its access, are its own steps, which
 * this window does not see. Without the application's bridge (any other browser), it decides
 * nothing and says where it works.
 */
import { useState } from "react";

import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { useLayout } from "../../../../../../../components/shell/layout";
import { Shell } from "../../../../../../../components/shell/shell";
import type { HostInfo } from "../../../../../../../services/pairing/host-home";
import type { PairingRequest } from "../../../../../../../protocol";
import type { HostWindowStep } from "../../../../../../../services/pairing/host-window";

export interface HostWindowActions {
  load(): Promise<void>;
  approve(): Promise<void>;
  reject(): Promise<void>;
  check(): Promise<void>;
  review(): void;
  cancelAuthentication(): void;
  close(): void;
}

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

const ACCESS: Readonly<Record<string, readonly [string, string]>> = {
  manage: ["Manage this Host", "Read status and Setup; use only the runtime operations permitted by the Host."],
  pair: ["Manage device access", "Approve and revoke devices according to the Host's permission model."],
};

function code(comparison: string): string {
  return `${comparison.slice(0, 3)} ${comparison.slice(3)}`;
}

function short(request: PairingRequest): string {
  return `${request.id.slice(0, 8)}…`;
}

function details(request: PairingRequest): FactModel[] {
  return [
    { caption: "Request", title: short(request), code: request.id, lines: [`Made ${request.created_at}`, `Ends ${request.expires_at}`] },
    { caption: "Client credential", title: request.fingerprint, lines: ["The fingerprint of the credential the client keeps; the Host holds only its hash."] },
  ];
}

/** The Host as this page names it: the request's own (`target`, from the answer that showed it),
 * named as the application says only when the application names that same Host (`host`, matched
 * by the caller); otherwise its ID, its name not confirmed, never said to be verified. */
function hostCard(host: HostInfo | null, target: string | null): FactModel {
  if (host !== null && target !== null) return { caption: "Host", title: `${host.name} · ${target.slice(0, 8)}`, lines: ["Identity from the local Host service · Verified channel"] };
  if (target !== null) return { caption: "Host", title: `Host ${target.slice(0, 8)}`, tone: "waiting", lines: ["The Host this request came from · Its name isn't confirmed"] };
  return { caption: "Host", title: "This computer's Host", tone: "waiting", lines: ["Which Host this request came from isn't known"] };
}

function pageOf(step: Exclude<HostWindowStep, { step: "unavailable" }>, actions: HostWindowActions, host: HostInfo | null, target: string | null, onCheckAgain?: () => void): Page {
  const name = host?.name ?? "this Host";
  const back: ButtonProps = { label: "Return to App", onPress: () => actions.close(), primary: true };
  switch (step.step) {
    case "reading":
      return { title: "Reading the request", status: "Reading…" };

    case "unreadable":
      return {
        title: "Couldn't read the Host",
        lead: "The Host on this computer did not answer. Nothing was decided.",
        actions: [{ label: "Try again", onPress: () => void actions.load(), primary: true }],
      };

    case "none":
      return {
        title: "No request is waiting",
        lead: "No request is waiting for approval here. When a device asks, its request shows here.",
        actions: [{ label: "Check again", onPress: () => void actions.load(), primary: true }],
      };

    case "review": {
      const { request } = step;
      if (step.canceled) {
        // O35
        return {
          title: "Authentication canceled",
          lead: "The system prompt was canceled. No authorization decision was recorded.",
          facts: [{ caption: "Information", title: "Request still pending", lines: ["Return to the Host review to approve or reject. You can also close this window and decide later."] }],
          notes: [{ title: "Not withdrawn", text: "Canceling authentication does not withdraw the request. Only Withdraw request in the requesting client does that." }],
          actions: [{ label: "Review request", onPress: () => actions.review(), primary: true }],
          request,
        };
      }
      if (target !== null && host === null) {
        // P03, its Host not confirmed: the request's Host is not the one the application names
        // (or none was read). Nothing is decided until it is.
        return {
          title: "Check this Host before deciding",
          lead: "AlphaAvatar couldn't confirm which Host on this computer this request came from. Nothing can be approved or rejected until it can.",
          facts: [hostCard(host, target), { caption: "Requesting device", title: `“${request.device_name}”`, lines: ["Still waiting: nothing was decided"] }],
          actions: onCheckAgain === undefined ? [] : [{ label: "Try again", onPress: onCheckAgain, primary: true }],
          request,
        };
      }
      // O30
      return {
        title: `Allow this client to access ${name}?`,
        lead: `This is the Host's local authorization window on ${host?.name ?? "this computer"}. Review before approving.`,
        notice: step.changed ? "This request changed since it was shown: review it again before deciding." : undefined,
        facts: [
          { caption: "Comparison code", title: code(request.comparison_code), lines: ["Host-generated · Compare both screens. Do not enter this code."], testID: "comparison-code" },
          hostCard(host, target),
          request.kind === "local"
            ? { caption: "Requesting client", title: `This computer · “${request.device_name}”`, lines: ["Name supplied by client; not a verified app or OS-user identity."] }
            : { caption: "Requesting device", title: `“${request.device_name}”`, lines: ["Asked with an invitation from this Host · Name given by the device: not proof of who it is."] },
          ...request.scopes.map((scope): FactModel => {
            const [title, line] = ACCESS[scope] ?? [scope, "As the Host's permission model defines it."];
            return { caption: "Access", title, lines: [line] };
          }),
        ],
        notes: [{ title: "Until revoked", text: "Access applies to this Host until revoked. It does not start Avatar, change the App's execution source or enable remote access." }],
        actions: [
          { label: "Reject", onPress: () => void actions.reject() },
          { label: "Approve access", onPress: () => void actions.approve(), primary: true },
        ],
        request,
      };
    }

    case "deciding": {
      const { request } = step;
      if (step.decision === "reject") return { title: "Recording your rejection", lead: `The Host is recording the rejection of request ${short(request)}.`, status: "Recording…", request };
      if (step.stage === "authenticating") {
        // O31: the system's prompt is the operating system's; this page only waits for it.
        return {
          title: "Verify the local operator",
          lead: "Use the operating system's secure authentication prompt on this computer.",
          facts: [
            { caption: "Waiting", title: "System authentication is open", tone: "waiting", lines: ["Authenticate with the method provided by this platform, or cancel the system prompt."] },
            { caption: "System authentication", title: "Verifies the person approving locally", lines: ["System-owned prompt · AlphaAvatar does not collect the password"] },
            { caption: "AlphaAvatar decision", title: "Host records your access decision", lines: ["Host records permission only after required authentication succeeds"] },
          ],
          notes: [{ title: "Two separate checks", text: "System authentication verifies the local operator, not the requesting client. Host records the separate access decision. Canceling the prompt leaves the request pending." }],
          status: "Waiting for system authentication…",
          actions: [{ label: "Cancel authentication", onPress: () => actions.cancelAuthentication() }],
          request,
        };
      }
      // O32
      return {
        title: "Recording your approval",
        lead: `The Host is saving the approval for request ${short(request)}.`,
        facts: [
          { caption: "Waiting", title: "Decision pending", tone: "waiting", lines: ["Keep the same request while the Host records the result."] },
          { caption: "Requested decision", title: "Approve the displayed permissions", lines: ["Explicit consent given; required system authentication succeeded"] },
        ],
        notes: [{ title: "Already under way", text: "Closing the window does not undo it." }],
        status: "Recording…",
        request,
      };
    }

    case "approved":
      if (step.deviceId === null) {
        // The Host's record says approved; no device holds that access any more.
        return {
          title: "Approval recorded",
          lead: `This computer's Host approved “${step.request.device_name}”: its record of the request says so.`,
          facts: [
            { caption: "Decision", title: "Approved", lines: ["The Host's record of this request · Just checked"] },
            { caption: "Current access", title: "None now", tone: "inactive", lines: ["Its access was removed since: the requesting client withdrew after the approval, or another device revoked it."] },
          ],
          notes: [{ title: "Nothing to decide", text: "Nothing is approved again from here. To give access again, the client asks again." }],
          actions: [back],
          request: step.request,
        };
      }
      // O37: the Host's decision; the client's confirmation and its saving are its own.
      return {
        title: "Approval recorded",
        lead: `This computer's Host granted the displayed permissions to “${step.request.device_name}”.`,
        facts: [
          { caption: "Decision", title: "Approved", tone: "healthy", lines: ["Host decision record · Just checked"] },
          { caption: "In the requesting client", title: "Confirming and saving are its own steps", lines: ["It confirms this access with the Host, then saves it on its own device. This window does not see either."] },
        ],
        notes: [{ title: "Next", text: "Return to your browser or App. It finishes the connection and saves access by itself: nothing to tap there." }],
        actions: [back],
        request: step.request,
      };

    case "rejected":
      // O50
      return {
        title: "Request rejected",
        lead: `This computer's Host recorded a rejection for request ${short(step.request)}.`,
        facts: [{ caption: "Decision", title: `Rejected · “${step.request.device_name}”`, lines: ["Host decision response · Just checked"] }],
        notes: [{ title: "No new request", text: "The requesting App shows the rejection when it reads this request. Returning to the App does not create another request." }],
        actions: [back],
        request: step.request,
      };

    case "not_verified":
      // O51
      return {
        title: "System verification failed",
        lead: "The operating system did not authenticate the local user.",
        facts: [{ caption: "Failed", title: "No authorization decision recorded", tone: "failed", lines: ["Try system authentication again, or return to the Host review. The request remains pending."] }],
        notes: [{ title: "Still pending", text: "Failed local verification leaves the request pending. Closing neither approves nor withdraws it." }],
        actions: [
          { label: "Review request", onPress: () => actions.review() },
          { label: "Try system authentication", onPress: () => void actions.approve(), primary: true },
        ],
        request: step.request,
      };

    case "unknown":
      // O36: read again, never decided again; O71: a newer request shown beside it, view only.
      return {
        title: step.newer === null ? "Checking authorization result" : "A new request arrived",
        lead: "The stored decision is not confirmed yet. Keep this request and continue checking.",
        notice: step.unread
          ? "The Host did not answer this check either: the result is still unknown."
          : step.elsewhere
            ? "A different Host is answering on this computer right now. Your decision is kept: check again when your Host is back."
            : step.unbound
              ? "AlphaAvatar can't tell which Host this earlier decision was made on, so it keeps it and keeps checking."
              : step.pending
                ? "The Host still lists the request as waiting: the decision may still be being recorded. Check again shortly."
                : undefined,
        facts: [
          { caption: "Unknown", title: "Check before deciding again", tone: "waiting", lines: ["The decision may already be recorded. Keep this request and query its result."] },
          { caption: "Operation", title: "Original authorization request", lines: ["A new request or second approval is not sent"] },
          ...(step.newer === null
            ? []
            : [{ caption: "Newer request · View only", title: `“${step.newer.device_name}”`, lines: [`Comparison code ${code(step.newer.comparison_code)}`, "It can be approved or rejected once the earlier result is confirmed."] }]),
        ],
        actions: [{ label: "Continue checking", onPress: () => void actions.check(), primary: true }],
        request: step.request,
      };

    case "refused": {
      const titles: Readonly<Record<string, string>> = {
        other_host: "A different Host answered",
        pairing_mismatch: "The request changed",
        pairing_decided: "Already decided",
        not_found: "The request is no longer there",
      };
      return {
        title: titles[step.code] ?? "The Host did not record this decision",
        lead:
          step.code === "other_host"
            ? "A different Host is answering on this computer right now: nothing was decided. Check the request when your Host is back."
            : "Nothing was recorded by this decision. Check the request to see it as the Host has it now.",
        actions: [{ label: "Check the request", onPress: () => void actions.check(), primary: true }],
        request: step.request,
      };
    }

    case "ended": {
      // The Host's record of the request says how it ended, without an approval.
      const how: Readonly<Record<string, string>> = {
        expired: "It expired before a decision.",
        withdrawn: "Its client withdrew it before a decision.",
        invalidated: "Its pairing code ended before a decision.",
      };
      return {
        title: "This request is no longer waiting",
        lead: `${how[step.state] ?? "It ended before a decision."} The Host's record of it shows no approval.`,
        actions: [back],
        request: step.request,
      };
    }

    case "untold":
      // Neither the request's record (the Host restarted) nor a device holding its access.
      return {
        // O73: the earlier decision not confirmed, never taken for one not approved.
        title: "Earlier result can't be recovered",
        lead: "The Host answering on this computer has no record of the earlier request. Whether it was approved before cannot be told from here.",
        facts: [
          { caption: "Earlier request", title: "Result cannot be confirmed", tone: "waiting", lines: ["Earlier record lost"] },
          { caption: "Current access", title: "None now", tone: "inactive", lines: ["No device holds this request's access."] },
        ],
        notes: [{ title: "Nothing to decide", text: "Nothing is approved again from here. If the client still needs access, it asks again." }],
        actions: [back],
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
  /** Back to the Host application's own page, or its devices (opened from there). */
  readonly home?: { readonly label: string; readonly onPress: () => void };
}) {
  const [shown, setShown] = useState(false);
  const { compact } = useLayout();
  // The application's name for the Host only when it is the request's Host (`target`).
  const named = host !== null && target !== null && host.hostId === target ? host : null;
  const location = { title: compact ? "Host / Authorization" : "AlphaAvatar Host / Local authorization", subtitle: `${named?.name ?? "This computer"} · Host local window` };

  if (step.step === "unavailable") {
    // A browser, not the Host's application: nothing here can approve, reject or authenticate.
    return (
      <Shell section="host_window" location={location} footer={{ actions: [{ label: "Open the App", onPress: onOpenApp, primary: true }] }}>
        <PageHeading eyebrow="This computer" title="Open AlphaAvatar on this computer" lead="This page is the Host's local authorization window. Requests are decided only in the AlphaAvatar desktop app, which has the operating system authenticate whoever uses this computer. Nothing can be decided here." />
      </Shell>
    );
  }

  const page = pageOf(step, actions, named, target, onCheckAgain);
  const extra: ButtonProps[] = page.request !== undefined ? [{ label: shown ? "Hide details" : "Request details", onPress: () => setShown((open) => !open) }] : [];
  const facts = [...(page.facts ?? []), ...(shown && page.request !== undefined ? details(page.request) : [])];
  const notes = page.notes ?? [];
  return (
    <Shell
      section="host_window"
      location={location}
      leave={home !== undefined ? { label: home.label, icon: "back", onPress: home.onPress } : undefined}
      close={{ label: "Close", onPress: () => actions.close() }}
      banner={page.notice !== undefined ? <Notice>{page.notice}</Notice> : undefined}
      footer={{ status: page.status, actions: [...extra, ...(page.actions ?? [])] }}
    >
      <PageHeading eyebrow="On this computer · AlphaAvatar Host" title={page.title} lead={page.lead} />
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
