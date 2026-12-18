/**
 * Access on this Mac: remote access of this computer's Host in its application's own window
 * (KD-63 K5, log §118; Figma This Mac MA, MC0–MC5, MExpired, MCheck). Each way in, from outside
 * its network, devices on it and the relay service, is a row saying how it stands, with its
 * evidence, that opens its own page: what it is now, and turning it on or off, whoever is at this
 * computer verified first by the system, as for the window's other changes: no pairing with
 * itself, no second device, no command line. A change is written down, sent once, and read back by
 * its request when its answer was lost (never sent again). Failed, unknown and stale stay on the
 * main page. Checking a route from outside is another device's to do: this computer is the Host.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow } from "../../../../../../../components/controls/settings-rows";
import { ago } from "../../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../../i18n";
import type { RemoteSettingView, RemoteStatus } from "../../../../../../../protocol";
import type { AccessPart } from "../../../../../../../services/access/held-changes";
import type { SwitchState } from "../../../../../../../services/access/remote/access-switch";
import type { Observed } from "../../../../../../../services/connection/connection-view";
import { space } from "../../../../../../../theme";
import { partModels, type PartModel } from "../../remote/parts";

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
      return { notice, action: { label: u.action, onPress: () => void actions.checkOriginal(), primary: true, busy: change.checking ? u.busy : null } };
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

/** Routes the Host's settings keep open whatever remote access is (a public IP or EIP set as its
 * address): said on the list, managed apart from these switches. */
function keptOpen(state: SwitchState): readonly string[] {
  return (state.status?.entries ?? []).filter((entry) => !entry.switched && (entry.reach === "public" || entry.reach === "named")).map((entry) => entry.address);
}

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
  const when = (at: number) => ago(at, now, t.host.facts);
  const verify: ButtonProps = { label: o.verify, onPress: onVerify, primary: true };

  // Never read: not verified, no answer, or reading.
  if (state.setting === null) {
    const title = state.read === "not_verified" ? o.notVerified : state.read === "failed" ? o.unreadable(host) : o.reading;
    const lead = state.read === "not_verified" ? o.notVerifiedLead : o.lead;
    const footer = state.read === "not_verified" ? { actions: [verify] } : state.read === "failed" ? { actions: [{ label: o.tryAgain, onPress: () => void actions.load(), primary: true }] } : undefined;
    return frame({ footer, children: <PageHeading title={title} lead={lead} /> });
  }

  // A change applied here, and no reading begun after it shown yet: what is shown was read before
  // it (that reading's answer may have come after), so it is earlier evidence, never how the
  // setting stands since, and nothing is offered to change over it.
  const before = state.change.step === "done" && state.readOrder <= state.change.after;
  const setting: Observed<RemoteSettingView> = observed(state.setting, state.readAt, state.stale || before);
  const status: Observed<RemoteStatus> = observed(state.status, state.readAt, state.stale || before);
  const busy = state.change.step === "verifying" || state.change.step === "sending" || state.change.step === "unknown";
  const free = !busy && !before && !state.stale && state.read === "ready";
  const models = partModels({ r, host, setting, status, may: false, free, when, ask: () => undefined }, PARTS);
  const change = changeShown(state, r, host, actions, before, when);
  // As last read: a reading failed since (no answer, or the verification ended: then not readable
  // until whoever is here verifies, read again then; nothing said of any change sent).
  const stale = state.stale && state.readAt !== null ? (state.read === "not_verified" ? o.notVerifiedRead(host, when(state.readAt)) : o.stale(host, when(state.readAt))) : undefined;
  const notices = (
    <>
      {stale !== undefined ? <Notice>{stale}</Notice> : null}
      {change.notice !== undefined ? <Notice>{change.notice}</Notice> : null}
    </>
  );

  // A setting's own page: how it stands, then turning it on or off, verified first.
  const part: PartModel | undefined = open === null ? undefined : models.find((one) => one.key === open);
  if (open !== null && part !== undefined) {
    const on = state.setting[open];
    const page = o.pages[open][on ? "off" : "on"];
    const back = () => setOpen(null);
    const turn: ButtonProps = {
      label: on ? o.turnOff : o.turnOn,
      onPress: () => {
        setOpen(null);
        void actions.set(open, !on);
      },
      primary: !on,
      danger: on ? "confirm" : undefined,
      disabled: !free,
    };
    return frame({
      inner: page.title,
      up: back,
      footer: { status: change.status, actions: [{ label: o.cancel, onPress: back }, turn] },
      children: (
        <>
          {notices}
          <PageHeading title={page.title} lead={page.lead} />
          <View style={styles.blocks}>
            <FactCard fact={part.fact} />
            <FactCard fact={{ caption: o.verification.caption, title: o.verification.title, lines: [o.verification.line], tone: "inactive" }} />
            <Body>{page.line}</Body>
          </View>
        </>
      ),
    });
  }

  const kept = keptOpen(state);
  const footerActions = [...(change.action === undefined ? [] : [change.action]), ...(state.read === "not_verified" ? [verify] : [])];
  return frame({
    footer: footerActions.length === 0 && change.status === undefined ? undefined : { status: change.status, actions: footerActions },
    children: (
      <>
        {notices}
        <PageHeading title={o.title} lead={o.lead} />
        <View style={styles.blocks}>
          <RowGroup>
            {models.map((one) => (
              <SettingRow key={one.key} label={o.rows[one.key]} detail={one.summary} onPress={() => setOpen(one.key)} />
            ))}
            {kept.length > 0 ? <InfoRow label={o.kept.label} value={o.kept.value} lines={[kept.join(", "), ...(state.readAt === null ? [] : [o.kept.read(when(state.readAt))])]} /> : null}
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
