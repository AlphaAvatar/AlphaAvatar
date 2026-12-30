/**
 * What the App knows of its connection to the chosen Host, axis by axis (plan §13.10). No axis
 * stands for another: a reachable Host can be untrusted, a matching one unauthorized, an
 * authorized one have no Avatar running. What was never asked is `unknown`; what was seen
 * before the connection was lost is `last_seen`, never shown as current.
 */
import type { TlsTrust } from "../../../../platform/http";
import type { NetworkKind } from "../../../../platform/network";
import type { StorageFailure, StorageOutcome } from "../../../../platform/storage/types";
import {
  APP_VERSIONS,
  HostError,
  relation,
  type HostErrorKind,
  type AvatarFailure,
  type AvatarView,
  type ConfigList,
  type ConfigSource,
  type HostStatus,
  type OperationSummary,
  type Scope,
  type VersionRelation,
  type Versions,
} from "../../../../protocol";
import type { HostEntry } from "../../host-registry";
import type { RouteKind } from "./routes";
import type { IdentityProblem } from "./verify";

/** A fact read from the Host: never read, read by the current check, or read before and not
 * since (the connection was lost, paused, or the fact no longer applies). */
export type Observed<T> =
  | { readonly freshness: "unknown" }
  | { readonly freshness: "current" | "last_seen"; readonly value: T; readonly at: number };

export const UNKNOWN: Observed<never> = { freshness: "unknown" };

/**
 * Whether the Host's address answers.
 * - `unreachable`: no answer (`network`: refused, no route, or in a browser also a refused
 *   cross-origin request or certificate; `timeout`; `offline`: the device has no network, and
 *   the Host no route on this device; `no_route`: the saved Host has no route at all, its
 *   latest document having withdrawn its own; `relay_only`: its only routes are its relay's,
 *   which this device has not allowed, so nothing was tried (waiting for the person, KD-63);
 *   `relay_unsupported`: they are, and this platform cannot take a relay: a browser, an older
 *   system). Not "stopped": nothing tells them apart.
 * - `stopping`: the Host answered that it is shutting down.
 * - `redirected`: the address answers with a redirect, never followed; the user changes it.
 * - `unsupported`: this platform has no Host transport yet (iOS before its native one), or no
 *   cryptography to check a Host's identity by (a browser page that is not a secure context).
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
  /** Why the last check failed: `network`, `timeout`, `offline`, `no_route`, `relay_only`,
   * `relay_unsupported` or `server` (it answered with an error). */
  readonly reason: "network" | "timeout" | "offline" | "no_route" | "relay_only" | "relay_unsupported" | "server" | null;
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
 * browser trusts), `pinned` (a native transport matched a key the Host's signed
 * document lists), or `untrusted` (plain HTTP to another machine, or a certificate nothing
 * vouches for). Nothing secret is sent unless it is trusted. `this_computer`: the desktop
 * application's link to this computer's Host (its local socket, this user's own; no network).
 */
export type TransportTrustState = "plain_loopback" | "system_trusted" | "pinned" | "untrusted" | "this_computer";

/**
 * The TLS server that answered, apart from the Host application behind it: how it is trusted,
 * the SPKI pin of its certificate when the transport sees it (native; for `untrusted`, the one
 * it showed), and whether that key is one the Host's identity signs as its own (`listed`: its
 * listener's certificate's, or its proxy's). Null when not known (a browser sees no key).
 */
export interface TransportValue {
  readonly state: TransportTrustState;
  readonly key: string | null;
  readonly listed: boolean | null;
}

/**
 * The Host identity at the address, by its signed document (log §42.2): a signature by the
 * identity key, checked here, not a name compared.
 * - `new`: no identity recorded for this Host (not paired): what answers is shown, not kept.
 * - `verified`: the document is signed by the recorded identity key, valid now, no older than
 *   one seen, and over a pinned connection lists the TLS key it presented. A secret is sent
 *   only after the same identity also signs a fresh challenge bound to the connection.
 * - `changed`: another identity key answers here: another Host, never sent the credential.
 * - `unverified`: what answered did not show the identity (`problem`); the transport not
 *   trusted (`transport`) makes any answer no evidence.
 */
export interface IdentityValue {
  readonly state: "new" | "verified" | "changed" | "unverified";
  readonly recordedHostId: string | null;
  /** The Host ID of a document that verified (for `new`, by its own key). */
  readonly observedHostId: string | null;
  /** The recorded identity key's fingerprint, to compare with what the Host shows. */
  readonly fingerprint: string | null;
  readonly problem: IdentityProblem | "transport" | null;
}

/**
 * Whether this App and the Host may talk: the Host's release version and protocol revision
 * (`GET /hello`, asked with nothing secret) against this App's, then its answers.
 * - `compatible`: the same release and protocol revision.
 * - `incompatible`: `reason` says which is older (`host_older`: upgrade the Host; `app_older`:
 *   upgrade the App), or `protocol_differs` (the same release, builds of different sources:
 *   rebuild both from the same one), `unrecognized` (a version that is no release's), or
 *   `answer` (an answer, at `where`, that this protocol cannot read).
 * - `unconfirmed`: the Host does not say its version in a way this App reads (no `/hello`, or
 *   one it cannot read): whether they may talk cannot be confirmed, and nothing older is tried.
 * Nothing but `/hello` is sent unless `compatible`; a stored credential is kept, never
 * "refused".
 */
export interface CompatibilityValue {
  readonly state: "compatible" | "incompatible" | "unconfirmed";
  readonly reason: Exclude<VersionRelation, "same"> | "answer" | null;
  /** The Host's, when it said them; this App's. */
  readonly host: Versions | null;
  readonly app: Versions;
  /** Where it was found: `hello`, or for `answer`, `identity`, `status` or `configs`. */
  readonly where: "hello" | "identity" | "status" | "configs" | null;
}

/**
 * - `unpaired`: this device holds no credential for the Host.
 * - `pairing`: it holds one whose pairing has not finished (pairing goes on with it).
 * - `withheld`: it holds one but does not send it: `because` the transport is not trusted, the
 *   identity was not shown, or the Host is not compatible.
 * - `authorized`: the last authenticated read was answered, with the credential's scopes.
 * - `insufficient` (403): the credential lacks the scope a read needs. It is kept.
 * - `rejected` (401): the Host refused the credential; `cleanup` says what removing it did.
 * - `storage_failed`: the credential could not be read from the secret store (`storage`). Not
 *   "unpaired", and nothing stands in for it.
 */
export interface AuthorizationValue {
  readonly state:
    | "unpaired"
    | "pairing"
    | "withheld"
    | "authorized"
    /** This computer's Host, over the desktop application's link: the access of the Host's own
     * user, with no credential and no pairing. */
    | "owner"
    | "insufficient"
    | "rejected"
    | "storage_failed";
  readonly scopes: readonly Scope[];
  readonly because: "transport" | "identity" | "compatibility" | null;
  /** For `rejected`: `cleared`; `superseded` (another credential was kept meanwhile, and
   * stays); or a failure's outcome (`unchanged`, `partial`, `unknown`); null while it runs. */
  readonly cleanup: "cleared" | "superseded" | StorageOutcome | null;
  readonly storage: StorageFailure | null;
}

export interface HostFacts {
  readonly hostId: string;
  readonly version: string;
  /** For diagnosis only: the protocol revision it speaks and the build it runs from (null for
   * a source checkout). */
  readonly protocol: string;
  readonly buildId: string | null;
  readonly startedAt: string;
  readonly tls: boolean;
  readonly url: string | null;
  readonly pairingActive: boolean;
  readonly operations: readonly OperationSummary[];
}

export interface ConnectionView {
  /** `idle`: supervising, but no Host is chosen (or the list is not loaded). `paused`: the App
   * is in the background. `disconnected`: the person disconnected this Host here; nothing
   * connects to it until they connect it again. `stopped`: not supervising. */
  readonly supervision: "stopped" | "idle" | "active" | "paused" | "disconnected";
  readonly entryId: string | null;
  /** The route the facts below were read over, once one was; the Host's shown address before. */
  readonly address: string | null;
  /** The route last taken (or, none proving the identity, the one whose failure is shown), of
   * what kind, on what network. */
  readonly route: { readonly address: string; readonly kind: RouteKind; readonly network: NetworkKind } | null;
  /** A check is under way. */
  readonly checking: boolean;
  /** The checks of the Host while supervising it, one at a time, numbered from 1 as each begins
   * (`begun`: how many have), and the last that ended (`ended`: its number, and when it began),
   * whatever its result; one a generation's end cut short never ends. A fact read by that check
   * is one read at or after `from`. */
  readonly checks: Checks;
  readonly link: Link;
  readonly transport: Observed<TransportValue>;
  readonly identity: Observed<IdentityValue>;
  readonly compatibility: Observed<CompatibilityValue>;
  readonly authorization: Observed<AuthorizationValue>;
  readonly host: Observed<HostFacts>;
  readonly avatar: Observed<AvatarView>;
  readonly configs: Observed<ConfigList>;
  /** Host restarts seen (`started_at` changed for the same `host_id`) while supervising it. */
  readonly restarts: { readonly count: number; readonly lastAt: number | null };
}

export interface Checks {
  readonly begun: number;
  readonly ended: { readonly number: number; readonly from: number } | null;
}

export const NO_CHECKS: Checks = { begun: 0, ended: null };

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
  route: null,
  checking: false,
  checks: NO_CHECKS,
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

/** The transport axis for an answer: its trust, its certificate's pin, and whether that is a
 * key the Host's signed document lists (`hostKeys`). */
export function transportOf(
  address: string,
  answer: { readonly tls: TlsTrust | null; readonly spki: string | null },
  hostKeys: readonly string[] | undefined,
): TransportValue {
  const key = answer.tls === null ? null : (answer.spki ?? null);
  return {
    state: transportTrust(address, answer.tls),
    key,
    listed: key === null || hostKeys === undefined ? null : hostKeys.includes(key),
  };
}

/** The identity axis for a document that verified at the entry's address. */
export function verifiedIdentity(entry: HostEntry, observedHostId: string, fingerprint: string | null): IdentityValue {
  const confirmed = entry.identity.state === "confirmed";
  return {
    state: confirmed ? "verified" : "new",
    recordedHostId: entry.identity.hostId,
    observedHostId,
    fingerprint: confirmed ? entry.identity.fingerprint : fingerprint,
    problem: null,
  };
}

/** The identity axis when another identity answers at the entry's address. */
export function changedIdentity(entry: HostEntry, observedHostId: string | null): IdentityValue {
  const { hostId, fingerprint } = entry.identity;
  return { state: "changed", recordedHostId: hostId, observedHostId, fingerprint, problem: null };
}

/** The identity axis when what answered did not show it: only the recorded identity. */
export function unverified(entry: HostEntry, problem: IdentityValue["problem"]): IdentityValue {
  return {
    state: "unverified",
    recordedHostId: entry.identity.hostId,
    observedHostId: null,
    fingerprint: entry.identity.fingerprint,
    problem,
  };
}

/** Whether a Host of `host`'s version and protocol revision may talk with this App. */
export function compatibilityOf(host: Versions): CompatibilityValue {
  const found = relation(host);
  return {
    state: found === "same" ? "compatible" : "incompatible",
    reason: found === "same" ? null : found,
    host,
    app: APP_VERSIONS,
    where: found === "same" ? null : "hello",
  };
}

/** Answers to a public request under `/api/` that are not this protocol's, from a Host whose
 * version matched this App's: a Host of this protocol gives none of them to that request. */
export const NOT_THIS_PROTOCOL: ReadonlySet<HostErrorKind> = new Set<HostErrorKind>([
  "incompatible",
  "not_found",
  "unauthorized",
  "forbidden",
  "conflict",
  "invalid_request",
]);

/** A Host whose version cannot be read: no `/hello`, or one this App cannot read. */
export const UNCONFIRMED: CompatibilityValue = {
  state: "unconfirmed",
  reason: null,
  host: null,
  app: APP_VERSIONS,
  where: "hello",
};

/** An answer this protocol cannot read, at `where`, from a Host whose versions matched. */
export function unreadable(where: "identity" | "status" | "configs"): CompatibilityValue {
  return { state: "incompatible", reason: "answer", host: null, app: APP_VERSIONS, where };
}

/** What an error says of the Host's version: another (a 426, `version_mismatch`), or none
 * readable (`unconfirmed`); null for any other error. */
export function versionProblem(error: unknown): CompatibilityValue | null {
  if (!(error instanceof HostError)) return null;
  if (error.kind === "unconfirmed") return UNCONFIRMED;
  if (error.kind !== "version_mismatch") return null;
  const host = error.detail.versions?.host;
  return host === undefined ? { ...UNCONFIRMED, state: "incompatible", reason: "unrecognized" } : compatibilityOf(host);
}

export function hostFacts(status: HostStatus): HostFacts {
  return {
    hostId: status.host_id,
    version: status.version,
    protocol: status.protocol,
    buildId: status.build?.id ?? null,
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
  /** Whether a default bundle is set, and which; null when the list was never read or the Host
   * could not read its settings (`settingsProblem` says why): unknown, never "not set". No
   * default is not "unconfigured": a run can name its configuration itself. */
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
      list === null || list.settings_problem !== null ? null : { set: list.default_bundle !== null, name: list.default_bundle },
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
