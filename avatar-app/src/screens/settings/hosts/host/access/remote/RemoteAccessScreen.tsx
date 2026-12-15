/**
 * A Host's remote access (Figma Access — Remote access, RA00–RA08, RA10, RA13–RA15; log §110):
 * one page whose title says where it stands, from the setting the Host confirmed, the change
 * under way or not known, and this device's own verification from outside, each fact with its
 * source and time. Turning it on asks first (RA01) and then checks the connection; turning it
 * off asks first (RA06), saying so when this very connection is a remote route. A change whose
 * answer was lost is read back, never sent again (RA07). Connection facts (RA14) are a view of
 * the page's own.
 *
 * What the Host says of its own network (routes published, or why none: CGNAT, a router that
 * answers no mapping protocol...) is a fact of the Host's, shown beside, never as reachability.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading, type FactModel } from "../../../../../../components/content/blocks";
import { Dialog } from "../../../../../../components/controls/dialog";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup } from "../../../../../../components/controls/settings-rows";
import { ago, dateTime } from "../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../i18n";
import type { RemoteStatus } from "../../../../../../protocol";
import type { Outside } from "../../../../../../services/access/remote/evidence";
import type { HostRemoteAccess, RemoteAccessState } from "../../../../../../services/access/remote/remote-access";
import type { ConnectionState } from "../../../../../../services/connection/connection-view";
import type { HostEntry } from "../../../../../../services/hosts/host-registry";
import { space } from "../../../../../../theme";

type Text = Messages["remote"];

/** What the page puts in its frame: `inner`, the title of a view of its own (RA14), and `up`,
 * back from it. */
export interface RemoteFrame {
  readonly inner?: string;
  readonly up?: () => void;
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

/** What a view shows. */
interface Shown {
  readonly title: string;
  readonly lead?: string;
  readonly notice?: string;
  readonly rows?: readonly { readonly label: string; readonly value: string; readonly lines?: readonly string[] }[];
  readonly cards?: readonly FactModel[];
  readonly note?: string;
  readonly status?: string;
  readonly actions?: readonly ButtonProps[];
}

interface Ctx {
  readonly r: Text;
  readonly host: string;
  readonly now: number;
  readonly state: RemoteAccessState;
  readonly remote: HostRemoteAccess;
  readonly when: (at: number) => string;
}

function networkName(kind: keyof Text["networks"], r: Text): string {
  return r.networks[kind];
}

/** The setting as a row: on or off, confirmed by the Host when (RA00, RA03). */
function settingRow(c: Ctx, long = false): { label: string; value: string; lines: string[] } {
  const { r, host, state, when } = c;
  const label = long ? r.setting.long : r.setting.caption;
  if (state.setting.freshness === "unknown") return { label, value: r.reading, lines: [] };
  const { value, at } = state.setting;
  const said = value.enabled ? r.setting.onConfirmed(host) : r.setting.offConfirmed(host);
  const lines = state.setting.freshness === "current" ? [r.setting.hostSetting(when(at))] : [r.stale(host, dateTime(new Date(at).toISOString()))];
  return { label, value: long ? said : value.enabled ? r.setting.on : r.setting.off, lines: long ? lines : [r.setting.confirmed(host, when(at))] };
}

/** What the Host says of its own network while remote access is on: routes published, or why
 * none, read when. */
function hostNetwork(c: Ctx): FactModel | null {
  const { r, state, when } = c;
  if (state.status.freshness === "unknown" || state.status.value.state === "off") return null;
  const status: RemoteStatus = state.status.value;
  const n = r.hostNetwork;
  const lines: string[] = [];
  if (status.reason !== null) lines.push(n.reasons[status.reason]);
  if (status.routes.length > 0) lines.push(n.routes(status.routes.join(", ")));
  if (status.checked_at !== null) lines.push(n.readAt(when(Date.parse(status.checked_at))));
  const tone = status.state === "candidate" ? "running" : status.state === "unavailable" ? "failed" : status.state === "off" ? "inactive" : "waiting";
  return { caption: n.caption, title: n.states[status.state], lines, tone, testID: "remote-host-network" };
}

/** This device's last verification from outside, as a row (RA03, RA05, RA13, RA14). */
function verificationRow(c: Ctx, outside: Outside): { label: string; value: string; lines: string[] } {
  const { r, when } = c;
  if (outside.state === "unknown") {
    const last = outside.last;
    return { label: r.verified.last, value: r.checking.notYet, lines: last === null ? [r.cannotConfirm.never] : [r.cannotConfirm.lastChecked(when(last.at)), r.notOutside] };
  }
  const { evidence } = outside;
  const value = r.verified.value(evidence.device, networkName(evidence.network, r), when(evidence.at));
  if (outside.state === "verified") return { label: r.verified.last, value, lines: [r.verified.by(when(evidence.at))] };
  if (outside.state === "failed") return { label: r.verified.last, value: r.failed.value, lines: [r.cannotConfirm.lastChecked(when(evidence.at))] };
  return { label: r.verified.last, value, lines: [r.notResponding.history] };
}

/** Why the last check proves nothing, or could not be made. */
function checkNotice(c: Ctx): string | undefined {
  const { r, host, state } = c;
  const check = state.check;
  if (check.step === "unavailable") return check.why === "not_here" ? r.notHere : r.noRoutes(host);
  if (check.step === "storage") return r.storage;
  if (check.step === "done" && check.changed) return r.networkChanged;
  if (check.step === "done" && check.network !== "cellular" && check.results.some((one) => one.reached)) return r.notOutside;
  return undefined;
}

/** What a refusal says. */
function refusal(c: Ctx, code: string): string {
  const { r, host } = c;
  if (code === "held") return r.refusal.held(host);
  if (code === "storage") return r.refusal.storage;
  if (code === "not_read") return r.refusal.notRead(host);
  if (code === "revision_conflict") return r.refusal.conflict(host);
  return r.refusal.other(host, code);
}

function Page({ shown, frame, up }: { readonly shown: Shown; readonly frame: (props: RemoteFrame) => ReactNode; readonly up?: () => void }) {
  const rows = shown.rows ?? [];
  return frame({
    inner: up === undefined ? undefined : shown.title,
    up,
    footer: shown.actions === undefined && shown.status === undefined ? undefined : { status: shown.status, actions: shown.actions ?? [] },
    children: (
      <>
        {shown.notice !== undefined ? <Notice>{shown.notice}</Notice> : null}
        <PageHeading title={shown.title} lead={shown.lead} />
        <View style={styles.blocks}>
          {rows.length > 0 ? (
            <RowGroup>
              {rows.map((row) => (
                <InfoRow key={row.label} label={row.label} value={row.value} lines={row.lines} />
              ))}
            </RowGroup>
          ) : null}
          {(shown.cards ?? []).map((card) => (
            <FactCard key={card.caption} fact={card} />
          ))}
          {shown.note !== undefined ? <Body>{shown.note}</Body> : null}
        </View>
      </>
    ),
  });
}

/** RA14: every fact with its source and time, apart from where the page stands. */
function factsPage(c: Ctx, entry: HostEntry, connection: ConnectionState, outside: Outside): Shown {
  const { r, host, state } = c;
  const f = r.facts;
  const route = connection.route;
  const current =
    connection.link.state === "reachable" && route !== null
      ? { label: f.current, value: f.connected(f.routes[route.kind], networkName(route.network, r)), lines: connection.link.checkedAt === null ? [] : [r.cannotConfirm.lastChecked(c.when(connection.link.checkedAt))] }
      : { label: f.current, value: f.notConnected, lines: [r.cannotConfirm.noFresh] };
  const check = state.check;
  const results = check.step === "done" ? [{ label: f.results, value: `${networkName(check.network, r)} · ${c.when(check.at)}`, lines: check.results.map((one) => (one.reached ? f.reached(one.route) : f.missed(one.route, one.problem))) }] : [];
  const network = hostNetwork(c);
  return {
    title: f.title,
    lead: f.lead,
    notice: checkNotice(c),
    rows: [
      settingRow(c, true),
      verificationRow(c, outside),
      current,
      ...results,
      { label: f.identity, value: `${host} · ${entry.identity.hostId ?? ""}`, lines: [f.identityLine] },
    ],
    cards: network === null ? [] : [network],
    note: f.note(host),
    actions: [{ label: f.check, onPress: () => void c.remote.check(), primary: true, busy: check.step === "checking" ? r.checking.busy : null }],
  };
}

/** Where the page stands now, its title the state's (RA00–RA08, RA10, RA13, RA15). */
function mainPage(c: Ctx, connection: ConnectionState, outside: Outside, ask: (dialog: "enable" | "disable") => void, openFacts: () => void): Shown {
  const { r, host, state, remote } = c;
  const change = state.change;
  const setting = state.setting;
  const network = hostNetwork(c);
  const cards = network === null ? [] : [network];
  const check = state.check;
  const checkAction = (label: string, primary = true): ButtonProps => ({ label, onPress: () => void remote.check(), primary, busy: check.step === "checking" ? r.checking.busy : null });
  const details: ButtonProps = { label: r.verified.details, onPress: openFacts };

  // RA15: sent, not answered yet.
  if (change.step === "sending") {
    const g = r.changing;
    return { title: g.title, lead: g.lead(host), rows: [{ label: r.setting.long, value: g.waiting, lines: [g.notConfirmed] }], note: g.note, status: g.checking, actions: [] };
  }
  // RA07: sent, no answer; read back by its request, never sent again.
  if (change.step === "unknown") {
    const u = r.unknown;
    return {
      title: u.title,
      lead: u.lead(host),
      notice: change.unread ? u.unread(host) : undefined,
      cards: [{ caption: u.tag, title: change.held.enabled ? u.valueOn : u.valueOff, tone: "waiting", lines: [u.reading(host)], testID: "remote-unknown" }],
      note: u.note,
      actions: [{ label: u.action, onPress: () => void remote.checkOriginal(), primary: true, busy: change.checking ? u.busy : null }],
    };
  }
  // RA10: this device may not change it.
  if (change.step === "refused" && change.code === "forbidden") {
    const p = r.permission;
    return { title: p.title, lead: p.lead(host), rows: [settingRow(c)], note: p.note };
  }
  const notice = change.step === "refused" ? refusal(c, change.code) : change.step === "not_applied" ? r.unknown.notApplied(host) : change.step === "untold" ? r.unknown.untold(host) : checkNotice(c);

  if (state.load === "forbidden") {
    const p = r.permission;
    return { title: p.title, lead: p.lead(host), note: p.note };
  }
  if (setting.freshness === "unknown") {
    const failed = state.load === "unreadable";
    return {
      title: r.page,
      lead: failed ? r.unreadable(host, state.problem) : r.lead(host),
      status: failed ? undefined : r.reading,
      actions: failed ? [{ label: r.tryAgain, onPress: () => void remote.load(), primary: true }] : [],
    };
  }
  const stale = setting.freshness !== "current";

  // View only (RA00 paired view-only): a device that does not manage other devices.
  if (!remote.mayChange) {
    const v = r.viewOnly;
    return {
      title: r.page,
      lead: v.only(host),
      notice,
      cards: [{ caption: v.tag, title: setting.value.enabled ? v.on : v.off, tone: "inactive", lines: [v.line(host)] }, ...cards],
      actions: setting.value.enabled ? [checkAction(r.checking.action, false), details] : [],
    };
  }

  // Off: RA08 just after it was turned off here, else RA00.
  if (!setting.value.enabled) {
    const turnedOff = change.step === "done" && !change.enabled;
    const enable: ButtonProps = { label: r.enable, onPress: () => ask("enable"), primary: true, disabled: stale };
    if (turnedOff) return { title: r.off.title, lead: r.off.lead(host), notice, rows: [settingRow(c)], note: r.off.note, actions: [enable] };
    return { title: r.page, lead: r.lead(host), notice, rows: [settingRow(c)], cards: [{ caption: r.local.title, title: r.local.title, lines: [r.local.line] }], actions: [enable] };
  }

  const turnOff: ButtonProps = { label: r.verified.turnOff, onPress: () => ask("disable"), danger: "quiet", disabled: stale };
  // RA05: the Host answers no route now; what this device verified before is history only.
  if (connection.link.state === "unreachable") {
    const n = r.notResponding;
    const last = outside.state === "unknown" ? { label: n.last, value: n.none, lines: [] } : { label: n.last, value: n.verifiedAgo(outside.evidence.device, c.when(outside.evidence.at)), lines: [n.history] };
    return { title: n.title, lead: n.lead(host), notice, rows: [last], note: n.note(host), actions: [checkAction(r.checking.action)] };
  }
  // RA02: being checked.
  if (check.step === "checking") {
    const k = r.checking;
    return {
      title: k.title,
      lead: k.lead,
      rows: [
        { label: r.setting.long, value: r.setting.onConfirmed(host), lines: [k.inProgress] },
        { label: k.external, value: k.trying, lines: [k.pending] },
      ],
      cards,
      note: k.note,
      status: k.busy,
      actions: [],
    };
  }
  // RA03: verified from outside, by this device, on the network and at the time shown.
  if (outside.state === "verified") {
    const v = r.verified;
    return { title: v.title, lead: v.lead(host), notice, rows: [settingRow(c, true), verificationRow(c, outside)], cards, note: v.note(host), actions: [turnOff, details] };
  }
  // RA04: the latest check from outside reached no route.
  if (outside.state === "failed") {
    const f = r.failed;
    return {
      title: f.title,
      lead: f.lead(host),
      notice,
      cards: [{ caption: f.tag, title: f.value, tone: "failed", lines: [r.cannotConfirm.lastChecked(c.when(outside.evidence.at))] }, ...cards],
      note: f.note(host),
      actions: [turnOff, { label: f.details, onPress: openFacts }, checkAction(f.again)],
    };
  }
  // RA02 before any check from outside; RA13 once one was made that no longer says anything now.
  if (outside.state === "unknown" && outside.last === null) {
    const k = r.checking;
    return {
      title: k.title,
      lead: k.lead,
      notice,
      rows: [settingRow(c, true), { label: k.external, value: k.notYet, lines: [] }],
      cards,
      note: k.note,
      actions: [turnOff, checkAction(k.action)],
    };
  }
  const m = r.cannotConfirm;
  return {
    title: m.title,
    lead: m.lead,
    notice,
    rows: [settingRow(c, true), verificationRow(c, outside), { label: m.current, value: m.unknown, lines: [m.noFresh] }],
    cards,
    note: m.note,
    actions: [turnOff, details, checkAction(m.again)],
  };
}

export function RemoteAccessScreen({
  entry,
  state,
  remote,
  connection,
  now,
  frame,
}: {
  readonly entry: HostEntry;
  readonly state: RemoteAccessState;
  readonly remote: HostRemoteAccess;
  /** This Host's connection, as its supervisor has it (RA05, RA06, RA14). */
  readonly connection: ConnectionState;
  readonly now: number;
  readonly frame: (props: RemoteFrame) => ReactNode;
}) {
  const t = useText();
  const r = t.remote;
  const host = entry.name;
  const [facts, setFacts] = useState(false);
  const [dialog, setDialog] = useState<"enable" | "disable" | null>(null);
  const when = (at: number) => ago(at, now, t.host.facts);
  const c: Ctx = { r, host, now, state, remote, when };
  const outside = remote.outside(now);

  const enable = async () => {
    setDialog(null);
    await remote.change(true);
    remote.checkWhenRead(); // RA01's "& check": once the Host has read its network for it
  };
  const disable = () => {
    setDialog(null);
    void remote.change(false);
  };
  // RA06: this very connection is a remote route: it may close before the answer comes.
  const overRemote = connection.route?.kind === "remote";

  const shown = facts ? factsPage(c, entry, connection, outside) : mainPage(c, connection, outside, setDialog, () => setFacts(true));
  return (
    <>
      <Page shown={shown} frame={frame} up={facts ? () => setFacts(false) : undefined} />
      <Dialog
        visible={dialog === "enable"}
        title={r.enableDialog.title}
        lead={r.enableDialog.lead(host)}
        onCancel={{ label: r.enableDialog.cancel, onPress: () => setDialog(null) }}
        actions={[{ label: r.enableDialog.confirm, onPress: () => void enable(), primary: true }]}
      >
        <RowGroup>
          <InfoRow label={r.enableDialog.method} value={r.enableDialog.methodValue} lines={[r.enableDialog.methodLine]} />
          <InfoRow label={r.enableDialog.transport} value={r.enableDialog.transportValue} lines={[r.enableDialog.transportLine]} />
        </RowGroup>
        <Body>{r.enableDialog.note(host)}</Body>
      </Dialog>
      <Dialog
        visible={dialog === "disable"}
        title={r.turnOffDialog.title}
        lead={r.turnOffDialog.lead(host)}
        onCancel={{ label: r.turnOffDialog.keep, onPress: () => setDialog(null) }}
        actions={[{ label: r.turnOffDialog.confirm, onPress: disable, danger: "confirm" }]}
      >
        {overRemote ? <FactCard fact={{ caption: r.turnOffDialog.using, title: r.turnOffDialog.using, lines: [r.turnOffDialog.usingLine], tone: "waiting" }} /> : null}
        <Body>{r.turnOffDialog.restore(host)}</Body>
      </Dialog>
    </>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
});
