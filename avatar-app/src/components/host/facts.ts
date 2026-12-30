/**
 * A Host's connection, as the pages show it (Figma handoff: Routes, Facts, Configuration facts):
 * each axis on its own card, never standing for another; what was never read "Unknown"; what was
 * read before the connection was lost "Last seen" with its time, never as current. Pure: from the
 * supervisor's state and the saved Host, to words (`text`: the page's language, English by
 * default).
 *
 * The facts are shown for the Host the state is about only (`about`): a late state of the Host
 * managed before never reaches another Host's page.
 */
import type {
  AuthorizationValue,
  CompatibilityValue,
  ConnectionState,
  IdentityValue,
  Observed,
  TransportValue,
} from "../../services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../services/hosts/host-registry";
import type { ClientProfile } from "../../services/runtime";
import type { AvatarView } from "../../protocol";
import type { host } from "../../i18n/messages/host/en";
import type { StateTone } from "../../theme";
import type { FactModel } from "../content/blocks";
import { versionAdvice } from "./versions";

export type FactText = typeof host.facts;

/** `HH:MM`, in this device's time. */
export function clockTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** `YYYY-MM-DD`, in this device's time. */
function dateOf(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** A time the Host or the registry gives as ISO 8601, as `YYYY-MM-DD HH:MM` in this device's time. */
export function dateTime(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return `${dateOf(at)} ${clockTime(at)}`;
}

/** When something was observed, as an evidence line says it (Figma C06): its day from now (today,
 * yesterday, or its date) and its time, to the second where two readings are told apart. */
export type Day = { readonly day: "today" | "yesterday" | "earlier"; readonly date: string; readonly time: string };

export function dayOf(at: number, now: number, seconds = false): Day {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  const time = seconds ? `${clockTime(at)}:${String(new Date(at).getSeconds()).padStart(2, "0")}` : clockTime(at);
  return { day: days <= 0 ? "today" : days === 1 ? "yesterday" : "earlier", date: dateOf(at), time };
}

/** When something was checked, from now: "just now", "5 min ago", or its time. */
export function ago(at: number, now: number, text: FactText): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return text.justNow;
  if (seconds < 3600) return text.minutesAgo(Math.floor(seconds / 60));
  return text.at(clockTime(at));
}

/** How fresh a fact is, as a card's caption says it after its name. */
export function freshness(observed: Observed<unknown>, text: FactText): string {
  if (observed.freshness === "unknown") return text.unknown;
  return observed.freshness === "current" ? text.current : text.lastSeenAt(clockTime(observed.at));
}

/** Whether `state` is about `entry`: anything else is another Host's, and not shown on its page. */
export function about(state: ConnectionState, entry: HostEntry): boolean {
  return state.entryId === entry.id;
}

/**
 * A card for an observed fact: "Unknown" when never read; the title marked "Last seen" when
 * read before and not since.
 */
function observedFact<T>(
  name: string,
  observed: Observed<T>,
  now: number,
  unknown: Omit<FactModel, "caption">,
  shown: (value: T) => Omit<FactModel, "caption">,
  text: FactText,
): FactModel {
  const caption = text.caption(name, freshness(observed, text));
  if (observed.freshness === "unknown") return { caption, ...unknown };
  const fact = shown(observed.value);
  if (observed.freshness === "current") {
    return { caption, ...fact, lines: [...(fact.lines ?? []), text.checkedLine(ago(observed.at, now, text))] };
  }
  return { caption, ...fact, title: text.lastSeen(fact.title), tone: fact.tone === undefined ? undefined : "inactive" };
}

/** The route the last check took, when it is another than the usual one (the address shown).
 * Another route taken says only that: it may have answered first, or be this network's preferred
 * one; nothing here shows the usual one failed, so it is never called unavailable. */
function otherRoute(state: ConnectionState, entry: HostEntry): string | null {
  return state.route !== null && state.route.address !== entry.address ? state.route.address : null;
}

function linkOf(state: ConnectionState, web: boolean, text: FactText): { readonly title: string; readonly tone?: StateTone } {
  const t = text.link;
  const { link } = state;
  if (state.supervision === "paused") return { title: t.paused };
  if (state.supervision === "disconnected") return { title: t.disconnected, tone: "inactive" };
  switch (link.state) {
    case "unknown":
      return { title: state.checking ? t.checking : text.notChecked, tone: state.checking ? "waiting" : undefined };
    case "reachable":
      // Something answered, with an error (a 5xx, at /hello too): not a version to update.
      if (link.reason === "server") return { title: t.server, tone: "waiting" };
      return { title: t.connected, tone: "healthy" };
    case "unreachable":
      switch (link.reason) {
        case "no_route":
          return { title: t.noRoute, tone: "failed" };
        case "relay_only":
          return { title: t.relayOnly, tone: "waiting" };
        case "relay_unsupported":
          return { title: t.relayUnsupported, tone: "failed" };
        case "offline":
          return { title: t.offline, tone: "failed" };
        case "timeout":
          return { title: t.timeout, tone: "failed" };
        default:
          return { title: web ? t.browserFailed : t.failed, tone: "failed" };
      }
    case "stopping":
      return { title: t.stopping, tone: "waiting" };
    case "redirected":
      return { title: t.redirected, tone: "failed" };
    case "unsupported":
      return { title: web ? t.pageUnsupported : t.buildUnsupported, tone: "failed" };
  }
}

/** How the Host's connection stands, in a few words: the status beside its name on its pages. */
export function linkFact(state: ConnectionState, client: ClientProfile, text: FactText): { readonly title: string; readonly tone?: StateTone } {
  return linkOf(state, client.kind === "browser", text);
}

/** A saved Host in a list: what is saved on this device, and, for the one managed, how it is. */
export function hostSummary(entry: HostEntry, state: ConnectionState, text: FactText): FactModel {
  const s = text.summary;
  const caption = entry.local ? s.thisComputer : (entry.address ?? s.noRoute);
  const { scopes } = entry.credential;
  const credential = entry.local
    ? s.yours
    : { none: s.none, pairing: s.pairing, held: s.held(scopes.includes("manage") ? "manage" : scopes.join(", ")), unknown: s.unknown }[entry.credential.state];
  if (!about(state, entry)) return { caption, title: credential, lines: [s.notChecked] };
  const link = linkOf(state, false, text);
  return { caption, title: `${link.title} · ${credential}`, tone: link.tone };
}

/** The connection in use, as the Overview's Connection details row says it (Figma C05): the
 * usual one, or the other route taken, as no more than that; otherwise how it stands. */
export function connectionInUse(state: ConnectionState, entry: HostEntry, client: ClientProfile, text: FactText): string[] {
  const { link } = state;
  if (state.supervision !== "active" || link.state !== "reachable" || link.reason === "server") return [linkFact(state, client, text).title];
  if (entry.local) return [text.inUse.local];
  const other = otherRoute(state, entry);
  return other !== null ? [text.inUse.other(other)] : [text.inUse.usual];
}

/** What the last check found of the routes, line by line, apart from when it was checked (the
 * routes card adds that; C06 says it in its evidence line). `client`: what this App is: a
 * browser's limits are said as a browser's, a build's as a build's. */
export function routeLines(state: ConnectionState, entry: HostEntry, client: ClientProfile, text: FactText): string[] {
  const r = text.routes;
  const web = client.kind === "browser";
  const { link, route } = state;
  const lines: string[] = [];
  const count = entry.routes.length;
  if (entry.local) {
    // This computer's Host: no route, no address, no network; the application reaches it.
    lines.push(link.state === "reachable" ? r.localReached : link.state === "unreachable" ? r.localUnanswered : r.localOnly);
    return lines;
  }
  switch (link.state) {
    case "unknown":
      lines.push(r.saved(count));
      break;
    case "reachable":
      if (link.reason === "server") {
        lines.push(r.serverError(route?.address ?? entry.address), r.fromLastAnswer);
        break;
      }
      if (route !== null) lines.push(r.current(r.taken(route.address, text.routeKinds[route.kind])));
      // On which network (N01: cellular, a direct internet connection; N02: back on Wi-Fi).
      if (route !== null && route.kind !== "local" && text.onNetwork[route.network] !== null) lines.push(text.onNetwork[route.network]!);
      if (state.identity.freshness === "current" && state.identity.value.state === "verified") lines.push(r.sameIdentity);
      break;
    case "unreachable":
      if (link.reason === "no_route") {
        lines.push(r.noRouteWhy, r.noRouteFix);
      } else if (link.reason === "relay_only") {
        lines.push(r.relayOnlyWhy, r.relayOnlyFix);
      } else if (link.reason === "relay_unsupported") {
        lines.push(r.relayUnsupportedWhy, web ? r.relayUnsupportedBrowser : r.relayUnsupportedSystem);
      } else if (link.reason === "offline") {
        lines.push(r.waitNetwork);
      } else {
        lines.push(count === 1 ? r.tried(entry.address) : r.triedAll(count));
        if (web && link.reason === "network") lines.push(r.browserBlocked);
      }
      lines.push(r.noProof);
      break;
    case "redirected":
      lines.push(r.redirects(link.detail));
      break;
    case "unsupported":
      lines.push(web ? r.openSecure : client.kind === "desktop" ? r.noTransport : r.nativeBuild);
      break;
    case "stopping":
      lines.push(r.stopping);
      break;
  }
  if (link.state !== "reachable" && link.lastReachableAt !== null) lines.push(r.lastReached(clockTime(link.lastReachableAt)));
  return lines;
}

/** The routes card: which route answered (or none), from what the last check found, and when. */
export function routesFact(state: ConnectionState, entry: HostEntry, now: number, client: ClientProfile, text: FactText): FactModel {
  const { link } = state;
  const { title, tone } = linkFact(state, client, text);
  const checked = link.checkedAt === null ? [] : [state.checking ? text.checkedAgain(ago(link.checkedAt, now, text)) : text.checkedLine(ago(link.checkedAt, now, text))];
  return { caption: entry.local ? text.routes.localCaption : text.routes.caption, title, tone, lines: [...routeLines(state, entry, client, text), ...checked], testID: "fact-routes" };
}

/** The identity's reading in words (its card's title and lines, the fingerprint as `code`). */
export function identityShown(value: IdentityValue, entry: HostEntry, text: FactText): Omit<FactModel, "caption"> {
  const t = text.identity;
  switch (value.state) {
    case "new":
      return { title: t.notPaired, lines: [t.hostId(value.observedHostId)] };
    case "verified":
      return { title: t.verified(entry.name), code: value.fingerprint, lines: [t.matches(entry.name)] };
    case "changed":
      return { title: t.changed, lines: [t.changedLine, t.changedIds(value.recordedHostId, value.observedHostId)] };
    case "unverified":
      if (value.problem === "transport" || value.problem === null) return { title: t.unverified, lines: [t.untrusted] };
      if (value.problem === "not_listed") return { title: t.notListed, lines: [t.notListedLine] };
      return { title: t.unverified, lines: [t.notShown(text.identityProblems[value.problem])] };
  }
}

export function identityFact(state: ConnectionState, entry: HostEntry, now: number, text: FactText): FactModel {
  return observedFact(text.identity.caption, state.identity, now, { title: text.notChecked }, (value) => identityShown(value, entry, text), text);
}

/** The transport's reading in words (the TLS key in use, where there is one, as `code`). */
export function transportShown(value: TransportValue, client: ClientProfile, text: FactText): Omit<FactModel, "caption"> {
  const t = text.transport;
  switch (value.state) {
    case "plain_loopback":
      return { title: t.plain, lines: [t.plainLine] };
    case "system_trusted":
      return client.kind === "browser" ? { title: t.browserTrusted, lines: [t.browserLine] } : { title: t.deviceTrusted, lines: [] };
    case "pinned":
      return value.listed === false ? { title: t.unlisted, code: value.key, lines: [t.unlistedLine] } : { title: t.pinned, code: value.key, lines: [t.pinnedLine] };
    case "untrusted":
      return { title: t.untrusted, code: value.key, lines: [t.untrustedLine] };
    case "this_computer":
      return { title: t.thisComputer, lines: [t.thisComputerLine] };
  }
}

export function transportFact(state: ConnectionState, now: number, client: ClientProfile, text: FactText): FactModel {
  return observedFact(text.transport.caption, state.transport, now, { title: text.notChecked }, (value) => transportShown(value, client, text), text);
}

export function compatibilityFact(state: ConnectionState, now: number, text: FactText): FactModel {
  const t = text.compatibility;
  return observedFact(t.caption, state.compatibility, now, { title: t.unknown, lines: [t.notChecked] }, (value: CompatibilityValue) => {
    const advice = versionAdvice(value, text.versions);
    return { title: advice.title, lines: [advice.text] };
  }, text);
}

/** This device's authorization as read, in words. */
export function authorizationShown(value: AuthorizationValue, text: FactText): Omit<FactModel, "caption"> {
  const t = text.authorization;
  switch (value.state) {
    case "unpaired":
      return { title: t.notPaired, lines: [t.noAccess] };
    case "pairing":
      return { title: t.pairing, lines: [t.pairingLine] };
    case "withheld":
      return { title: t.withheld, lines: [t.because[value.because ?? "transport"], t.kept] };
    case "owner":
      return { title: t.owner, lines: [t.ownerLine] };
    case "authorized":
      return value.scopes.includes("manage") ? { title: t.manage, lines: [t.manageLine] } : { title: t.allowed, lines: [t.scopes(value.scopes.join(", "))] };
    case "insufficient":
      return { title: t.insufficient, lines: t.insufficientLines };
    case "rejected": {
      const { cleanup } = value;
      return { title: t.rejected, lines: [t.rejectedLine, cleanup === null ? t.removing : cleanup === "cleared" ? t.removed : cleanup === "superseded" ? t.superseded : t.cleanup[cleanup]] };
    }
    case "storage_failed":
      return { title: t.storageFailed, lines: [t.storageLine(value.storage === null ? null : text.storage[value.storage])] };
  }
}

/** Authorization, as last checked. Not checked yet (its first read under way, its management
 * service stopped or not started): this computer's Host is reached as its owner, never paired,
 * so having no credential says nothing of it; a paired Host with none saved is not paired. */
export function authorizationFact(state: ConnectionState, entry: HostEntry, now: number, text: FactText): FactModel {
  const t = text.authorization;
  const unknown = entry.local
    ? { title: t.ownerUnconfirmed, lines: [t.ownerUnconfirmedLine] }
    : entry.credential.state === "none"
      ? { title: t.notPaired, lines: [t.noAccess] }
      : { title: text.notChecked };
  return observedFact(t.caption, state.authorization, now, unknown, (value) => authorizationShown(value, text), text);
}

/** Whether the last read said this device may read the Host's status and configuration: what
 * a fact never read is then waiting for, rather than management access. */
export function authorized(state: ConnectionState): boolean {
  const { authorization } = state;
  return authorization.freshness !== "unknown" && (authorization.value.state === "authorized" || authorization.value.state === "owner");
}

const AVATAR_TONES = { running: "running", starting: "waiting", stopping: "waiting", stopped: "inactive", failed: "failed" } as const;

export function avatarFact(state: ConnectionState, now: number, text: FactText): FactModel {
  const t = text.avatar;
  const unknown = { title: text.unknown, lines: [authorized(state) ? t.notRead : t.managementOnly] };
  const fact = observedFact(t.caption, state.avatar, now, unknown, (value: AvatarView) => {
    // A run's reported failure, as reported: its stage and message, nothing inferred from it.
    const failure = value.run?.failure;
    const lines = [failure ? t.failure(failure.stage, failure.message) : null, value.operation !== null ? t.operation(value.operation) : null].filter((line): line is string => line !== null);
    return { title: t.states[value.state], tone: AVATAR_TONES[value.state], lines };
  }, text);
  if (state.avatar.freshness !== "last_seen") return fact;
  return { ...fact, lines: [...(fact.lines ?? []), t.notStopped] };
}

function basename(file: string): string {
  return file.split(/[\\/]/).filter(Boolean).pop() ?? file;
}

const LIVE: readonly AvatarView["state"][] = ["running", "starting", "stopping"];

/** The saved default bundle as one reading of the configurations gives it: read (a name, or none
 * set), unreadable (the Host's settings problem, the list read all the same), or not read yet;
 * read before when `current` is false. */
export type SavedDefault =
  | { readonly state: "unread" }
  | { readonly state: "unreadable"; readonly problem: string; readonly at: number; readonly current: boolean }
  | { readonly state: "read"; readonly name: string | null; readonly at: number; readonly current: boolean };

/**
 * The one reading of the saved default that Setup's Saved default card and its Running
 * configuration both say. The Host answers `default_bundle: null` with a `settings_problem` when
 * its settings cannot be read: unreadable, never "none set", whatever the bundles' list says.
 */
export function savedDefault(configs: ConnectionState["configs"]): SavedDefault {
  if (configs.freshness === "unknown") return { state: "unread" };
  const current = configs.freshness === "current";
  const { default_bundle: name, settings_problem: problem } = configs.value;
  return problem !== null ? { state: "unreadable", problem, at: configs.at, current } : { state: "read", name, at: configs.at, current };
}

/** Setup's Running configuration card, as the Host reports it: a summary always shown, and the
 * details shown on asking (Figma 5619:137609). */
export interface RunningConfiguration {
  /** What runs, or ran last, and its restart status, in one line. */
  readonly summary: string;
  /** Saved vs. running: the source and how it was chosen (a file named without its directory),
   * the saved default beside it, and a run's reported failure. */
  readonly comparison: readonly string[];
  readonly restart: string;
  /** The files the Host names as changed, or why there is no list. */
  readonly changed: string;
  /** When the Avatar status and the saved settings were each read. */
  readonly read: string;
}

/**
 * Setup's Running configuration (Figma F00 handoff 5587:24038, states 5619:137609): the source of
 * the run in progress or of the last one beside what is saved, and the restart the Host reports,
 * each as reported and only that. A requested target is not the active source; a run's
 * `source.default` says how it was chosen, never what is saved now, and a saved value is compared
 * only while read now (a matching name is no proof of the same contents; a default the Host could
 * not read is said as such, with its problem, never as none set); `restart_required`
 * false is "none reported", and a missing list proves no change. A report out of date, a run
 * starting with no source and a reading not made yet keep their own words. Nothing here saves,
 * switches, starts or restarts anything.
 */
export function runningConfiguration(state: ConnectionState, now: number, text: FactText): RunningConfiguration {
  const t = text.runningConfig;
  const { avatar } = state;
  const saved = savedDefault(state.configs);
  // When the saved default was read, or its reading failed: never a failure called read.
  const savedRead =
    saved.state === "unread"
      ? t.savedNotRead
      : saved.state === "unreadable"
        ? saved.current ? t.savedFailed(ago(saved.at, now, text)) : t.savedLastFailed(clockTime(saved.at))
        : saved.current ? t.savedRead(ago(saved.at, now, text)) : t.savedLastRead(clockTime(saved.at));
  // Not read: unknown, as the Avatar row says it (management access named where it is missing).
  if (avatar.freshness === "unknown") {
    const why = authorized(state) ? text.avatar.notRead : text.avatar.managementOnly;
    return { summary: t.summary(t.sourceUnknown, t.restartUnknown), comparison: [why], restart: why, changed: t.changedUnknown, read: t.read(t.avatarNotRead, savedRead) };
  }
  const value = avatar.value;
  const run = value.run;
  const live = LIVE.includes(value.state);
  const read = t.read(avatar.freshness === "current" ? t.avatarRead(ago(avatar.at, now, text)) : t.avatarLastRead(clockTime(avatar.at)), savedRead);
  const failure = run?.failure ? [text.avatar.failure(run.failure.stage, run.failure.message)] : [];
  const source = run?.source ?? null;
  const name = source === null ? null : source.file !== null ? basename(source.file) : source.bundle;
  // The saved default beside the run: only as read now; one the Host could not read says so.
  const compared = saved.state === "read" && saved.current ? saved.name : undefined;
  const savedLine =
    saved.state === "unreadable" && saved.current
      ? t.savedUnreadable(saved.problem)
      : compared === undefined
        ? t.savedUnread
        : compared === null
          ? t.noSavedDefault
          : source?.file === null && compared === name
            ? t.sameName(compared)
            : t.savedDefault(compared);

  // A report out of date: what it named then, nothing of now.
  if (avatar.freshness === "last_seen") {
    return {
      summary: t.summary(t.lastSeen(name ?? t.sourceUnknown, clockTime(avatar.at)), t.restartUnknown),
      comparison: [name === null ? t.staleNoSource : t.staleNamed(name), savedLine, ...failure],
      restart: t.restartStale,
      changed: t.changedStale,
      read,
    };
  }
  if (run === null) return { summary: t.summary(t.notRunning, t.restartNotApplicable), comparison: [t.noRun, savedLine], restart: t.restartNoRun, changed: t.notApplicable, read };
  // No source reported (or one naming nothing): what was asked for, not confirmed active.
  if (source === null || name === null) {
    const asked = [run.target !== null ? t.requested(run.target) : t.notConfirmed, ...failure];
    const unnamed = t.state(text.avatar.states[value.state], t.sourceUnknown);
    return live
      ? { summary: t.summary(unnamed, t.restartUnknown), comparison: asked, restart: t.restartWaiting, changed: t.changedNoReport, read }
      : { summary: t.summary(unnamed, t.restartNotApplicable), comparison: asked, restart: t.restartNoRun, changed: t.notApplicable, read };
  }
  const by = source.file !== null ? "file" : source.default ? "default" : "name";
  if (!live) {
    return {
      summary: t.summary(t.state(text.avatar.states[value.state], t.lastRunUsed(name)), t.restartNotApplicable),
      comparison: [t.ran[by](name), savedLine, t.nothingRunning, ...failure],
      restart: t.restartNoRun,
      changed: t.notApplicable,
      read,
    };
  }
  const apart = typeof compared === "string" && (source.file !== null || compared !== name);
  return {
    summary: t.summary(source.file !== null ? t.file(name) : t.bundle(name), value.restart_required ? t.restartRequired : t.restartNone),
    comparison: [t.runs[by](name), savedLine, ...(apart ? [t.notSwitched] : []), ...failure],
    restart: value.restart_required ? t.restartRequiredLine : t.restartNoneLine,
    changed: value.changed_files.length > 0 ? value.changed_files.join(", ") : t.noList,
    read,
  };
}

/**
 * The state shown for a Host before the supervisor's state is about it (just chosen, or the
 * state still the Host managed before): every fact unknown; a check under way, unless (`checking`
 * false) choosing it failed and none will be.
 */
export function pendingState(entry: HostEntry, { checking = true }: { readonly checking?: boolean } = {}): ConnectionState {
  const unknown = { freshness: "unknown" } as const;
  return {
    supervision: checking ? "active" : "idle",
    entryId: entry.id,
    address: entry.address,
    route: null,
    checking,
    checks: { begun: 0, ended: null },
    link: { state: "unknown", reason: null, detail: null, checkedAt: null, lastReachableAt: null, failures: 0, nextCheckAt: null },
    transport: unknown,
    identity: unknown,
    compatibility: unknown,
    authorization: unknown,
    host: unknown,
    avatar: unknown,
    configs: unknown,
    restarts: { count: 0, lastAt: null },
    configuration: {
      freshness: "unknown",
      avatarState: null,
      source: null,
      target: null,
      bundleCount: null,
      defaultBundle: null,
      lastFailure: null,
      restartRequired: null,
      settingsProblem: null,
    },
  };
}
