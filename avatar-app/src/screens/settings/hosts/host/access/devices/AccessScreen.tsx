/**
 * Devices & access of one Host (Figma Settings — Host — Access: P00–P20, O71): requests to
 * review, devices and their access, and inviting another device, over `HostAccess`. The same
 * pages in two places: a Host's Settings (a device holding `pair` on it) and the desktop
 * application's own window (this computer's Host: its requests reviewed on that window's request
 * page, where the system verifies each approval; its device list a protected review, shown only
 * while that verification lasts). Words for whoever uses it; the rules behind them are the
 * service's (services/access).
 */
import { useState, type ReactNode } from "react";

import { Body, ButtonRow, FactCard, Note, Notice, PageHeading, Panel, SectionCaption, type FactModel } from "../../../../../../components/content/blocks";
import { QrCode } from "../../../../../../components/content/qr-code";
import { Button, PressableCard, type ButtonProps } from "../../../../../../components/controls/inputs";
import { SettingRow } from "../../../../../../components/controls/settings-rows";
import { useText, type Messages } from "../../../../../../i18n";
import type { DeviceView, PairingRequest } from "../../../../../../protocol";
import type { AccessState, DecisionStep, HostAccess, InviteStep, LockStep, RevokeStep } from "../../../../../../services/access/host-access";

/** Handing an invitation's link on, each way only where the platform can (from the route). */
export interface TextOut {
  readonly copy: ((text: string) => Promise<boolean>) | null;
  readonly share: ((text: string, title: string) => Promise<boolean>) | null;
}

export interface AccessFrame {
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

type Focus = { readonly view: "home" } | { readonly view: "invite" } | { readonly view: "request"; readonly id: string } | { readonly view: "device"; readonly id: string } | { readonly view: "this_computer" };

const SCOPES: Readonly<Record<string, string>> = { manage: "Manage Host", pair: "Manage device access" };

function scopes(list: readonly string[]): string {
  return list.map((scope) => SCOPES[scope] ?? scope).join(" · ") || "Use Avatar";
}

function comparison(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function left(until: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function when(at: string | null): string {
  return at === null ? "not yet" : new Date(at).toLocaleString();
}

/** What is shown, when the last read failed: as last confirmed, not as the Host now. */
function stale(state: AccessState, host: string): string | undefined {
  if (state.current || state.confirmedAt === null) return undefined;
  return `Couldn't read ${host} just now${state.problem === null ? "" : ` (${state.problem})`}. Shown as last confirmed at ${new Date(state.confirmedAt).toLocaleTimeString()}: not confirmed now.`;
}

/** A change not sent, or refused, in words. */
function refusal(code: string, host: string, what: string): string {
  if (code === "held") return `Another change on ${host} is still being checked: nothing was sent.`;
  if (code === "storage") return "It couldn't be written down on this device first: nothing was sent.";
  if (code === "clearing") return "A finished change is still being cleared on this device: nothing was sent. Try again in a moment.";
  if (code === "not_made") return `${host} didn't make it: nothing was created.`;
  if (code === "pairing_code_changed") return `Another invitation was made on ${host} since this page read it: nothing was created, and that one is unchanged. Check it, then create one if you still need it.`;
  return `${host} did not ${what} (${code}).`;
}

/** Another invitation, asked for: what it does, confirmed first. */
function separate(host: string, access: HostAccess, setConfirming: (shown: boolean) => void): Shown {
  return {
    title: "Start a separate invitation?",
    lead: `This makes a new invitation on ${host}. It ends the current one, and any request waiting with it; devices already allowed keep their access.`,
    actions: [{ label: "Not now", onPress: () => setConfirming(false) }, { label: "Continue", onPress: () => { setConfirming(false); void access.inviteAnother(); }, primary: true }],
  };
}

/** Why sending this change again did not happen (the first one still not known). */
function attemptSaid(code: string, host: string): string {
  if (code === "not_verified") return "Your verification ended, so nothing was sent again.";
  if (code === "other_host") return `A different Host answered instead of ${host}: nothing was sent to it.`;
  return `This attempt wasn't made (${code}).`;
}

interface Shown {
  readonly title: string;
  readonly lead: string;
  readonly facts?: readonly FactModel[];
  readonly note?: string;
  readonly notice?: string;
  readonly status?: string;
  readonly actions?: readonly ButtonProps[];
  readonly body?: ReactNode;
}

function Page({ shown, frame, eyebrow }: { readonly shown: Shown; readonly frame: (props: AccessFrame) => ReactNode; readonly eyebrow: string }) {
  return frame({
    footer: shown.actions === undefined && shown.status === undefined ? undefined : { status: shown.status, actions: shown.actions ?? [] },
    children: (
      <>
        {shown.notice !== undefined ? <Notice>{shown.notice}</Notice> : null}
        <PageHeading eyebrow={eyebrow} title={shown.title} lead={shown.lead} />
        <Panel side={shown.note === undefined ? undefined : <Note title="Good to know">{shown.note}</Note>}>
          {(shown.facts ?? []).map((fact) => (
            <FactCard key={`${fact.caption}:${fact.title}`} fact={fact} />
          ))}
          {shown.body}
        </Panel>
      </>
    ),
  });
}

/* Invitations */

/** The invitation page for `step`, its way to make another being `create`. */
function invitationPage(step: InviteStep, create: readonly ButtonProps[], host: string, now: number, access: HostAccess, out: TextOut, copied: boolean, setCopied: (copied: boolean) => void, home: () => void, confirming: boolean, setConfirming: (shown: boolean) => void): Shown {
  const back: ButtonProps = { label: "Back to devices", onPress: home };
  const check: ButtonProps = { label: "Continue checking", onPress: () => void access.checkInvite(), primary: true };
  switch (step.step) {
    case "none":
      return {
        title: "Invite a device",
        lead: `Create an invitation for ${host}. The new device will still need your approval.`,
        facts: [
          { caption: "Requested access", title: "Chosen on the new device", lines: ["You see what it asks for, and approve or reject it here."] },
          { caption: "Invitation expiry", title: "10 minutes", lines: ["Set by the Host. New requests are blocked after it ends."] },
        ],
        note: "Creating an invitation ends the one before it, and any request waiting with it. An invitation does not give access to use outside your network.",
        actions: [back, ...create],
      };
    case "creating":
      // P01: leaving goes on with it; the list shows it once made.
      return { title: "Creating an invitation", lead: `Asking ${host} for a new invitation.`, status: "Working…", note: "A new invitation ends the one before it and its waiting requests.", actions: [{ label: "Leave this page", onPress: home }] };
    case "unreachable":
      return {
        title: "Other devices can't reach this Host yet",
        lead: step.problem,
        facts: [{ caption: "Invitation", title: "Not offered", lines: ["A phone or another computer needs this Host on your network to use an invitation."] }],
        note: "Turning on the Host's network address is part of setting up the Host. Nothing was shared from this page.",
        actions: [back],
      };
    case "unknown": {
      // P18, and what the last check could not do (no answer; another Host, or the verification
      // ended); no record yet (`missing`): it may still arrive (the code it replaces still current,
      // or none replaced: a restarted Host has none again).
      if (confirming && step.missing) return separate(host, access, setConfirming);
      return {
        title: step.unread
          ? "Couldn't check the invitation"
          : step.elsewhere
            ? "Can't continue checking yet"
            : step.missing
              ? "We can't confirm this invitation yet"
              : step.pending
                ? "Still checking your invitation"
                : "Checking invitation result",
        lead: `${host} may have created the invitation, but its answer was interrupted.`,
        notice: step.unread
          ? `${host} didn't answer: the invitation is still unknown.`
          : step.elsewhere
            ? `A different Host answered instead of ${host}. This invitation is kept: check again when ${host} is back.`
            : step.missing
              ? `${host} has no record of it now. That doesn't mean it ended or was never made: it may still arrive.`
              : step.pending
                ? `${host} is still making it. Check again in a moment.`
                : undefined,
        facts: [{ caption: "Unknown", title: "Check the existing invitation", tone: "waiting", lines: ["Nothing has been shared from this page."] }],
        note: "Checking asks the Host what became of this invitation; it never creates one. Another invitation is made only when you ask for it.",
        actions: [
          back,
          ...(step.missing ? [{ label: "Start another invitation…", onPress: () => setConfirming(true) }] : []),
          { label: "Continue checking", onPress: () => void access.checkInvite(), primary: true },
        ],
      };
    }
    case "untold":
      // Recovering made nothing: the Host's current invitation, and its waiting requests, as they
      // were. Another one only when asked for, and confirmed.
      if (confirming) return separate(host, access, setConfirming);
      return {
        title: "We can't confirm this invitation",
        lead: `${host} has no record of this invitation, and its current invitation has changed since it was asked for: ${host} won't make it now.`,
        facts: [{ caption: "Nothing changed", title: "The current invitation is as it was", lines: ["Requests waiting with it keep waiting"] }],
        note: "Checking made nothing. Start another invitation only if you need one.",
        actions: [back, { label: "Start another invitation…", onPress: () => setConfirming(true), primary: true }],
      };
    case "refused":
      // P11: the Host's refusal; not sent at all, said so.
      return {
        title: step.code === "pairing_code_changed" ? "The invitation changed meanwhile" : ["held", "storage", "clearing", "not_made"].includes(step.code) ? "Could not create invitation" : `${host} declined this invitation`,
        lead: refusal(step.code, host, "create it"),
        facts: [{ caption: "Result", title: "Not created", tone: "failed" }],
        actions: [back, ...create],
      };
    case "shown": {
      const ended = access.invitation(now) ?? "replaced";
      if (ended === "unconfirmed") {
        // Found made by asking: whether it is still current is read from the Host before it is
        // offered; nothing is made meanwhile.
        return {
          title: "Checking this invitation",
          lead: `${host} made this invitation. Before it's shared, ${host} is asked whether it's still the current one.`,
          facts: [{ caption: "Invitation", title: "Not confirmed current yet", tone: "waiting", lines: [`Expires in ${left(step.issued.expires_at, now)}`] }],
          note: "Checking reads the Host's current invitation; it never creates one.",
          actions: [back, check],
        };
      }
      if (ended !== "active") {
        const said = {
          expired: { title: "Invitation expired", lead: "No new request can use it. Create another to invite a device." },
          replaced: { title: "Invitation invalidated", lead: `A newer invitation was made, or ${host} restarted. Requests waiting with this one can no longer be used.` },
          invalidated: { title: "Invitation invalidated", lead: "Its requests can no longer be used. Devices already allowed keep their access." },
          used: { title: "Invitation used", lead: "A device was approved with it. Create another to invite one more." },
        }[ended];
        return { ...said, actions: [back, ...create] };
      }
      const share: ButtonProps[] = [
        ...(out.share === null ? [] : [{ label: "Share", onPress: () => void out.share!(step.link, `Connect to ${host}`) }]),
        ...(out.copy === null ? [] : [{ label: "Copy invitation", onPress: () => void out.copy!(step.link).then(setCopied), primary: true }]),
      ];
      return {
        title: copied ? "Invitation copied" : "Share this invitation",
        lead: "On the new device, scan this code or open the shared invitation in AlphaAvatar.",
        notice: copied ? "The invitation's link was copied. It holds no device credential or service key." : undefined,
        body: (
          <>
            <QrCode text={step.link} size={240} label={`Invitation to ${host}`} />
            {share.length > 0 ? (
              <ButtonRow>
                {share.map((action) => (
                  <Button key={action.label} {...action} />
                ))}
              </ButtonRow>
            ) : null}
          </>
        ),
        facts: [
          { caption: "Invitation", title: `Expires in ${left(step.issued.expires_at, now)}`, tone: "running", lines: [`Generated by ${host}`] },
          { caption: "Invitation code", title: step.issued.code, lines: ["Only to open this invitation: it is not the comparison code."] },
          { caption: "Link", title: "The same invitation, to paste on the new device", code: step.link },
        ],
        note: "On the new device, check that it is connecting to this Host. Then compare the code both devices show before approving.",
        actions: [{ label: "View requests", onPress: home }],
      };
    }
  }
}

/** The invitation page. `beside`: invitations held apart from the one shown, results not settled:
 * offered to be checked; no other is made meanwhile unless asked for and confirmed. */
function invitePage(step: InviteStep, beside: number, host: string, now: number, access: HostAccess, out: TextOut, copied: boolean, setCopied: (copied: boolean) => void, home: () => void, confirming: boolean, setConfirming: (shown: boolean) => void): Shown {
  const page = (create: readonly ButtonProps[]) => invitationPage(step, create, host, now, access, out, copied, setCopied, home, confirming, setConfirming);
  if (beside === 0 || step.step === "unknown") return page([{ label: "Create invitation", onPress: () => void access.invite(), primary: true }]);
  if (confirming) return separate(host, access, setConfirming);
  const check: ButtonProps = { label: "Continue checking", onPress: () => void access.checkInvite(), primary: true };
  const shown = page([check, { label: "Start another invitation…", onPress: () => setConfirming(true) }]);
  const actions = shown.actions ?? [];
  return {
    ...shown,
    facts: [{ caption: "Earlier invitation", title: "Result not confirmed yet", tone: "waiting", lines: [`Continue checking asks ${host} about it; nothing is created by checking.`] }, ...(shown.facts ?? [])],
    actions: actions.some((action) => action.label === check.label) ? actions : [...actions, { ...check, primary: false }],
  };
}

/* Requests */

function requestFacts(request: PairingRequest, host: string, now: number): FactModel[] {
  return [
    { caption: "Comparison code", title: comparison(request.comparison_code), lines: ["Compare with the requesting device. Don't enter it anywhere."], testID: "comparison-code" },
    { caption: "Requesting device", title: request.device_name, lines: ["Name given by the device: not proof of who it is."] },
    { caption: "Requested access", title: scopes(request.scopes), lines: [`On ${host} · Expires in ${left(request.expires_at, now)}`] },
  ];
}

function requestPage(request: PairingRequest, step: DecisionStep | undefined, host: string, now: number, access: HostAccess, details: boolean, setDetails: (shown: boolean) => void, home: () => void, staleNotice: string | undefined, text: Messages["access"]): Shown {
  const back: ButtonProps = { label: "Back to devices", onPress: home };
  // Approving grants what was asked (the App sends its scopes): said before deciding.
  const granted: FactModel = { caption: text.accessIfApproved, title: scopes(request.scopes), lines: [request.scopes.includes("pair") ? text.pairIncluded : text.pairExcluded] };
  // Its details are an entry of the page, apart from deciding.
  const detailsEntry = <SettingRow label={text.details} detail={text.detailsLine} onPress={() => setDetails(!details)} />;
  const detail: FactModel = { caption: "Request details", title: "Request ID", code: request.id, lines: [`Fingerprint of its credential ${request.fingerprint}`, "You don't need to remember or type the request ID."] };
  if (!access.mayDecide(request) && (step === undefined || step.step === "refused")) {
    // Made at the Host's own computer: its own user decides it there; shown (as last confirmed,
    // after a reading that failed), never decided here.
    return {
      title: "To be decided on the Host's computer",
      lead: `This request was made on the computer ${host} runs on. Approve or reject it there, in AlphaAvatar.`,
      notice: staleNotice,
      facts: [
        { caption: "Requesting device", title: request.device_name, lines: ["Name given by the device: not proof of who it is."] },
        { caption: "Requested access", title: scopes(request.scopes), lines: [`On ${host} · Expires in ${left(request.expires_at, now)}`] },
        ...(details ? [detail] : []),
      ],
      note: "This device can decide requests made with an invitation only.",
      actions: [back, { label: details ? "Hide details" : "Request details", onPress: () => setDetails(!details) }],
    };
  }
  switch (step?.step) {
    case undefined:
    case "refused": {
      const blocked = !access.decidable(request.id);
      return {
        title: "Approve this device?",
        lead: "Check the comparison code on the requesting device. Approve only when both codes match.",
        notice:
          step?.step === "refused"
            ? `${refusal(step.code, host, "take that decision")} Check the request again.`
            : blocked
              ? "An earlier decision isn't confirmed yet. You can view this request, but can't approve or reject it until that is checked."
              : staleNotice,
        facts: [...requestFacts(request, host, now), granted, ...(details ? [detail] : [])],
        body: detailsEntry,
        actions: [
          back,
          ...(blocked ? [] : [{ label: "Reject", onPress: () => void access.reject(request) }, { label: "Codes match · Approve", onPress: () => void access.approve(request), primary: true }]),
        ],
      };
    }
    case "deciding":
      return { title: "Recording your decision", lead: `${host} is recording your ${step.decision === "approve" ? "approval" : "rejection"}.`, status: "Working…", facts: requestFacts(request, host, now), actions: [back] };
    case "approved":
      if (step.access === "gone") {
        return { title: "Access has been removed", lead: `${host} approved this device earlier. It no longer has access.`, facts: [{ caption: "Earlier request", title: "Approved" }, { caption: "Current device access", title: "Removed", tone: "inactive" }], note: "Removing access does not erase the earlier approval.", actions: [back] };
      }
      return {
        title: "Request approved",
        lead: `${request.device_name} confirms ${host} and saves its access by itself.`,
        facts: [{ caption: "Approval", title: `Granted · ${scopes(request.scopes)}`, tone: "healthy", lines: [step.device === null ? `Recorded by ${host}` : `Device ${step.device.id} · Recorded by ${host}`] }],
        note: "Approval does not mean the new device has finished saving its access yet.",
        actions: [{ label: "View devices", onPress: home, primary: true }],
      };
    case "rejected":
      return { title: "Request rejected", lead: "No access was given.", facts: [{ caption: "Decision", title: `Rejected · ${request.device_name}` }], actions: [back] };
    case "unknown":
      return {
        title: "Checking approval result",
        lead: `${host} may have applied your decision, but the answer was interrupted.`,
        notice: step.unread ? "The Host didn't answer this check either: the result is still unknown." : step.pending ? "The Host still lists the request as waiting: your decision may still be being recorded." : undefined,
        facts: [{ caption: "Unknown", title: "Reading the request's result", tone: "waiting", lines: ["Nothing is decided again from here."] }],
        note: "An interrupted answer is not a rejection. Other requests can be viewed meanwhile, but not decided.",
        actions: [back, { label: "Continue checking", onPress: () => void access.check(request.id), primary: true }],
      };
    case "untold":
      return { title: "Earlier result can't be recovered", lead: `${host} has no record of this request and no device holds its access.`, note: "Whether it was approved before can't be told from here.", actions: [back] };
    case "ended":
      return { title: "This request is no longer waiting", lead: `It ended (${step.state}) without an approval.`, actions: [back] };
  }
}

/* Devices */

function devicePage(device: DeviceView, step: RevokeStep | undefined, self: boolean, host: string, access: HostAccess, confirming: boolean, setConfirming: (shown: boolean) => void, home: () => void, staleNotice: string | undefined): Shown {
  const back: ButtonProps = { label: "Back to devices", onPress: home };
  const facts: FactModel[] = [
    { caption: "Permission", title: scopes(device.scopes), lines: [`Authorization record · ${host}`] },
    { caption: "Access history", title: `Last used ${when(device.last_seen_at)}`, lines: [`Allowed ${when(device.created_at)} · ${device.confirmed_at === null ? "Not confirmed by the device yet" : `Confirmed ${when(device.confirmed_at)}`}`] },
    { caption: "Authorization details", title: device.fingerprint, code: device.id, lines: ["A name can change: the ID tells devices of the same name apart."] },
  ];
  switch (step?.step) {
    case "revoking":
      return { title: "Revoking access", lead: `${host} is revoking ${device.name}'s access.`, status: "Working…" };
    case "revoked":
      return { title: "Access revoked", lead: `${host} confirmed that ${device.name}'s access is revoked.`, facts: [{ caption: "Authorization", title: "Revoked", tone: "inactive", lines: [`Confirmed by ${host}`] }], note: "The device needs a new invitation and approval to get access again.", actions: [{ ...back, primary: true }] };
    case "unknown": {
      // P16: the device gone settles it; still listed proves nothing (it may still be revoked).
      if (confirming) {
        return {
          title: "Ask to remove access again?",
          lead: `The removal sent before may still be applied. Asking again is the same removal: ${host} removes the access once.`,
          actions: [{ label: "Keep checking", onPress: () => setConfirming(false) }, { label: "Request removal", onPress: () => { setConfirming(false); void access.revoke(device.id); }, primary: true }],
        };
      }
      const declined = step.attempt !== null && !["not_verified", "other_host", "unreachable"].includes(step.attempt);
      return {
        title: declined ? `${host} declined this removal` : step.unread ? "Couldn't check access removal" : step.listed ? "Still checking access removal" : "Checking access removal",
        lead: "Access may already have been revoked. The answer was interrupted.",
        notice: step.attempt !== null
          ? `${attemptSaid(step.attempt, host)} The revocation sent before is still being checked.`
          : step.unread
            ? "The Host could not be read either: still unknown."
            : step.listed
            ? `${host} still lists this device: the revocation may still be on its way. Revoking again is safe: the Host revokes it once, however often it is asked.`
            : undefined,
        actions: [
          back,
          { label: "Continue checking", onPress: () => void access.checkRevoke(device.id), primary: !step.listed },
          ...(step.listed ? [{ label: "Request removal again…", onPress: () => setConfirming(true), primary: true }] : []),
        ],
      };
    }
    default:
      break;
  }
  if (confirming) {
    return {
      title: "Revoke this device's access?",
      lead: `${host} will refuse ${device.name} from now on. It needs a new invitation and approval to come back.`,
      facts: [{ caption: "Information", title: "This is different from Forget", lines: ["Forget removes a Host from this App only. Revoking changes the device's access on the Host."] }],
      actions: [{ label: "Keep access", onPress: () => setConfirming(false) }, { label: "Revoke access", onPress: () => { setConfirming(false); void access.revoke(device.id); }, danger: true }],
    };
  }
  return {
    title: "Device permissions",
    lead: `${device.name} has access to ${host}.`,
    notice: step?.step === "refused" ? refusal(step.code, host, "revoke it") : staleNotice,
    facts,
    note: self ? "This is the device you are using. Another device with permission to manage access can revoke it." : undefined,
    actions: self ? [back] : [back, { label: "Revoke access", onPress: () => setConfirming(true), danger: true }],
  };
}

/* The owner's verification */

/** The protected review locked (Figma O60, O61, O67, O68): nothing of it shown until whoever is
 * at this computer is verified. */
function lockPage(lock: LockStep, host: string, access: HostAccess, back: readonly ButtonProps[]): Shown {
  const verify: ButtonProps = { label: "Verify it's you", onPress: () => void access.verify(), primary: true };
  switch (lock) {
    case "needed":
      return {
        title: "Review current device access",
        lead: `Verify it's you to see and change which devices can use ${host}.`,
        facts: [{ caption: "Protected review", title: "Verification needed", lines: ["The device list is shown only after this computer verifies you."] }],
        note: "Your desktop App stays connected to this computer's Host either way. Verifying lasts a few minutes.",
        actions: [...back, verify],
      };
    case "lapsed":
      // O60, verification expired
      return {
        title: "Verify again to review devices",
        lead: "Your verification on this computer ended. The device list is hidden until you verify again.",
        facts: [{ caption: "Verification ended", title: "Nothing was changed", lines: ["Devices keep their access; checks under way are kept"] }],
        actions: [...back, { ...verify, label: "Verify again" }],
      };
    case "verifying":
      return {
        title: "Verify it's you",
        lead: "Complete the secure system prompt on this computer.",
        facts: [{ caption: "Waiting for system verification", title: `Verify the person using ${host}`, tone: "waiting", lines: ["AlphaAvatar never receives your system password"] }],
        status: "Waiting for system authentication…",
        actions: [{ label: "Cancel authentication", onPress: () => access.cancelVerification() }],
      };
    case "canceled":
      return {
        title: "Verification canceled",
        lead: "You canceled the system prompt. The device list stays hidden.",
        facts: [{ caption: "Verification canceled", title: "Device management is still locked", lines: ["Existing devices keep their access"] }],
        actions: [...back, verify],
      };
    case "failed":
      return {
        title: "Could not verify it's you",
        lead: "We couldn't verify you. The device list stays hidden.",
        facts: [{ caption: "Verification failed", title: "Device management is locked", tone: "failed", lines: ["Your local App connection is unchanged"] }],
        actions: [...back, { ...verify, label: "Try again" }],
      };
  }
}

/* Home */

function Home({ state, access, now, open, onReview }: { readonly state: AccessState; readonly access: HostAccess; readonly now: number; readonly open: (focus: Focus) => void; readonly onReview?: (id: string) => void }) {
  const shownInvite = state.invite.step === "shown" && access.invitation(now) === "active" ? state.invite : null;
  const others = state.devices.filter((device) => device.id !== access.selfId);
  const self = state.devices.find((device) => device.id === access.selfId) ?? null;
  // Decisions not known yet (held across pages): their way back, whether or not still waiting.
  const earlier = Object.entries(state.decisions).filter(([, step]) => step.step === "unknown" || step.step === "deciding");
  return (
    <>
      {earlier.map(([id]) => (
        <PressableCard key={id} label="Earlier result" onPress={() => open({ view: "request", id })}>
          <FactCard fact={{ caption: "Earlier result", title: `Not confirmed yet · ${state.decided[id]?.device_name ?? "a request"}`, tone: "waiting", lines: ["Check it before deciding another request"] }} />
        </PressableCard>
      ))}
      <SectionCaption>Requests</SectionCaption>
      {state.requests.length === 0 ? <Body>No request is waiting.</Body> : null}
      {state.requests.map((request) => (
        <PressableCard key={request.id} label={`Review ${request.device_name}`} onPress={() => (onReview !== undefined ? onReview(request.id) : open({ view: "request", id: request.id }))}>
          <FactCard fact={{ caption: onReview !== undefined || access.mayDecide(request) ? "Waiting for your decision" : "To be decided on the Host's computer", title: request.device_name, tone: "waiting", lines: [`${scopes(request.scopes)} · Expires in ${left(request.expires_at, now)}`] }} />
        </PressableCard>
      ))}
      <SectionCaption>Invitation</SectionCaption>
      {state.heldInvites > 0 ? (
        <PressableCard label="Earlier invitation" onPress={() => open({ view: "invite" })}>
          <FactCard fact={{ caption: "Earlier invitation", title: "Result not confirmed yet", tone: "waiting", lines: ["Check it before creating another"] }} />
        </PressableCard>
      ) : null}
      {state.invite.step === "unknown" || (state.invite.step === "shown" && access.invitation(now) === "unconfirmed") ? (
        <PressableCard label="Checking invitation result" onPress={() => open({ view: "invite" })}>
          <FactCard fact={{ caption: "Invitation", title: "Result not known yet", tone: "waiting", lines: ["No other invitation is made until it is"] }} />
        </PressableCard>
      ) : shownInvite === null ? (
        <Body>No invitation made here is open.</Body>
      ) : (
        <PressableCard label="Show invitation" onPress={() => open({ view: "invite" })}>
          <FactCard fact={{ caption: "Invitation", title: `Expires in ${left(shownInvite.issued.expires_at, now)}`, tone: "running", lines: ["Show it to the new device"] }} />
        </PressableCard>
      )}
      <SectionCaption>Devices</SectionCaption>
      {access.kind === "owner" ? (
        <PressableCard label="This computer" onPress={() => open({ view: "this_computer" })}>
          <FactCard fact={{ caption: "This computer", title: "Local owner access", lines: ["No pairing credential · Current"] }} />
        </PressableCard>
      ) : self !== null ? (
        <PressableCard label="This device" onPress={() => open({ view: "device", id: self.id })}>
          <FactCard fact={{ caption: "This device", title: self.name, lines: [scopes(self.scopes)] }} />
        </PressableCard>
      ) : null}
      {others.length === 0 ? <Body>No other device has access.</Body> : null}
      {others.map((device) => (
        <PressableCard key={device.id} label={`Manage ${device.name}`} onPress={() => open({ view: "device", id: device.id })}>
          <FactCard fact={{ caption: "Device", title: device.name, lines: [`${scopes(device.scopes)} · Last used ${when(device.last_seen_at)}`] }} />
        </PressableCard>
      ))}
    </>
  );
}

export function AccessScreen({
  state,
  access,
  host,
  now,
  out,
  frame,
  start = "home",
  onReview,
  onRecover,
  onBack,
}: {
  readonly state: AccessState;
  readonly access: HostAccess;
  /** The Host's name, as this App has it. */
  readonly host: string;
  readonly now: number;
  readonly out: TextOut;
  /** The page's frame (a Host's Settings, the application's window), around what it shows. */
  readonly frame: (props: AccessFrame) => ReactNode;
  /** What is shown first: the list, or inviting a device. */
  readonly start?: "home" | "invite";
  /** The owner's window: a request is reviewed on its request page. */
  readonly onReview?: (id: string) => void;
  /** The owner's window: recovering access for other devices (its recovery page). */
  readonly onRecover?: () => void;
  /** The window's home: Back, where the frame has no path above the page. None in Settings,
   * whose path goes up to the Host's Overview. */
  readonly onBack?: () => void;
}) {
  const text = useText();
  const [focus, setFocus] = useState<Focus>({ view: start });
  const [details, setDetails] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const home = () => {
    setFocus({ view: "home" });
    setDetails(false);
    setConfirming(false);
    setCopied(false);
  };
  const eyebrow = `${host} · Devices & access`;
  const back: ButtonProps[] = onBack === undefined ? [] : [{ label: "Back", onPress: onBack }];

  if (state.load === "forbidden") {
    const shown: Shown = {
      title: "Device management requires permission",
      lead: "This device can use what it was allowed, but can't create invitations, approve requests or revoke other devices.",
      note: "Ask a device that may manage access. The owner can also recover access in AlphaAvatar on the Host's computer.",
      actions: onBack === undefined ? [] : [{ label: "Back to Overview", onPress: onBack, primary: true }],
    };
    return <Page shown={shown} frame={frame} eyebrow={eyebrow} />;
  }
  if (state.load === "elsewhere") {
    const shown: Shown = {
      title: "A different Host answered",
      lead: `A different Host is answering instead of ${host}. Nothing of it is shown here, and nothing was changed on it.`,
      note: "When your Host is back, this page shows it again by itself. Showing the Host that answers now drops what this page held for the one before.",
      actions: [...back, { label: "Show the Host answering now", onPress: () => void access.follow(), primary: true }],
    };
    return <Page shown={shown} frame={frame} eyebrow={eyebrow} />;
  }
  // The protected review ends with the verification, whatever the last reading said.
  const ended = state.verifiedUntil !== null && now >= state.verifiedUntil;
  if (state.load === "locked" || ended) return <Page shown={lockPage(ended ? "lapsed" : (state.lock ?? "needed"), host, access, back)} frame={frame} eyebrow={eyebrow} />;
  if (state.load === "reading" || state.load === "unreadable") {
    const unreadable = state.load === "unreadable";
    return (
      <Page
        shown={{
          title: unreadable ? "Couldn't load devices" : `Checking ${host}`,
          lead: unreadable ? `${host} couldn't be read: ${state.problem ?? "no answer"}` : `Reading ${host}'s requests and devices…`,
          status: unreadable ? undefined : "Reading…",
          actions: unreadable ? [...back, { label: "Try again", onPress: () => void access.load(), primary: true }] : [],
        }}
        frame={frame}
        eyebrow={eyebrow}
      />
    );
  }

  const staleNotice = stale(state, host);
  // Shown as last confirmed: read again when asked (Figma "Last seen" pages).
  const retry = (shown: Shown, again = () => void access.load()): Shown => (state.current || staleNotice === undefined ? shown : { ...shown, actions: [...(shown.actions ?? []), { label: "Try again", onPress: again }] });
  if (focus.view === "invite") {
    // As last confirmed (a reading, or asking about another invitation, that failed): said here
    // too. Trying again there goes on checking the invitations held (reading the Host first),
    // unless the page offers that already.
    const shown = invitePage(state.invite, state.heldInvites, host, now, access, out, copied, setCopied, home, confirming, setConfirming);
    const noticed = { ...shown, notice: shown.notice ?? staleNotice };
    const checks = (shown.actions ?? []).some((action) => action.label === "Continue checking");
    return <Page shown={checks ? noticed : retry(noticed, () => void access.checkInvite())} frame={frame} eyebrow={eyebrow} />;
  }
  if (focus.view === "request") {
    const request = state.requests.find((found) => found.id === focus.id) ?? state.decided[focus.id];
    if (request !== undefined) return <Page shown={retry(requestPage(request, state.decisions[focus.id], host, now, access, details, setDetails, home, staleNotice, text.access))} frame={frame} eyebrow={eyebrow} />;
  }
  if (focus.view === "device") {
    const device = state.devices.find((found) => found.id === focus.id);
    const step = state.revocations[focus.id];
    if (device !== undefined || step?.step === "revoked") {
      const shown = device ?? { id: focus.id, name: "This device", fingerprint: "", scopes: [], created_at: "", confirmed_at: null, last_seen_at: null };
      return <Page shown={retry(devicePage(shown, step, focus.id === access.selfId, host, access, confirming, setConfirming, home, staleNotice))} frame={frame} eyebrow={eyebrow} />;
    }
  }
  if (focus.view === "this_computer") {
    // P20: what the last reading confirmed, said as such once a reading failed.
    const checked = state.confirmedAt === null ? "Not checked yet" : `Checked ${new Date(state.confirmedAt).toLocaleTimeString()}`;
    const shown: Shown = {
      title: "This computer's access",
      lead: `AlphaAvatar connects to ${host} through your local owner access.`,
      notice: staleNotice,
      facts: [
        state.current
          ? { caption: "Access on this computer", title: "Local owner · Connected", tone: "healthy", lines: [`Local Host · ${checked}`] }
          : { caption: "Access on this computer", title: "Local owner · Not confirmed now", tone: "waiting", lines: [`Last confirmed: ${checked.replace("Checked ", "")}`] },
      ],
      note: "This App uses no paired-device credential. To remove another device's access, review that device.",
      actions: [{ label: "Back to devices", onPress: home, primary: onRecover === undefined }, ...(onRecover === undefined ? [] : [{ label: "Recover other devices", onPress: onRecover, primary: true }])],
    };
    return <Page shown={retry(shown)} frame={frame} eyebrow={eyebrow} />;
  }

  const shown: Shown = {
    title: "Devices & access",
    lead: `Access applies to ${host}. Review requests before granting access.`,
    notice: state.clearing ? "Couldn't finish on this device: a finished change's record isn't cleared yet. It is tried again by itself; nothing is sent meanwhile." : staleNotice,
    body: <Home state={state} access={access} now={now} open={(next) => setFocus(next)} onReview={onReview} />,
    actions: [
      ...back,
      ...(state.clearing ? [{ label: "Try again", onPress: () => void access.clear() }] : !state.current && staleNotice !== undefined ? [{ label: "Try again", onPress: () => void access.load() }] : []),
      { label: state.invite.step === "shown" ? "Show invitation" : text.access.inviteDevice, onPress: () => setFocus({ view: "invite" }), primary: true },
    ],
  };
  return <Page shown={shown} frame={frame} eyebrow={eyebrow} />;
}
