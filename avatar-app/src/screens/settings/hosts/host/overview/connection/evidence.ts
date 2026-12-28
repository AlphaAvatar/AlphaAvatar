/**
 * A Host's Connection details as C06 says them (Figma D1 5948:138602, TC 6009:132891, TE
 * 6009:134351, TFail 6009:134574): the heading's one line on the connection, and each fact a row
 * of its name, its value and one line of what observed it and when (this device, the identity
 * check, the Host; today, yesterday or its date, to the second for the key and the fingerprint).
 * A value read before and not since is out of date, said first; one never read has no
 * observation. What a failure means stays under its value. Pure: from the supervisor's state and
 * the saved Host, to words.
 */
import { authorizationShown, dateTime, dayOf, identityShown, linkFact, routeLines, transportShown } from "../../../../../../components/host/facts";
import { versionAdvice } from "../../../../../../components/host/versions";
import type { Messages } from "../../../../../../i18n";
import type { ConnectionState, Observed, TransportValue } from "../../../../../../services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../../../../../services/hosts/host-registry";
import type { ClientProfile } from "../../../../../../services/runtime";

/** A fact as a panel's row: its name, its value, then what else it says and its observation;
 * `technical`, a value to select and copy as it is (an address). */
export type Row = { readonly label: string; readonly value: string; readonly lines: readonly string[]; readonly technical?: boolean };

/** A value shown in full to copy (Technical details), with what can be copied of it. */
export type FullValue = { readonly row: Row; readonly copy: string | null };

type Text = { readonly c: Messages["connection"]; readonly f: Messages["host"]["facts"] };

type Read<T> = Exclude<Observed<T>, { readonly freshness: "unknown" }>;

/** A value as its reading stands: as it is when current; out of date, said first, otherwise. */
function fresh<T>(observed: Read<T>, value: string, { c, f }: Text): string {
  return observed.freshness === "current" ? value : f.caption(c.fresh.last_seen, value);
}

function inUseRow(state: ConnectionState, entry: HostEntry, now: number, client: ClientProfile, text: Text): Row {
  const { c, f } = text;
  const { link, route } = state;
  const label = c.rows.inUse;
  if (state.supervision === "active" && link.state === "reachable" && link.reason !== "server") {
    const value = entry.local ? c.values.routes.local : route === null ? f.link.connected : c.values.routes[route.kind];
    return { label, value, lines: link.checkedAt === null ? [] : [c.evidence.thisDevice(c.when.verified(dayOf(link.checkedAt, now)))] };
  }
  // Not reached, or not yet: how it stands and why, then when it was last checked.
  const checked = link.checkedAt === null ? [] : [c.evidence.thisDevice(c.when.stamp(dayOf(link.checkedAt, now)))];
  return { label, value: linkFact(state, client, f).title, lines: [...routeLines(state, entry, client, f), ...checked] };
}

/** The address in use, and where it came from: entered here, or published by the Host's signed
 * document (when it was published is not kept, so not said). */
function addressRow(state: ConnectionState, entry: HostEntry, { c }: Text): Row {
  const label = c.rows.address;
  if (entry.local) return { label, value: c.localReach, lines: [c.localReachLine] };
  const taken = state.route?.address ?? entry.address;
  if (taken === null) return { label, value: c.noAddress, lines: [] };
  const source = entry.routes.find((route) => route.address === taken)?.source;
  return { label, value: taken, lines: [source === "manual" ? c.evidence.entered : c.evidence.published(entry.name)], technical: true };
}

function transportRow(state: ConnectionState, now: number, client: ClientProfile, text: Text): Row {
  const { c, f } = text;
  const observed = state.transport;
  const label = c.rows.transport;
  if (observed.freshness === "unknown") return { label, value: f.notChecked, lines: [] };
  const { value } = observed;
  const shown = transportShown(value, client, f);
  // Encrypted to a key its identity lists, or a certificate this device trusts: said in two words;
  // a browser's weaker guarantee said beside it; anything else as it is, with what it means.
  const encrypted = value.state === "system_trusted" || (value.state === "pinned" && value.listed !== false);
  const lines = encrypted ? (client.kind === "browser" ? [c.browser] : []) : (shown.lines ?? []);
  return { label, value: fresh(observed, encrypted ? c.values.encrypted : shown.title, text), lines: [...lines, c.evidence.thisDevice(c.when.time(dayOf(observed.at, now)))] };
}

function identityRow(state: ConnectionState, entry: HostEntry, now: number, text: Text): Row {
  const { c, f } = text;
  const observed = state.identity;
  const label = c.rows.identity;
  if (observed.freshness === "unknown") return { label, value: f.notChecked, lines: [] };
  const verified = observed.value.state === "verified";
  const shown = identityShown(observed.value, entry, f);
  const lines = verified ? [] : (shown.lines ?? []);
  return { label, value: fresh(observed, verified ? c.values.matchesDevice : shown.title, text), lines: [...lines, c.evidence.identity(c.when.time(dayOf(observed.at, now)))] };
}

function compatibilityRow(state: ConnectionState, entry: HostEntry, now: number, text: Text): Row {
  const { c, f } = text;
  const observed = state.compatibility;
  const label = c.rows.compatibility;
  if (observed.freshness === "unknown") return { label, value: f.notChecked, lines: [] };
  const compatible = observed.value.state === "compatible";
  const advice = versionAdvice(observed.value, f.versions);
  const lines = compatible ? [] : [advice.text];
  return { label, value: fresh(observed, compatible ? c.values.compatible : advice.title, text), lines: [...lines, c.evidence.host(entry.name, c.when.time(dayOf(observed.at, now)))] };
}

/** This device's access. Not read yet: this computer's Host is reached as its owner, never
 * paired; a paired Host with no credential saved is not paired; otherwise not checked yet. */
function accessRow(state: ConnectionState, entry: HostEntry, now: number, text: Text): Row {
  const { c, f } = text;
  const t = f.authorization;
  const observed = state.authorization;
  const label = c.rows.access;
  if (observed.freshness === "unknown") {
    if (entry.local) return { label, value: t.ownerUnconfirmed, lines: [t.ownerUnconfirmedLine] };
    return entry.credential.state === "none" ? { label, value: t.notPaired, lines: [t.noAccess] } : { label, value: f.notChecked, lines: [] };
  }
  const { value } = observed;
  const shown = authorizationShown(value, f);
  // Allowed as asked: the value says it all; anything else keeps what it means and what to do.
  const allowed = value.state === "owner" || (value.state === "authorized" && value.scopes.includes("manage"));
  const lines = allowed ? [] : (shown.lines ?? []);
  return { label, value: fresh(observed, shown.title, text), lines: [...lines, c.evidence.host(entry.name, c.when.time(dayOf(observed.at, now)))] };
}

/** The TLS key in use in words: none for plain HTTP on this device or this computer's link. */
function keyValue(value: TransportValue, client: ClientProfile, { c }: Text): string | null {
  switch (value.state) {
    case "plain_loopback":
    case "this_computer":
      return null;
    case "system_trusted":
      return client.kind === "browser" ? c.values.noKeyBrowser : c.values.noKey;
    case "pinned":
      return value.listed === false ? c.values.notInRecord : c.values.matchesRecord;
    case "untrusted":
      return c.values.notTrusted;
  }
}

/** The TLS key in use: on the page, how it stands (matched, not listed, not trusted), current or
 * out of date, the result as the handshake found it either way; in Technical details (`full`), the
 * key itself, still there to compare and copy when out of date. */
function keyRows(state: ConnectionState, entry: HostEntry, now: number, client: ClientProfile, text: Text): { readonly row: Row; readonly full: FullValue } | null {
  const { c, f } = text;
  const observed = state.transport;
  const label = c.rows.key;
  if (observed.freshness === "unknown") {
    if (entry.local) return null;
    const row = { label, value: f.caption(c.fresh.unknown, c.values.notRead), lines: [] };
    return { row, full: { row, copy: null } };
  }
  const said = keyValue(observed.value, client, text);
  if (said === null) return null;
  const word = observed.freshness === "current" ? c.fresh.current : c.fresh.last_seen;
  const seen = c.evidence.key(c.when.stamp(dayOf(observed.at, now, true)));
  const key = "key" in observed.value ? observed.value.key : null;
  return {
    row: { label, value: f.caption(word, said), lines: [seen] },
    full: { row: { label, value: key ?? said, lines: [f.caption(word, seen)] }, copy: key },
  };
}

/** The Host's identity fingerprint: on the page, how this connection's check came out, and what
 * observed that: a signed identity read (matched, or not saved yet), the identity check finding
 * another Host, or not verified (its document unreadable, or failing the check). Read before and
 * not since, the same result and observer, out of date: never a failure turned into a match, nor
 * a read that failed into a signed identity. In Technical details, the fingerprint itself: the
 * one this connection's identity verified, else the one saved for the Host (said to be the saved
 * one, with when it was confirmed). */
function fingerprintRows(state: ConnectionState, entry: HostEntry, now: number, text: Text): { readonly row: Row; readonly full: FullValue } {
  const { c, f } = text;
  const observed = state.identity;
  const label = c.rows.fingerprint;
  const saved = entry.identity.fingerprint;
  const savedFull: FullValue = {
    row: { label, value: saved ?? c.values.noFingerprint, lines: saved === null ? [] : [c.evidence.saved(entry.identity.confirmedAt === null ? null : c.when.confirmed(dayOf(Date.parse(entry.identity.confirmedAt), now)))] },
    copy: saved,
  };
  if (observed.freshness === "unknown") return { row: { label, value: f.caption(c.fresh.unknown, c.values.notRead), lines: [] }, full: savedFull };
  const { value } = observed;
  const day = dayOf(observed.at, now, true);
  const signed = c.evidence.fingerprint(entry.name, c.when.stamp(day));
  const current = observed.freshness === "current";
  // The result in words, with what observed it, as the check found it whenever it did.
  const result = ((): { readonly said: string; readonly seen: string } => {
    switch (value.state) {
      case "verified":
        return { said: f.caption(current ? c.fresh.current : c.fresh.last_seen, c.values.matchesIdentity), seen: signed };
      case "new":
        return { said: f.caption(current ? c.fresh.current : c.fresh.last_seen, c.values.notSavedYet), seen: signed };
      case "changed":
        return { said: f.caption(c.fresh.failed, c.values.differentHost), seen: c.evidence.identity(c.when.stamp(day)) };
      case "unverified":
        return value.problem === "malformed"
          ? { said: f.caption(c.fresh.unknown, c.values.unreadIdentity), seen: c.evidence.thisDevice(c.when.readFailed(day)) }
          : { said: f.caption(c.fresh.unknown, c.values.notVerified), seen: c.evidence.identity(c.when.stamp(day)) };
    }
  })();
  // A match or a pending one carries its own freshness word; a failure or an unknown one is said
  // out of date before it.
  const shown = current || value.state === "verified" || value.state === "new" ? result.said : f.caption(c.fresh.last_seen, result.said);
  const row = { label, value: shown, lines: [result.seen] };
  if (value.state !== "verified" || value.fingerprint === null) return { row, full: savedFull };
  return { row, full: { row: { label, value: value.fingerprint, lines: [f.caption(current ? c.fresh.current : c.fresh.last_seen, signed)] }, copy: value.fingerprint } };
}

/** The Host behind the connection (Technical details): its version, build and start, and its
 * restarts while managed, for diagnosis. */
function hostRow(state: ConnectionState, entry: HostEntry, now: number, { c, f }: Text): Row {
  const t = f.host;
  const observed = state.host;
  const { count, lastAt } = state.restarts;
  const restarts = count === 0 ? [] : [t.restarts(count, lastAt === null ? null : c.when.time(dayOf(lastAt, now)))];
  if (observed.freshness === "unknown") return { label: c.rows.host, value: f.unknown, lines: restarts };
  const { value } = observed;
  const version = t.version(value.version);
  return {
    label: c.rows.host,
    value: observed.freshness === "current" ? version : f.caption(c.fresh.last_seen, version),
    lines: [t.build(value.protocol, value.buildId), t.started(dateTime(value.startedAt)), ...restarts, c.evidence.host(entry.name, c.when.time(dayOf(observed.at, now)))],
  };
}

/** The page's heading: its title (the page's own unless the identity check failed) and its lead,
 * and whether the connection stands as it should (reached and verified), the check then a quiet
 * one under the heading rather than the step to take under the facts. */
export function heading(state: ConnectionState, entry: HostEntry, client: ClientProfile, { c, f }: Text): { readonly failed: boolean; readonly lead: string; readonly healthy: boolean } {
  const h = c.heading;
  const { link, route, identity } = state;
  if (identity.freshness === "current" && identity.value.state === "changed") return { failed: true, lead: h.failedLead, healthy: false };
  const reached = state.supervision === "active" && link.state === "reachable" && link.reason !== "server";
  const verified = entry.local || (identity.freshness === "current" && identity.value.state === "verified");
  if (reached && verified) {
    const how = entry.local ? h.local : route?.kind === "relay" ? h.relay : h.direct[route?.network ?? "unknown"];
    return { failed: false, lead: h.lead(entry.name, how), healthy: true };
  }
  return { failed: false, lead: h.lead(entry.name, reached ? h.attention : linkFact(state, client, f).title), healthy: false };
}

/** The evidence panel's rows, in the design's order: the connection, its address, transport and
 * identity, compatibility and access, then the key and the fingerprint (Technical details after). */
export function connectionRows(state: ConnectionState, entry: HostEntry, now: number, client: ClientProfile, text: Text): Row[] {
  const key = keyRows(state, entry, now, client, text);
  return [
    inUseRow(state, entry, now, client, text),
    addressRow(state, entry, text),
    transportRow(state, now, client, text),
    identityRow(state, entry, now, text),
    compatibilityRow(state, entry, now, text),
    accessRow(state, entry, now, text),
    ...(key === null ? [] : [key.row]),
    fingerprintRows(state, entry, now, text).row,
  ];
}

/** Technical details' values in full: the TLS key (where there is one), the fingerprint, then the
 * Host behind them. */
export function technicalRows(state: ConnectionState, entry: HostEntry, now: number, client: ClientProfile, text: Text): { readonly key: FullValue | null; readonly fingerprint: FullValue; readonly host: Row } {
  return { key: keyRows(state, entry, now, client, text)?.full ?? null, fingerprint: fingerprintRows(state, entry, now, text).full, host: hostRow(state, entry, now, text) };
}
