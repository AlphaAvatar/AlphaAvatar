/**
 * What the App knows of its connection to the chosen Host, axis by axis (plan §13.10). No axis
 * stands for another: a reachable Host can be untrusted, a matching one unauthorized, an
 * authorized one have no Avatar running. What was never asked is `unknown`; what was seen
 * before the connection was lost is `last_seen`, never shown as current.
 */
import type { TlsTrust } from "../../platform/http";
import type { StorageFailure, StorageOutcome } from "../../platform/storage/types";
import {
  API_VERSION,
  type AvatarFailure,
  type AvatarView,
  type ConfigSource,
  type Configs,
  type HostIdentity,
  type HostStatus,
  type OperationSummary,
  type Scope,
} from "../../protocol";
import type { HostEntry } from "../hosts/host-registry";

/** A fact read from the Host: never read, read by the current check, or read before and not
 * since (the connection was lost, paused, or the fact no longer applies). */
export type Observed<T> =
  | { readonly freshness: "unknown" }
  | { readonly freshness: "current" | "last_seen"; readonly value: T; readonly at: number };

export const UNKNOWN: Observed<never> = { freshness: "unknown" };

/**
 * Whether the Host's address answers.
 * - `unreachable`: no answer (`network`: refused, no route, or in a browser also a refused
 *   cross-origin request or certificate; `timeout`). Not "stopped": nothing tells them apart.
 * - `stopping`: the Host answered that it is shutting down.
 * - `redirected`: the address answers with a redirect, never followed; the user changes it.
 * - `unsupported`: this platform has no Host transport yet (iOS before its native one).
 */
export type LinkState =
  | "unknown"
  | "reachable"
  | "unreachable"
  | "stopping"
  | "redirected"
  | "unsupported";

export interface Link {
  readonly state: LinkState;
  /** Why the last check failed: `network`, `timeout` or `server` (it answered with an error). */
  readonly reason: "network" | "timeout" | "server" | null;
  /** For `redirected`: where it points, as an origin only. */
  readonly detail: string | null;
  readonly checkedAt: number | null;
  readonly lastReachableAt: number | null;
  /** Failed checks in a row, which the backoff follows. */
  readonly failures: number;
  readonly nextCheckAt: number | null;
}

/**
 * How the Host's TLS server is trusted, by the last answer at its address:
 * `plain_loopback` (HTTP on this machine only), `system_trusted` (a certificate the system or
 * browser trusts), `pinned` (a native transport matched the confirmed SPKI pin, step 5), or
 * `untrusted` (plain HTTP to another machine). Nothing secret is sent unless it is trusted.
 */
export type TransportTrustState = "plain_loopback" | "system_trusted" | "pinned" | "untrusted";

/**
 * The TLS server that answered, apart from the Host application behind it: how it is trusted,
 * the SPKI pin of its certificate when the transport sees it (native; for `untrusted`, the one
 * it showed, for the user to compare), and whether that certificate is the Host's own (its
 * pin is the Host's `tls_spki`) or another's, such as a TLS proxy's. Null when not known.
 */
export interface TransportValue {
  readonly state: TransportTrustState;
  readonly key: string | null;
  readonly hostCertificate: boolean | null;
}

/**
 * The Host identity at the address, as `host_id` (a public identifier: comparing it is not a
 * cryptographic proof, and is never shown as "verified").
 * - `new`: no identity recorded for this Host (not paired).
 * - `matches`: the answer, over a trusted transport, names the recorded `host_id`.
 * - `changed`: it names another `host_id` at the address it was recorded at.
 * - `moved`: the identity was recorded at another address (the address changed); what answers
 *   here is not the recorded Host until the user confirms it.
 * - `unverified`: the transport is not trusted, so the answer is no evidence: only the
 *   recorded identity is shown, as recorded.
 */
export interface IdentityValue {
  readonly state: "new" | "matches" | "changed" | "moved" | "unverified";
  readonly recordedHostId: string | null;
  /** What the Host here says, when it said it over a trusted transport. */
  readonly observedHostId: string | null;
  readonly fingerprint: string | null;
}

export interface CompatibilityValue {
  readonly state: "compatible" | "incompatible";
  readonly api: number | null;
  readonly version: string | null;
  /** Which answer was not API v1's: `identity`, `status` or `configs`. */
  readonly where: "identity" | "status" | "configs" | null;
}

/**
 * - `unpaired`: this device holds no token for the Host.
 * - `withheld`: it holds one but does not send it: `because` the transport is not trusted, the
 *   identity does not match, or the Host is not compatible.
 * - `authorized`: the last authenticated read was answered, with the token's scopes.
 * - `insufficient` (403): the token lacks the scope a read needs. It is kept.
 * - `rejected` (401): the Host refused the token; `cleanup` says what removing it did.
 * - `storage_failed`: the token could not be read from the secret store (`storage`). Not
 *   "unpaired", and no other token stands in for it.
 */
export interface AuthorizationValue {
  readonly state:
    | "unpaired"
    | "withheld"
    | "authorized"
    | "insufficient"
    | "rejected"
    | "storage_failed";
  readonly scopes: readonly Scope[];
  readonly because: "transport" | "identity" | "compatibility" | null;
  /** For `rejected`: `cleared`; `superseded` (another token was stored meanwhile, and kept);
   * or a failure's outcome (`unchanged`, `partial`, `unknown`); null while it runs. */
  readonly cleanup: "cleared" | "superseded" | StorageOutcome | null;
  readonly storage: StorageFailure | null;
}

export interface HostFacts {
  readonly hostId: string;
  readonly version: string;
  readonly startedAt: string;
  readonly tls: boolean;
  readonly url: string | null;
  readonly pairingActive: boolean;
  readonly operations: readonly OperationSummary[];
}

export interface ConnectionView {
  /** `idle`: supervising, but no Host is chosen (or the list is not loaded). `paused`: the App
   * is in the background. `stopped`: not supervising. */
  readonly supervision: "stopped" | "idle" | "active" | "paused";
  readonly entryId: string | null;
  readonly address: string | null;
  /** A check is under way. */
  readonly checking: boolean;
  readonly link: Link;
  readonly transport: Observed<TransportValue>;
  readonly identity: Observed<IdentityValue>;
  readonly compatibility: Observed<CompatibilityValue>;
  readonly authorization: Observed<AuthorizationValue>;
  readonly host: Observed<HostFacts>;
  readonly avatar: Observed<AvatarView>;
  readonly configs: Observed<Configs>;
  /** Host restarts seen (`started_at` changed for the same `host_id`) while supervising it. */
  readonly restarts: { readonly count: number; readonly lastAt: number | null };
}

export const NO_LINK: Link = {
  state: "unknown",
  reason: null,
  detail: null,
  checkedAt: null,
  lastReachableAt: null,
  failures: 0,
  nextCheckAt: null,
};

export const EMPTY_VIEW: ConnectionView = {
  supervision: "stopped",
  entryId: null,
  address: null,
  checking: false,
  link: NO_LINK,
  transport: UNKNOWN,
  identity: UNKNOWN,
  compatibility: UNKNOWN,
  authorization: UNKNOWN,
  host: UNKNOWN,
  avatar: UNKNOWN,
  configs: UNKNOWN,
  restarts: { count: 0, lastAt: null },
};

const LOOPBACK = /^http:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?(\/|$)/;

export function current<T>(value: T, at: number): Observed<T> {
  return { freshness: "current", value, at };
}

export function lastSeen<T>(observed: Observed<T>): Observed<T> {
  return observed.freshness === "current" ? { ...observed, freshness: "last_seen" } : observed;
}

/** The transport's trust, by what the transport reported for the answer at `address`. */
export function transportTrust(address: string, tls: TlsTrust | null): TransportTrustState {
  if (tls === "pinned") return "pinned";
  if (tls === "system") return "system_trusted";
  return LOOPBACK.test(address) ? "plain_loopback" : "untrusted";
}

/** The transport axis for an answer: its trust, its certificate's pin, and whether that is the
 * certificate the Host says it serves itself. */
export function transportOf(
  address: string,
  answer: { readonly tls: TlsTrust | null; readonly spki: string | null },
  hostKey: string | null | undefined,
): TransportValue {
  const key = answer.tls === null ? null : answer.spki;
  return {
    state: transportTrust(address, answer.tls),
    key,
    hostCertificate: key === null || hostKey === undefined ? null : key === hostKey,
  };
}

/** The identity axis for what answered at the entry's address, over a trusted transport. */
export function identityOf(entry: HostEntry, observed: HostIdentity): IdentityValue {
  const recordedHostId = entry.identity.hostId;
  const seen = { recordedHostId, observedHostId: observed.host_id, fingerprint: observed.fingerprint };
  if (entry.identity.state === "unconfirmed") return { state: "new", ...seen };
  if (entry.identity.state === "confirmed_elsewhere") return { state: "moved", ...seen };
  return { state: observed.host_id === recordedHostId ? "matches" : "changed", ...seen };
}

/** The identity axis when the transport is not trusted: the recorded identity only. */
export function unverified(entry: HostEntry): IdentityValue {
  return {
    state: "unverified",
    recordedHostId: entry.identity.hostId,
    observedHostId: null,
    fingerprint: null,
  };
}

export function compatibilityOf(
  answer: Pick<HostIdentity, "api" | "version">,
  where: CompatibilityValue["where"],
): CompatibilityValue {
  const compatible = answer.api === API_VERSION;
  return {
    state: compatible ? "compatible" : "incompatible",
    api: answer.api,
    version: answer.version,
    where: compatible ? null : where,
  };
}

export function hostFacts(status: HostStatus): HostFacts {
  return {
    hostId: status.host_id,
    version: status.version,
    startedAt: status.started_at,
    tls: status.tls,
    url: status.url,
    pairingActive: status.pairing.active,
    operations: status.operations,
  };
}

/** Whether the Host is between states: the cadence of checks follows it (plan §13.10). */
export function transitional(status: HostStatus): boolean {
  const moving = ["queued", "running", "cancel_requested"];
  return (
    status.avatar.state === "starting" ||
    status.avatar.state === "stopping" ||
    status.avatar.operation !== null ||
    status.operations.some((operation) => moving.includes(operation.state))
  );
}

/**
 * The configuration as facts, never as a "configured / not configured" verdict (plan §13.10):
 * a running Avatar's source, the bundles and the default, the last failure, whether a restart
 * is needed. Each is null when the answer it comes from was never read.
 */
export interface ConfigurationFacts {
  readonly freshness: "unknown" | "current" | "last_seen";
  readonly avatarState: AvatarView["state"] | null;
  /** What the run in progress (or the last one) was started with: a bundle, or a file. */
  readonly source: ConfigSource | null;
  /** What it was asked to start, as given (a bundle name or a file path), when known. */
  readonly target: string | null;
  readonly bundleCount: number | null;
  /** Whether a default bundle is set, and which; null when the list was never read. No default
   * is not "unconfigured": a run can name its configuration itself. */
  readonly defaultBundle: { readonly set: boolean; readonly name: string | null } | null;
  readonly lastFailure: AvatarFailure | null;
  readonly restartRequired: boolean | null;
  readonly settingsProblem: string | null;
}

export function configurationOf(view: Pick<ConnectionView, "avatar" | "configs">): ConfigurationFacts {
  const { avatar, configs } = view;
  const known = [avatar, configs].filter((observed) => observed.freshness !== "unknown");
  const freshness =
    known.length === 0
      ? "unknown"
      : known.every((observed) => observed.freshness === "current")
        ? "current"
        : "last_seen";
  const run = avatar.freshness === "unknown" ? null : avatar.value.run;
  const list = configs.freshness === "unknown" ? null : configs.value;
  return {
    freshness,
    avatarState: avatar.freshness === "unknown" ? null : avatar.value.state,
    source: run?.source ?? null,
    target: run?.target ?? null,
    bundleCount: list === null ? null : list.bundles.length,
    defaultBundle:
      list === null ? null : { set: list.default_bundle !== null, name: list.default_bundle },
    lastFailure: run?.failure ?? null,
    restartRequired: avatar.freshness === "unknown" ? null : avatar.value.restart_required,
    settingsProblem: list === null ? null : list.settings_problem,
  };
}

export interface ConnectionState extends ConnectionView {
  /** The configuration as facts, from the Avatar's run and the configuration list. */
  readonly configuration: ConfigurationFacts;
}

export function connectionState(view: ConnectionView): ConnectionState {
  return { ...view, configuration: configurationOf(view) };
}
