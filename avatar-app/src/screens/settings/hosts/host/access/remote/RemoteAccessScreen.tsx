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
 *
 * The other ways in, devices on the Host's network and the encrypted relay (KD-63, log §116;
 * pending the new design's review), are switches of the same setting: each asks first, and is
 * changed and read back as one change, the others kept as read. Being announced or linked is the
 * Host's word, never a connection a device made.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading, SectionCaption, type FactModel } from "../../../../../../components/content/blocks";
import { Dialog } from "../../../../../../components/controls/dialog";
import { Button, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup } from "../../../../../../components/controls/settings-rows";
import { ago } from "../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../i18n";
import type { RemoteStatus } from "../../../../../../protocol";
import type { AccessPart } from "../../../../../../services/access/held-changes";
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

/** A way in besides from outside, as a card and the action that switches it. */
interface PartModel {
  readonly key: string;
  readonly fact: FactModel;
  readonly action?: ButtonProps;
}

/** A dialog the page asks before a change: from outside (`enable`, `disable`), or a part. */
type Asked = "enable" | "disable" | "nearbyOn" | "nearbyOff" | "relayOn" | "relayOff";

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
  /** The other ways in, under their caption. */
  readonly parts?: { readonly caption: string; readonly models: readonly PartModel[] };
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

/** The setting as a row: on or off, confirmed by the Host when (RA00, RA03); read before and
 * not since, said so in either form, with when. */
function settingRow(c: Ctx, long = false): { label: string; value: string; lines: string[] } {
  const { r, host, state, when } = c;
  const label = long ? r.setting.long : r.setting.caption;
  if (state.setting.freshness === "unknown") return { label, value: r.reading, lines: [] };
  const { value, at } = state.setting;
  const said = value.outside ? r.setting.onConfirmed(host) : r.setting.offConfirmed(host);
  if (state.setting.freshness !== "current") return { label, value: long ? said : value.outside ? r.setting.on : r.setting.off, lines: [r.setting.lastConfirmed(host, when(at))] };
  return { label, value: long ? said : value.outside ? r.setting.on : r.setting.off, lines: [long ? r.setting.hostSetting(when(at)) : r.setting.confirmed(host, when(at))] };
}

/** The Host's routes as its status names them, each with its source and what it reaches;
 * `which`: those the Host's settings keep open (whatever remote access is), or all. */
function entryLines(c: Ctx, which: "kept" | "all"): string[] {
  const { r, state } = c;
  if (state.status.freshness === "unknown") return [];
  const e = r.entries;
  return state.status.value.entries
    .filter((entry) => which === "all" || (!entry.switched && (entry.reach === "public" || entry.reach === "named")))
    .map((entry) => e.line(entry.address, e.sources[entry.source], e.reach[entry.reach]));
}

/** RA00, RA06, RA08: routes from outside the Host's settings keep open while remote access is
 * off, so that off is never said of every way in. */
function keptOpen(c: Ctx): FactModel | null {
  const lines = entryLines(c, "kept");
  if (lines.length === 0) return null;
  const { r, host, state, when } = c;
  // When this device had the Host's word: confirmed now, or last answered and not current.
  const at = state.status.freshness === "unknown" ? null : state.status.at;
  const read = at === null ? [] : [state.status.freshness === "current" ? r.setting.confirmed(host, when(at)) : r.hostNetwork.received(host, when(at))];
  return { caption: r.entries.caption(host), title: r.entries.sources.configured, lines: [...lines, r.entries.offOpen(host), ...read], tone: "running", testID: "remote-kept-open" };
}

/** What the Host says of its own network while remote access is on: each route with its
 * source, or why none; when the Host read its network (its own time, when it says it), and,
 * not current, when this device last had its answer: two times, each named for its source. */
function hostNetwork(c: Ctx): FactModel | null {
  const { r, host, state, when } = c;
  if (state.status.freshness === "unknown" || state.status.value.state === "off") return null;
  const status: RemoteStatus = state.status.value;
  const n = r.hostNetwork;
  const lines: string[] = [];
  if (status.reason !== null) lines.push(n.reasons[status.reason]);
  lines.push(...entryLines(c, "all"));
  if (status.checked_at !== null) lines.push(n.readAt(when(Date.parse(status.checked_at))));
  if (state.status.freshness !== "current") lines.push(n.received(host, when(state.status.at)));
  const stale = state.status.freshness !== "current";
  const tone = stale ? "inactive" : status.state === "candidate" ? "running" : status.state === "unavailable" ? "failed" : "waiting";
  return { caption: n.caption, title: n.states[status.state], lines, tone, testID: "remote-host-network" };
}

/** This device's latest success from outside and its latest failure, each its own row: a
 * failure never shown as a success, nor a success inferred (RA05, RA14). */
function historyRows(c: Ctx): { label: string; value: string; lines: string[] }[] {
  const { r, remote, when } = c;
  const { reached, failed } = remote.history();
  const h = r.history;
  return [
    reached === null ? { label: h.reached, value: h.none, lines: [] } : { label: h.reached, value: r.verified.value(reached.device, networkName(reached.network, r), when(reached.at)), lines: [r.notResponding.history] },
    ...(failed === null ? [] : [{ label: h.failed, value: h.failedValue(failed.device, networkName(failed.network, r), when(failed.at)), lines: [] }]),
  ];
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

/** The other ways in, each a card of the Host's word and, for a device that may change it, the
 * action that switches it (asked first; none while the setting is not current or a change is
 * under way). */
function partModels(c: Ctx, ask: (dialog: Asked) => void): PartModel[] {
  const { r, state, remote } = c;
  if (state.setting.freshness === "unknown") return [];
  const p = r.parts;
  const value = state.setting.value;
  const status = state.status.freshness === "unknown" ? null : state.status.value;
  const busy = state.change.step === "sending" || state.change.step === "unknown";
  const free = remote.mayChange && !busy && state.setting.freshness === "current";
  const action = (on: boolean, dialog: Asked): ButtonProps | undefined =>
    !remote.mayChange ? undefined : { label: on ? p.turnOff : p.turnOn, onPress: () => ask(dialog), danger: on ? "quiet" : undefined, disabled: !free };

  const nearby = status?.nearby;
  const nearbyTitle = !value.nearby
    ? p.off
    : nearby === undefined
      ? p.on
      : nearby.state === "announced" && nearby.name !== null
        ? p.nearby.announced(nearby.name)
        : nearby.state === "unavailable"
          ? p.nearby.unavailable
          : p.nearby.unannounced;
  const nearbyLines = [...(value.nearby && nearby?.reason ? [p.nearby.reasons[nearby.reason]] : []), p.nearby.note];

  const relay = status?.relay;
  const relayTitle = !value.relay ? p.off : relay === undefined ? p.on : p.relay.states[relay.state];
  const relayLines = [
    ...(relay?.service ? [p.relay.service(relay.service)] : []),
    ...(value.relay && relay?.problem ? [p.relay.problem(relay.problem)] : []),
    p.relay.note,
    ...(relay?.state === "unconfigured" || relay?.service === null ? [p.relay.setup] : []),
  ];
  const tone = (on: boolean, good: boolean) => (!on ? "inactive" : good ? "running" : "waiting");
  return [
    {
      key: "nearby",
      fact: { caption: p.nearby.label, title: nearbyTitle, lines: nearbyLines, tone: tone(value.nearby, nearby?.state === "announced"), testID: "remote-part-nearby" },
      action: action(value.nearby, value.nearby ? "nearbyOff" : "nearbyOn"),
    },
    {
      key: "relay",
      fact: { caption: p.relay.label, title: relayTitle, lines: relayLines, tone: tone(value.relay, relay?.state === "linked"), testID: "remote-part-relay" },
      action: action(value.relay, value.relay ? "relayOff" : "relayOn"),
    },
  ];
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
          {shown.parts !== undefined && shown.parts.models.length > 0 ? <SectionCaption>{shown.parts.caption}</SectionCaption> : null}
          {(shown.parts?.models ?? []).map((part) => (
            <View key={part.key} style={styles.part}>
              <FactCard fact={part.fact} />
              {part.action !== undefined ? <Button {...part.action} /> : null}
            </View>
          ))}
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
  const network = hostNetwork(c) ?? keptOpen(c);
  return {
    title: f.title,
    lead: f.lead,
    notice: checkNotice(c),
    rows: [
      settingRow(c, true),
      ...(outside.state === "verified" ? [verificationRow(c, outside)] : []),
      ...historyRows(c),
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
function mainPage(c: Ctx, connection: ConnectionState, outside: Outside, ask: (dialog: Asked) => void, openFacts: () => void): Shown {
  const { r, host, state, remote } = c;
  const change = state.change;
  const setting = state.setting;
  const network = hostNetwork(c);
  const kept = keptOpen(c);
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
      cards: [{ caption: u.tag, title: u.value(r.parts.names[change.held.what], change.held.access[change.held.what]), tone: "waiting", lines: [u.reading(host)], testID: "remote-unknown" }],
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
  // Read before and not since: shown as last confirmed, and changing it waits for a reading.
  const stale = setting.freshness !== "current";
  const why = stale ? r.staleAction(host) : undefined;
  const offCards = kept === null ? [] : [kept];

  // View only (RA00 paired view-only): a device that does not manage other devices.
  if (!remote.mayChange) {
    const v = r.viewOnly;
    const line = stale ? r.setting.lastConfirmed(host, c.when(setting.at)) : v.line(host);
    return {
      title: r.page,
      lead: v.only(host),
      notice,
      cards: [{ caption: v.tag, title: setting.value.outside ? v.on : v.off, tone: "inactive", lines: [line] }, ...(setting.value.outside ? cards : offCards)],
      actions: setting.value.outside ? [checkAction(r.checking.action, false), details] : [],
    };
  }

  // Off: RA08 just after it was turned off here, else RA00; a route the Host's settings keep
  // open is said, never "off" of every way in.
  if (!setting.value.outside) {
    const turnedOff = change.step === "done" && change.what === "outside" && !change.access.outside;
    const enable: ButtonProps = { label: r.enable, onPress: () => ask("enable"), primary: true, disabled: stale };
    if (turnedOff) return { title: r.off.title, lead: r.off.lead(host), notice, rows: [settingRow(c)], cards: offCards, note: r.off.note, status: why, actions: [enable] };
    const local = { caption: r.local.title, title: r.local.title, lines: [r.local.line] };
    return { title: r.page, lead: r.lead(host), notice, rows: [settingRow(c)], cards: [...offCards, local], status: why, actions: [enable] };
  }

  const turnOff: ButtonProps = { label: r.verified.turnOff, onPress: () => ask("disable"), danger: "quiet", disabled: stale };
  // RA05: the Host answers no route now; this device's latest success and latest failure from
  // outside are history only, each its own.
  if (connection.link.state === "unreachable") {
    const n = r.notResponding;
    return { title: n.title, lead: n.lead(host), notice, rows: [settingRow(c, true), ...historyRows(c)], cards, note: n.note(host), status: why, actions: [checkAction(r.checking.action)] };
  }
  // RA02: being checked.
  if (check.step === "checking") {
    const k = r.checking;
    return {
      title: k.title,
      lead: k.lead,
      // The setting as its own evidence says (stale or not), the check's progress apart.
      rows: [settingRow(c, true), { label: k.external, value: k.trying, lines: [k.inProgress, k.pending] }],
      cards,
      note: k.note,
      status: k.busy,
      actions: [],
    };
  }
  // RA03: verified from outside, by this device, on the network and at the time shown.
  if (outside.state === "verified") {
    const v = r.verified;
    return { title: v.title, lead: v.lead(host), notice, rows: [settingRow(c, true), verificationRow(c, outside)], cards, note: v.note(host), status: why, actions: [turnOff, details] };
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
      status: why,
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
      status: why,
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
    status: why,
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
  const [dialog, setDialog] = useState<Asked | null>(null);
  const when = (at: number) => ago(at, now, t.host.facts);
  const c: Ctx = { r, host, now, state, remote, when };
  const outside = remote.outside(now);

  const enable = async () => {
    setDialog(null);
    await remote.change("outside", true);
    remote.checkWhenRead(); // RA01's "& check": once the Host has read its network for it
  };
  const disable = () => {
    setDialog(null);
    void remote.change("outside", false);
  };
  const part = (what: AccessPart, on: boolean) => {
    setDialog(null);
    void remote.change(what, on);
  };
  // RA06: this very connection is a remote route: it may close before the answer comes; routes
  // the Host's settings keep open stay so.
  const overRemote = connection.route?.kind === "remote";
  const stays = state.status.freshness === "unknown" ? [] : state.status.value.entries.filter((one) => !one.switched && (one.reach === "public" || one.reach === "named")).map((one) => one.address);

  const main = facts ? null : mainPage(c, connection, outside, setDialog, () => setFacts(true));
  const shown = main === null ? factsPage(c, entry, connection, outside) : { ...main, parts: { caption: r.parts.caption, models: partModels(c, setDialog) } };
  const partDialogs: readonly { readonly asked: Asked; readonly what: AccessPart; readonly on: boolean; readonly text: Text["partDialog"]["nearbyOn"]; readonly danger: boolean }[] = [
    { asked: "nearbyOn", what: "nearby", on: true, text: r.partDialog.nearbyOn, danger: false },
    { asked: "nearbyOff", what: "nearby", on: false, text: r.partDialog.nearbyOff, danger: true },
    { asked: "relayOn", what: "relay", on: true, text: r.partDialog.relayOn, danger: false },
    { asked: "relayOff", what: "relay", on: false, text: r.partDialog.relayOff, danger: true },
  ];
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
        {stays.length > 0 ? <Body>{r.entries.turnOffKeeps(host, stays.join(", "))}</Body> : null}
        <Body>{r.turnOffDialog.restore(host)}</Body>
      </Dialog>
      {partDialogs.map((one) => (
        <Dialog
          key={one.asked}
          visible={dialog === one.asked}
          title={one.text.title}
          lead={one.text.lead(host)}
          onCancel={{ label: r.partDialog.cancel, onPress: () => setDialog(null) }}
          actions={[{ label: one.text.confirm, onPress: () => part(one.what, one.on), ...(one.danger ? { danger: "confirm" as const } : { primary: true }) }]}
        >
          <Body>{one.text.line}</Body>
        </Dialog>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
  part: { gap: space.sm },
});
