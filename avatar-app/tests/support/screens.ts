/**
 * Saved Hosts and connection states for page tests: test data only, never part of the App. The
 * facts are built with the connection view's own constructors, as supervision builds them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { screen } from "@testing-library/react-native";
import { StyleSheet, type ViewStyle } from "react-native";

import { APP_VERSIONS, configListSchema, type AvatarView, type ConfigList } from "../../src/protocol";
import {
  EMPTY_VIEW,
  NO_LINK,
  compatibilityOf,
  connectionState,
  current,
  lastSeen,
  type ConnectionState,
  type ConnectionView,
} from "../../src/services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../src/services/hosts/host-registry";
import type { ClientProfile } from "../../src/services/runtime";
import { colors, radius } from "../../src/theme";

export const NOW = Date.parse("2026-12-01T10:42:00Z");

export const FINGERPRINT = "A0FB-1E7B-5FA4-7F22";

export function savedHost(change: Omit<Partial<HostEntry>, "credential"> & { readonly credential?: Partial<HostEntry["credential"]> } = {}): HostEntry {
  const { credential, ...rest } = change;
  return {
    id: "host-a",
    name: "My Mac",
    address: "https://my-mac.local:8091",
    routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: { kind: "pinned", pins: ["k"], confirmedAt: "2026-12-01T00:00:00Z" } }],
    preferred: {},
    addedAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    local: false,
    disconnected: false,
    relayAllowed: false,
    relayChangedAt: null,
    documented: { routes: ["https://my-mac.local:8091"], at: "2026-12-01T00:00:00Z" },
    unsettled: null,
    identity: { state: "confirmed", hostId: "hostid-a", identityKey: "key-a", fingerprint: FINGERPRINT, sequence: 1, confirmedAt: "2026-12-01T00:00:00Z" },
    ...rest,
    credential: {
      state: "held",
      stage: "confirmed",
      persistence: "remembered",
      requestId: "r",
      deviceId: "d",
      scopes: ["manage"],
      expiresAt: null,
      generation: "g",
      ...credential,
    },
  };
}

export function avatarView(change: Partial<AvatarView> = {}): AvatarView {
  return { changed_files: [], operation: null, restart_required: false, run: null, state: "stopped", status: null, ...change };
}

export function runOf(change: Partial<NonNullable<AvatarView["run"]>> = {}): NonNullable<AvatarView["run"]> {
  return {
    avatar_id: "a",
    ended_at: null,
    failure: null,
    files: {},
    id: "run-1",
    override_keys: [],
    phase: "ready",
    ready_at: null,
    requested_at: "2026-12-01T10:00:00Z",
    run: "run-1",
    source: { bundle: "home", default: true, file: null },
    state: "running",
    stop_requested: false,
    target: "home",
    ...change,
  };
}

/** A configuration list as a real Host answered it (tests/contract/fixtures), read as the client
 * reads it. */
export function recordedConfigs(name: "configs-default" | "configs-empty" | "configs-settings-problem"): ConfigList {
  const fixture = JSON.parse(readFileSync(join(__dirname, "../contract/fixtures", `${name}.json`), "utf8")) as { readonly body: unknown };
  return configListSchema.parse(fixture.body);
}

export function configList(change: Partial<ConfigList> = {}): ConfigList {
  return { bundles: [], default_bundle: null, profiles: [], settings_problem: null, ...change };
}

/** A Host read just now over its first route, authorized, compatible, the Avatar stopped. */
export function connected(entry: HostEntry, change: Partial<ConnectionView> = {}): ConnectionState {
  const at = NOW - 5_000;
  const address = entry.routes[0]?.address ?? "https://my-mac.local:8091";
  return connectionState({
    ...EMPTY_VIEW,
    supervision: "active",
    entryId: entry.id,
    address,
    route: { address, kind: "lan", network: "wifi" },
    checks: { begun: 1, ended: { number: 1, from: at - 100 } },
    link: { ...NO_LINK, state: "reachable", checkedAt: at, lastReachableAt: at },
    transport: current({ state: "pinned", key: "k", listed: true }, at),
    identity: current({ state: "verified", recordedHostId: "hostid-a", observedHostId: "hostid-a", fingerprint: FINGERPRINT, problem: null }, at),
    compatibility: current(compatibilityOf(APP_VERSIONS), at),
    authorization: current({ state: "authorized", scopes: ["manage"], because: null, cleanup: null, storage: null }, at),
    avatar: current(avatarView(), at),
    configs: current(configList(), at),
    ...change,
  });
}

/** The same, the connection since lost: every fact last seen. */
export function lost(state: ConnectionState, reason: "network" | "timeout" | "offline" | "no_route" | "relay_only" | "relay_unsupported" = "network"): ConnectionState {
  return connectionState({
    ...state,
    checking: false,
    link: { ...state.link, state: "unreachable", reason, checkedAt: NOW - 1_000, failures: 2 },
    transport: lastSeen(state.transport),
    identity: lastSeen(state.identity),
    compatibility: lastSeen(state.compatibility),
    authorization: lastSeen(state.authorization),
    host: lastSeen(state.host),
    avatar: lastSeen(state.avatar),
    configs: lastSeen(state.configs),
  });
}

/** The connection once check `number` of the Host ended, at `at` (`connected` is after check 1):
 * reached and verified, or not reached; `checking`, the next one begun since. */
export function checkEnded(entry: HostEntry, number: number, { at = NOW + number * 1_000, reached = true, checking = false }: { readonly at?: number; readonly reached?: boolean; readonly checking?: boolean } = {}): ConnectionState {
  const checks = { begun: checking ? number + 1 : number, ended: { number, from: at - 100 } };
  const seen = connected(entry);
  if (!reached) {
    const gone = lost(seen);
    return { ...gone, checking, checks, link: { ...gone.link, checkedAt: at } };
  }
  return { ...seen, checking, checks, link: { ...seen.link, checkedAt: at, lastReachableAt: at }, identity: seen.identity.freshness === "unknown" ? seen.identity : { ...seen.identity, at } };
}

/** The connection while check `number` of the Host is under way, the one before it ended: having
 * shown, at `at`, the Host reached and its identity verified (`shown`), but not yet the rest it
 * reads (the Host's status, its configurations). */
export function checkUnderWay(entry: HostEntry, number: number, { at = NOW + number * 1_000, shown = true }: { readonly at?: number; readonly shown?: boolean } = {}): ConnectionState {
  const before = checkEnded(entry, number - 1, { at: at - 500 });
  const checks = { begun: number, ended: before.checks.ended };
  if (!shown) return { ...before, checking: true, checks };
  return { ...before, checking: true, checks, link: { ...before.link, checkedAt: at, lastReachableAt: at }, identity: before.identity.freshness === "unknown" ? before.identity : { ...before.identity, at } };
}


/** This computer's Host as the services lend it where there is none (not the desktop application). */
const UNSUPPORTED = { step: "unsupported" as const };

export const NO_LOCAL_HOST = {
  subscribe: () => () => undefined,
  snapshot: () => UNSUPPORTED,
  find: async () => undefined,
  startService: async () => undefined,
  useRunning: async (_reviewed: unknown) => undefined,
  checkReplacement: async () => undefined,
  devicesAndAccess: async () => undefined,
};

/** This network's announced Hosts as the services lend them where none can be found (a browser). */
export const NO_NEARBY = {
  subscribe: () => () => undefined,
  snapshot: () => UNSUPPORTED,
  watch: () => () => undefined,
};

/** Every saved Host's connection, as one stand-in supervisor's (the managed Host's). */
export function connectionsOf<T>(supervisor: T) {
  return { chosen: supervisor, of: () => supervisor, supervised: () => [] };
}

/** What this App is, as each platform has it: a page in a browser, the desktop application's
 * App window, the App on a phone. */
export const BROWSER: ClientProfile = { kind: "browser", sessionSecrets: true, seesKeys: false, deviceName: "AlphaAvatar in a browser" };
export const DESKTOP: ClientProfile = { kind: "desktop", sessionSecrets: false, seesKeys: true, deviceName: "AlphaAvatar on Test Mac" };
export const MOBILE: ClientProfile = { kind: "mobile", sessionSecrets: false, seesKeys: true, deviceName: "AlphaAvatar on iPhone" };

type Shown = ReturnType<typeof screen.getByLabelText>;

/** The grouped panel (RowGroup: Figma's grouped rows) a row is in: the spoken names of its rows,
 * in order, and how many hairlines it draws (one between each two rows shown, and no more). */
export function rowGroupOf(row: Shown): { readonly rows: readonly string[]; readonly hairlines: number } {
  const style = (node: Shown) => (StyleSheet.flatten(node.props.style) ?? {}) as ViewStyle;
  let panel: Shown | null = row;
  while (panel !== null && !(style(panel).borderRadius === radius.lg && style(panel).backgroundColor === colors.choice)) panel = panel.parent;
  if (panel === null) throw new Error(`Not in a grouped panel: ${String(row.props.accessibilityLabel)}`);
  // Every element drawn in it, in order.
  const drawn: Shown[] = [];
  const walk = (node: Shown) => {
    drawn.push(node);
    for (const child of node.children) if (typeof child !== "string") walk(child as Shown);
  };
  walk(panel);
  const rows = drawn.filter((node) => node !== panel && typeof node.props.accessibilityLabel === "string" && (node.props.accessible === true || node.props.accessibilityRole === "button"));
  const hairlines = drawn.filter((node) => style(node).borderTopWidth === 1 && style(node).borderTopColor === colors.border).length;
  return { rows: rows.map((node) => node.props.accessibilityLabel as string), hairlines };
}
