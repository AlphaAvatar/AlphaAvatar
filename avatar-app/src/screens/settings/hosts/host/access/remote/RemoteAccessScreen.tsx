/**
 * A Host's remote access as this device reads it (log §110): read only, whatever this device
 * holds. Remote access is changed by the Host's own user alone, on its own computer; here the
 * setting the Host confirmed and how it stands are shown, each fact with its source and time, with
 * this device's own verification from outside, which it checks by itself. Connection facts (RA14)
 * are a view of the page's own.
 *
 * What the Host says of its own network (routes published, or why none: CGNAT, a router that
 * answers no mapping protocol...) is a fact of the Host's, shown beside, never as reachability.
 *
 * The other ways in, devices on the Host's network and the encrypted relay (KD-63, log §116), are
 * parts of the same setting, each shown as read with its evidence. Being announced or linked is
 * the Host's word, never a connection a device made.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading, type FactModel } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow } from "../../../../../../components/controls/settings-rows";
import { ago } from "../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../i18n";
import type { RemoteStatus } from "../../../../../../protocol";
import type { Outside } from "../../../../../../services/hosts/host/access/remote/evidence";
import type { HostRemoteAccess, RemoteAccessState } from "../../../../../../services/hosts/host/access/remote/remote-access";
import type { ConnectionState } from "../../../../../../services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../../../../../services/hosts/host-registry";
import { space } from "../../../../../../theme";
import { asOfSetting, partModels } from "./parts";

type Text = Messages["remote"];

/** What the page puts in its frame: `inner`, the title of a view of its own (RA14), and `up`,
 * back from it. */
export interface RemoteFrame {
  /** The view's own title (Remote access itself included: Access is the page above it). */
  readonly inner?: string;
  readonly up?: () => void;
  /** The view `up` returns to, when one of the page's own (its title, for the path); none: Access. */
  readonly parent?: string;
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

/** The page's views: where it stands, its connection facts (R4), the other ways in (A0), and a
 * part's own page (AY; AR, ARx, ARy). */
export type RemoteView = "main" | "facts" | "other" | "nearby" | "relay";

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
  /** Ways on, each a row opening its own view (R0's Connection facts and Other ways to connect). */
  readonly nav?: readonly { readonly label: string; readonly detail: string; readonly onPress: () => void }[];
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

function Page({ shown, frame, up, parent }: { readonly shown: Shown; readonly frame: (props: RemoteFrame) => ReactNode; readonly up?: () => void; readonly parent?: string }) {
  const rows = shown.rows ?? [];
  return frame({
    inner: shown.title,
    up,
    parent,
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
          {(shown.nav ?? []).length > 0 ? (
            <RowGroup>
              {(shown.nav ?? []).map((row) => (
                <SettingRow key={row.label} label={row.label} detail={row.detail} onPress={row.onPress} />
              ))}
            </RowGroup>
          ) : null}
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
    actions: [{ label: f.check, onPress: () => c.remote.check(), primary: true, busy: check.step === "checking" ? r.checking.busy : null }],
  };
}

/** Where the page stands now: no access to read it (RA10), not read yet or not readable, else the
 * setting as the Host confirmed it (as last confirmed, with when, once a reading failed), what the
 * Host says of its network beside it, and why a check from here proves nothing, where it does not. */
function mainPage(c: Ctx): Shown {
  const { r, host, state, remote } = c;
  const setting = state.setting;
  const check = state.check;
  // No access at all (the credential refused, reading included): said before anything else.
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
      actions: failed ? [{ label: r.tryAgain, onPress: () => remote.load(), primary: true }] : [],
    };
  }
  const v = r.viewOnly;
  const stale = setting.freshness !== "current";
  const line = stale ? r.setting.lastConfirmed(host, c.when(setting.at)) : v.line(host);
  const network = hostNetwork(c);
  const kept = keptOpen(c);
  const beside = setting.value.outside ? (network === null ? [] : [network]) : kept === null ? [] : [kept];
  return {
    title: r.page,
    lead: v.only(host),
    notice: checkNotice(c),
    cards: [{ caption: v.tag, title: setting.value.outside ? v.on : v.off, tone: "inactive", lines: [line], testID: "remote-setting" }, ...beside],
    actions: setting.value.outside ? [{ label: r.checking.action, onPress: () => remote.check(), busy: check.step === "checking" ? r.checking.busy : null }] : [],
  };
}

/** A0 (Figma 5989:116722): the other ways in, each a row saying how it stands (as read, with its
 * evidence), opening its own page; this device's own relay use for the Host, apart. */
function otherPage(c: Ctx, open: (view: RemoteView) => void, onRelayUse: (() => void) | undefined, relayUse: string): Shown {
  const { r, host, state, when } = c;
  const v = r.views;
  const [nearby, relay] = state.load === "loading" ? [] : partModels({ r, host, setting: state.setting, status: asOfSetting(state.setting, state.status), may: false, free: false, when, ask: () => undefined }, ["nearby", "relay"]);
  const nearbyOpen = () => open("nearby");
  return {
    title: v.other,
    lead: v.otherLead(host),
    nav: [
      ...(nearby === undefined ? [] : [{ label: v.nearby, detail: nearby.summary, onPress: nearbyOpen }]),
      ...(relay === undefined ? [] : [{ label: v.relay(host), detail: relay.summary, onPress: () => open("relay") }]),
      ...(onRelayUse === undefined ? [] : [{ label: v.relayUse, detail: relayUse, onPress: onRelayUse }]),
    ],
  };
}

/** AY, AR, ARx, ARy (Figma 5989:116841, 117083, 117190, 117150): a part's own page, how it stands
 * as read with its evidence, read again where that is not current. */
function partPage(c: Ctx, what: "nearby" | "relay"): Shown {
  const { r, host, state, remote, when } = c;
  const v = r.views;
  const model = state.load === "loading" ? undefined : partModels({ r, host, setting: state.setting, status: asOfSetting(state.setting, state.status), may: false, free: false, when, ask: () => undefined }, [what])[0];
  const cards = model === undefined ? [] : [model.fact];
  const name = what === "nearby" ? v.nearby : v.relay(host);
  const { setting, status } = state;
  const on = setting.freshness !== "unknown" && setting.value[what];
  // Its lead says the setting and the Host's report on the service apart, each as it stands with
  // its own source and time: the setting confirmed (off said so), as last read with when, or not
  // read; the report current (how the service runs, the Host says), as last read with its own
  // time and what it said then, or not confirmed yet. Its title is how the service runs only once
  // both are current; else its name.
  const nearby = status.freshness === "unknown" ? null : status.value.nearby;
  const relay = status.freshness === "unknown" ? null : status.value.relay;
  const runs = what === "nearby" ? (nearby?.state ?? "off") : (relay?.state ?? "off");
  const reported = what === "nearby" ? v.reportedNearby[nearby?.state ?? "off"] : v.reportedRelay[relay?.state ?? "off"];
  // The Host saves a setting first and applies it after; its report says the revision it has fully
  // applied, its services as they run. One from before the setting shown never says how it runs
  // since; one for it, the service off, says it stopped; the service still running under it is
  // said as unlike the setting, never taken for its being applied.
  const before = setting.freshness !== "unknown" && status.freshness !== "unknown" && status.value.revision < setting.value.revision;
  const running = runs !== "off";
  const lines: string[] = [];
  if (setting.freshness === "unknown") lines.push(v.settingNotRead);
  else if (setting.freshness === "last_seen") lines.push(v.settingLastRead(when(setting.at)));
  else if (!on) lines.push(v.settingOff[what](host));
  if (status.freshness === "unknown") lines.push(v.serviceNotKnown(host));
  else if (status.freshness === "last_seen") lines.push(v.serviceLastRead(host, when(status.at), reported));
  else if (before) lines.push(v.serviceBefore(host, reported));
  else if (!on && setting.freshness === "current") lines.push(running ? v.serviceUnlike(host, reported) : v.serviceStopped);
  let title = name;
  let settling = false;
  if (on && setting.freshness === "current" && status.freshness === "current" && !before) {
    if (what === "nearby") lines.push(nearby?.state === "announced" ? v.nearbyLead(host) : nearby?.state === "unavailable" ? v.nearbyUnavailable(host) : v.nearbyNotListed(host));
    else {
      title = relay?.state === "linked" ? v.relayConnected : relay?.state === "linking" ? v.relayConnecting : relay?.state === "unavailable" ? v.relayUnavailable : name;
      lines.push(relay?.state === "unconfigured" ? v.relayUnconfigured(host) : v.relayLead(host));
      settling = relay?.state === "linking" || relay?.state === "unavailable";
    }
  }
  const lead = lines.join(" ");
  // Read again wherever what it says is not current (the setting, or the Host's report on the
  // service: as last read, or not known), or the Host is still settling it.
  const refresh: ButtonProps = { label: v.refresh, onPress: () => remote.load(), primary: true };
  const again: ButtonProps[] = setting.freshness !== "current" || status.freshness !== "current" || settling || before || (!on && running) ? [refresh] : [];
  // Off: the Host's report on the service a fact of its own (its result, source and time, and
  // whether it says how the service runs since the setting), never hidden by the setting.
  const report: FactModel[] =
    on || status.freshness === "unknown"
      ? []
      : [
          {
            caption: v.report(host),
            title: what === "nearby" ? v.reportTitle.nearby[nearby?.state ?? "off"] : v.reportTitle.relay[relay?.state ?? "off"],
            tone: "inactive",
            lines: [status.freshness === "current" ? v.reportRead(when(status.at)) : r.hostNetwork.received(host, when(status.at)), ...(setting.freshness === "current" && status.freshness === "current" ? [before ? v.reportBefore : running ? v.reportUnlike : v.reportStopped] : [])],
          },
        ];
  const pairing: FactModel[] = what === "nearby" && on ? [{ caption: v.pairing, title: v.pairingValue, lines: [v.pairingLine] }] : [];
  return { title, lead, cards: [...cards, ...report, ...pairing], note: r.viewOnly.owner, actions: again };
}

export function RemoteAccessScreen({
  entry,
  state,
  remote,
  connection,
  now,
  frame,
  onRelayUse,
  start = "main",
  onExit,
}: {
  readonly entry: HostEntry;
  readonly state: RemoteAccessState;
  readonly remote: HostRemoteAccess;
  /** Open this device's relay use for this Host (a page of its own). */
  readonly onRelayUse?: () => void;
  /** This Host's connection, as its supervisor has it (RA05, RA06, RA14). */
  readonly connection: ConnectionState;
  readonly now: number;
  readonly frame: (props: RemoteFrame) => ReactNode;
  /** The view shown first (opened from Access: the Host's relay service), and leaving it (Back to
   * where it was opened from). */
  readonly start?: RemoteView;
  readonly onExit?: () => void;
}) {
  const t = useText();
  const r = t.remote;
  const host = entry.name;
  // The views opened, the one shown last: Back returns to the one it was opened from; from the
  // view the page was opened on, out of it (`onExit`), else to the page itself.
  const [trail, setTrail] = useState<readonly RemoteView[]>([start]);
  const view = trail.at(-1)!;
  const open = (next: RemoteView) => setTrail((now) => (now.includes(next) ? now.slice(0, now.indexOf(next) + 1) : [...now, next]));
  const when = (at: number) => ago(at, now, t.host.facts);
  const c: Ctx = { r, host, now, state, remote, when };
  const outside = remote.outside(now);
  const main = () => setTrail(["main"]);
  const relay = t.connection.relay;
  const relayUse = entry.relayAllowed ? relay.entryAllowed(host) : entry.relayChangedAt === null ? relay.entryAsk : relay.entryOff;

  const up = trail.length > 1 ? () => setTrail(trail.slice(0, -1)) : view === "main" ? undefined : (onExit ?? main);
  // What a view shows; the one Back returns to names it in the path.
  const build = (one: RemoteView): Shown => {
    if (one === "facts") return factsPage(c, entry, connection, outside);
    if (one === "other") return otherPage(c, open, onRelayUse, relayUse);
    if (one === "nearby" || one === "relay") return partPage(c, one);
    const page = mainPage(c);
    // R0's ways on: once read.
    const read = state.load !== "loading" && state.load !== "forbidden" && state.setting.freshness !== "unknown";
    const v = r.views;
    return read ? { ...page, note: r.viewOnly.owner, nav: [{ label: v.facts, detail: v.factsLine, onPress: () => open("facts") }, { label: v.other, detail: v.otherLine, onPress: () => open("other") }] } : page;
  };
  const shown = build(view);
  // The view below in the trail; opened on a view of its own with nowhere to leave to, the page
  // itself; else Access (the path's page above).
  const below = trail.at(-2);
  const parent = below !== undefined ? (below === "main" ? r.page : build(below).title) : view !== "main" && onExit === undefined ? r.page : undefined;
  return <Page shown={shown} frame={frame} up={up} parent={parent} />;
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
});
