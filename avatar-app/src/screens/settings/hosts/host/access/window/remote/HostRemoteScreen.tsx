/**
 * Access on this Mac: remote access of this computer's Host in its application's own window
 * (KD-63 K5, log §118; Figma MA 6009:251655, MC0–MC5, MCheck 6009:255226, MOffLast 6027:196823,
 * MExpired 6009:255127). Each way in, from outside its network, devices on it and the relay
 * service, is a row saying how it stands as this computer read it, with when, that opens its own
 * page: what it is now, and turning it on or off, whoever is at this computer verified first by
 * the system, as for the window's other changes: no pairing with itself, no second device, no
 * command line. A change is written down, sent once, and read back by its request when its answer
 * was lost (never sent again). A reading that failed since shows what was read, none of it a way
 * to change anything until read again; a change refused for want of the verification is said so,
 * nothing assumed changed. Checking a route from outside is another device's to do: this computer
 * is the Host.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, Notice, PageHeading, type Activity } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow } from "../../../../../../../components/controls/settings-rows";
import { ago } from "../../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../../i18n";
import type { RemoteSettingView, RemoteStatus } from "../../../../../../../protocol";
import type { Observed } from "../../../../../../../services/hosts/host/connection/connection-view";
import type { AccessPart } from "../../../../../../../services/hosts/host/access/held-changes";
import type { SwitchState } from "../../../../../../../services/hosts/host/access/remote/access-switch";
import { space } from "../../../../../../../theme";
import { asOfSetting, partModels, type PartModel } from "../../remote/parts";

export interface HostRemoteActions {
  load(): Promise<void>;
  set(what: AccessPart, on: boolean): Promise<void>;
  checkOriginal(): Promise<void>;
}

/** What the page puts in its window's frame: `inner`, the title of a setting's own page, and
 * `up`, back from it to the list. */
export interface HostRemoteFrame {
  readonly inner?: string;
  readonly up?: () => void;
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

type Text = Messages["remote"];

const PARTS: readonly AccessPart[] = ["nearby", "outside", "relay"];

/** A value as this side last read it: current, or (a reading failed since) as last read. */
function observed<T>(value: T | null, at: number | null, stale: boolean): Observed<T> {
  if (value === null || at === null) return { freshness: "unknown" };
  return { freshness: stale ? "last_seen" : "current", value, at };
}

/** What the change under way, or the last one, says: a notice, and what may be done about it. One
 * applied is history: `before`, the setting shown was read before it (none read since yet), so
 * how it stands since is not confirmed; read since and found otherwise, said as that reading found
 * it, with its time (a reading's word, never how it stands now: one may have failed since). */
function changeShown(state: SwitchState, r: Text, host: string, actions: HostRemoteActions, before: boolean, when: (at: number) => string): { readonly notice?: string; readonly status?: string; readonly action?: ButtonProps } {
  const { change } = state;
  const o = r.owner;
  const named = (what: AccessPart) => o.rows[what];
  switch (change.step) {
    case "verifying":
      return { status: o.verifying };
    case "sending":
      return { status: o.sending(named(change.what), change.on) };
    case "done": {
      const part = named(change.what);
      if (before) return { notice: o.doneBefore(host, part, change.on), status: state.stale ? undefined : o.rereading(host) };
      const found = state.setting?.[change.what];
      return { notice: found === undefined || found === change.on || state.readAt === null ? o.done(host, part, change.on) : o.doneSince(host, part, change.on, found, when(state.readAt)) };
    }
    case "unknown": {
      const u = r.unknown;
      const { held } = change;
      const notice = `${u.value(named(held.what), held.access[held.what])}. ${change.unread ? u.unread(host) : u.reading(host)}`;
      return { notice, action: { label: u.action, onPress: () => actions.checkOriginal(), primary: true, busy: change.checking ? u.busy : null } };
    }
    case "not_applied":
      return { notice: r.unknown.notApplied(host) };
    case "untold":
      return { notice: r.unknown.untold(host) };
    case "refused": {
      const f = r.refusal;
      const code = change.code;
      const notice =
        code === "not_verified"
          ? f.notVerified
          : code === "verify_canceled"
            ? o.verifyCanceled
            : code === "held"
              ? f.held(host)
              : code === "storage"
                ? f.storage
                : code === "not_read"
                  ? f.notRead(host)
                  : code === "revision_conflict"
                    ? f.conflict(host)
                    : f.other(host, code);
      return { notice };
    }
    default:
      return {};
  }
}

/** What the heading's status mark says (the shared status mark): the first reading, or a reading
 * after a change applied here; the person's step (verifying, or a verification needed); the change
 * being sent; its result read back, not read, or not known; readings failing since. None while
 * nothing is under way or once a change's end is said: the page says how it stands. */
function switchActivity(state: SwitchState, before: boolean): Activity | undefined {
  const change = state.change;
  if (change.step === "verifying") return "wait";
  if (change.step === "sending") return "run";
  if (change.step === "unknown") return change.checking ? "read" : change.unread ? "failed" : "unknown";
  if (change.step === "refused" && UNVERIFIED.includes(change.code)) return "wait";
  if (state.read === "not_verified") return "wait";
  if (state.setting === null) return state.read === "loading" ? "read" : "failed";
  if (state.stale && state.read === "failed") return "failed";
  return before && !state.stale ? "read" : undefined;
}

/** Routes the Host's settings keep open whatever remote access is (a public IP or EIP set as its
 * address): said on the list, managed apart from these switches. */
function keptOpen(state: SwitchState): readonly string[] {
  return (state.status?.entries ?? []).filter((entry) => !entry.switched && (entry.reach === "public" || entry.reach === "named")).map((entry) => entry.address);
}

/** A change refused for want of the system's verification (MExpired): nothing sent, nothing
 * assumed changed. */
const UNVERIFIED = ["not_verified", "verify_canceled"];

export function HostRemoteScreen({
  state,
  actions,
  host,
  now,
  onVerify,
  frame,
}: {
  readonly state: SwitchState;
  readonly actions: HostRemoteActions;
  readonly host: string;
  readonly now: number;
  /** Verify whoever is at this computer (the window's recovery page), then come back here. */
  readonly onVerify: () => void;
  readonly frame: (props: HostRemoteFrame) => ReactNode;
}) {
  const t = useText();
  const r = t.remote;
  const o = r.owner;
  const [open, setOpen] = useState<AccessPart | null>(null);
  // The part a change was asked for here, while its refusal for want of the verification is shown.
  const [asked, setAsked] = useState<AccessPart | null>(null);
  const when = (at: number) => ago(at, now, t.host.facts);
  const verify: ButtonProps = { label: o.verify, onPress: onVerify, primary: true };

  // Never read: reading the first time (MCheck), not verified, or no answer.
  if (state.setting === null) {
    if (state.read === "loading") {
      return frame({ footer: { actions: [{ label: o.check.busy, onPress: () => undefined, busy: o.check.busy }] }, children: <PageHeading title={o.check.title} lead={o.check.lead} activity={switchActivity(state, false)} /> });
    }
    const title = state.read === "not_verified" ? o.notVerified : o.unreadable(host);
    const lead = state.read === "not_verified" ? o.notVerifiedLead : o.lead;
    const footer = state.read === "not_verified" ? { actions: [verify] } : { actions: [{ label: o.tryAgain, onPress: () => actions.load(), primary: true }] };
    return frame({ footer, children: <PageHeading title={title} lead={lead} activity={switchActivity(state, false)} /> });
  }

  const setting = state.setting;
  // When this computer read what is shown (null only before any reading, ruled out above).
  const read = when(state.readAt ?? now);
  // A change applied here, and no reading begun after it shown yet: what is shown was read before
  // it (that reading's answer may have come after), so it is earlier evidence, never how the
  // setting stands since, and nothing is offered to change over it.
  const before = state.change.step === "done" && state.readOrder <= state.change.after;
  const last = state.stale || before;
  const settingSeen: Observed<RemoteSettingView> = observed(setting, state.readAt, last);
  const status: Observed<RemoteStatus> = asOfSetting(settingSeen, observed(state.status, state.readAt, last));
  const busy = state.change.step === "verifying" || state.change.step === "sending" || state.change.step === "unknown";
  const free = !busy && !before && !state.stale && state.read === "ready";
  const models = partModels({ r, host, setting: settingSeen, status, may: false, free, when, ask: () => undefined }, PARTS);
  const change = changeShown(state, r, host, actions, before, when);
  // Not answering since (MOffLast): the page says so itself; the verification ended (not
  // readable until whoever is here verifies, read again then): said, with the time read.
  const offLast = state.stale && state.read === "failed";
  const stale = state.stale && state.read === "not_verified" && state.readAt !== null ? o.notVerifiedRead(host, when(state.readAt)) : !offLast && state.stale && state.readAt !== null ? o.stale(host, when(state.readAt)) : undefined;
  const notices = (
    <>
      {stale !== undefined ? <Notice>{stale}</Notice> : null}
      {change.notice !== undefined ? <Notice>{change.notice}</Notice> : null}
    </>
  );
  const kept = keptOpen(state);
  const keptRow = kept.length > 0 ? <InfoRow label={o.kept.label} value={o.kept.value} lines={[kept.join(", "), o.kept.read(read)]} /> : null;

  // MExpired: a change asked for here, refused for want of the verification: nothing sent,
  // nothing assumed changed; reviewed again on its own page, or left.
  if (asked !== null && state.change.step === "refused" && UNVERIFIED.includes(state.change.code)) {
    const e = o.expired;
    const part = asked;
    return frame({
      footer: {
        actions: [
          {
            label: e.review,
            onPress: () => {
              setAsked(null);
              setOpen(part);
            },
            primary: true,
          },
          { label: e.back, onPress: () => setAsked(null) },
        ],
      },
      children: (
        <>
          <PageHeading title={e.title} lead={state.change.code === "verify_canceled" ? e.canceledLead : e.lead} activity={switchActivity(state, before)} />
          <RowGroup>
            <InfoRow label={o.rows[part]} value={e.value(setting[part])} lines={[e.line(read)]} />
          </RowGroup>
        </>
      ),
    });
  }

  // MOffLast: a reading failed since: each part as last read, its time, now unknown; none of it a
  // way to change anything until read again.
  if (offLast && open === null) {
    const l = o.offLast;
    const footerActions: ButtonProps[] = [...(change.action === undefined ? [] : [change.action]), { label: l.refresh, onPress: () => actions.load(), primary: true }, { label: l.change, onPress: () => undefined, disabled: true }];
    return frame({
      footer: { status: change.status, actions: footerActions },
      children: (
        <>
          {notices}
          <PageHeading title={l.title} lead={l.lead} activity={switchActivity(state, before)} />
          <View style={styles.blocks}>
            <RowGroup>
              {PARTS.map((part) => (
                <InfoRow key={part} label={o.rows[part]} value={l.value(setting[part])} lines={[l.line(read)]} />
              ))}
              {keptRow}
            </RowGroup>
            <Body>{l.note}</Body>
          </View>
        </>
      ),
    });
  }

  // A setting's own page (MC0–MC5): how it stands, then turning it on or off, verified first.
  const part: PartModel | undefined = open === null ? undefined : models.find((one) => one.key === open);
  if (open !== null && part !== undefined) {
    const on = setting[open];
    const page = o.pages[open][on ? "off" : "on"];
    const back = () => setOpen(null);
    const turn: ButtonProps = {
      label: on ? o.turnOff : o.turnOn,
      onPress: () => {
        setOpen(null);
        setAsked(open);
        return actions.set(open, !on);
      },
      primary: true,
      disabled: !free,
    };
    const f = o.fact;
    return frame({
      inner: page.title,
      up: back,
      footer: { status: change.status, actions: [{ label: o.cancel, onPress: back }, turn] },
      children: (
        <>
          {notices}
          <PageHeading title={page.title} lead={page.lead(host)} activity={switchActivity(state, before)} />
          <RowGroup>
            <InfoRow label={f.caption} value={f.value(o.rows[open], on)} lines={[last ? f.last(read) : f.current(read)]} />
            {/* On: how the Host says it stands (announced, routes published, linked), its own fact. */}
            {on ? <InfoRow label={part.fact.caption} value={part.fact.title} lines={part.fact.lines} /> : null}
            <InfoRow label={o.verification.caption} value={o.verification.title} lines={[o.verification.line]} />
          </RowGroup>
        </>
      ),
    });
  }

  // MA: each way in as this computer read it, with when (as last read, not confirmed, when read
  // before a change or a reading failed since); the address kept open apart.
  const footerActions = [...(change.action === undefined ? [] : [change.action]), ...(state.read === "not_verified" ? [verify] : [])];
  return frame({
    footer: footerActions.length === 0 && change.status === undefined ? undefined : { status: change.status, actions: footerActions },
    children: (
      <>
        {notices}
        <PageHeading title={o.title} lead={o.lead} activity={switchActivity(state, before)} />
        <View style={styles.blocks}>
          <RowGroup>
            {PARTS.map((one) => (
              <SettingRow key={one} label={o.rows[one]} detail={last ? o.row.last(setting[one], read) : o.row.current(setting[one], read)} onPress={() => setOpen(one)} />
            ))}
            {keptRow}
          </RowGroup>
          <Body>{o.independent}</Body>
        </View>
      </>
    ),
  });
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
});
