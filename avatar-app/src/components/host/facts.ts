/**
 * A Host's connection, as the pages show it (Figma handoff: Routes, Facts, Configuration facts):
 * each axis on its own card, never standing for another; what was never read "Unknown"; what was
 * read before the connection was lost "Last seen" with its time, never as current. Pure: from the
 * supervisor's state and the saved Host, to words.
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
} from "../../services/connection/connection-view";
import type { HostEntry } from "../../services/hosts/host-registry";
import type { ClientProfile } from "../../services/runtime";
import type { AvatarView } from "../../protocol";
import type { FactModel } from "../content/blocks";
import { versionAdvice } from "./versions";

/** Why what answered did not show the Host's identity, in words. */
export const IDENTITY_PROBLEMS: Record<Exclude<IdentityValue["problem"], null | "transport">, string> = {
  malformed: "its document cannot be read",
  signature: "the signature is not the identity's",
  identity: "another identity key signed it",
  expired: "its document has expired (or this device's clock is wrong)",
  not_yet_valid: "its document is not valid yet (or this device's clock is wrong)",
  replayed: "an older document than one already seen",
  nonce: "the challenge answered is not the one sent",
  binding: "the signature is not bound to this connection",
  not_listed: "this connection's TLS key is not one it lists",
  unsupported: "this platform cannot check it",
};

const ROUTE_KINDS = { local: "this device", lan: "local network", remote: "remote" } as const;

const STORAGE = {
  unavailable: "secure storage is not available here",
  read_failed: "secure storage could not be read",
  write_failed: "secure storage could not be written",
  corrupt: "what secure storage holds cannot be read",
} as const;

/** `HH:MM`, in this device's time. */
export function clockTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** A time the Host or the registry gives as ISO 8601, as `YYYY-MM-DD HH:MM` in this device's time. */
export function dateTime(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const date = new Date(at);
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return `${day} ${clockTime(at)}`;
}

/** When something was checked, from now: "just now", "5 min ago", or its time. */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return `at ${clockTime(at)}`;
}

/** How fresh a fact is, as a card's caption says it after its name. */
export function freshness(observed: Observed<unknown>): string {
  if (observed.freshness === "unknown") return "Unknown";
  return observed.freshness === "current" ? "Current" : `Last seen ${clockTime(observed.at)}`;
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
): FactModel {
  const caption = `${name} · ${freshness(observed)}`;
  if (observed.freshness === "unknown") return { caption, ...unknown };
  const fact = shown(observed.value);
  if (observed.freshness === "current") {
    return { caption, ...fact, lines: [...(fact.lines ?? []), `Checked ${ago(observed.at, now)}.`] };
  }
  return { caption, ...fact, title: `Last seen: ${fact.title}`, tone: fact.tone === undefined ? undefined : "inactive" };
}

/** A saved Host in a list: what is saved on this device, and, for the one managed, how it is. */
export function hostSummary(entry: HostEntry, state: ConnectionState): FactModel {
  const caption = entry.local ? "This computer" : (entry.address ?? "No saved route");
  const credential = entry.local
    ? "Your Host on this computer"
    : {
    none: "Not paired",
    pairing: "Pairing not finished",
    held: entry.credential.scopes.includes("manage") ? "Paired · manage" : `Paired · ${entry.credential.scopes.join(", ")}`,
    unknown: "Access unknown: secure storage could not be read",
  }[entry.credential.state];
  if (!about(state, entry)) return { caption, title: credential, lines: ["Not checked yet."] };
  const link = linkTitle(state, entry, false);
  return { caption, title: `${link.title} · ${credential}`, tone: link.tone };
}

function linkTitle(state: ConnectionState, entry: HostEntry, web: boolean): Pick<FactModel, "title" | "tone"> {
  const { link } = state;
  if (state.supervision === "paused") return { title: "Paused while the App is in the background" };
  if (state.supervision === "disconnected") return { title: "Disconnected on this device", tone: "inactive" };
  switch (link.state) {
    case "unknown":
      return { title: state.checking ? "Checking routes" : "Not checked yet", tone: state.checking ? "waiting" : undefined };
    case "reachable": {
      // Something answered, with an error (a 5xx, at /hello too): not a version to update.
      if (link.reason === "server") return { title: "The connection is temporarily unavailable", tone: "waiting" };
      const backup = state.route !== null && entry.routes.length > 1 && state.route.address !== entry.address;
      return { title: backup ? "Connected via backup route" : "Connected", tone: "healthy" };
    }
    case "unreachable":
      switch (link.reason) {
        case "no_route":
          return { title: "No available route", tone: "failed" };
        case "offline":
          return { title: "This device is offline", tone: "failed" };
        case "timeout":
          return { title: "No answer in time", tone: "failed" };
        default:
          return { title: web ? "The browser could not connect" : "No route answered", tone: "failed" };
      }
    case "stopping":
      return { title: "The Host is shutting down", tone: "waiting" };
    case "redirected":
      return { title: "This address redirects", tone: "failed" };
    case "unsupported":
      return { title: web ? "This page cannot check a Host" : "This build cannot reach a Host", tone: "failed" };
  }
}

/** The routes card: which route answered (a backup one, or none), from what the last check found. */
/** `client`: what this App is: a browser's limits are said as a browser's, a build's as a build's. */
export function routesFact(state: ConnectionState, entry: HostEntry, now: number, client: ClientProfile): FactModel {
  const web = client.kind === "browser";
  const { link, route } = state;
  const { title, tone } = linkTitle(state, entry, web);
  const lines: string[] = [];
  const taken = route === null ? null : `${route.address} (${ROUTE_KINDS[route.kind]})`;
  const count = entry.routes.length;
  if (entry.local) {
    // This computer's Host: no route, no address, no network; the application reaches it.
    lines.push(
      link.state === "reachable"
        ? "On this computer: AlphaAvatar reaches it directly, with no address or network."
        : link.state === "unreachable"
          ? "The management service on this computer did not answer. A failed request cannot show whether the Host or its Avatar stopped."
          : "On this computer: reached only by the AlphaAvatar app.",
    );
    if (link.checkedAt !== null) lines.push(`Checked ${ago(link.checkedAt, now)}${state.checking ? "; checking again" : ""}.`);
    return { caption: "Connection", title, tone, lines, testID: "fact-routes" };
  }
  switch (link.state) {
    case "unknown":
      lines.push(count === 0 ? "No saved route." : `${count} saved ${count === 1 ? "route" : "routes"}.`);
      break;
    case "reachable":
      if (link.reason === "server") {
        lines.push(`${route?.address ?? entry.address ?? "The Host"} answered with an error: the Host may be restarting, or something in front of it failing. No update is needed for this.`);
        lines.push("Facts below are from the last answer read; checking again.");
        break;
      }
      if (taken !== null) lines.push(`Current: ${taken}`);
      if (title === "Connected via backup route" && entry.address !== null) lines.push(`Not taken this time: ${entry.address}`);
      if (state.identity.freshness === "current" && state.identity.value.state === "verified") {
        lines.push("Same Host identity, verified over this route.");
      }
      break;
    case "unreachable":
      if (link.reason === "no_route") {
        lines.push("This device has no route to this Host: its signed document withdrew the ones it listed.");
        lines.push("Add an address the Host can be reached at, or pair again.");
      } else if (link.reason === "offline") {
        lines.push("Routes to other machines wait for a network.");
      } else {
        lines.push(count === 1 ? `Tried ${entry.address ?? "its route"}.` : `Tried ${count} saved routes.`);
        if (web && link.reason === "network") {
          lines.push("Browser policy, a certificate the browser does not trust, a network failure or an origin restriction may have blocked it. There is no bypass.");
        }
      }
      lines.push("A failed request cannot show whether the Host or its Avatar stopped.");
      break;
    case "redirected":
      lines.push(`It points to ${link.detail ?? "another address"}. Not followed: nothing was sent there.`);
      break;
    case "unsupported":
      lines.push(
        web
          ? "Open the App over https://, or on the Host's own computer: a page that is not a secure context cannot check a Host's identity."
          : client.kind === "desktop"
            ? "This build of AlphaAvatar has no Host transport."
            : "Use a build with the native Host transport (pnpm ios), not Expo Go.",
      );
      break;
    case "stopping":
      lines.push("It answered that it is shutting down.");
      break;
  }
  if (link.state !== "reachable" && link.lastReachableAt !== null) lines.push(`Last reached ${clockTime(link.lastReachableAt)}.`);
  if (link.checkedAt !== null) lines.push(`Checked ${ago(link.checkedAt, now)}${state.checking ? "; checking again" : ""}.`);
  return { caption: "Connection routes", title, tone, lines, testID: "fact-routes" };
}

export function identityFact(state: ConnectionState, entry: HostEntry, now: number): FactModel {
  return observedFact("Identity", state.identity, now, { title: "Not checked yet" }, (value) => identityShown(value, entry));
}

function identityShown(value: IdentityValue, entry: HostEntry): Omit<FactModel, "caption"> {
  switch (value.state) {
    case "new":
      return { title: "Not paired yet", lines: [`Host ID ${value.observedHostId ?? "unknown"}.`] };
    case "verified":
      return { title: `${entry.name} verified`, code: value.fingerprint, lines: [`Matches the identity saved for ${entry.name}.`] };
    case "changed":
      return {
        title: "Another Host answered",
        lines: [
          "This address answered with a different Host identity key. Your saved access was not sent.",
          `Saved Host ID ${value.recordedHostId ?? "unknown"}; answered ${value.observedHostId ?? "unknown"}.`,
        ],
      };
    case "unverified":
      if (value.problem === "transport" || value.problem === null) {
        return { title: "Couldn't verify this Host", lines: ["The connection is not trusted, so what answered is no evidence. Nothing secret was sent."] };
      }
      if (value.problem === "not_listed") {
        return { title: "Connection key not authorized", lines: ["This connection's TLS key is not one the Host's identity lists. Nothing secret was sent."] };
      }
      return { title: "Couldn't verify this Host", lines: [`What answered did not show the Host's identity: ${IDENTITY_PROBLEMS[value.problem]}. Nothing secret was sent.`] };
  }
}

export function transportFact(state: ConnectionState, now: number, client: ClientProfile): FactModel {
  const web = client.kind === "browser";
  return observedFact("Secure transport", state.transport, now, { title: "Not checked yet" }, (value: TransportValue) => {
    switch (value.state) {
      case "plain_loopback":
        return { title: "Plain HTTP on this device only", lines: ["Never used to another machine."] };
      case "system_trusted":
        return {
          title: web ? "Certificate trusted by this browser" : "Certificate trusted by this device",
          lines: web ? ["A browser cannot show or pin the TLS key: the Host's signed identity is checked over it instead."] : [],
        };
      case "pinned":
        return value.listed === false
          ? { title: "Pinned key not listed by the Host's identity", code: value.key, lines: ["Nothing secret is sent over it."] }
          : { title: "Verified TLS key", code: value.key, lines: ["The key the Host's signed identity lists."] };
      case "untrusted":
        return { title: "Not trusted", code: value.key, lines: ["Nothing is sent over it."] };
      case "this_computer":
        return { title: "On this computer", lines: ["AlphaAvatar reaches this Host directly on this computer. Nothing goes over a network."] };
    }
  });
}

export function compatibilityFact(state: ConnectionState, now: number): FactModel {
  return observedFact("Compatibility", state.compatibility, now, { title: "Compatibility unknown", lines: ["Not checked yet."] }, (value: CompatibilityValue) => {
    const advice = versionAdvice(value);
    return { title: advice.title, lines: [advice.text] };
  });
}

/** Authorization, as last checked. Not checked yet (its first read under way, its management
 * service stopped or not started): this computer's Host is reached as its owner, never paired,
 * so having no credential says nothing of it; a paired Host with none saved is not paired. */
export function authorizationFact(state: ConnectionState, entry: HostEntry, now: number): FactModel {
  const unknown = entry.local
    ? { title: "Owner access not confirmed yet", lines: ["AlphaAvatar reaches this computer's Host as its owner, with no pairing. It is confirmed when the Host answers."] }
    : entry.credential.state === "none"
      ? { title: "Not paired", lines: ["This device holds no access to this Host."] }
      : { title: "Not checked yet" };
  return observedFact("Authorization", state.authorization, now, unknown, (value) => authorizationShown(value));
}

function authorizationShown(value: AuthorizationValue): Omit<FactModel, "caption"> {
  switch (value.state) {
    case "unpaired":
      return { title: "Not paired", lines: ["This device holds no access to this Host."] };
    case "pairing":
      return { title: "Pairing not finished", lines: ["The request is kept on this device: continue it from pairing."] };
    case "withheld":
      return {
        title: "Access held back",
        lines: [
          {
            transport: "Not sent: the connection is not trusted.",
            identity: "Not sent: the Host's identity was not shown.",
            compatibility: "Not sent: this App and the Host do not match.",
          }[value.because ?? "transport"],
          "This device's access is kept.",
        ],
      };
    case "owner":
      return { title: "Your Host on this computer", lines: ["AlphaAvatar manages it as this computer's user: no pairing needed."] };
    case "authorized":
      return {
        title: value.scopes.includes("manage") ? "Management access allowed" : "Access allowed",
        lines: [value.scopes.includes("manage") ? "This device can read the Host's status and configuration." : `Scopes: ${value.scopes.join(", ")}.`],
      };
    case "insufficient":
      return {
        title: "This device lacks management permission",
        lines: [
          "The Host kept this device's access but refused this read (403).",
          "Pairing again is not the fix: check this device's permissions on the Host.",
        ],
      };
    case "rejected":
      return {
        title: "This device's authorization was rejected",
        lines: [
          "The Host refused this device's credential (401). It is not sent again.",
          value.cleanup === null
            ? "Removing it from this device…"
            : value.cleanup === "cleared"
              ? "Removed from this device: pair again to manage this Host."
              : value.cleanup === "superseded"
                ? "A newer credential was saved meanwhile, and is kept."
                : `Removing it from this device did not finish (${value.cleanup === "unknown" ? "outcome unknown" : value.cleanup === "partial" ? "partly removed" : "nothing removed"}): pair again once it is removed.`,
        ],
      };
    case "storage_failed":
      return {
        title: "Couldn't read this device's access",
        lines: [`${value.storage === null ? "Secure storage failed" : STORAGE[value.storage]}. This is not "not paired": nothing stands in for it.`],
      };
  }
}

const AVATAR_STATES = {
  running: { title: "Running", tone: "running" },
  starting: { title: "Starting", tone: "waiting" },
  stopping: { title: "Stopping", tone: "waiting" },
  stopped: { title: "Stopped", tone: "inactive" },
  failed: { title: "Failed", tone: "failed" },
} as const;

/** A run's reported failure, as reported: its stage and message, nothing inferred from it. */
function failureLine(avatar: AvatarView): string | null {
  const failure = avatar.run?.failure;
  return failure ? `Last attempt failed during ${failure.stage} · ${failure.message}` : null;
}

export function avatarFact(state: ConnectionState, now: number): FactModel {
  const unknown = { title: "Unknown", lines: [state.authorization.freshness !== "unknown" && state.authorization.value.state === "authorized" ? "Not read yet." : "Read with management access only."] };
  const fact = observedFact("Avatar", state.avatar, now, unknown, (value: AvatarView) => {
    const lines = [failureLine(value), value.operation !== null ? `Operation under way: ${value.operation}.` : null].filter((line): line is string => line !== null);
    return { ...AVATAR_STATES[value.state], lines };
  });
  if (state.avatar.freshness !== "last_seen") return fact;
  return { ...fact, lines: [...(fact.lines ?? []), "The management connection is not current: this does not mean the Avatar stopped."] };
}

function basename(file: string): string {
  return file.split(/[\\/]/).filter(Boolean).pop() ?? file;
}

/**
 * What the run in progress (or the last one) was started with, as the Host's Avatar answer
 * reports it, and only that: the card's freshness is that answer's. A run's `source.default` says
 * how it was chosen (no name given: the default bundle), not whether the bundle is the default:
 * that is the saved configuration's fact, read apart and shown on its own card with its own
 * freshness (`savedConfigFact`).
 */
export function runningConfigFact(state: ConnectionState, now: number): FactModel {
  return observedFact("Running configuration", state.avatar, now, { title: "Unknown" }, (avatar: AvatarView) => {
    const source = avatar.run?.source ?? null;
    const live = avatar.state === "running" || avatar.state === "starting" || avatar.state === "stopping";
    const failure = failureLine(avatar);
    if (avatar.run === null) return { title: "Not running", lines: ["No run reported since the Host started."] };
    const started = source === null ? null : source.file !== null ? `Explicit file · ${basename(source.file)}` : source.bundle !== null ? `Bundle · ${source.bundle}` : null;
    const origin =
      source === null
        ? avatar.run.target !== null
          ? `Asked to start: ${avatar.run.target}`
          : "Source not reported."
        : source.file !== null
          ? `Source: ${source.file}`
          : source.default
            ? "Chosen as the default bundle (no name given)."
            : "Started by name.";
    if (live) return { title: started ?? AVATAR_STATES[avatar.state].title, lines: [`${AVATAR_STATES[avatar.state].title} · ${origin}`] };
    return { title: "Not running", lines: [started === null ? origin : `Last run: ${started}. ${origin}`, failure].filter((line): line is string => line !== null) };
  });
}

/** The bundles saved on the Host and its default, never read as "configured" or not. */
export function savedConfigFact(state: ConnectionState, now: number): FactModel {
  return observedFact("Saved bundles", state.configs, now, { title: "Unknown", lines: ["Read with management access only."] }, (list) => {
    const lines: string[] = [];
    if (list.bundles.length === 0) {
      lines.push("This alone does not establish that the Host is unconfigured: a run can name its own file.");
    }
    lines.push(list.default_bundle === null ? "Default bundle: not set." : `Default bundle: ${list.default_bundle}.`);
    lines.push(`${list.profiles.length} ${list.profiles.length === 1 ? "profile" : "profiles"}.`);
    if (list.settings_problem !== null) lines.push(`Settings problem reported: ${list.settings_problem}`);
    return {
      title: list.bundles.length === 0 ? "No bundles found" : `${list.bundles.length} ${list.bundles.length === 1 ? "bundle" : "bundles"}`,
      lines,
    };
  });
}

/**
 * Whether saved changes wait for a restart: said for a run in progress only. With none running it
 * does not apply; `restart_required` false is "none reported", never "nothing changed".
 */
export function restartFact(state: ConnectionState, now: number): FactModel {
  return observedFact("Configuration snapshots", state.avatar, now, { title: "Unknown" }, (avatar: AvatarView) => {
    if (avatar.restart_required) {
      return { title: "Saved changes require restart", lines: avatar.changed_files.length > 0 ? [`Changed: ${avatar.changed_files.join(", ")}`] : [] };
    }
    const live = avatar.run !== null && (avatar.state === "running" || avatar.state === "starting" || avatar.state === "stopping");
    return live
      ? { title: "No restart reported", lines: ["The Host reports no saved change waiting for this run to restart."] }
      : { title: "Not applicable", lines: ["No Avatar is running, so no restart applies."] };
  });
}

/** Doctor's input: never taken to be the running or the saved configuration. */
export function diagnosticFact(): FactModel {
  return {
    caption: "Diagnostic input · Unknown",
    title: "Unknown",
    lines: ["Doctor is not run from this App, and what it would check is not assumed to be the running configuration."],
  };
}

/** The Host behind the connection, for diagnosis. */
export function hostFact(state: ConnectionState, now: number): FactModel {
  const restarts = state.restarts.count === 0 ? null : `Restarted ${state.restarts.count}× while managed${state.restarts.lastAt === null ? "" : `, last at ${clockTime(state.restarts.lastAt)}`}.`;
  const fact = observedFact("Host", state.host, now, { title: "Unknown" }, (host) => ({
    title: `Version ${host.version}`,
    lines: [`Protocol ${host.protocol} · build ${host.buildId ?? "source checkout"}.`, `Started ${dateTime(host.startedAt)}.`],
  }));
  return restarts === null ? fact : { ...fact, lines: [...(fact.lines ?? []), restarts] };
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
