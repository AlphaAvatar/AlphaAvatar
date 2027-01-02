/**
 * Access of one Host (Figma Settings — Host — Access: P00–P20, O71): requests to review, devices
 * and their access, and inviting another device, over `HostAccess`. The same pages in two places:
 * a Host's Settings (a device holding `pair` on it) and the desktop application's own window
 * (this computer's Host: its requests reviewed on that window's request page, where the system
 * verifies each approval; its device list a protected review, shown only while that verification
 * lasts). Its views (a request, a device, the invitation) are the page's own: their title is the
 * frame's `inner`, and going up returns to the list without cancelling anything. Words for whoever
 * uses it; the rules behind them are the service's (services/hosts/host/access).
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, Text as Line, View } from "react-native";

import { ButtonColumn, ComparisonCode, FactCard, Note, Notice, PageHeading, Panel, type Activity, type FactModel } from "../../../../../../components/content/blocks";
import { QrCode } from "../../../../../../components/content/qr-code";
import { Button, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { clockTime, dateTime } from "../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../i18n";
import type { DeviceView, PairingRequest } from "../../../../../../protocol";
import type { AccessState, DecisionStep, HostAccess, InviteStep, LockStep, RevokeStep } from "../../../../../../services/hosts/host/access/host-access";
import type { SwitchState } from "../../../../../../services/hosts/host/access/remote/access-switch";
import { colors, space, type } from "../../../../../../theme";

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
  /** The view `up` returns to, when it is one of the page's own (its title, for the path), and
   * the page's own list (the path's page above). */
  readonly parent?: string;
  readonly home?: () => void;
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

type Focus =
  | { readonly view: "home" }
  | { readonly view: "invite" }
  | { readonly view: "request" | "details" | "device" | "record"; readonly id: string }
  | { readonly view: "requests" | "devices" };

/** Whether two views are the same one (opening it again stacks nothing). */
function sameFocus(a: Focus, b: Focus): boolean {
  return a.view === b.view && ("id" in a ? a.id : null) === ("id" in b ? b.id : null);
}

/** The invitation form, opened: for an invitation (`new`), or a separate one beside one not known
 * (`another`). Only its Create invitation makes one. */
type Form = "new" | "another";

type Text = Messages["access"];

/** A way on from a page (Figma's navigation row, in the page's card). */
interface Row {
  /** What the row stands for (a request's or a device's ID, or the way on it is): its identity
   * among the rows, whatever it says or shows counting down. */
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly onPress: () => void;
}

/** What a page shows: `top` before its facts, `body` after them. `card`: the design's Rows /
 * Information (Figma 4282:6473): each fact a row (its name, what it says, its evidence), the
 * page's `rows` in the same card, `top` above it, a `note` as a line under it and `progress` (a
 * task under way, its verb) as a busy action; the views not aligned yet keep the panel. */
interface Shown {
  readonly title: string;
  readonly lead?: string;
  readonly notice?: string;
  readonly top?: ReactNode;
  readonly facts?: readonly FactModel[];
  readonly rows?: readonly Row[];
  readonly body?: ReactNode;
  readonly note?: string;
  readonly status?: string;
  readonly progress?: string;
  readonly actions?: readonly ButtonProps[];
  readonly card?: boolean;
  /** What the heading's status mark says (the shared status mark): where none is given, a view
   * with work under way (`status`, `progress`) is processing. */
  readonly activity?: Activity;
}

/** The status mark a view's heading shows. */
function activityOf(shown: Shown): Activity | undefined {
  return shown.activity ?? (shown.progress !== undefined || shown.status !== undefined ? "run" : undefined);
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
  /** Invite a device: the invitation not settled first, otherwise the form. */
  readonly startInvite: () => void;
  /** The paired devices, from Access (Review devices). */
  readonly showDevices: () => void;
  /** The check this page began and is waiting for (its key, `invite` or `decide:<id>`), and how
   * one is begun: the same operation read again, said so while it lasts. */
  readonly checking: string | null;
  readonly check: (key: string, run: () => Promise<void>) => void;
  /** Devices on this network, allowed from here when an invitation reaches no other device. */
  readonly nearby: NearbyOffer | null;
}

/** Devices on this network as this page offers them (KD-63): the switch as read and changed,
 * whether its confirmation is shown, and whether a change not applied (or not told) was reviewed,
 * the setting shown again. */
interface NearbyOffer {
  readonly state: SwitchState;
  readonly allow: () => void;
  readonly check: () => void;
  /** Read the setting again (after a reading failed). */
  readonly reload: () => void;
  readonly asking: boolean;
  readonly setAsking: (shown: boolean) => void;
  readonly reviewed: boolean;
  readonly setReviewed: (reviewed: boolean) => void;
}

/** A time as the page shows it, whatever this device's own locale. */
function clock(at: number | null): string | null {
  return at === null ? null : clockTime(at);
}

/** No address another device can use yet (Figma PI 5989:117448 and its states): devices on this
 * network allowed from here, asked first, sent once; its answer lost, read back by its request,
 * never sent again; allowed, the invitation made again. What the page says of the setting is its
 * last reading's, with that reading's time; a reading failed since, not confirmed now (nothing is
 * changed from it). A change applied is history: the newest fact until a reading after it says
 * how the setting stands (turned off since by another device, say). Without the switch (not
 * read, or not offered here): said as not offered. */
function nearbyPage(c: Ctx, problem: string, again: () => void): Shown {
  const { a, host } = c;
  const i = a.invite;
  const offer = c.nearby;
  if (offer === null || offer.state.setting === null) {
    return { card: true, title: i.unreachable, lead: problem, facts: [{ caption: i.invitation, title: i.notOffered, lines: [i.notOfferedLine] }], note: i.unreachableNote };
  }

  const n = i.nearby;
  const read = offer.state;
  const change = read.change;
  const time = clock(read.readAt);
  const on = read.setting!.nearby; // As last read
  const setting = (value: string): FactModel => ({ caption: n.caption, title: value, lines: [read.stale ? n.notNow(host, time) : n.read(host, time)] });
  const review: ButtonProps = { label: n.review, onPress: () => offer.setReviewed(true), primary: true };
  // Whoever is at this computer verified first (the owner's window): the person's step, nothing sent.
  if (change.step === "verifying") return { card: true, title: n.allowingTitle, lead: a.lock.verifyingLead, status: a.lock.verifyingStatus, activity: "wait" };
  if (change.step === "sending") return { card: true, title: n.allowingTitle, lead: n.allowingLead(host), progress: n.saving };
  if (change.step === "unknown") {
    if (change.checking) return { card: true, title: n.checkingTitle, lead: n.checkingLead, progress: n.checking, activity: "read" };
    return {
      card: true,
      activity: change.unread ? "failed" : "unknown",
      title: n.unknownTitle,
      lead: n.unknownLead(host),
      facts: [{ caption: n.caption, title: n.lastKnown(on ? n.allowed : n.off), lines: [n.outdated(host, time)] }],
      actions: [{ label: n.check, onPress: offer.check, primary: true }],
    };
  }
  // Applied here earlier (history), and whether the reading shown began after it, so says how
  // the setting stands since (one begun before, its answer late, says nothing of since).
  const applied = change.step === "done" && change.what === "nearby" && change.on ? change : null;
  const readSince = applied !== null && read.readOrder > applied.after;
  const history: FactModel[] = applied !== null && readSince && !on ? [{ caption: n.original, title: n.applied, lines: [n.offSince] }] : [];
  if (read.stale) {
    // A reading failed since the last that worked: its value and time, not confirmed now; the
    // setting is read again before anything is changed from it.
    return {
      card: true,
      activity: "failed",
      title: n.title,
      lead: n.staleLead(host),
      facts: [setting(n.lastKnown(on ? n.allowed : n.off)), ...(applied !== null ? [{ caption: n.original, title: n.applied, lines: [n.confirmed(host)] }] : [])],
      actions: [{ label: n.reload, onPress: offer.reload, primary: true }],
    };
  }
  if (applied !== null && (!readSince || on)) {
    // Allowed: by the change's answer, no reading since; or as read since.
    return {
      card: true,
      title: n.readyTitle,
      lead: n.readyLead(host),
      facts: [readSince ? setting(n.allowed) : { caption: n.caption, title: n.allowed, lines: [n.confirmed(host)] }],
      actions: [{ label: n.again, onPress: again, primary: true }],
    };
  }
  if (change.step === "not_applied" && !offer.reviewed) {
    return { card: true, title: n.notAppliedTitle, lead: n.notAppliedLead(host), facts: [{ caption: n.original, title: n.notApplied, lines: [host] }, setting(on ? n.allowed : n.off)], actions: [review] };
  }
  if (change.step === "untold" && !offer.reviewed) {
    return { card: true, title: n.untoldTitle, lead: n.untoldLead(host), facts: [{ caption: n.original, title: n.untold, lines: [host] }, setting(on ? n.allowed : n.off)], actions: [review] };
  }
  const notice = change.step === "refused" ? n.refused(change.code) : undefined;
  // Allowed as read, and still no address another device can reach: made again once it has one.
  if (on) return { card: true, title: n.addressTitle, lead: n.addressLead(host), notice, facts: [setting(n.pending)], actions: [{ label: n.again, onPress: again, primary: true }] };
  // A device reads it only: remote access is the Host's own user's to change, on its computer.
  if (c.access.kind !== "owner") return { card: true, title: n.title, lead: problem, notice, facts: [setting(n.off)], note: i.unreachableNote };
  // PIc (Figma 5989:117492, 5989:110689): asked first on a page of its own; Cancel and the path's
  // Back return here, nothing sent; only its Allow sends.
  if (offer.asking) {
    const allow = () => {
      offer.setAsking(false);
      offer.allow();
    };
    return { card: true, title: n.dialogTitle, lead: n.dialogLead(host), note: n.dialogLine(host), actions: [{ label: n.cancel, onPress: () => offer.setAsking(false) }, { label: n.confirm, onPress: allow, primary: true }] };
  }
  return { card: true, title: n.title, lead: n.lead(host), notice, facts: [setting(n.off), ...history], actions: [{ label: n.allow, onPress: () => offer.setAsking(true), primary: true }] };
}

/** Every device uses Avatar; what it was given besides (Figma P00's three permissions). */
function scopeLabels(list: readonly string[], a: Text): string[] {
  return [a.scope.use, ...list.map((scope) => (scope === "manage" ? a.scope.manage : scope === "pair" ? a.scope.pair : scope))];
}

function scopes(list: readonly string[], a: Text): string {
  return scopeLabels(list, a).join(" · ");
}

/** The exact grants a request asks for (Figma P3: manage, pair), Avatar's use alone when none. */
function grants(list: readonly string[], a: Text): string {
  return list.length === 0 ? a.scope.use : list.map((scope) => (scope === "manage" ? a.scope.manage : scope === "pair" ? a.scope.pair : scope)).join(" · ");
}

function comparison(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function left(until: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function when(at: string | null, a: Text): string {
  return at === null ? a.notYet : dateTime(at);
}

/** What is shown, when the last read failed: as last confirmed, not as the Host now. */
function stale(state: AccessState, host: string, a: Text): string | undefined {
  if (state.current || state.confirmedAt === null) return undefined;
  return a.stale(host, a.problem(state.problem), clockTime(state.confirmedAt));
}

/** A change not sent, or refused, in words. Refused as not this device's to do (`forbidden`):
 * that one change was not made; whether this device may still manage devices is the reading
 * after it's to say (P08 then, the whole page), never taken from one refusal. */
function refusal(code: string, host: string, what: "create" | "decide" | "revoke", a: Text): string {
  const r = a.refusal;
  if (code === "not_current") return r.notCurrent(host);
  if (code === "expired") return r.expired;
  if (code === "gone") return r.gone(host);
  if (code === "held") return r.held(host);
  if (code === "storage") return r.storage;
  if (code === "clearing") return r.clearing;
  if (code === "not_made") return r.notMade(host);
  if (code === "pairing_code_changed") return r.codeChanged(host);
  if (code === "forbidden") return r.forbidden[what](host);
  return r[what](host, code);
}

/** Why sending this change again did not happen (the first one still not known). */
function attemptSaid(code: string, host: string, a: Text): string {
  if (code === "not_verified") return a.attempt.notVerified;
  if (code === "other_host") return a.attempt.otherHost(host);
  return a.attempt.other(code);
}

function Page({ shown, frame, up, parent, home }: { readonly shown: Shown; readonly frame: (props: AccessFrame) => ReactNode; readonly up?: () => void; readonly parent?: string; readonly home?: () => void }) {
  const a = useText().access;
  const facts = shown.facts ?? [];
  const rows = shown.rows ?? [];
  const footer = shown.actions === undefined && shown.status === undefined ? undefined : { status: shown.status, actions: shown.actions ?? [] };
  if (shown.card) {
    return frame({
      inner: up === undefined ? undefined : shown.title,
      up,
      parent,
      home,
      footer,
      children: (
        <>
          {shown.notice !== undefined ? <Notice>{shown.notice}</Notice> : null}
          <PageHeading title={shown.title} lead={shown.lead} activity={activityOf(shown)} />
          {shown.top !== undefined ? <View style={styles.block}>{shown.top}</View> : null}
          {facts.length + rows.length > 0 ? (
            <View style={styles.block}>
              <RowGroup>
                {facts.map((fact) => (
                  <InfoRow key={`${fact.caption}:${fact.title}`} label={fact.caption} value={fact.title} code={fact.code} lines={fact.lines} />
                ))}
                {/* Keyed by all a row says: rows of one kind share a label (several requests). */}
                {rows.map((row) => (
                  <SettingRow key={row.id} label={row.label} detail={row.detail} onPress={row.onPress} />
                ))}
              </RowGroup>
            </View>
          ) : null}
          {shown.body}
          {shown.note !== undefined ? <Line style={styles.note}>{shown.note}</Line> : null}
          {shown.progress !== undefined ? (
            <View style={styles.block}>
              <ButtonColumn>
                <Button label={shown.progress} busy={shown.progress} onPress={() => undefined} />
              </ButtonColumn>
            </View>
          ) : null}
        </>
      ),
    });
  }
  const boxed = facts.length > 0 || shown.note !== undefined || shown.top !== undefined;
  return frame({
    inner: up === undefined ? undefined : shown.title,
    up,
    parent,
    home,
    footer,
    children: (
      <>
        {shown.notice !== undefined ? <Notice>{shown.notice}</Notice> : null}
        <PageHeading title={shown.title} lead={shown.lead} activity={activityOf(shown)} />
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

/** P00 (Figma P1 5948:79269): what an invitation is, before it is made: the only page whose
 * Create invitation makes one (`create`); what making it ends, said first. Opened for a separate
 * invitation, it says the earlier one stays checked. */
function formPage(c: Ctx, another: boolean, create: () => void): Shown {
  const f = c.a.form;
  return {
    card: true,
    title: c.a.inviteDevice,
    lead: f.lead,
    facts: [
      ...(another ? [{ caption: f.earlier, title: f.earlierTitle, lines: [f.earlierLine] }] : []),
      { caption: f.device, title: c.host, lines: [f.forHost(c.host)] },
      { caption: f.requested, title: f.chosenThere, lines: [f.chosenThereLine] },
      { caption: f.expiry, title: f.minutes, lines: [f.setBy(c.host)] },
    ],
    note: f.impact,
    // Created only from the Host as read now: after a reading that failed, read again first.
    actions: c.state.current ? [{ label: f.create, onPress: create, primary: true }, { label: f.cancel, onPress: c.home }] : [{ label: f.cancel, onPress: c.home }],
  };
}

/** Another invitation, asked for while one is not known: what it does, confirmed before the form. */
function separatePage(c: Ctx, openForm: (form: Form) => void): Shown {
  const s = c.a.separate;
  return {
    card: true,
    title: s.title,
    lead: s.lead,
    facts: [{ caption: s.earlier, title: s.earlierTitle, lines: [s.earlierLine] }],
    note: s.note,
    actions: [
      {
        label: s.continue,
        onPress: () => {
          c.setConfirming(false);
          openForm("another");
        },
        primary: true,
      },
      { label: s.notNow, onPress: () => c.setConfirming(false) },
    ],
  };
}

/** The requests waiting, a way to them from the invitation (Figma P2, PC: View requests), as
 * Access's Pending requests: the one waiting itself (one decided at the Host's own computer says
 * so there), several their list, none Access. */
function requestsRow(c: Ctx): Row {
  const waiting = c.state.requests;
  const only = waiting.length === 1 ? waiting[0]! : null;
  return { id: "requests", label: c.a.shared.viewRequests, detail: c.a.shared.waiting(waiting.length), onPress: () => (only !== null ? c.open({ view: "request", id: only.id }) : waiting.length > 1 ? c.open({ view: "requests" }) : c.home()) };
}

/** The invitation page for `step`; `again`: its way on while others are held beside it (none:
 * a new one, through the form). */
function invitationPage(c: Ctx, step: InviteStep, again: readonly ButtonProps[] | null, out: TextOut, handing: Handing, openForm: (form: Form) => void): Shown {
  const { handed, setHanded, linkShown, setLinkShown } = handing;
  const { a, host, now, access } = c;
  const i = a.invite;
  // Figma 6064:132026, 132031: the same operation read, said so while it is; nothing made.
  const reading: Shown = { card: true, title: i.checkingTitle, lead: i.checkingLead, progress: i.checking, activity: "read" };
  const check: ButtonProps = { label: i.check, onPress: () => c.check("invite", () => access.checkInvite()), primary: true };
  const another: ButtonProps = { label: i.startAnother, onPress: () => c.setConfirming(true) };
  switch (step.step) {
    case "none":
      // Only beside an invitation held: none is made until that one is checked, or another asked for.
      return { card: true, title: i.unconfirmedTitle, lead: i.unknownLead(host), actions: again ?? [] };
    case "creating":
      // P01: leaving goes on with it; the list shows it once made.
      return {
        card: true,
        title: i.creating,
        lead: i.creatingLead(host),
        facts: [{ caption: i.invitation, title: i.waitingFor(host), lines: [i.approvedKeep] }],
        progress: i.creatingStatus,
        actions: [{ label: i.leave, onPress: c.home }],
      };
    case "unreachable":
      return nearbyPage(c, i.unreachableWhy(step.problem, step.detail), () => openForm("new"));
    case "unknown": {
      // P18 (Figma 6064:132026), and what the last check could not do (no answer; another Host,
      // or the verification ended); no record yet (`missing`): it may still arrive (the code it
      // replaces still current, or none replaced: a restarted Host has none again).
      if (c.confirming && step.missing) return separatePage(c, openForm);
      if (c.checking === "invite") return reading;
      return {
        card: true,
        activity: step.unread ? "failed" : "unknown",
        title: i.unconfirmedTitle,
        lead: i.unknownLead(host),
        notice: step.unread ? i.unreadNotice(host) : step.elsewhere ? i.elsewhereNotice(host) : step.missing ? i.missingNotice(host) : step.pending ? i.pendingNotice(host) : undefined,
        facts: [{ caption: i.invitation, title: i.paused, lines: [i.noneCreated] }],
        actions: [check, ...(step.missing ? [another] : [])],
      };
    }
    case "untold":
      // Recovering made nothing: the Host's current invitation, and its waiting requests, as they
      // were. Another one only when asked for, and confirmed.
      if (c.confirming) return separatePage(c, openForm);
      return {
        card: true,
        title: i.untold,
        lead: i.untoldLead(host),
        facts: [{ caption: i.earlier, title: i.untoldTitle, lines: [i.untoldLine(host)] }],
        note: i.untoldNote,
        actions: [{ label: i.review, onPress: c.home, primary: true }, another],
      };
    case "refused": {
      // P11: the Host's refusal; not sent at all, said so.
      const local = ["held", "storage", "clearing", "not_made"].includes(step.code);
      const changed = step.code === "pairing_code_changed";
      return {
        card: true,
        title: changed ? i.changed : local ? i.notCreated : i.declined(host),
        lead: refusal(step.code, host, "create", a),
        facts: [local || changed ? { caption: i.result, title: i.notCreatedTitle } : { caption: i.result, title: i.declinedTitle(host), lines: [i.declinedLine] }],
        actions: again ?? [{ label: local || changed ? a.inviteDevice : i.reviewPermissions, onPress: () => openForm("new"), primary: true }],
      };
    }
    case "shown": {
      const ended = access.invitation(now) ?? "replaced";
      if (ended === "unconfirmed") {
        // Found made by asking: whether it is still current is read from the Host before it is
        // offered (Figma 6064:132026); nothing is made meanwhile.
        if (c.checking === "invite") return reading;
        return {
          card: true,
          title: i.unconfirmedTitle,
          lead: i.confirmingLead(host),
          facts: [{ caption: i.invitation, title: i.notConfirmed, lines: [a.expiresIn(left(step.issued.expires_at, now))] }],
          note: i.confirmingNote,
          actions: [check],
        };
      }
      if (ended !== "active") {
        // P06 (Figma P6): a new one, reviewed before it is made; or, beside one held, its way on.
        const said = { expired: i.expired, replaced: i.replaced(host), invalidated: i.invalidated, used: i.used }[ended];
        return { card: true, ...said, rows: again === null ? [{ id: "new-invitation", label: i.newInvitation, detail: i.newInvitationLine, onPress: () => openForm("new") }] : [], actions: again ?? undefined };
      }
      const s = a.shared;
      const expires = a.expiresIn(left(step.issued.expires_at, now));
      if (handed === "copied") {
        // Figma PC: copied; the code again by Show code. Copying grants nothing.
        return {
          card: true,
          title: s.copiedTitle,
          lead: s.copiedLead,
          facts: [{ caption: host, title: expires, lines: [s.copiedLine] }],
          rows: [requestsRow(c)],
          actions: [{ label: s.showCode, onPress: () => setHanded(null) }],
        };
      }
      // P02 (Figma P2): the code first, handing it on right under it; the link said only where it
      // can be handed on no other way, or where asked for.
      const hand: ButtonProps[] = [
        ...(out.copy === null ? [] : [{ label: s.copy, onPress: () => out.copy!(step.link).then((done) => setHanded(done === "copied" ? "copied" : "copy_failed")), primary: true }]),
        // Each result replaces the one before: a sheet closed without sharing says nothing; one that
        // failed says so, the link shown to copy by hand.
        ...(out.share === null ? [] : [{ label: s.share, onPress: () => out.share!(step.link, s.shareTitle(host)).then((done) => setHanded(done === "failed" ? "share_failed" : null)) }]),
      ];
      const failed = handed === "copy_failed" || handed === "share_failed";
      // The whole link, always to be found: shown by asking, and by itself once handing on failed.
      const linked = hand.length === 0 || failed || linkShown;
      const requests = requestsRow(c);
      // Waiting on the other device to use it: a person's step, elsewhere.
      return {
        card: true,
        activity: "wait",
        title: s.title(host),
        lead: s.lead,
        notice: handed === "copy_failed" ? s.copyFailed : handed === "share_failed" ? s.shareFailed : undefined,
        top: <QrCode text={step.link} size={192} label={s.qr(host)} />,
        facts: [{ caption: s.code, title: `${step.issued.code} · ${expires}`, lines: [s.codeLine] }, ...(linked ? [{ caption: s.link, title: s.linkTitle, code: step.link }] : [])],
        body: (
          <>
            {hand.length > 0 ? (
              <View style={styles.block}>
                <ButtonColumn>
                  {hand.map((action) => (
                    <Button key={action.label} {...action} />
                  ))}
                  {failed ? null : <Button label={linkShown ? s.hideLink : s.showLink} expanded={linkShown} onPress={() => setLinkShown(!linkShown)} />}
                </ButtonColumn>
              </View>
            ) : null}
            <View style={styles.block}>
              <RowGroup>
                <SettingRow label={requests.label} detail={requests.detail} onPress={requests.onPress} />
              </RowGroup>
            </View>
          </>
        ),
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
  if (c.checking === "invite") return { card: true, title: c.a.invite.checkingTitle, lead: c.a.invite.checkingLead, progress: c.a.invite.checking, activity: "read" };
  const check: ButtonProps = { label: c.a.invite.check, onPress: () => c.check("invite", () => c.access.checkInvite()), primary: true };
  const shown = invitationPage(c, step, [check, { label: c.a.invite.startAnother, onPress: () => c.setConfirming(true) }], out, handing, openForm);
  const actions = shown.actions ?? [];
  return {
    ...shown,
    facts: [{ caption: c.a.invite.earlier, title: c.a.invite.heldTitle, lines: [c.a.invite.heldLine(c.host)] }, ...(shown.facts ?? [])],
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
  const device = request.device_name;
  const details: Row = { id: "details", label: r.details, detail: r.detailsLine, onPress: () => c.open({ view: "details", id: request.id }) };
  if (!access.mayDecide(request) && (step === undefined || step.step === "refused")) {
    // Made at the Host's own computer: its own user decides it there; shown (as last confirmed,
    // after a reading that failed), never decided here.
    return {
      card: true,
      title: r.browser,
      lead: r.browserLead(comparison(request.comparison_code), host),
      notice: staleNotice,
      facts: [
        { ...codeFact(request, a), lines: [r.browserCodeLine(host)] },
        { caption: r.client, title: r.clientTitle(host, device), lines: [r.clientLine] },
        { caption: r.access, title: grants(request.scopes, a) },
      ],
      rows: [details],
    };
  }
  switch (step?.step) {
    case undefined:
    case "refused": {
      // P03 (Figma P3): the code compared, the exact grants asked for (approving grants them: the
      // App sends its scopes), its name only the request's own claim; its details a row away.
      const blocked = !access.decidable(request.id);
      // Decided only over a current reading (the handoff's §8: a failed reading is no permission to
      // act on what it last showed), and only while the request has not expired.
      const expired = c.now >= Date.parse(request.expires_at);
      const actionable = !blocked && c.state.current && !expired;
      return {
        card: true,
        title: r.allowTitle(device),
        lead: r.allowLead(device),
        notice: step?.step === "refused" ? `${refusal(step.code, host, "decide", a)} ${r.checkAgain}` : blocked ? r.blocked : staleNotice,
        top: <ComparisonCode caption={r.code} code={request.comparison_code} />,
        facts: [{ caption: r.access, title: grants(request.scopes, a), lines: [r.forHost(host)] }],
        rows: [details],
        actions: actionable ? [{ label: r.approve, onPress: () => access.approve(request), primary: true }, { label: r.reject, onPress: () => access.reject(request) }] : [],
      };
    }
    case "deciding":
      // P13: sent; leaving goes on with it, and nothing else is decided meanwhile.
      return {
        card: true,
        title: r.recording,
        lead: r.recordingLead(host, device),
        facts: [{ caption: r.yourDecision, title: step.decision === "approve" ? r.approveDevice(device) : r.declineDevice(device), lines: [r.waitingFor(host)] }],
        note: r.recordingNote,
        progress: r.recordingStatus,
      };
    case "approved":
      if (step.access === "gone") {
        // O37: an approval is history; the access it gave is gone since.
        return {
          card: true,
          title: r.removed,
          lead: r.removedLead(host),
          facts: [
            { caption: r.earlier, title: r.approved, lines: [r.decisionRecord] },
            { caption: r.current, title: r.removedTitle },
          ],
          note: r.removedNote,
          actions: [{ label: a.reviewDevices, onPress: c.showDevices }],
        };
      }
      // P04 (Figma P4): an approval is history; current access is the devices' list to say.
      return { card: true, title: r.approvedTitle, lead: r.approvedLead, actions: [{ label: r.done, onPress: c.home, primary: true }] };
    case "rejected":
      // P05 (Figma P5): nothing granted; a new invitation, reviewed before it is made.
      return { card: true, title: r.rejectedTitle, lead: r.rejectedLead(device), rows: [{ id: "invite", label: r.inviteRow, detail: r.inviteRowLine, onPress: c.startInvite }], actions: [{ label: r.done, onPress: c.home }] };
    case "unknown":
      // P13 (Figma 6064:132011, 132016): read by its request, never decided again.
      if (c.checking === `decide:${request.id}`) return { card: true, title: r.checkingTitle, lead: r.checkingLead, progress: r.checking, activity: "read" };
      return {
        card: true,
        activity: step.unread ? "failed" : "unknown",
        title: r.unknownTitle,
        lead: r.unknownLead(host),
        notice: step.unread ? r.unread : step.pending ? r.pendingNotice : undefined,
        facts: [{ caption: r.original, title: r.resultUnknown(device), lines: [r.noResend] }],
        actions: [{ label: r.check, onPress: () => c.check(`decide:${request.id}`, () => access.check(request.id)), primary: true }],
      };
    case "untold":
      // O73: the earlier decision not confirmed, never taken for one not approved.
      return {
        card: true,
        title: r.untold,
        lead: r.untoldLead(host),
        facts: [{ caption: r.earlier, title: r.untoldTitle, lines: [r.untoldLine(host)] }],
        note: r.untoldNote,
        actions: [{ label: a.reviewDevices, onPress: c.showDevices }],
      };
    case "ended":
      return { card: true, title: r.endedTitle, lead: r.ended(step.state), actions: [{ label: r.done, onPress: c.home }] };
  }
}

/** P19 / O70: what identifies a request, apart from deciding it. */
function detailsPage(c: Ctx, request: PairingRequest, onConnection: (() => void) | undefined): Shown {
  const { a, host, state, now } = c;
  const d = a.details;
  const code = comparison(request.comparison_code);
  const id: FactModel = { caption: d.id, title: d.providedBy(host), code: request.id, lines: [d.fingerprint(request.fingerprint), a.expiresIn(left(request.expires_at, now)), d.idLine] };
  const back: ButtonProps = { label: d.back, onPress: () => c.open({ view: "request", id: request.id }) };
  if (request.kind === "local") return { card: true, title: d.browserTitle, lead: d.browserLead, facts: [id], note: d.browserNote(code, request.device_name), actions: [back] };
  const read = state.confirmedAt === null ? d.identity : d.read(host, clockTime(state.confirmedAt));
  return {
    card: true,
    title: d.title,
    lead: d.lead(host, request.device_name),
    facts: [{ caption: d.forHost, title: `${host} · ${request.device_name}`, lines: [read] }, id],
    rows: onConnection === undefined ? [] : [{ id: "connection", label: d.connection, onPress: onConnection }],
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
      // P9 (Figma 5948:79278): Done returns to Access.
      return { title: v.revoked, lead: v.revokedLead(host, device.name), facts: [{ caption: v.authorization, title: v.revokedTitle, tone: "inactive", lines: [v.confirmedBy(host)] }], note: v.revokedNote, actions: [{ label: a.done, onPress: c.home, primary: true }] };
    case "unknown": {
      // P16: the device gone settles it; still listed proves nothing (it may still be revoked).
      if (c.confirming) {
        return {
          title: v.againTitle,
          lead: v.againLead(host, device.name),
          notice: staleNotice,
          facts: [{ caption: v.earlier, title: v.earlierTitle, tone: "waiting", lines: [`${host} · ${device.name}`, v.earlierLine] }],
          actions: [
            { label: v.keepChecking, onPress: () => c.setConfirming(false) },
            ...(c.state.current
              ? [
                  {
                    label: v.requestAgain,
                    onPress: () => {
                      c.setConfirming(false);
                      return access.revoke(device.id);
                    },
                    danger: "confirm" as const,
                  },
                ]
              : []),
          ],
        };
      }
      const declined = step.attempt !== null && !["not_verified", "other_host", "unreachable"].includes(step.attempt);
      return {
        activity: step.unread ? "failed" : "unknown",
        title: declined ? v.declined(host) : step.unread ? v.unread : step.listed ? v.listed : v.checking,
        lead: step.listed ? v.listedLead(host, device.name) : v.checkingLead(host, device.name),
        notice: step.attempt !== null ? `${attemptSaid(step.attempt, host, a)} ${v.stillChecked}` : step.unread ? v.unreadNotice : step.listed ? v.listedNotice(host) : undefined,
        actions: [
          { label: a.continueChecking, onPress: () => access.checkRevoke(device.id), primary: true },
          ...(step.listed ? [{ label: v.again, onPress: () => c.setConfirming(true), danger: "quiet" as const }] : []),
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
      notice: staleNotice,
      facts: [{ caption: v.information, title: v.forget, lines: [v.forgetLine] }],
      // Revoked only from the Host as read now: after a reading that failed, read again first.
      actions: [
        { label: v.keep, onPress: () => c.setConfirming(false) },
        ...(c.state.current
          ? [
              {
                label: v.revoke,
                onPress: () => {
                  c.setConfirming(false);
                  return access.revoke(device.id);
                },
                danger: "confirm" as const,
              },
            ]
          : []),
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
    // Revoked only over a current reading: the last one failed, the device shown as history.
    actions: self || !c.state.current ? undefined : [{ label: v.revoke, onPress: () => c.setConfirming(true), danger: "quiet" as const }],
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
  const verify: ButtonProps = { label: l.verify, onPress: () => access.verify(), primary: true };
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
      return { title: l.failed, lead: l.failedLead, facts: [{ caption: l.failedCaption, title: l.locked, tone: "failed", lines: [l.unchangedLocal] }], actions: [{ ...verify, label: l.verifyAgain }] };
  }
}

/* Home */

/** The requests waiting (more than the design's one, its P3 reached directly): each, a way to
 * its own page; one made at the Host's own computer said so, decided there. */
function requestsPage(c: Ctx, onReview: ((id: string) => void) | undefined): Shown {
  const { a, state, access, now, host, open } = c;
  const h = a.home;
  const rows: Row[] = state.requests.map((request) =>
    onReview === undefined && !access.mayDecide(request)
      ? { id: request.id, label: h.browser, detail: h.browserLine(host), onPress: () => open({ view: "request", id: request.id }) }
      : { id: request.id, label: h.request, detail: h.pendingLine(request.device_name, a.remaining(left(request.expires_at, now))), onPress: () => (onReview !== undefined ? onReview(request.id) : open({ view: "request", id: request.id })) },
  );
  return { title: a.requests.title, lead: h.pendingCount(state.requests.length), rows, card: true };
}

/** P7 (Figma 5948:79276): the devices paired, current access as last read; this device (a
 * paired client) among them, never revoked from here; each a way to its own page (its record, the
 * ID matched before revoking, and revoking). */
function devicesPage(c: Ctx): Shown {
  const { a, state, access, host, open } = c;
  const h = a.home;
  const self = state.devices.find((device) => device.id === access.selfId) ?? null;
  const others = state.devices.filter((device) => device.id !== access.selfId);
  const rows: Row[] = [
    ...(self === null ? [] : [{ id: self.id, label: h.self, detail: h.selfLine, onPress: () => open({ view: "device", id: self.id }) }]),
    ...others.map((device) => ({ id: device.id, label: device.name, detail: `${scopes(device.scopes, a)} · ${a.device.lastUsed(when(device.last_seen_at, a))}`, onPress: () => open({ view: "device", id: device.id }) })),
  ];
  return { title: a.devices.title, lead: a.devices.lead(host, clock(state.confirmedAt)), rows, note: others.length === 0 ? a.devices.none(host) : undefined, card: true };
}

/** A part of remote access as the switch read it, for a row. */
function partDetail(c: Ctx, on: (read: NonNullable<SwitchState["setting"]>) => boolean): string {
  const h = c.a.home;
  const read = c.nearby?.state;
  if (read === undefined || read.setting === null) return h.notRead;
  return h.part(on(read.setting), clock(read.readAt), read.stale);
}

/** PX (Figma 5948:79425, 5948:79359; states 6064:132001–132031, 6071:109134, 6071:109139):
 * what is not settled first, each a way to its own check (nothing decided, made, revoked or
 * changed again from here); the requests waiting; the invitation (the current one once confirmed,
 * else inviting); this computer (its owner's window); the devices paired. Then the Host's remote
 * connections, each as this device last read it. */
function Home({ c, onReview, onRemote }: { readonly c: Ctx; readonly onReview?: (id: string) => void; readonly onRemote?: (view?: "relay") => void }) {
  const { a, state, access, now, host, open } = c;
  const h = a.home;
  const shownInvite = state.invite.step === "shown" && access.invitation(now) === "active" ? state.invite : null;
  // Not settled: decisions (held across pages), the invitation, removals.
  const decisions = Object.entries(state.decisions).filter(([, step]) => step.step === "unknown" || step.step === "deciding");
  const invitation = state.invite.step === "unknown" || (state.invite.step === "shown" && access.invitation(now) === "unconfirmed") || state.heldInvites > 0;
  const removals = Object.entries(state.revocations).filter(([, step]) => step.step === "unknown");
  const waiting = state.requests;
  const only = waiting.length === 1 ? waiting[0]! : null;
  const openRequests = () => (only === null ? open({ view: "requests" }) : onReview !== undefined ? onReview(only.id) : open({ view: "request", id: only.id }));
  return (
    <>
      <SettingsGroup title={h.group}>
        <RowGroup>
          {decisions.map(([id]) => (
            <SettingRow key={`decision:${id}`} icon="shield" label={h.earlier} detail={h.earlierLine} onPress={() => open({ view: "request", id })} />
          ))}
          {invitation ? <SettingRow icon="qr-code" label={h.held} detail={h.heldLine} onPress={() => open({ view: "invite" })} /> : null}
          {removals.map(([id]) => (
            <SettingRow key={`removal:${id}`} icon="shield" label={h.removal} detail={h.removalLine} onPress={() => open({ view: "device", id })} />
          ))}
          {waiting.length > 0 ? <SettingRow icon="shield" label={h.pending} detail={h.pendingCount(waiting.length)} onPress={openRequests} /> : null}
          {/* The current invitation once confirmed (6064:132001); inviting stays beside it, the one
              way to a new one (the form says it ends the current one). Not settled: its row only. */}
          {shownInvite !== null && !invitation ? <SettingRow icon="qr-code" label={h.invitation} detail={h.invitationLine} onPress={() => open({ view: "invite" })} /> : null}
          {invitation || !c.state.current ? null : <SettingRow icon="qr-code" label={h.invite} detail={h.inviteLine} onPress={c.startInvite} />}
          {access.kind === "owner" && onRemote !== undefined ? <SettingRow icon="shield" label={h.computer} detail={h.computerLine} onPress={() => onRemote()} /> : null}
          <SettingRow icon="shield" label={h.devices} detail={h.devicesLine} onPress={() => open({ view: "devices" })} />
        </RowGroup>
      </SettingsGroup>
      {access.kind !== "owner" && onRemote !== undefined ? (
        <SettingsGroup title={h.remoteGroup}>
          <RowGroup>
            <SettingRow icon="network" label={h.remoteAccess} detail={partDetail(c, (read) => read.outside)} onPress={() => onRemote()} />
            <SettingRow icon="network" label={h.relay(host)} detail={partDetail(c, (read) => read.relay)} onPress={() => onRemote("relay")} />
          </RowGroup>
        </SettingsGroup>
      ) : null}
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
  onConnection,
  onRemote,
  onHosts,
  nearby,
}: {
  readonly state: AccessState;
  /** The Hosts list, where this device goes on from once its access is revoked. */
  readonly onHosts?: () => void;
  readonly access: HostAccess;
  /** The Host's name, as this App has it. */
  readonly host: string;
  readonly now: number;
  readonly out: TextOut;
  /** The page's frame (a Host's Settings, the application's window), around what it shows. */
  readonly frame: (props: AccessFrame) => ReactNode;
  /** What is shown first: the list, inviting a device, or the paired devices. */
  readonly start?: "home" | "invite" | "devices";
  /** The owner's window: a request is reviewed on its request page. */
  readonly onReview?: (id: string) => void;
  /** Settings: the Host's Connection page (a request's connection details). */
  readonly onConnection?: () => void;
  /** The Host's remote connections: in Settings its Remote access, which any paired device reads
   * (RA00), whatever it may manage here (`relay`: the Host's relay service, there); in the owner's
   * window, Access on this Mac. */
  readonly onRemote?: (view?: "relay") => void;
  /** Devices on this network, allowed from here when an invitation reaches no other device
   * (KD-63): the switch as read, and its actions. */
  readonly nearby?: { readonly state: SwitchState; readonly allow: () => void; readonly check: () => void; readonly reload: () => void };
}) {
  const t = useText();
  const a = t.access;
  // The views opened, the one shown last: Back returns to the one it was opened from (the list
  // once none is left), nothing withdrawn, cancelled or sent.
  const [trail, setTrail] = useState<readonly Focus[]>([{ view: start }]);
  const focus = trail.at(-1)!;
  const [form, setForm] = useState<Form | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [handed, setHanded] = useState<Handed>(null);
  const [linkShown, setLinkShown] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const handing: Handing = { handed, setHanded, linkShown, setLinkShown };
  const open = (next: Focus) => {
    // One opened before (a page's own way back to it) returns to it, the views after it left.
    setTrail((now) => {
      const at = now.findIndex((one) => sameFocus(one, next));
      return at >= 0 ? now.slice(0, at + 1) : [...now, next];
    });
    setConfirming(false);
  };
  // Back to the list: a view left, nothing withdrawn, cancelled or sent.
  const home = () => {
    setTrail([{ view: "home" }]);
    setConfirming(false);
    setForm(null);
    setHanded(null);
    setLinkShown(false);
    setReviewed(false);
    setAsking(false);
  };
  const back = () => {
    const before = trail.at(-2);
    if (before === undefined || before.view === "home") home();
    else {
      setTrail(trail.slice(0, -1));
      setConfirming(false);
    }
  };
  // A check this page began: said as under way until the same operation's reading ends (the
  // service reads it once however often asked).
  const check = (key: string, run: () => Promise<void>) => {
    setChecking(key);
    return run().finally(() => setChecking((now) => (now === key ? null : now)));
  };
  // An invitation not settled (not known, made but not confirmed current, held beside, or one the
  // Host can no longer make): its page first; another only when asked for and confirmed there.
  const unsettled = ["unknown", "creating", "untold"].includes(state.invite.step) || access.invitation(now) === "unconfirmed" || state.heldInvites > 0;
  const openForm = (next: Form) => {
    open({ view: "invite" });
    setForm(next);
  };
  const startInvite = () => (unsettled ? open({ view: "invite" }) : openForm("new"));
  // Review devices: the paired devices, from the list (Back returns there).
  const showDevices = () => {
    home();
    open({ view: "devices" });
  };
  const c: Ctx = { a, state, access, host, now, home, open, confirming, setConfirming, startInvite, showDevices, checking, check, nearby: nearby === undefined ? null : { ...nearby, asking, setAsking, reviewed, setReviewed } };
  const create = () => {
    const another = form === "another";
    setForm(null);
    return another ? access.inviteAnother() : access.invite();
  };

  // Read by any paired device, whatever it may manage (RA00): said even where devices are not.
  const remoteRow =
    onRemote === undefined ? null : (
      <SettingsGroup title={a.home.remoteGroup}>
        <RowGroup>
          <SettingRow icon="network" label={t.remote.page} detail={t.remote.entryDetail(host)} onPress={() => onRemote()} />
        </RowGroup>
      </SettingsGroup>
    );
  if (state.load === "forbidden") return <Page shown={{ title: a.forbidden.title, lead: a.forbidden.lead, note: a.forbidden.note, body: remoteRow }} frame={frame} />;
  // This device's access confirmed revoked (the Host refused its credential): nothing of what it
  // managed shown, a new invitation needed, the Hosts to go on from (the handoff's §8, state 6).
  if (state.load === "revoked") return <Page shown={{ title: a.revoked.title, lead: a.revoked.lead(host), note: a.revoked.note, actions: onHosts === undefined ? [] : [{ label: a.revoked.hosts, onPress: onHosts, primary: true }] }} frame={frame} />;
  if (state.load === "elsewhere") {
    const e = a.elsewhere;
    return <Page shown={{ title: e.title, lead: e.lead(host), note: e.note, actions: [{ label: e.follow, onPress: () => access.follow(), primary: true }] }} frame={frame} />;
  }
  // The protected review ends with the verification, whatever the last reading said.
  const ended = state.verifiedUntil !== null && now >= state.verifiedUntil;
  if (state.load === "locked" || ended) return <Page shown={lockPage(ended ? "lapsed" : (state.lock ?? "needed"), host, access, a)} frame={frame} />;
  if (state.load === "reading" || state.load === "unreadable") {
    const unreadable = state.load === "unreadable";
    const shown: Shown = unreadable
      ? { title: a.load.failed, lead: a.load.failedLead(host, a.problem(state.problem)), actions: [{ label: a.tryAgain, onPress: () => access.retry(), primary: true }], activity: "failed" }
      : { title: a.load.reading(host), lead: a.load.readingLead(host), status: a.load.status, actions: [], activity: "read" };
    return <Page shown={shown} frame={frame} />;
  }

  const staleNotice = stale(state, host, a);
  // Shown as last confirmed: read again when asked (Figma "Last seen" pages).
  const retry = (shown: Shown, again = (): unknown => access.retry()): Shown => (state.current || staleNotice === undefined ? shown : { ...shown, actions: [...(shown.actions ?? []), { label: a.tryAgain, onPress: again }] });
  // What a view shows (null: nothing of it to show now; the list instead). `current`: the view
  // shown, with its own question (a revocation being confirmed, devices nearby asked about); one
  // behind it is shown without (Back returns to it as it was).
  const shownOf = (f: Focus, current: boolean): Shown | null => {
    const v: Ctx = current ? c : { ...c, confirming: false, nearby: c.nearby === null ? null : { ...c.nearby, asking: false } };
    if (f.view === "invite") {
      // As last confirmed (a reading, or asking about another invitation, that failed): said here
      // too. Trying again there goes on checking the invitations held (reading the Host first),
      // unless the page offers that already. The form for a new one only while none is unsettled.
      const shown = invitePage(v, form === "new" && unsettled ? null : form, out, handing, openForm, create);
      const noticed = { ...shown, notice: shown.notice ?? staleNotice };
      const checks = (shown.actions ?? []).some((action) => action.label === a.continueChecking);
      const held = state.heldInvites > 0 || state.invite.step === "unknown";
      return checks ? noticed : held ? retry(noticed, () => access.checkInvite()) : retry(noticed);
    }
    if (f.view === "request" || f.view === "details") {
      const request = state.requests.find((found) => found.id === f.id) ?? state.decided[f.id];
      if (request !== undefined) return retry(f.view === "details" ? detailsPage(v, request, onConnection) : requestPage(v, request, state.decisions[f.id], staleNotice));
    }
    // As the devices: shown as last confirmed once a reading failed, with when; read again by asking.
    if (f.view === "requests" && state.requests.length > 0) return retry({ ...requestsPage(v, onReview), notice: staleNotice });
    if (f.view === "devices") return retry({ ...devicesPage(v), notice: staleNotice });
    if (f.view === "device" || f.view === "record") {
      const device = state.devices.find((found) => found.id === f.id);
      const step = state.revocations[f.id];
      if (f.view === "record" && device !== undefined) return recordPage(v, device);
      if (device !== undefined || step?.step === "revoked") {
        const shown = device ?? { id: f.id, name: a.device.unnamed, fingerprint: "", scopes: [], created_at: "", confirmed_at: null, last_seen_at: null };
        return retry(devicePage(v, shown, step, f.id === access.selfId, staleNotice));
      }
    }
    return null;
  };
  const viewShown = focus.view === "home" ? null : shownOf(focus, true);
  if (viewShown !== null) {
    // Back returns to the view it came from, named for it in the path: a question asked in a view
    // to that view (a revocation confirmed to its device, devices nearby to the invitation),
    // nothing sent; the page's own list is the path's page above.
    const question = (focus.view === "device" && confirming) || (focus.view === "invite" && asking);
    const before = trail.at(-2);
    const parent = question ? shownOf(focus, false)?.title : before === undefined || before.view === "home" ? undefined : shownOf(before, false)?.title;
    const up = !question ? back : focus.view === "device" ? () => setConfirming(false) : () => setAsking(false);
    return <Page shown={viewShown} frame={frame} up={up} parent={parent} home={home} />;
  }
  // PX: no actions of its own (each row is its way on), but reading again once what is shown is
  // as last confirmed, and clearing again what could not be.
  const clear: ButtonProps[] = state.clearing ? [{ label: a.tryAgain, onPress: () => access.clear() }] : [];
  const actions: ButtonProps[] = !state.current && staleNotice !== undefined ? [{ label: a.tryAgain, onPress: () => access.retry(), primary: true }, ...clear] : clear;
  const shown: Shown = {
    title: t.host.pages.access,
    lead: access.kind === "owner" ? a.home.lead(host) : a.home.pairedLead(host),
    notice: state.clearing ? a.clearing : staleNotice,
    body: <Home c={c} onReview={onReview} onRemote={onRemote} />,
    actions: actions.length === 0 ? undefined : actions,
  };
  return <Page shown={shown} frame={frame} />;
}

const styles = StyleSheet.create({
  block: { marginBottom: space.md },
  note: { ...type.body, color: colors.textSecondary, marginBottom: space.md },
});
