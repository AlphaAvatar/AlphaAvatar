/**
 * Access of one Host (Figma Settings — Host — Access: P00–P20, O71): requests to review, devices
 * and their access, and inviting another device, over `HostAccess`. The same pages in two places:
 * a Host's Settings (a device holding `pair` on it) and the desktop application's own window
 * (this computer's Host: its requests reviewed on that window's request page, where the system
 * verifies each approval; its device list a protected review, shown only while that verification
 * lasts). Its views (a request, a device, the invitation) are the page's own: their title is the
 * frame's `inner`, and going up returns to the list without cancelling anything. Words for whoever
 * uses it; the rules behind them are the service's (services/access).
 */
import { useState, type ReactNode } from "react";

import { Body, ButtonRow, FactCard, Grid, GridCell, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../components/content/blocks";
import { QrCode } from "../../../../../../components/content/qr-code";
import { Dialog } from "../../../../../../components/controls/dialog";
import { Button, type ButtonProps } from "../../../../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText, type Messages } from "../../../../../../i18n";
import type { DeviceView, PairingRequest } from "../../../../../../protocol";
import type { AccessState, DecisionStep, HostAccess, InviteStep, LockStep, RevokeStep } from "../../../../../../services/access/host-access";
import type { SwitchState } from "../../../../../../services/access/remote/access-switch";

/** Handing an invitation's link on, each way only where the platform can (from the route). */
/** Handing the invitation on: copying may still fail where offered; a share sheet closed without
 * sharing (dismissed, or nothing to share to) is no failure. */
export interface TextOut {
  readonly copy: ((text: string) => Promise<"copied" | "failed">) | null;
  readonly share: ((text: string, title: string) => Promise<"shared" | "not_shared" | "failed">) | null;
}

/** What the last handing on of the invitation did, and only the last: copied, or copying or
 * sharing failed (then the link is shown whole, to select and copy by hand); null for sharing
 * done or not done, which says nothing. */
type Handed = "copied" | "copy_failed" | "share_failed" | null;

/** Handing the invitation on, as the page keeps it: the last result, and whether the link is shown. */
interface Handing {
  readonly handed: Handed;
  readonly setHanded: (handed: Handed) => void;
  readonly linkShown: boolean;
  readonly setLinkShown: (shown: boolean) => void;
}

/** What the page puts in its frame: `inner`, the title of a view of its own (a request, a device,
 * the invitation), and `up`, back from it to the list (Settings' path, the window's back). */
export interface AccessFrame {
  readonly inner?: string;
  readonly up?: () => void;
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

type Focus =
  | { readonly view: "home" }
  | { readonly view: "invite" }
  | { readonly view: "request" | "details" | "device" | "record"; readonly id: string }
  | { readonly view: "this_computer" };

/** The invitation form, opened: for an invitation (`new`), or a separate one beside one not known
 * (`another`). Only its Create invitation makes one. */
type Form = "new" | "another";

type Text = Messages["access"];

/** What a page shows: `top` before its facts, `body` after them. */
interface Shown {
  readonly title: string;
  readonly lead?: string;
  readonly notice?: string;
  readonly top?: ReactNode;
  readonly facts?: readonly FactModel[];
  readonly body?: ReactNode;
  readonly note?: string;
  readonly status?: string;
  readonly actions?: readonly ButtonProps[];
}

/** What every view is built from. */
interface Ctx {
  readonly a: Text;
  readonly state: AccessState;
  readonly access: HostAccess;
  readonly host: string;
  readonly now: number;
  readonly home: () => void;
  readonly open: (focus: Focus) => void;
  readonly confirming: boolean;
  readonly setConfirming: (shown: boolean) => void;
  /** Devices on this network, allowed from here when an invitation reaches no other device. */
  readonly nearby: NearbyOffer | null;
}

/** Devices on this network as this page offers them (KD-63): the switch as read and changed, and
 * whether its confirmation is shown. */
interface NearbyOffer {
  readonly state: SwitchState;
  readonly allow: () => void;
  readonly check: () => void;
  readonly asking: boolean;
  readonly setAsking: (shown: boolean) => void;
}

/** What the invitation not offered says of devices on this network, and how they are allowed:
 * asked first, sent once; its answer lost, read back; allowed, the invitation made again. */
function nearbyOffer(c: Ctx, again: () => void): Partial<Shown> {
  const offer = c.nearby;
  if (offer === null || offer.state.setting === null) return {};

  const n = c.a.invite.nearby;
  const change = offer.state.change;
  const allow: ButtonProps = { label: n.allow, onPress: () => offer.setAsking(true), primary: true };
  const dialog = (
    <Dialog
      visible={offer.asking}
      title={n.dialogTitle}
      lead={n.dialogLead(c.host)}
      onCancel={{ label: n.cancel, onPress: () => offer.setAsking(false) }}
      actions={[
        {
          label: n.confirm,
          onPress: () => {
            offer.setAsking(false);
            offer.allow();
          },
          primary: true,
        },
      ]}
    >
      <Body>{n.dialogLine}</Body>
    </Dialog>
  );
  if (change.step === "sending") return { status: n.allowing, actions: [] };
  if (change.step === "done" && change.what === "nearby" && change.on) return { notice: n.allowed, actions: [{ label: n.again, onPress: again, primary: true }] };
  if (change.step === "unknown") {
    const card: FactModel = { caption: n.caption, title: n.unknown, tone: "waiting", lines: [n.unknownLine(c.host)] };
    return { facts: [card], actions: [{ label: n.check, onPress: offer.check, primary: true, busy: change.checking ? n.checking : null }] };
  }
  const notice = change.step === "refused" ? n.refused(change.code) : change.step === "not_applied" ? n.notApplied(c.host) : change.step === "untold" ? n.untold(c.host) : undefined;
  if (offer.state.setting.nearby) return { notice: notice ?? n.on };
  return { notice, facts: [{ caption: n.caption, title: n.allow, lines: [n.line] }], actions: [allow], body: dialog };
}

/** Every device uses Avatar; what it was given besides (Figma P00's three permissions). */
function scopeLabels(list: readonly string[], a: Text): string[] {
  return [a.scope.use, ...list.map((scope) => (scope === "manage" ? a.scope.manage : scope === "pair" ? a.scope.pair : scope))];
}

function scopes(list: readonly string[], a: Text): string {
  return scopeLabels(list, a).join(" · ");
}

function comparison(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function left(until: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function when(at: string | null, a: Text): string {
  return at === null ? a.notYet : new Date(at).toLocaleString();
}

/** What is shown, when the last read failed: as last confirmed, not as the Host now. */
function stale(state: AccessState, host: string, a: Text): string | undefined {
  if (state.current || state.confirmedAt === null) return undefined;
  return a.stale(host, state.problem, new Date(state.confirmedAt).toLocaleTimeString());
}

/** A change not sent, or refused, in words. */
function refusal(code: string, host: string, what: "create" | "decide" | "revoke", a: Text): string {
  const r = a.refusal;
  if (code === "held") return r.held(host);
  if (code === "storage") return r.storage;
  if (code === "clearing") return r.clearing;
  if (code === "not_made") return r.notMade(host);
  if (code === "pairing_code_changed") return r.codeChanged(host);
  return r[what](host, code);
}

/** Why sending this change again did not happen (the first one still not known). */
function attemptSaid(code: string, host: string, a: Text): string {
  if (code === "not_verified") return a.attempt.notVerified;
  if (code === "other_host") return a.attempt.otherHost(host);
  return a.attempt.other(code);
}

function Page({ shown, frame, up }: { readonly shown: Shown; readonly frame: (props: AccessFrame) => ReactNode; readonly up?: () => void }) {
  const a = useText().access;
  const facts = shown.facts ?? [];
  const boxed = facts.length > 0 || shown.note !== undefined || shown.top !== undefined;
  return frame({
    inner: up === undefined ? undefined : shown.title,
    up,
    footer: shown.actions === undefined && shown.status === undefined ? undefined : { status: shown.status, actions: shown.actions ?? [] },
    children: (
      <>
        {shown.notice !== undefined ? <Notice>{shown.notice}</Notice> : null}
        <PageHeading title={shown.title} lead={shown.lead} />
        {boxed ? (
          <Panel side={shown.note === undefined ? undefined : <Note title={a.goodToKnow}>{shown.note}</Note>}>
            {shown.top}
            {facts.map((fact) => (
              <FactCard key={`${fact.caption}:${fact.title}`} fact={fact} />
            ))}
            {shown.body}
          </Panel>
        ) : (
          shown.body
        )}
      </>
    ),
  });
}

/* Invitations */

/** P00: what an invitation is, before it is made: the only page whose Create invitation makes
 * one (`create`). Opened for a separate invitation, it says the earlier one stays checked. */
function formPage(c: Ctx, another: boolean, create: () => void): Shown {
  const f = c.a.form;
  return {
    title: c.a.inviteDevice,
    lead: f.lead,
    facts: [
      ...(another ? [{ caption: f.earlier, title: f.earlierTitle, tone: "waiting" as const, lines: [f.earlierLine] }] : []),
      { caption: f.requested, title: f.chosenThere, lines: [f.chosenThereLine] },
      { caption: f.expiry, title: f.minutes, lines: [f.setBy(c.host)] },
    ],
    note: f.note,
    actions: [{ label: f.cancel, onPress: c.home }, { label: f.create, onPress: create, primary: true }],
  };
}

/** Another invitation, asked for while one is not known: what it does, confirmed before the form. */
function separatePage(c: Ctx, openForm: (form: Form) => void): Shown {
  const s = c.a.separate;
  return {
    title: s.title,
    lead: s.lead,
    facts: [{ caption: s.earlier, title: s.earlierTitle, tone: "waiting", lines: [s.earlierLine] }],
    note: s.note,
    actions: [
      { label: s.notNow, onPress: () => c.setConfirming(false) },
      {
        label: s.continue,
        onPress: () => {
          c.setConfirming(false);
          openForm("another");
        },
        primary: true,
      },
    ],
  };
}

/** The invitation page for `step`; `again`: its way on while others are held beside it (none:
 * a new one, through the form). */
function invitationPage(c: Ctx, step: InviteStep, again: readonly ButtonProps[] | null, out: TextOut, handing: Handing, openForm: (form: Form) => void): Shown {
  const { handed, setHanded, linkShown, setLinkShown } = handing;
  const { a, host, now, access } = c;
  const i = a.invite;
  const check: ButtonProps = { label: a.continueChecking, onPress: () => void access.checkInvite(), primary: true };
  const another: ButtonProps = { label: i.startAnother, onPress: () => c.setConfirming(true) };
  const invite = (label: string): readonly ButtonProps[] => again ?? [{ label, onPress: () => openForm("new"), primary: true }];
  switch (step.step) {
    case "none":
      // Only beside an invitation held: none is made until that one is checked, or another asked for.
      return { title: i.checking, lead: i.unknownLead(host), actions: again ?? [] };
    case "creating":
      // P01: leaving goes on with it; the list shows it once made.
      return {
        title: i.creating,
        lead: i.creatingLead(host),
        facts: [{ caption: i.invitation, title: i.waitingFor(host), tone: "waiting", lines: [i.approvedKeep] }],
        status: a.working,
        actions: [{ label: i.leave, onPress: c.home }],
      };
    case "unreachable": {
      const notOffered: FactModel = { caption: i.invitation, title: i.notOffered, lines: [i.notOfferedLine] };
      const offered = nearbyOffer(c, () => openForm("new"));
      return { title: i.unreachable, lead: step.problem, note: i.unreachableNote, ...offered, facts: [notOffered, ...(offered.facts ?? [])] };
    }
    case "unknown": {
      // P18, and what the last check could not do (no answer; another Host, or the verification
      // ended); no record yet (`missing`): it may still arrive (the code it replaces still current,
      // or none replaced: a restarted Host has none again).
      if (c.confirming && step.missing) return separatePage(c, openForm);
      return {
        title: step.unread ? i.unread : step.elsewhere ? i.elsewhereTitle : step.missing ? i.missing : step.pending ? i.pending : i.checking,
        lead: i.unknownLead(host),
        notice: step.unread ? i.unreadNotice(host) : step.elsewhere ? i.elsewhereNotice(host) : step.missing ? i.missingNotice(host) : step.pending ? i.pendingNotice(host) : undefined,
        facts: [{ caption: i.unknown, title: i.unknownTitle, tone: "waiting", lines: [i.unknownLine] }],
        note: i.unknownNote,
        actions: [...(step.missing ? [another] : []), check],
      };
    }
    case "untold":
      // Recovering made nothing: the Host's current invitation, and its waiting requests, as they
      // were. Another one only when asked for, and confirmed.
      if (c.confirming) return separatePage(c, openForm);
      return {
        title: i.untold,
        lead: i.untoldLead(host),
        facts: [{ caption: i.earlier, title: i.untoldTitle, tone: "waiting", lines: [i.untoldLine(host)] }],
        note: i.untoldNote,
        actions: [another, { label: i.review, onPress: c.home, primary: true }],
      };
    case "refused": {
      // P11: the Host's refusal; not sent at all, said so.
      const local = ["held", "storage", "clearing", "not_made"].includes(step.code);
      const changed = step.code === "pairing_code_changed";
      return {
        title: changed ? i.changed : local ? i.notCreated : i.declined(host),
        lead: refusal(step.code, host, "create", a),
        facts: [local || changed ? { caption: i.result, title: i.notCreatedTitle, tone: "failed" } : { caption: i.result, title: i.declinedTitle(host), tone: "failed", lines: [i.declinedLine] }],
        actions: invite(local || changed ? a.inviteDevice : i.reviewPermissions),
      };
    }
    case "shown": {
      const ended = access.invitation(now) ?? "replaced";
      if (ended === "unconfirmed") {
        // Found made by asking: whether it is still current is read from the Host before it is
        // offered; nothing is made meanwhile.
        return {
          title: i.confirming,
          lead: i.confirmingLead(host),
          facts: [{ caption: i.invitation, title: i.notConfirmed, tone: "waiting", lines: [a.expiresIn(left(step.issued.expires_at, now))] }],
          note: i.confirmingNote,
          actions: [check],
        };
      }
      if (ended !== "active") {
        const said = { expired: i.expired, replaced: i.replaced(host), invalidated: i.invalidated, used: i.used }[ended];
        return {
          ...said,
          facts: again === null ? [{ caption: i.next, title: i.nextTitle, lines: [i.nextLine] }] : [],
          actions: invite(a.inviteDevice),
        };
      }
      // P02: the code first, handing it on right under it; the link said only where it can be
      // handed on no other way.
      const s = a.shared;
      const hand: ButtonProps[] = [
        ...(out.copy === null ? [] : [{ label: s.copy, onPress: () => void out.copy!(step.link).then((done) => setHanded(done === "copied" ? "copied" : "copy_failed")), primary: true }]),
        // Each result replaces the one before: a sheet closed without sharing says nothing; one that
        // failed says so, the link shown to copy by hand.
        ...(out.share === null ? [] : [{ label: s.share, onPress: () => void out.share!(step.link, s.shareTitle(host)).then((done) => setHanded(done === "failed" ? "share_failed" : null)) }]),
      ];
      const failed = handed === "copy_failed" || handed === "share_failed";
      // The whole link, always to be found: shown by asking, and by itself once handing on failed.
      const linked = hand.length === 0 || failed || linkShown;
      return {
        title: handed === "copied" ? s.copiedTitle : s.title,
        lead: s.lead,
        notice: handed === "copied" ? s.copied : handed === "copy_failed" ? s.copyFailed : handed === "share_failed" ? s.shareFailed : undefined,
        top: (
          <>
            <QrCode text={step.link} size={240} label={s.qr(host)} />
            {hand.length > 0 ? (
              <ButtonRow>
                {hand.map((action) => (
                  <Button key={action.label} {...action} />
                ))}
                {failed ? null : <Button label={linkShown ? s.hideLink : s.showLink} expanded={linkShown} onPress={() => setLinkShown(!linkShown)} />}
              </ButtonRow>
            ) : null}
          </>
        ),
        facts: [
          { caption: s.manual, title: `${step.issued.code} · ${a.expiresIn(left(step.issued.expires_at, now))}`, tone: "running", lines: [s.manualLine] },
          ...(linked ? [{ caption: s.link, title: s.linkTitle, code: step.link }] : []),
        ],
        body: (
          <ButtonRow>
            <Button label={s.viewRequests(c.state.requests.length)} onPress={c.home} />
          </ButtonRow>
        ),
        note: s.note(host),
      };
    }
  }
}

/** The invitation view. `beside`: invitations held apart from the one shown, results not settled:
 * offered to be checked; no other is made meanwhile unless asked for and confirmed. */
function invitePage(c: Ctx, form: Form | null, out: TextOut, handing: Handing, openForm: (form: Form) => void, create: () => void): Shown {
  const step = c.state.invite;
  const beside = c.state.heldInvites;
  if (form !== null) return formPage(c, form === "another", create);
  if (step.step === "none" && beside === 0) return formPage(c, false, create);
  if (beside === 0 || step.step === "unknown") return invitationPage(c, step, null, out, handing, openForm);
  if (c.confirming) return separatePage(c, openForm);
  const check: ButtonProps = { label: c.a.continueChecking, onPress: () => void c.access.checkInvite(), primary: true };
  const shown = invitationPage(c, step, [{ label: c.a.invite.startAnother, onPress: () => c.setConfirming(true) }, check], out, handing, openForm);
  const actions = shown.actions ?? [];
  return {
    ...shown,
    facts: [{ caption: c.a.invite.earlier, title: c.a.invite.heldTitle, tone: "waiting", lines: [c.a.invite.heldLine(c.host)] }, ...(shown.facts ?? [])],
    actions: actions.some((action) => action.label === check.label) ? actions : [...actions, { ...check, primary: false }],
  };
}

/* Requests */

function codeFact(request: PairingRequest, a: Text): FactModel {
  return { caption: a.request.code, title: comparison(request.comparison_code), lines: [a.request.codeLine], testID: "comparison-code" };
}

function requestPage(c: Ctx, request: PairingRequest, step: DecisionStep | undefined, staleNotice: string | undefined): Shown {
  const { a, host, access } = c;
  const r = a.request;
  const details = (
    <RowGroup>
      <SettingRow label={r.details} detail={r.detailsLine} onPress={() => c.open({ view: "details", id: request.id })} />
    </RowGroup>
  );
  if (!access.mayDecide(request) && (step === undefined || step.step === "refused")) {
    // Made at the Host's own computer: its own user decides it there; shown (as last confirmed,
    // after a reading that failed), never decided here.
    return {
      title: r.browser,
      lead: r.browserLead(comparison(request.comparison_code), host),
      notice: staleNotice,
      facts: [
        { ...codeFact(request, a), lines: [r.browserCodeLine(host)] },
        { caption: r.client, title: r.clientTitle(host, request.device_name), lines: [r.clientLine] },
        { caption: r.access, title: scopes(request.scopes, a) },
      ],
      body: details,
    };
  }
  const deciding = [{ caption: r.hostCaption(host), title: r.from(request.device_name), lines: [r.nameNotProof] }, codeFact(request, a)];
  switch (step?.step) {
    case undefined:
    case "refused": {
      const blocked = !access.decidable(request.id);
      // Approving grants what was asked (the App sends its scopes): said before deciding.
      const asked = scopes(request.scopes, a);
      return {
        title: r.approveTitle,
        lead: r.approveLead,
        notice: step?.step === "refused" ? `${refusal(step.code, host, "decide", a)} ${r.checkAgain}` : blocked ? r.blocked : staleNotice,
        facts: deciding,
        body: (
          <>
            <Grid>
              <GridCell>
                <FactCard fact={{ caption: r.requestedBy(request.device_name), title: asked }} />
              </GridCell>
              <GridCell>
                <FactCard fact={{ caption: r.ifApproved, title: asked, lines: [request.scopes.includes("pair") ? r.pairIncluded : r.pairExcluded], testID: "granted" }} />
              </GridCell>
            </Grid>
            {details}
          </>
        ),
        actions: blocked ? [] : [{ label: r.reject, onPress: () => void access.reject(request) }, { label: r.approve, onPress: () => void access.approve(request), primary: true }],
      };
    }
    case "deciding":
      return { title: r.recording, lead: step.decision === "approve" ? r.recordingApproval(host) : r.recordingRejection(host), status: a.working, facts: deciding };
    case "approved":
      if (step.access === "gone") {
        // O37: an approval is history; the access it gave is gone since.
        return {
          title: r.removed,
          lead: r.removedLead(host),
          facts: [
            { caption: r.earlier, title: r.approved, lines: [r.decisionRecord] },
            { caption: r.current, title: r.removedTitle, tone: "inactive" },
          ],
          note: r.removedNote,
          actions: [{ label: a.reviewDevices, onPress: c.home }],
        };
      }
      return {
        title: r.approvedTitle,
        lead: r.approvedLead,
        facts: [{ caption: r.approval, title: r.granted(a.all(scopeLabels(request.scopes, a))), tone: "healthy", lines: [r.confirmedBy(host)] }],
        note: r.approvedNote,
        actions: [{ label: r.viewDevices, onPress: c.home, primary: true }],
      };
    case "rejected":
      return { title: r.rejectedTitle, lead: r.rejectedLead(host), facts: [{ caption: r.decision, title: r.rejected(request.device_name) }] };
    case "unknown":
      return {
        title: r.unknownTitle,
        lead: r.unknownLead(host),
        notice: step.unread ? r.unread : step.pending ? r.pendingNotice : undefined,
        facts: [{ caption: r.unknown, title: r.unknownFact, tone: "waiting" }],
        note: r.unknownNote(host),
        actions: [{ label: a.continueChecking, onPress: () => void access.check(request.id), primary: true }],
      };
    case "untold":
      // O73: the earlier decision not confirmed, never taken for one not approved.
      return {
        title: r.untold,
        lead: r.untoldLead(host),
        facts: [{ caption: r.earlier, title: r.untoldTitle, tone: "waiting", lines: [r.untoldLine(host)] }],
        note: r.untoldNote,
        actions: [{ label: a.reviewDevices, onPress: c.home }],
      };
    case "ended":
      return { title: r.endedTitle, lead: r.ended(step.state) };
  }
}

/** P19 / O70: what identifies a request, apart from deciding it. */
function detailsPage(c: Ctx, request: PairingRequest, onConnection: (() => void) | undefined): Shown {
  const { a, host, state, now } = c;
  const d = a.details;
  const code = comparison(request.comparison_code);
  const id: FactModel = { caption: d.id, title: d.providedBy(host), code: request.id, lines: [d.fingerprint(request.fingerprint), a.expiresIn(left(request.expires_at, now)), d.idLine] };
  const back: ButtonProps = { label: d.back, onPress: () => c.open({ view: "request", id: request.id }) };
  if (request.kind === "local") return { title: d.browserTitle, lead: d.browserLead, facts: [id], note: d.browserNote(code, request.device_name), actions: [back] };
  const read = state.confirmedAt === null ? d.identity : d.read(host, new Date(state.confirmedAt).toLocaleTimeString());
  return {
    title: d.title,
    lead: d.lead(host, request.device_name),
    facts: [{ caption: d.forHost, title: `${host} · ${request.device_name}`, lines: [read] }, id],
    body: onConnection === undefined ? undefined : (
      <RowGroup>
        <SettingRow label={d.connection} onPress={onConnection} />
      </RowGroup>
    ),
    note: d.note(code),
    actions: [back],
  };
}

/* Devices */

function devicePage(c: Ctx, device: DeviceView, step: RevokeStep | undefined, self: boolean, staleNotice: string | undefined): Shown {
  const { a, host, access } = c;
  const d = a.device;
  const v = a.revoke;
  switch (step?.step) {
    case "revoking":
      return { title: v.revoking, lead: v.revokingLead(host, device.name), status: a.working };
    case "revoked":
      return { title: v.revoked, lead: v.revokedLead(host, device.name), facts: [{ caption: v.authorization, title: v.revokedTitle, tone: "inactive", lines: [v.confirmedBy(host)] }], note: v.revokedNote };
    case "unknown": {
      // P16: the device gone settles it; still listed proves nothing (it may still be revoked).
      if (c.confirming) {
        return {
          title: v.againTitle,
          lead: v.againLead(host, device.name),
          facts: [{ caption: v.earlier, title: v.earlierTitle, tone: "waiting", lines: [`${host} · ${device.name}`, v.earlierLine] }],
          actions: [
            { label: v.keepChecking, onPress: () => c.setConfirming(false) },
            {
              label: v.requestAgain,
              onPress: () => {
                c.setConfirming(false);
                void access.revoke(device.id);
              },
              danger: "confirm",
            },
          ],
        };
      }
      const declined = step.attempt !== null && !["not_verified", "other_host", "unreachable"].includes(step.attempt);
      return {
        title: declined ? v.declined(host) : step.unread ? v.unread : step.listed ? v.listed : v.checking,
        lead: step.listed ? v.listedLead(host, device.name) : v.checkingLead(host, device.name),
        notice: step.attempt !== null ? `${attemptSaid(step.attempt, host, a)} ${v.stillChecked}` : step.unread ? v.unreadNotice : step.listed ? v.listedNotice(host) : undefined,
        actions: [
          ...(step.listed ? [{ label: v.again, onPress: () => c.setConfirming(true), danger: "quiet" as const }] : []),
          { label: a.continueChecking, onPress: () => void access.checkRevoke(device.id), primary: true },
        ],
      };
    }
    default:
      break;
  }
  if (c.confirming) {
    return {
      title: v.confirmTitle,
      lead: v.confirmLead(host, device.name),
      facts: [{ caption: v.information, title: v.forget, lines: [v.forgetLine] }],
      actions: [
        { label: v.keep, onPress: () => c.setConfirming(false) },
        {
          label: v.revoke,
          onPress: () => {
            c.setConfirming(false);
            void access.revoke(device.id);
          },
          danger: "confirm",
        },
      ],
    };
  }
  // P14; this device's own (a paired client's): shown, never revoked from here.
  return {
    title: self ? d.self : d.title,
    lead: self ? d.selfLead(host) : d.lead(device.name, host),
    notice: step?.step === "refused" ? refusal(step.code, host, "revoke", a) : staleNotice,
    facts: [
      { caption: d.permission, title: scopes(device.scopes, a), lines: [d.record(host)] },
      { caption: d.history, title: d.lastUsed(when(device.last_seen_at, a)), lines: [d.allowed(when(device.created_at, a), device.confirmed_at === null ? null : when(device.confirmed_at, a))] },
    ],
    body: (
      <RowGroup>
        <SettingRow label={d.details} detail={d.detailsLine} onPress={() => c.open({ view: "record", id: device.id })} />
      </RowGroup>
    ),
    actions: self ? undefined : [{ label: v.revoke, onPress: () => c.setConfirming(true), danger: "quiet" as const }],
  };
}

/** A device's authorization record (Figma 5483:55404): what tells it apart before revoking. */
function recordPage(c: Ctx, device: DeviceView): Shown {
  const { a, host } = c;
  const r = a.record;
  return {
    title: a.device.details,
    lead: `${device.name} · ${host}`,
    facts: [{ caption: r.id, title: device.fingerprint, code: device.id, lines: [r.access(scopes(device.scopes, a)), r.last(when(device.last_seen_at, a))] }],
    note: r.note,
    actions: [{ label: r.back, onPress: () => c.open({ view: "device", id: device.id }) }],
  };
}

/* The owner's verification */

/** The protected review locked (Figma O60, O61, O67, O68): nothing of it shown until whoever is
 * at this computer is verified. */
function lockPage(lock: LockStep, host: string, access: HostAccess, a: Text): Shown {
  const l = a.lock;
  const verify: ButtonProps = { label: l.verify, onPress: () => void access.verify(), primary: true };
  switch (lock) {
    case "needed":
      return { title: l.needed, lead: l.neededLead(host), facts: [{ caption: l.protected, title: l.neededTitle, lines: [l.neededLine] }], note: l.neededNote, actions: [verify] };
    case "lapsed":
      // O60, verification expired
      return { title: l.lapsed, lead: l.lapsedLead, facts: [{ caption: l.lapsedCaption, title: l.unchanged, lines: [l.lapsedLine] }], actions: [{ ...verify, label: l.verifyAgain }] };
    case "verifying":
      // O61: "Reopen system prompt" waits for the application to offer it.
      return {
        title: l.verify,
        lead: l.verifyingLead,
        facts: [{ caption: l.waiting, title: l.verifyingTitle(host), tone: "waiting", lines: [l.noPassword] }],
        status: l.verifyingStatus,
        actions: [{ label: l.cancel, onPress: () => access.cancelVerification() }],
      };
    case "canceled":
      return { title: l.canceled, lead: l.canceledLead, facts: [{ caption: l.canceled, title: l.stillLocked, lines: [l.keepAccess] }], actions: [verify] };
    case "failed":
      return { title: l.failed, lead: l.failedLead, facts: [{ caption: l.failedCaption, title: l.locked, tone: "failed", lines: [l.unchangedLocal] }], actions: [{ ...verify, label: a.tryAgain }] };
  }
}

/* Home */

/** P12: one list of what is waiting and who has access, each a way into its own view. */
function Home({ c, onReview }: { readonly c: Ctx; readonly onReview?: (id: string) => void }) {
  const { a, state, access, now, host, open } = c;
  const h = a.home;
  const shownInvite = state.invite.step === "shown" && access.invitation(now) === "active" ? state.invite : null;
  const others = state.devices.filter((device) => device.id !== access.selfId);
  const self = state.devices.find((device) => device.id === access.selfId) ?? null;
  // Decisions not known yet (held across pages): their way back, whether or not still waiting.
  const earlier = Object.entries(state.decisions).filter(([, step]) => step.step === "unknown" || step.step === "deciding");
  const checking = state.invite.step === "unknown" || (state.invite.step === "shown" && access.invitation(now) === "unconfirmed");
  return (
    <SettingsGroup title={h.group}>
      {/* One panel: requests, the invitation, this computer or this device, then the others; a row
          not shown takes no hairline. */}
      <RowGroup>
        {earlier.map(([id]) => (
          <SettingRow key={id} label={h.earlier} detail={h.earlierLine(state.decided[id]?.device_name ?? null)} onPress={() => open({ view: "request", id })} />
        ))}
        {state.requests.map((request) =>
          onReview === undefined && !access.mayDecide(request) ? (
            <SettingRow key={request.id} label={h.browser} detail={h.browserLine(host)} onPress={() => open({ view: "request", id: request.id })} />
          ) : (
            <SettingRow key={request.id} label={h.pending} detail={h.pendingLine(request.device_name, a.remaining(left(request.expires_at, now)))} onPress={() => (onReview !== undefined ? onReview(request.id) : open({ view: "request", id: request.id }))} />
          ),
        )}
        {state.heldInvites > 0 ? <SettingRow label={h.held} detail={h.heldLine} onPress={() => open({ view: "invite" })} /> : null}
        {checking ? (
          <SettingRow label={h.checking} detail={h.checkingLine} onPress={() => open({ view: "invite" })} />
        ) : shownInvite !== null ? (
          <SettingRow label={h.invitation} detail={h.invitationLine(left(shownInvite.issued.expires_at, now))} onPress={() => open({ view: "invite" })} />
        ) : null}
        {access.kind === "owner" ? (
          <SettingRow label={h.computer} detail={h.computerLine} onPress={() => open({ view: "this_computer" })} />
        ) : self !== null ? (
          <SettingRow label={h.self} detail={h.selfLine} onPress={() => open({ view: "device", id: self.id })} />
        ) : null}
        {others.map((device) => (
          <SettingRow key={device.id} label={device.name} detail={`${scopes(device.scopes, a)} · ${a.device.lastUsed(when(device.last_seen_at, a))}`} onPress={() => open({ view: "device", id: device.id })} />
        ))}
      </RowGroup>
    </SettingsGroup>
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
  onConnection,
  onRemote,
  nearby,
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
  /** Settings: the Host's Connection page (a request's connection details). */
  readonly onConnection?: () => void;
  /** Settings: the Host's Remote access, which any paired device reads (RA00), whatever it may
   * manage here. */
  readonly onRemote?: () => void;
  /** Devices on this network, allowed from here when an invitation reaches no other device
   * (KD-63): the switch as read, and its actions. */
  readonly nearby?: { readonly state: SwitchState; readonly allow: () => void; readonly check: () => void };
}) {
  const t = useText();
  const a = t.access;
  const [focus, setFocus] = useState<Focus>({ view: start });
  const [form, setForm] = useState<Form | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [handed, setHanded] = useState<Handed>(null);
  const [linkShown, setLinkShown] = useState(false);
  const [asking, setAsking] = useState(false);
  const handing: Handing = { handed, setHanded, linkShown, setLinkShown };
  const open = (next: Focus) => {
    setFocus(next);
    setConfirming(false);
  };
  // Back to the list: a view left, nothing withdrawn, cancelled or sent.
  const home = () => {
    open({ view: "home" });
    setForm(null);
    setHanded(null);
    setLinkShown(false);
  };
  const c: Ctx = { a, state, access, host, now, home, open, confirming, setConfirming, nearby: nearby === undefined ? null : { ...nearby, asking, setAsking } };
  // An invitation not settled (not known, made but not confirmed current, held beside, or one the
  // Host can no longer make): its page first; another only when asked for and confirmed there.
  const unsettled = ["unknown", "creating", "untold"].includes(state.invite.step) || access.invitation(now) === "unconfirmed" || state.heldInvites > 0;
  const openForm = (next: Form) => {
    open({ view: "invite" });
    setForm(next);
  };
  const create = () => {
    const another = form === "another";
    setForm(null);
    void (another ? access.inviteAnother() : access.invite());
  };

  const remoteRow =
    onRemote === undefined ? null : (
      <SettingsGroup title={t.remote.page}>
        <RowGroup>
          <SettingRow label={t.remote.page} detail={t.remote.entryDetail(host)} onPress={onRemote} />
        </RowGroup>
      </SettingsGroup>
    );
  if (state.load === "forbidden") return <Page shown={{ title: a.forbidden.title, lead: a.forbidden.lead, note: a.forbidden.note, body: remoteRow }} frame={frame} />;
  if (state.load === "elsewhere") {
    const e = a.elsewhere;
    return <Page shown={{ title: e.title, lead: e.lead(host), note: e.note, actions: [{ label: e.follow, onPress: () => void access.follow(), primary: true }] }} frame={frame} />;
  }
  // The protected review ends with the verification, whatever the last reading said.
  const ended = state.verifiedUntil !== null && now >= state.verifiedUntil;
  if (state.load === "locked" || ended) return <Page shown={lockPage(ended ? "lapsed" : (state.lock ?? "needed"), host, access, a)} frame={frame} />;
  if (state.load === "reading" || state.load === "unreadable") {
    const unreadable = state.load === "unreadable";
    const shown: Shown = unreadable
      ? { title: a.load.failed, lead: a.load.failedLead(host, state.problem), actions: [{ label: a.tryAgain, onPress: () => void access.load(), primary: true }] }
      : { title: a.load.reading(host), lead: a.load.readingLead(host), status: a.load.status, actions: [] };
    return <Page shown={shown} frame={frame} />;
  }

  const staleNotice = stale(state, host, a);
  // Shown as last confirmed: read again when asked (Figma "Last seen" pages).
  const retry = (shown: Shown, again = () => void access.load()): Shown => (state.current || staleNotice === undefined ? shown : { ...shown, actions: [...(shown.actions ?? []), { label: a.tryAgain, onPress: again }] });
  const view = (shown: Shown) => <Page shown={shown} frame={frame} up={home} />;
  if (focus.view === "invite") {
    // As last confirmed (a reading, or asking about another invitation, that failed): said here
    // too. Trying again there goes on checking the invitations held (reading the Host first),
    // unless the page offers that already. The form for a new one only while none is unsettled.
    const shown = invitePage(c, form === "new" && unsettled ? null : form, out, handing, openForm, create);
    const noticed = { ...shown, notice: shown.notice ?? staleNotice };
    const checks = (shown.actions ?? []).some((action) => action.label === a.continueChecking);
    return view(checks ? noticed : retry(noticed, () => void access.checkInvite()));
  }
  if (focus.view === "request" || focus.view === "details") {
    const request = state.requests.find((found) => found.id === focus.id) ?? state.decided[focus.id];
    if (request !== undefined) return view(retry(focus.view === "details" ? detailsPage(c, request, onConnection) : requestPage(c, request, state.decisions[focus.id], staleNotice)));
  }
  if (focus.view === "device" || focus.view === "record") {
    const device = state.devices.find((found) => found.id === focus.id);
    const step = state.revocations[focus.id];
    if (focus.view === "record" && device !== undefined) return view(recordPage(c, device));
    if (device !== undefined || step?.step === "revoked") {
      const shown = device ?? { id: focus.id, name: a.device.unnamed, fingerprint: "", scopes: [], created_at: "", confirmed_at: null, last_seen_at: null };
      return view(retry(devicePage(c, shown, step, focus.id === access.selfId, staleNotice)));
    }
  }
  if (focus.view === "this_computer") {
    // P20: what the last reading confirmed, said as such once a reading failed.
    const p = a.computer;
    const checked = state.confirmedAt === null ? null : new Date(state.confirmedAt).toLocaleTimeString();
    return view(
      retry({
        title: p.title,
        lead: p.lead(host),
        notice: staleNotice,
        facts: [state.current ? { caption: p.caption, title: p.connected, tone: "healthy", lines: [p.checked(checked)] } : { caption: p.caption, title: p.notNow, tone: "waiting", lines: [p.lastConfirmed(checked)] }],
        note: p.note,
        actions: onRecover === undefined ? undefined : [{ label: p.recover, onPress: onRecover }],
      }),
    );
  }

  // P12: shown as last confirmed, only reading again is offered; a decision not known yet is
  // checked before anything else is decided.
  const unknownDecision = Object.entries(state.decisions).find(([, step]) => step.step === "unknown")?.[0];
  const invite: ButtonProps = { label: a.inviteDevice, onPress: () => (unsettled ? open({ view: "invite" }) : openForm("new")), primary: unknownDecision === undefined };
  const clear: ButtonProps[] = state.clearing ? [{ label: a.tryAgain, onPress: () => void access.clear() }] : [];
  const actions: ButtonProps[] =
    !state.current && staleNotice !== undefined
      ? [...clear, { label: a.tryAgain, onPress: () => void access.load(), primary: true }]
      : [
          ...clear,
          invite,
          ...(unknownDecision === undefined
            ? []
            : [
                {
                  label: a.continueChecking,
                  onPress: () => {
                    open({ view: "request", id: unknownDecision });
                    void access.check(unknownDecision);
                  },
                  primary: true,
                },
              ]),
        ];
  const shown: Shown = {
    title: t.host.pages.access,
    lead: access.kind === "owner" ? a.home.lead(host) : a.home.pairedLead(host),
    notice: state.clearing ? a.clearing : staleNotice,
    body: (
      <>
        <Home c={c} onReview={onReview} />
        {remoteRow}
      </>
    ),
    actions,
  };
  return <Page shown={shown} frame={frame} />;
}
