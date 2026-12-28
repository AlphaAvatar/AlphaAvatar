/**
 * Pairing this device with a Host (pairing v2, log §42.2): check the address, confirm the Host,
 * ask for access with a credential this device made, wait for the Host's user to approve,
 * confirm, and hand the Host to connection supervision.
 *
 * 1. Checking, with nothing secret sent, over each route the invitation lists (or the one
 *    entered), probed as supervision probes them (services/hosts/host/connection/routes.ts), the first that
 *    proves the identity taken: the Host's version (`GET /hello`: this App's, or nothing more),
 *    then its identity (`GET /api/host/identity`): a document signed by the key the invitation
 *    names (or, entered by hand, its own key, whose fingerprint the user then compares), valid,
 *    no older than one seen, listing the TLS key the connection presents. A self-signed
 *    certificate is first observed (native): trusted only when the signed document lists its
 *    key.
 * 2. Confirming: the user sees the address, how its transport is trusted, the Host's identity
 *    fingerprint and the access asked for.
 * 3. Requesting: a request ID and a credential, made here and kept (with the code, name and
 *    scopes) before anything carries them; a fresh challenge the identity signs, bound to this
 *    connection; then `PUT /api/pairing/requests/{id}` with the credential's hash. An answer
 *    lost leaves it kept, to be sent again as it was: the Host finds the same request.
 * 4. Waiting: the request polled each 2 s while the App is in use (its version confirmed first
 *    in each wait, a challenge before each poll), until the Host's user decides or it ends.
 *    Stopping the wait stops it here only; withdrawing (`withdraw`) asks the Host.
 * 5. Confirming the device: approved, its stage is kept, then it tells the Host it holds its
 *    credential (`POST /api/devices/self/confirm`); then the Host is chosen, and supervision
 *    takes it over. A Host restarted meanwhile has no request any more: the device confirms by
 *    its credential alone, which says whether it was approved.
 *
 * What is kept says how far it went, so that a restart continues it (`resume`): sent again,
 * polled, confirmed, or left. Nothing is ever handed to this device by the Host, so nothing can
 * be lost between an answer and its saving.
 *
 * Routes (log §46). Before each step the saved Host's routes are probed again (`#reach`), and
 * the step's requests go over the route taken. A change (the request, a confirmation, leaving)
 * goes once, over that route: whatever became of it, it is never sent again over another by
 * itself. An answer lost leaves it kept, as far as it went, for the user to go on with: the
 * same request ID again, which the Host finds as the same request (or, after a Host restart,
 * the credential confirming it), never a second one. A route that proved the identity and then
 * failed a step (its challenge, its request, not the Host's own refusal) is tried after every
 * other on this network from then on. A change of the device's network ends a
 * check or a poll under way, which begins again over the new network; a step sending a change
 * runs its course.
 *
 * The relay (KD-63, log §117). A relay's route is never tried without the person's choice: a
 * saved Host's own (`HostEntry.relayAllowed`), or, for this attempt, `connectThroughRelay` after a
 * check that reached no route said the Host offers one (`unreachable` with `relay: "offered"`;
 * `unsupported` where this platform has no relay: a browser, a system before iOS 17 or macOS
 * 14). The check is made again over every route, the relay's after the direct ones, with
 * nothing secret before the identity proves itself, as over any route. Asked through it, the
 * Host's record keeps the choice (`relayAllowed`, withdrawn on its Connection details); a check
 * left before asking keeps nothing.
 *
 * One pairing at a time, its own generation: whatever is started for it (requests, a timer)
 * ends with it, and what an ended one still receives is dropped. Leaving the screen stops
 * nothing on the Host and keeps what a later run needs.
 */
import type { PlatformCrypto } from "../../../../platform/crypto";
import { systemClock, type AppActivity, type Clock } from "../../../../platform/environment";
import type { HttpTransport } from "../../../../platform/http";
import { unchangingNetwork, type DeviceNetwork, type LocalNetwork, type LocalNetworkAccess, type NetworkKind } from "../../../../platform/network";
import type { SecretPersistence, StorageFailure, StorageOutcome } from "../../../../platform/storage/types";
import { DeviceCredential, HostError, fingerprintOf, hostIdOf, normalizeHostAddress } from "../../../../protocol";
import type { Scope } from "../../../../protocol";
import {
  NOT_THIS_PROTOCOL,
  compatibilityOf,
  transportOf,
  unreadable,
  versionProblem,
  type CompatibilityValue,
  type TransportValue,
} from "../../host/connection/connection-view";
import { HostClient, type Timeouts } from "../../host/connection/host-client";
import {
  HostRegistryError,
  type BorrowedRegistry,
  type ConfirmedIdentity,
  type HeldCredential,
  type HostEntry,
  type PairingKind,
} from "../../host-registry";
import { reachRoute, recordReached, type RouteReached } from "../../host/connection/reach";
import { RouteProber, RoutesFailed, mostTelling, routeFailed, routeKind, type Taken } from "../../host/connection/routes";
import { IdentityError, prove, type Expected, type IdentityProblem } from "../../host/connection/verify";

/** What the first management connection asks for: the plan's (§13.10), never `pair`. */
export const PAIRING_SCOPES: readonly Scope[] = ["manage"];
/** What a first device asks for on the Host's own computer: to manage it, and the devices that
 * may (inviting and approving others). */
export const LOCAL_SCOPES: readonly Scope[] = ["manage", "pair"];

const POLL_MS = 2_000;
const POLL_MAX_MS = 30_000;

/** Where to pair, and what to expect there: from an invitation, entered by hand, or (`local`)
 * the Host that serves this page, on its own computer, which a first device asks without a
 * code. */
export interface PairingTarget {
  readonly kind: PairingKind;
  /** The address shown: the first route, until one is taken; then that one. */
  readonly address: string;
  /** Every route to try: the invitation's, or the address entered. */
  readonly routes: readonly string[];
  /** The invitation's code, or the one entered; none for a local request. */
  readonly code: string;
  /** The invitation's code generation: none (absent) entered by hand, or for a local request. */
  readonly generation?: string | null;
  /** From an invitation: the Host's identity key, the key of the certificate it serves itself,
   * and when its code ends. */
  readonly expected: {
    readonly identityKey: string;
    readonly spki: string | null;
    readonly expiresAt: number;
  } | null;
  /** The name the Host's user sees beside the request. */
  readonly deviceName: string;
  /** Web: for this browser session (the default), or remembered by the user's choice. */
  readonly persistence: SecretPersistence;
  /** The person chose, for this attempt, to connect through the Host's relay (its routes
   * listing one): never set otherwise (`connectThroughRelay`). */
  readonly relay?: boolean;
}

export interface FoundHost {
  readonly hostId: string;
  readonly fingerprint: string;
  readonly version: string;
}

export interface PendingRequest {
  readonly entryId: string;
  readonly requestId: string;
  readonly kind: PairingKind;
  /** The request's comparison code, as the Host chose it and shows it to whoever decides; null
   * until the Host said it (a request sent again after a restart, before its first answer). */
  readonly comparisonCode: string | null;
  readonly expiresAt: number | null;
  readonly scopes: readonly Scope[];
  readonly deviceName: string;
}

/**
 * Each step of a pairing, as the screens show it. `checking`, `requesting`, `waiting`,
 * `confirming` and `leaving` are under way; the rest wait for the user.
 */
/** A request as a page names it: local (this computer's Host window) or by invitation; with
 * its Host's address (null if no longer saved here) and the name it asked under, to review that
 * Host's access again without asking anything yet. */
export interface Asked {
  readonly kind: PairingKind;
  readonly requestId: string;
  readonly address: string | null;
  readonly deviceName: string;
}

export type PairingStep =
  | { readonly step: "idle" }
  | { readonly step: "checking"; readonly target: PairingTarget }
  | { readonly step: "invitation_expired"; readonly target: PairingTarget }
  | {
      readonly step: "unreachable";
      /** `server`: something answered, with an error (the Host failing or restarting, a proxy
       * before it): nothing was sent. `offline`: the device has no network, and no route is of
       * this device. `relay_only`: its only routes are a relay's this attempt may not take (the
       * person's choice: `relay`), so nothing was tried. `unsupported`: this build of the App
       * has no Host transport, or no cryptography to check a Host by (a page that is not a
       * secure context). */
      readonly reason: "network" | "timeout" | "server" | "offline" | "relay_only" | "unsupported" | "blocked";
      readonly target: PairingTarget;
      /** No answer (`network`, `timeout`) where a route is on this device's local network, and
       * the platform has a Local Network setting (iOS): `blocked`, the platform saying the App
       * may not reach it now (C18; whether the person decided it cannot say: its alert may still
       * be up); `unknown`, when it cannot say (it may be the setting, or not). Absent otherwise.
       * Either way the platform is watched while a pairing page shows it: once it lets the App
       * through (the alert answered, Settings changed), the same check is made again, by itself. */
      readonly localNetwork?: "blocked" | "unknown";
      /** Its routes list a relay's this attempt did not take (KD-63): `offered`, for the person to
       * choose (`connectThroughRelay`); `unsupported`, this platform has no relay (a browser, an
       * older system). Absent otherwise (none listed, or it was tried). */
      readonly relay?: "offered" | "unsupported";
    }
  | { readonly step: "redirected"; readonly detail: string; readonly target: PairingTarget }
  /** A certificate nothing vouches for, and no signed document listing its key (or a platform
   * that cannot see it): nothing is sent. */
  | { readonly step: "untrusted"; readonly shown: string | null; readonly target: PairingTarget }
  /** The Host's release version or protocol revision is not this App's, or cannot be read:
   * nothing more was sent. `entryId`: a pairing kept, which stays kept (its credential too),
   * to go on with once they match; `target` null when it was gone on with (after a restart). */
  | {
      readonly step: "incompatible";
      readonly compatibility: CompatibilityValue;
      readonly target: PairingTarget | null;
      readonly entryId: string | null;
    }
  /** What answered did not show the identity it must be: nothing secret was sent. A pairing
   * kept (`entryId`) stays kept. */
  | {
      readonly step: "unverified";
      readonly problem: IdentityProblem;
      readonly target: PairingTarget | null;
      readonly entryId: string | null;
    }
  /** Another identity than the saved Host's, or than the invitation's. */
  | { readonly step: "not_this_host"; readonly target: PairingTarget }
  /** This Host is already paired here (or a device of this one waits for its confirmation). */
  | { readonly step: "already_paired"; readonly entryId: string; readonly target: PairingTarget }
  /** A request that may have been sent already (its answer lost) is checked: its credential is
   * confirmed first; only the Host refusing it sends the request again, as it was. */
  | { readonly step: "recovering"; readonly entryId: string }
  /** The Host serving this page takes no first device's request now: `closed` (a device holds
   * `pair`: ask it for an invitation) or `waiting` (another local request waits). Nothing was
   * sent. */
  | { readonly step: "local_unavailable"; readonly reason: "closed" | "waiting"; readonly target: PairingTarget }
  | {
      readonly step: "confirm";
      readonly target: PairingTarget;
      readonly host: FoundHost;
      readonly transport: TransportValue;
      readonly scopes: readonly Scope[];
      /** Entered by hand: the identity comes from the Host itself, to compare by its
       * fingerprint with what the Host shows. */
      readonly compare: boolean;
    }
  /** `saving`: the credential and the request being kept on this device, nothing sent yet;
   * `sending`: kept, and being sent. `target`: null when a kept request is sent again (after a
   * restart). */
  | { readonly step: "requesting"; readonly target: PairingTarget | null; readonly phase: "saving" | "sending" }
  | {
      readonly step: "not_requested";
      /** `wrong_code`, `no_code` (expired, used or replaced), `conflict` (another request had
       * its ID), `refused` (invalid), `storage` (the credential could not be kept: nothing was
       * sent), `saved_changed` (the saved Host changed since the check), `closed` / `busy` (a
       * local request: the first authorization closed, or another local request waits, and
       * the Host refused this credential when asked), `relay_off` (it was to go through the
       * Host's relay, which this device stopped allowing before it went: certainly not sent;
       * kept, its request ID and credential, so that sending it later is this same request), or
       * `unknown` (no answer came: the request may exist; it is kept, and `resume` sends it again
       * as it was). */
      readonly reason: "wrong_code" | "no_code" | "conflict" | "refused" | "storage" | "saved_changed" | "closed" | "busy" | "relay_off" | "unknown";
      readonly target: PairingTarget | null;
      readonly entryId: string | null;
      /** `storage` only: what storage said failed and what it left (null: not said), and the save
       * mode it was asked to keep the request in. */
      readonly storage?: StorageFailure | null;
      readonly outcome?: StorageOutcome | null;
      readonly persistence?: SecretPersistence;
    }
  | {
      readonly step: "waiting";
      readonly request: PendingRequest;
      readonly interrupted: boolean;
      /** Its Host disconnected on this device: nothing goes to it (no poll, no confirmation)
       * until it is connected again, and then the same request is waited for. Never withdrawn
       * or asked for again by this. */
      readonly disconnected?: boolean;
      /** The Host's version found not this App's while waiting: nothing is sent until it is. */
      readonly compatibility: CompatibilityValue | null;
      /** A local request's: whether the Host application's window is shown, as that
       * application told the Host (null: none did). */
      readonly hostWindow?: "shown" | "closed" | null;
    }
  | { readonly step: "stopped"; readonly request: PendingRequest }
  /** Ended as the Host has it; `of`, the request it was (its kind and ID), where known. */
  | { readonly step: "rejected" | "expired" | "invalidated" | "withdrawn"; readonly entryId: string; readonly of?: Asked }
  | { readonly step: "confirming"; readonly entryId: string }
  /** Leaving: the request withdrawn, or the device revoked if it was approved. `interrupted`:
   * no answer came; what it needs is kept, and `resume` (or `withdraw`) goes on. */
  | { readonly step: "leaving"; readonly entryId: string; readonly interrupted: boolean; readonly of?: Asked }
  /** Left after the request could no longer be withdrawn, as the Host's answers showed it:
   * `ended`: this device revoked itself (`revoked`: the Host had it, so it had been approved), or
   * the Host no longer accepts its credential (`not_accepted`: revoked before, or never approved
   * and gone with a restart; which, and when, not known); `approved`: whether an approval is known
   * (the withdrawal answered so, or the revocation proves it), else null. Nothing more is told. */
  | { readonly step: "left"; readonly entryId: string; readonly of?: Asked; readonly ended: "revoked" | "not_accepted"; readonly approved: true | null }
  /** A step whose outcome is unknown (no answer, or storage failed): what it needs is kept,
   * and `resume` continues from it. */
  | {
      readonly step: "interrupted";
      readonly entryId: string;
      readonly storage: StorageFailure | null;
      readonly outcome: StorageOutcome | null;
      /** The Host confirmed this device (its answer came); only saving that here did not
       * finish, the record still `approved` (O24). */
      readonly confirmed?: boolean;
    }
  | {
      readonly step: "saved";
      readonly entryId: string;
      readonly scopes: readonly Scope[];
      readonly persistence: SecretPersistence | null;
    };

/** Pairing as screens borrow it from the App's runtime: they drive it, and never close it
 * (the runtime does). */
export type BorrowedPairing = Omit<PairingService, "close">;

export interface PairingServiceOptions {
  readonly registry: BorrowedRegistry;
  readonly transport: HttpTransport | null;
  /** The platform's cryptography: null where it has none, and then nothing can be checked. */
  readonly crypto: PlatformCrypto | null;
  /** `bytes` random bytes, base64url: a request ID, a credential, a nonce. */
  readonly newKey: (bytes: number) => string;
  /** SHA-256, lowercase hex: the credential's hash, as the Host keeps it. */
  readonly sha256: (text: string) => Promise<string>;
  readonly clock?: Clock;
  readonly activity?: AppActivity;
  /** The device's network: a change begins a check or a poll under way again. */
  readonly network?: DeviceNetwork;
  /** The route prober, borrowed from the App's runtime (shared with supervision); one of its
   * own, on `network`, when none is given. */
  readonly routes?: RouteProber;
  readonly timeouts?: Partial<Timeouts>;
  /** The origin this page was served from (Web), where a Host's local entry may serve it. */
  readonly pageOrigin?: string | null;
  /** The platform's Local Network setting (iOS); none where it has no such setting. */
  readonly localNetwork?: LocalNetwork | null;
}

/** A Host's local entry, as it names itself: plain HTTP on this computer's loopback address, its
 * own port; no other name of this computer is its origin. */
const LOCAL_ENTRY = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

const ALWAYS_ACTIVE: AppActivity = { active: () => true, subscribe: () => () => undefined };

/** What the Host refuses a pairing request for, for good, by its error code: nothing of it
 * stays on the Host. Every other failure leaves it as it may be, and kept here. */
/** A refusal is taken for good only where the request could not have been made before: its first
 * sending, or one sent again once its credential was confirmed to be no device's (`#resend`). */
const REFUSED: Readonly<Record<string, "wrong_code" | "no_code" | "conflict" | "refused" | "closed" | "busy">> = {
  pairing_refused: "wrong_code",
  pairing_unavailable: "no_code",
  request_conflict: "conflict",
  invalid_request: "refused",
  bootstrap_closed: "closed",
  local_request_pending: "busy",
};

/** What a probe that no route passed failed of, most telling first, as a single route's failure
 * reads: the error of the route that says the most, or none tried (offline). */
function unwrapped(error: unknown): unknown {
  if (!(error instanceof RoutesFailed)) return error;
  return mostTelling(error.failures)?.error ?? new HostError("unreachable", "No route of the Host can be tried on this network", { code: "offline" });
}

/** What a storage failure keeping a request said, for `not_requested`'s `storage`. */
function storageOf(error: unknown, target: PairingTarget): { storage: StorageFailure | null; outcome: StorageOutcome | null; persistence: SecretPersistence } {
  const failed = error instanceof HostRegistryError ? error : null;
  return { storage: failed?.storage ?? null, outcome: failed?.outcome ?? null, persistence: target.persistence };
}

/** A name for a Host saved by its address: the address's host. */
function nameOf(address: string): string {
  const host = address.replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/^\[|\]$/g, "");
  return (host || "Host").slice(0, 64);
}

/** The route a step went over, and the network (`epoch`) it was taken on. */
interface Via {
  readonly address: string;
  readonly epoch: number;
}

/** A request waited for: its own controller and timer, ended only when the pairing is left. */
interface Waiting {
  /** The request, its comparison code filled in once the Host says it. */
  request: PendingRequest;
  readonly held: HeldCredential;
  readonly controller: AbortController;
  failures: number;
  polling: boolean;
  stopped: boolean;
  /** The Host's version found this App's in this wait: until then, nothing but `/hello`. */
  confirmed: boolean;
  timer: unknown;
  /** The poll under way's own: a change of network ends it, and it is asked again at once. */
  poll: AbortController | null;
  /** Its Host disconnected here: nothing sent until it is connected again. */
  paused: boolean;
  unsubscribe: () => void;
}

/** What a check verified: kept between confirming and requesting. */
interface Found {
  readonly target: PairingTarget;
  /** The route taken, and the network it was taken on. */
  readonly address: string;
  readonly network: NetworkKind;
  /** The saved record the check was made for; null when none was. */
  readonly record: string | null;
  readonly identity: ConfirmedIdentity["identity"];
  readonly trust: ConfirmedIdentity["trust"];
  readonly listed: ConfirmedIdentity["listed"];
  readonly transport: TransportValue;
}

export class PairingService {
  readonly #registry: BorrowedRegistry;
  readonly #transport: HttpTransport | null;
  readonly #crypto: PlatformCrypto | null;
  readonly #newKey: (bytes: number) => string;
  readonly #sha256: (text: string) => Promise<string>;
  readonly #clock: Clock;
  readonly #activity: AppActivity;
  readonly #routes: RouteProber;
  readonly #timeouts: Partial<Timeouts> | undefined;
  readonly #pageOrigin: string | null;
  readonly #localNetwork: LocalNetwork | null;
  /** The platform watched for the unreachable step shown (its Local Network setting), while a
   * pairing page is attached: stopped with what began it (`#end`), and when the last page leaves
   * (`detach`), begun again for the same step when one comes back (`attach`). */
  #watching: (() => void) | null = null;
  readonly #unsubscribe: () => void;

  // The step shown, and who listens to it.
  #step: PairingStep = { step: "idle" };
  readonly #listeners = new Set<() => void>();

  // The current pairing: its generation and all it owns.
  #generation = 0;
  #controller: AbortController | null = null;
  #timer: unknown = null;
  #found: Found | null = null;
  #pending: Waiting | null = null;
  #queued: PairingTarget | null = null;

  // Choosing the Host here is the pairing page's intent: only while one shows it
  /** Pairing pages shown now (`attach`, `detach`). */
  #pages = 0;
  /** The choosing under way, ended when its page leaves before it is written. */
  #choosing: AbortController | null = null;
  /** A pairing confirmed with the Host whose choosing waits for its page to come back. */
  #unchosen: { readonly entry: HostEntry; readonly signal: AbortSignal; readonly fresh: () => boolean } | null = null;

  // Closing: work under way, which closing lets end.
  #closed = false;
  #closing: Promise<void> | null = null;
  readonly #settling = new Set<Promise<void>>();

  constructor(options: PairingServiceOptions) {
    this.#registry = options.registry;
    this.#transport = options.transport;
    this.#crypto = options.crypto;
    this.#newKey = options.newKey;
    this.#sha256 = options.sha256;
    this.#clock = options.clock ?? systemClock;
    this.#activity = options.activity ?? ALWAYS_ACTIVE;
    const network = options.network ?? unchangingNetwork();
    this.#routes = options.routes ?? new RouteProber({ network, clock: this.#clock });
    this.#timeouts = options.timeouts;
    this.#pageOrigin = options.pageOrigin ?? null;
    this.#localNetwork = options.localNetwork ?? null;
    this.#unsubscribe = network.subscribe(this.#networkChanged);
  }

  /** For `useSyncExternalStore`: called after every change. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): PairingStep => this.#step;

  /** A new pairing asked for while the current one is under way: it begins once that one
   * holds nothing a new one would lose. */
  readonly queued = (): PairingTarget | null => this.#queued;

  toJSON(): PairingStep {
    return this.#step;
  }

  // Helpers

  #show(step: PairingStep): void {
    this.#step = step;
    this.#listeners.forEach((listener) => listener());
  }

  /** Whether the current pairing is sending something, or waits on its answer: checking a
   * request possibly sent (`recovering`) too, whose outcome is its own. */
  #busy(): boolean {
    const waiting = this.#pending;
    const working = ["requesting", "recovering", "confirming", "leaving"].includes(this.#step.step);
    return working || (waiting !== null && (waiting.polling || !waiting.stopped));
  }

  /** Work closing lets end. */
  #settle(work: Promise<void>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.#settling.add(settled);
    void settled.then(() => this.#settling.delete(settled));
  }

  /** Begin the pairing asked for meanwhile, once the current one holds nothing. */
  #next(): void {
    const queued = this.#queued;
    if (this.#closed || queued === null || this.#busy()) return;
    this.#queued = null;
    void this.#check(queued);
  }

  /** End the current pairing's requests and timer; what they still receive is dropped. */
  #end(): void {
    this.#unwatch();
    this.#unchosen = null;
    this.#generation += 1;
    this.#controller?.abort();
    this.#controller = null;
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Begin a generation: what it starts is its own. */
  #begin(): { generation: number; signal: AbortSignal; fresh: () => boolean } {
    this.#end();
    this.#controller = new AbortController();
    const generation = this.#generation;
    return { generation, signal: this.#controller.signal, fresh: () => generation === this.#generation };
  }

  /** Refuse (nothing sent) a request through the saved Host `entryId`'s relay once this device no
   * longer allows it: read as it is now, right before each goes, a probe's too. */
  #relayStill(entryId: string): void {
    const saved = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
    if (saved !== undefined && !saved.relayAllowed) throw new HostError("forbidden", "This device no longer connects to this Host through its relay", { code: "relay_not_allowed" });
  }

  #client(address: string, pin: string | null): HostClient {
    if (this.#transport === null) throw new HostError("unreachable", "This platform has no Host transport yet");
    return new HostClient({ baseUrl: address, transport: this.#transport, timeouts: this.#timeouts, pin });
  }

  /** Probe `routes` (`reachRoute` over each, the one `preferred` on this network first): the
   * first that proves the identity `expected`. A relay's route only by the person's choice
   * (`relay`, KD-63): this attempt's own, or the saved Host's (`of`), which each of its requests
   * reads again as it goes (`#relayStill`): withdrawn meanwhile, none goes through it. */
  #probe(
    routes: readonly string[],
    pinOf: (address: string) => string | null,
    expected: Expected,
    { askHello, preferred = null, signal, relay, of = null }: { readonly askHello: boolean; readonly preferred?: string | null; readonly signal: AbortSignal; readonly relay: boolean; readonly of?: string | null },
  ): Promise<Taken<RouteReached>> {
    const clientOf = (address: string) => {
      const client = this.#client(address, pinOf(address));
      return of !== null && routeKind(address) === "relay" ? client.guarded(() => this.#relayStill(of)) : client;
    };
    const attempt = (address: string, probing: AbortSignal) => reachRoute(clientOf(address), expected, this.#crypto!, () => this.#clock.now(), { observe: true, askHello, signal: probing });
    return this.#routes.probe(routes, attempt, { preferred, signal, relay });
  }

  /**
   * The kept pairing's Host as it is now, right before a step of it: over one of its saved
   * Host's routes, probed again, its identity (the one the credential was made for) shown by
   * its signed document, a TLS key it changed followed once that identity lists it (observed,
   * where the platform can) and recorded on the saved Host, which keeps its identity and the
   * credential. `askHello`: its version asked first (`/hello`), as a wait does once: another's
   * than this App's ends it there (`version_mismatch`), nothing more sent. Returns the client
   * the step's requests go over (held to the key, where keys are seen). No route proving the
   * identity: the most telling failure, thrown.
   */
  /** Whether the person disconnected the saved Host `entryId` on this device. */
  #disconnected(entryId: string): boolean {
    return this.#registry.snapshot().hosts.find((host) => host.id === entryId)?.disconnected === true;
  }

  /** Nothing goes to a Host disconnected here: a step about to send ends as one with no answer
   * (what it needs is kept), and goes on once the Host is connected again. Whether a request may
   * go through the Host's relay is the route's own question, asked as each goes (`#relayStill`):
   * a route taken before (the relay's) never keeps a step from its direct routes. */
  #stillConnected(entryId: string): void {
    if (this.#disconnected(entryId)) throw new HostError("unreachable", "This Host is disconnected on this device", { code: "disconnected" });
  }

  async #reach(
    entryId: string,
    held: HeldCredential,
    signal: AbortSignal,
    askHello = false,
  ): Promise<{ readonly sending: HostClient; readonly compatibility: CompatibilityValue | null; readonly via: Via }> {
    const entry = this.#registry.snapshot().hosts.find((host) => host.id === entryId);
    if (entry === undefined) throw new HostRegistryError("not_found", "The saved Host is gone");
    this.#stillConnected(entryId);
    const pinOf = (address: string) => {
      const trust = entry.routes.find((route) => route.address === address)?.trust;
      return trust?.kind === "pinned" ? (trust.pins[0] ?? null) : null;
    };
    const network = this.#routes.network;
    const preferred = network === "none" ? null : (entry.preferred[network] ?? null);
    const expected = { identityKey: held.identityKey, sequence: entry.identity.sequence };
    if (entry.routes.length === 0) {
      throw new HostError("unreachable", "The saved Host has no address: it withdrew its own", { code: "no_route" });
    }
    let taken: Taken<RouteReached>;
    try {
      taken = await this.#probe(entry.routes.map((route) => route.address), pinOf, expected, { askHello, preferred, signal, relay: entry.relayAllowed, of: entryId });
    } catch (error) {
      throw unwrapped(error);
    }
    const { reached, versions } = taken.value;
    await recordReached(this.#registry, entry, taken.address, reached, taken.network);
    // Disconnected while it was probed: nothing more goes to it, not even a challenge. Through
    // its relay (the route this step takes), each request asks again first whether it may.
    this.#stillConnected(entryId);
    const via = { address: taken.address, epoch: taken.epoch };
    const sending = taken.kind === "relay" ? reached.sending.guarded(() => this.#relayStill(entryId)) : reached.sending;
    return { sending, compatibility: askHello ? compatibilityOf(versions) : null, via };
  }

  /** A step over the route `via` (null: none taken yet) ended with `error`, or served (`null`):
   * a route that failed it (`routeFailed`) is tried after every other on the network it was
   * taken on, one that served as any other again there. A step ending after the network changed
   * (a change running its course) changes nothing of the new one. */
  #after(via: Via | null, error: unknown | null): void {
    if (via === null) return;
    if (error === null) this.#routes.restore(via.address, via.epoch);
    else if (routeFailed(error)) this.#routes.demote(via.address, via.epoch);
  }

  /** Prove, right before a secret goes over `client`, that the identity answers there. */
  async #prove(client: HostClient, held: Pick<HeldCredential, "identityKey" | "hostId">, signal: AbortSignal): Promise<void> {
    await prove(client, held, this.#crypto!, this.#newKey(32), { signal });
  }

  /** Whether the saved Host `entryId` is still saved, as this tab last read it. */
  #saved(entryId: string): boolean {
    return this.#registry.snapshot().hosts.some((host) => host.id === entryId);
  }

  /** The step a kept pairing stays at when `error` is not the Host's refusal of it: a version
   * not this App's, or an identity not shown; null for any other (no answer, storage). */
  #kept(entryId: string, error: unknown, target: PairingTarget | null = null): PairingStep | null {
    const versions = versionProblem(error);
    if (versions !== null) return { step: "incompatible", compatibility: versions, target, entryId };
    if (error instanceof IdentityError) return { step: "unverified", problem: error.problem, target, entryId };
    return null;
  }

  /** `step`, an unreachable Host whose routes list a relay's: offered when this attempt did not
   * allow it (`relay`), unless this platform has none (a browser); said unsupported when it was
   * tried and this system could not take it (`error`'s failure there). */
  #relayOf(step: PairingStep, error: unknown, relay: boolean): PairingStep {
    if (step.step !== "unreachable" || !["network", "timeout", "server", "relay_only"].includes(step.reason)) return step;
    if (!step.target.routes.some((route) => routeKind(route) === "relay")) return step;
    if (!relay) return { ...step, relay: this.#transport?.seesKeys === true ? "offered" : "unsupported" };
    const failures = error instanceof RoutesFailed ? error.failures : [];
    const refused = failures.some(({ kind, error: why }) => kind === "relay" && why instanceof HostError && why.detail.code === "relay_unsupported");
    return refused ? { ...step, relay: "unsupported" } : step;
  }

  /** `step`, an unreachable Host whose routes include one on this device's local network, with
   * what the platform says of its Local Network setting there: `denied` only as it says so;
   * `unknown` when it cannot say; let through (`allowed`), nothing of it (the Host is just not
   * reached). Asks nothing of the Host. */
  async #localNetworkOf(step: PairingStep): Promise<PairingStep> {
    if (step.step !== "unreachable" || (step.reason !== "network" && step.reason !== "timeout") || this.#localNetwork === null) return step;
    const local = step.target.routes.find((route) => routeKind(route) === "lan");
    if (local === undefined) return step;
    const said = await this.#localNetwork.check(local).catch((): LocalNetworkAccess => "unknown");
    return said === "allowed" ? step : { ...step, localNetwork: said };
  }

  /** Watch the platform for the step shown, when it says something of the Local Network
   * setting and a pairing page shows it: let through (the person allowing it, in its alert or in
   * Settings), the same check is made again, once, while that step is still the one shown. */
  #watch(): void {
    const step = this.#step;
    if (this.#watching !== null || this.#pages === 0 || this.#closed || this.#localNetwork === null) return;
    if (step.step !== "unreachable" || step.localNetwork === undefined) return;
    const local = step.target.routes.find((route) => routeKind(route) === "lan");
    if (local === undefined) return;
    const { target } = step;
    // This watch's, until it is stopped or tells: what it tells after is not acted on.
    let own = true;
    const stop = this.#localNetwork.watch(local, () => {
      if (!own) return;
      own = false;
      this.#watching = null;
      if (this.#step === step && !this.#closed) void this.begin(target);
    });
    if (!own) return;
    this.#watching = () => {
      own = false;
      stop();
    };
  }

  #unwatch(): void {
    this.#watching?.();
    this.#watching = null;
  }

  /** Show `step`, its check's end: watched, when it says something of the Local Network setting
   * (a new check, another invitation, a cancel, the last page leaving or the service closing
   * ends the watch first). */
  #showFailed(step: PairingStep): void {
    this.#show(step);
    this.#watch();
  }

  /** The step an error says the check ended at, when it is not one to continue past. */
  #checkFailed(error: unknown, target: PairingTarget): PairingStep {
    if (error instanceof RoutesFailed) {
      const failure = mostTelling(error.failures);
      // Nothing tried: offline, or (online) only a relay's route, waiting for the person.
      if (failure === null) return { step: "unreachable", reason: error.network !== "none" && error.withheld.length > 0 ? "relay_only" : "offline", target };
      return this.#checkFailed(failure.error, { ...target, address: failure.address });
    }
    const kind = error instanceof HostError ? error.kind : "unreachable";
    const answered = error instanceof HostError && error.detail.status !== undefined;
    const versions = versionProblem(error);
    if (versions !== null) return { step: "incompatible", compatibility: versions, target, entryId: null };
    if (error instanceof IdentityError) {
      return error.problem === "identity"
        ? { step: "not_this_host", target }
        : { step: "unverified", problem: error.problem, target, entryId: null };
    }
    if (kind === "untrusted") {
      const shown = error instanceof HostError ? (error.detail.spki ?? null) : null;
      return { step: "untrusted", shown, target };
    }
    if (kind === "redirected") return { step: "redirected", detail: (error as HostError).message, target };
    if (NOT_THIS_PROTOCOL.has(kind)) {
      return { step: "incompatible", compatibility: unreadable("identity"), target, entryId: null };
    }
    // A failure to retry: no answer, or an error answered (the Host failing or restarting).
    const reason = kind === "timeout" ? "timeout" : answered ? "server" : "network";
    return { step: "unreachable", reason, target };
  }

  // Checking

  async #check(target: PairingTarget): Promise<void> {
    const { signal, fresh } = this.#begin();
    this.#found = null;
    // A new pairing leaves a request waited for: it stays kept, to be waited for again.
    if (this.#pending !== null) this.#forget(this.#pending);
    if (target.expected !== null && this.#clock.now() >= target.expected.expiresAt) {
      this.#show({ step: "invitation_expired", target });
      return;
    }
    if (this.#transport === null || this.#crypto === null) {
      this.#show({ step: "unreachable", reason: "unsupported", target });
      return;
    }
    // Only routes this platform may connect to are tried (a Web page's policy can refuse some);
    // none, and it says so: nothing sent, no address put in place of the one given.
    const sender = this.#transport;
    const routes = sender.reaches === undefined ? target.routes : target.routes.filter((route) => sender.reaches!(route));
    if (routes.length === 0) {
      this.#show({ step: "unreachable", reason: "blocked", target });
      return;
    }
    const crypto = this.#crypto;
    this.#show({ step: "checking", target });

    // The saved Host the check is for, as storage holds it now (under the storage lock, not
    // this tab's copy): the invitation's identity's, or the one at the address.
    let record: string | null;
    let entry: HostEntry | undefined;
    try {
      const named = target.expected === null ? null : await hostIdOf(target.expected.identityKey, crypto);
      record = named === null ? null : await this.#registry.recordOf(named);
      record ??= await this.#registry.recordAt(target.address);
      entry = this.#registry.snapshot().hosts.find((host) => host.id === record);
    } catch (error) {
      if (fresh()) this.#show({ step: "not_requested", reason: "storage", target, entryId: null, ...storageOf(error, target) });
      return;
    }
    if (!fresh()) return;
    if (entry !== undefined && ["approved", "confirmed", "leaving"].includes(entry.credential.stage ?? "")) {
      this.#show({ step: "already_paired", entryId: entry.id, target });
      return;
    }

    const expectedKey = target.expected?.identityKey ?? entry?.identity.identityKey ?? null;
    if (target.expected !== null && entry?.identity.identityKey != null && entry.identity.identityKey !== expectedKey) {
      this.#show({ step: "not_this_host", target });
      return;
    }
    const expected = { identityKey: expectedKey, sequence: entry?.identity.sequence ?? 0 };
    const pinOf = (address: string) => {
      const trust = entry?.routes.find((route) => route.address === address)?.trust;
      return target.expected?.spki ?? (trust?.kind === "pinned" ? (trust.pins[0] ?? null) : null);
    };

    // Over each route, the Host's version, then its identity, asked with nothing secret. A
    // certificate nothing vouches for (or another key than the one pinned) is observed
    // (native): trusted only if the identity's signed document lists the key it shows
    // (`reachRoute`).
    let taken: Taken<RouteReached>;
    // A relay's route only by the person's choice: this attempt's, or the saved Host's (read
    // again as each of its requests goes).
    const relay = target.relay === true || (entry?.relayAllowed ?? false);
    try {
      taken = await this.#probe(routes, pinOf, expected, { askHello: true, signal, relay, of: target.relay === true ? null : (entry?.id ?? null) });
    } catch (error) {
      const failed = await this.#localNetworkOf(this.#relayOf(this.#checkFailed(error, target), error, relay));
      if (fresh()) this.#showFailed(failed);
      return;
    }
    if (!fresh()) return;
    const { address, network } = taken;
    const { reached } = taken.value;
    const { verified } = reached;
    const { document } = verified;
    const shown = { ...target, address };

    // Over what: plain HTTP to another machine is never trusted, whatever answered. Where keys
    // are seen (native), the connection is held to the key the document listed from now on:
    // pinned, whoever vouched for its certificate.
    const transport: TransportValue = reached.held
      ? { state: "pinned", key: verified.spki, listed: true }
      : transportOf(address, { tls: verified.tls, spki: verified.spki }, document.tls_spki);
    const fingerprint = (await fingerprintOf(document.identity_key, crypto)) ?? "";
    if (!fresh()) return;
    if (entry?.identity.identityKey != null && entry.identity.identityKey !== document.identity_key) {
      this.#show({ step: "not_this_host", target: shown });
      return;
    }
    if (target.kind === "local") {
      // Whether a first device may ask now, read where it is asked; nothing is sent otherwise.
      let open;
      try {
        open = await reached.sending.localState({ signal });
      } catch (error) {
        const failed = await this.#localNetworkOf(this.#checkFailed(error, shown));
        if (fresh()) this.#showFailed(failed);
        return;
      }
      if (!fresh()) return;
      if (!open.open) {
        this.#show({ step: "local_unavailable", reason: open.waiting ? "waiting" : "closed", target: shown });
        return;
      }
    }

    this.#found = {
      target: shown,
      address,
      network,
      record,
      identity: { hostId: document.host_id, identityKey: document.identity_key, fingerprint, sequence: document.sequence },
      // The key this connection showed first: the one the native transport pins.
      trust: { kind: reached.trust.kind, pins: [...reached.trust.pins] },
      listed: { routes: document.routes, tlsSpki: document.tls_spki },
      transport,
    };
    this.#show({
      step: "confirm",
      target: shown,
      host: { hostId: document.host_id, fingerprint, version: document.version },
      transport,
      scopes: target.kind === "local" ? LOCAL_SCOPES : PAIRING_SCOPES,
      compare: target.expected === null && target.kind !== "local",
    });
  }

  /**
   * Check `target` and show what was found: asked from an invitation, or an address and code
   * entered by hand. One asked for while a pairing is under way waits for it to end.
   */
  begin(asked: Omit<PairingTarget, "kind"> & { readonly kind?: PairingKind }): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const target: PairingTarget = { ...asked, kind: asked.kind ?? "invitation" };
    let routes: string[];
    try {
      routes = [...new Set([target.address, ...target.routes].map((route) => normalizeHostAddress(route)))];
    } catch {
      this.#show({ step: "unreachable", reason: "network", target });
      return Promise.resolve();
    }
    const checked = { ...target, address: routes[0]!, routes };
    if (this.#busy()) {
      this.#queued = checked;
      this.#listeners.forEach((listener) => listener());
      return Promise.resolve();
    }
    return this.#check(checked);
  }

  /**
   * Check the Host shown unreachable again, this attempt allowed to connect through its relay
   * (KD-63): the person's choice, after the page asked them (what the relay sees). Only from
   * `unreachable` offering it; nothing else changes, and nothing is kept until a request is.
   */
  connectThroughRelay(): Promise<void> {
    const step = this.#step;
    if (this.#closed || step.step !== "unreachable" || step.relay !== "offered") return Promise.resolve();
    return this.begin({ ...step.target, relay: true });
  }

  /**
   * The Host's local entry this page was served from: its origin, when it is one
   * (`http://127.0.0.1:<port>`) and a Host answers `/hello` there; null otherwise. Nothing but
   * `/hello` is asked: whose Host it is, `beginLocal` proves before anything is sent.
   */
  async localEntry(options: { readonly signal?: AbortSignal } = {}): Promise<string | null> {
    const origin = this.#pageOrigin;
    if (this.#closed || origin === null || !LOCAL_ENTRY.test(origin) || this.#transport === null) return null;
    try {
      const { hello } = await this.#client(origin, null).hello(options);
      return hello.product === "alphaavatar" ? origin : null;
    } catch {
      return null;
    }
  }

  /**
   * Ask the Host serving this page (`address`, this page's own origin), on its own computer, as
   * a first device, without a code. A local request this device keeps for it already is gone on
   * with instead: never a second one beside it.
   */
  async beginLocal(asked: { readonly address: string; readonly deviceName: string; readonly persistence: SecretPersistence }): Promise<void> {
    if (this.#closed) return;
    let kept: HeldCredential | null = null;
    let entryId: string | null = null;
    try {
      entryId = await this.#registry.recordAt(normalizeHostAddress(asked.address));
      kept = entryId === null ? null : await this.#registry.credential(entryId);
    } catch {
      kept = null;
    }
    if (entryId !== null && kept?.kind === "local" && (kept.stage === "unsent" || kept.stage === "sent")) {
      await this.resume(entryId);
      return;
    }
    await this.begin({ kind: "local", address: asked.address, routes: [asked.address], code: "", generation: null, expected: null, deviceName: asked.deviceName, persistence: asked.persistence });
  }

  // Requesting

  /** Send the kept request, as it was made; its outcome decides what is kept. */
  async #submit(entryId: string, held: HeldCredential, target: PairingTarget | null, signal: AbortSignal, fresh: () => boolean): Promise<void> {
    let made;
    let asked = false;
    let via: Via | null = null;
    try {
      const reached = await this.#reach(entryId, held, signal);
      const { sending } = reached;
      via = reached.via;
      if (!fresh()) return;
      await this.#prove(sending, held, signal);
      if (!fresh()) return;
      const credentialSha256 = await this.#sha256(held.credential.reveal());
      this.#stillConnected(entryId);
      asked = true;
      made =
        held.kind === "local"
          ? await sending.submitLocal(held.requestId, { deviceName: held.deviceName, scopes: held.scopes, credentialSha256 }, { signal })
          : await sending.submitPairing(held.requestId, { code: held.code, generation: held.generation, deviceName: held.deviceName, scopes: held.scopes, credentialSha256 }, { signal });
      this.#after(via, null);
    } catch (error) {
      this.#after(via, error);
      if (!fresh()) return;
      // Dropped only when the Host refused it for good, answering it (not the identity or the
      // challenge before it): then nothing of it is on the Host. Any other outcome keeps it, to
      // be sent again as it was (the Host finds the same request): a version not this App's,
      // an identity not shown, another request's refusal, no answer.
      const code = asked && error instanceof HostError ? error.detail.code : undefined;
      if (code === "already_paired") {
        // Its credential is a device's: approved before an answer was lost. It confirms.
        await this.#confirmDevice(entryId, held, null);
        return;
      }
      const reason = code === undefined ? undefined : REFUSED[code];
      if (error instanceof HostError && error.detail.code === "relay_not_allowed") {
        // Refused here before it went (the relay withdrawn on this device): never sent. Kept as
        // it is, to be sent as this same request (`resume`).
        this.#show({ step: "not_requested", reason: "relay_off", target, entryId });
      } else if (reason !== undefined) {
        await this.#registry.clearCredential(entryId, held.requestId).catch(() => undefined);
        if (!fresh()) return;
        this.#show({ step: "not_requested", reason, target, entryId: null });
      } else {
        this.#show(this.#kept(entryId, error, target) ?? { step: "not_requested", reason: "unknown", target, entryId });
      }
      this.#next();
      return;
    }
    if (!fresh()) return;

    try {
      await this.#registry.advance(entryId, held.requestId, { stage: "sent" });
    } catch (error) {
      if (!fresh()) return;
      if (error instanceof HostRegistryError && error.kind === "superseded") {
        this.#show({ step: "not_requested", reason: "saved_changed", target, entryId: null });
        this.#next();
        return;
      }
      // The request was made: waiting for it goes on, and a restart finds it unsent and sends
      // it again, which finds the same request.
    }
    const expiresAt = Date.parse(made.expires_at);
    const request: PendingRequest = {
      entryId,
      requestId: held.requestId,
      kind: held.kind,
      comparisonCode: made.comparison_code,
      expiresAt: Number.isNaN(expiresAt) ? held.expiresAt : expiresAt,
      scopes: held.scopes,
      deviceName: held.deviceName,
    };
    if (!fresh()) return;
    this.#wait(this.#waiting(request, held));
  }

  /** Ask the Host for access, once: from `confirm`. */
  async request(): Promise<void> {
    if (this.#closed) return;
    const found = this.#found;
    if (this.#step.step !== "confirm" || found === null) return;
    const { signal, fresh } = this.#begin();
    const { target } = found;
    this.#show({ step: "requesting", target, phase: "saving" });

    // The credential, made here and kept, with what the request is made of, before it goes.
    const requestId = this.#newKey(16);
    const credential = new DeviceCredential(this.#newKey(32));
    const scopes = target.kind === "local" ? LOCAL_SCOPES : PAIRING_SCOPES;
    let entry: HostEntry;
    try {
      entry = await this.#registry.beginPairing(
        {
          address: found.address,
          manual: true,
          record: found.record,
          name: nameOf(found.address),
          identity: found.identity,
          trust: found.trust,
          listed: found.listed,
          network: found.network,
          relay: target.relay === true,
        },
        {
          requestId,
          credential,
          kind: target.kind,
          code: target.code,
          generation: target.generation ?? null,
          deviceName: target.deviceName,
          scopes,
          persistence: target.persistence,
          expiresAt: target.expected?.expiresAt ?? null,
        },
      );
    } catch (error) {
      if (fresh()) {
        const kind = error instanceof HostRegistryError ? error.kind : null;
        if (kind === "paired") {
          const id = this.#registry.snapshot().hosts.find((host) => host.identity.hostId === found.identity.hostId)?.id;
          if (id !== undefined) this.#show({ step: "already_paired", entryId: id, target });
        } else {
          // Forgotten, pointed elsewhere or another identity since the check: not this
          // check's any more, and nothing is sent. Checking again is the user's choice.
          const changed = kind !== null && ["forgotten", "not_found", "target_changed", "identity_changed", "replayed"].includes(kind);
          this.#show(changed ? { step: "not_requested", reason: "saved_changed", target, entryId: null } : { step: "not_requested", reason: "storage", target, entryId: null, ...storageOf(error, target) });
        }
        this.#next();
      }
      return;
    }
    if (!fresh()) return;
    this.#show({ step: "requesting", target, phase: "sending" });

    const held: HeldCredential = {
      credential,
      hostId: found.identity.hostId,
      identityKey: found.identity.identityKey,
      stage: "unsent",
      requestId,
      kind: target.kind,
      code: target.code,
      generation: target.generation ?? null,
      deviceName: target.deviceName,
      deviceId: null,
      scopes,
      persistence: entry.credential.persistence ?? target.persistence,
      expiresAt: target.expected?.expiresAt ?? null,
    };
    await this.#submit(entry.id, held, target, signal, fresh);
  }

  // Waiting

  /** Stop waiting for `waiting` for good: its timer cleared, a poll under way ended. */
  #forget(waiting: Waiting): void {
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = null;
    waiting.controller.abort();
    waiting.unsubscribe();
    if (this.#pending === waiting) this.#pending = null;
  }

  /** The address of a Host saved here, as the registry has it now. */
  #addressOf(entryId: string): string | null {
    return this.#registry.snapshot().hosts.find((saved) => saved.id === entryId)?.address ?? null;
  }

  /** Ends the wait as the Host decided it, or as it lapsed: what is kept for it goes. */
  async #ended(waiting: Waiting, step: "rejected" | "expired" | "invalidated" | "withdrawn"): Promise<void> {
    this.#forget(waiting);
    const { entryId, requestId, kind, deviceName } = waiting.request;
    await this.#registry.clearCredential(entryId, requestId).catch(() => undefined);
    this.#show({ step, entryId, of: { kind, requestId, address: this.#addressOf(entryId), deviceName } });
    this.#next();
  }

  #later(waiting: Waiting, delay: number): void {
    if (waiting.stopped || this.#pending !== waiting) return;
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = this.#clock.setTimeout(() => {
      waiting.timer = null;
      if (this.#activity.active()) this.#settle(this.#poll(waiting));
    }, delay);
  }

  /** A poll (or what goes before it) that failed otherwise: asked again later. */
  #pollFailed(waiting: Waiting): void {
    waiting.failures += 1;
    if (waiting.stopped) {
      this.#next();
      return;
    }
    this.#show({ step: "waiting", request: waiting.request, interrupted: true, compatibility: null });
    this.#later(waiting, Math.min(POLL_MAX_MS, POLL_MS * 2 ** waiting.failures));
  }

  /** The pairing waited for is no longer the one kept (forgotten, replaced or gone on with,
   * in another tab too): it is waited for no more, and its credential no longer sent. */
  #gone(waiting: Waiting): void {
    this.#forget(waiting);
    this.#show({ step: "not_requested", reason: "saved_changed", target: null, entryId: null });
    this.#next();
  }

  /** Its Host disconnected here: no poll under way, none due; said so, the request kept as it is.
   * Connected again, it is polled at once (`#waiting`'s subscription). */
  #pause(waiting: Waiting): void {
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = null;
    waiting.poll?.abort();
    waiting.paused = true;
    if (this.#pending === waiting && !waiting.stopped) this.#show({ step: "waiting", request: waiting.request, interrupted: false, compatibility: null, disconnected: true });
  }

  /** One poll at a time, a challenge before it, the version confirmed once in the wait. */
  async #poll(waiting: Waiting): Promise<void> {
    if (waiting.polling || waiting.stopped || this.#pending !== waiting) return;
    if (this.#disconnected(waiting.request.entryId)) {
      this.#pause(waiting);
      return;
    }
    waiting.paused = false;
    // Its expiry is the Host's to say, as it answers: approved before it, a request is
    // approved, whatever this device's clock says now.
    const { request, held } = waiting;
    waiting.polling = true;

    // Still the pairing kept, as storage holds it now, and where its saved Host is now.
    let kept: HeldCredential | null;
    try {
      kept = await this.#registry.credential(request.entryId);
    } catch (error) {
      waiting.polling = false;
      if (this.#pending !== waiting) return;
      if (error instanceof HostRegistryError && error.kind !== "storage") this.#gone(waiting);
      else this.#pollFailed(waiting);
      return;
    }
    waiting.polling = false;
    if (this.#pending !== waiting) return;
    if (kept === null || kept.requestId !== request.requestId || (kept.stage !== "unsent" && kept.stage !== "sent")) {
      this.#gone(waiting);
      return;
    }
    if (waiting.stopped || this.#pending !== waiting) return;

    waiting.polling = true;
    // Its own: a change of network ends it, and it is asked again at once, over the new one.
    const poll = new AbortController();
    const ended = () => poll.abort();
    waiting.controller.signal.addEventListener("abort", ended, { once: true });
    waiting.poll = poll;
    const signal = poll.signal;
    let state: string | null = null;
    let deviceId: string | null = null;
    let comparisonCode: string | null = null;
    let differs: CompatibilityValue | null = null;
    let hostWindow: "shown" | "closed" | null = null;
    let gone = false;
    let asked = false;
    let via: Via | null = null;
    try {
      // The Host as it is now: its identity, and a TLS key it changed followed.
      const reached = await this.#reach(request.entryId, held, signal, !waiting.confirmed);
      const { sending, compatibility } = reached;
      via = reached.via;
      if (compatibility?.state === "compatible") waiting.confirmed = true;
      else if (compatibility !== null) differs = compatibility;
      if (differs === null) {
        await this.#prove(sending, held, signal);
        this.#stillConnected(request.entryId);
        asked = true;
        const polled = await sending.withCredential(held.credential).pollPairing(request.requestId, { signal });
        state = polled.state;
        deviceId = polled.device_id;
        comparisonCode = polled.comparison_code;
        // A local request: whether the Host's window is shown (its application says so); not
        // read, it is not known, which changes nothing of the request.
        if (request.kind === "local" && state === "pending") hostWindow = (await sending.localState({ signal }).catch(() => null))?.host_window ?? null;
        this.#after(via, null);
      }
    } catch (error) {
      differs = versionProblem(error);
      // No such request, as the poll itself answers (a Host restarted): not any other 404.
      gone = asked && error instanceof HostError && error.kind === "not_found";
      if (!gone) this.#after(via, error);
      if (differs === null && !gone) {
        waiting.polling = false;
        if (this.#pending !== waiting) return;
        if (poll.signal.aborted && !waiting.controller.signal.aborted && !waiting.stopped) {
          this.#settle(this.#poll(waiting)); // Ended by a change of network: asked again now.
        } else {
          this.#pollFailed(waiting);
        }
        return;
      }
    } finally {
      waiting.controller.signal.removeEventListener("abort", ended);
      waiting.poll = null;
    }
    waiting.polling = false;
    if (this.#pending !== waiting) return;
    if (differs !== null) {
      // Kept, and asked again: only /hello, until the Host is this App's version again.
      waiting.confirmed = false;
      if (waiting.stopped) {
        this.#next();
        return;
      }
      this.#show({ step: "waiting", request, interrupted: true, compatibility: differs });
      this.#later(waiting, POLL_MAX_MS);
      return;
    }
    waiting.failures = 0;
    if (comparisonCode !== null && comparisonCode !== waiting.request.comparisonCode) {
      waiting.request = { ...waiting.request, comparisonCode };
    }

    // The Host no longer has it (restarted, or it long ended): approved before, the device
    // confirms by its credential alone; not, it is refused.
    if (gone || state === "approved" || state === "completed") {
      // Disconnected since it was asked: confirming waits until it is connected again (the Host
      // keeps the approval), asked again then.
      if (this.#disconnected(request.entryId)) {
        this.#pause(waiting);
        return;
      }
      this.#forget(waiting);
      await this.#confirmDevice(request.entryId, held, deviceId);
      return;
    }
    if (state !== "pending") {
      await this.#ended(waiting, state as "rejected" | "expired" | "invalidated" | "withdrawn");
      return;
    }
    if (waiting.stopped) {
      this.#next();
      return;
    }
    this.#show({ step: "waiting", request: waiting.request, interrupted: false, compatibility: null, hostWindow });
    this.#later(waiting, POLL_MS);
  }

  #waiting(request: PendingRequest, held: HeldCredential): Waiting {
    const waiting: Waiting = {
      request,
      held,
      controller: new AbortController(),
      failures: 0,
      polling: false,
      stopped: false,
      confirmed: false,
      timer: null,
      poll: null,
      paused: false,
      unsubscribe: () => undefined,
    };
    const offActivity = this.#activity.subscribe((active) => {
      if (!active || this.#pending !== waiting || waiting.stopped || waiting.paused) return;
      if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
      waiting.timer = null;
      this.#settle(this.#poll(waiting));
    });
    // Disconnected here: paused at once (a poll under way ended); connected again: polled at once.
    const offRegistry = this.#registry.subscribe(() => {
      if (this.#pending !== waiting || waiting.stopped) return;
      const disconnected = this.#disconnected(waiting.request.entryId);
      if (disconnected && !waiting.paused) this.#pause(waiting);
      else if (!disconnected && waiting.paused) {
        waiting.paused = false;
        this.#show({ step: "waiting", request: waiting.request, interrupted: false, compatibility: null });
        if (this.#activity.active()) this.#settle(this.#poll(waiting));
      }
    });
    waiting.unsubscribe = () => {
      offActivity();
      offRegistry();
    };
    return waiting;
  }

  /** Wait for `waiting`: polled while the App is in use, at once when it is again. */
  #wait(waiting: Waiting): void {
    if (this.#pending !== null && this.#pending !== waiting) this.#forget(this.#pending);
    this.#pending = waiting;
    waiting.stopped = false;
    this.#show({ step: "waiting", request: waiting.request, interrupted: false, compatibility: null });
    if (this.#activity.active()) this.#settle(this.#poll(waiting));
  }

  /** The device's network changed: a check under way begins again over the new network, and a
   * wait's poll under way (or its next) is asked again at once. A step sending a change runs
   * its course: it is never sent again by itself. */
  readonly #networkChanged = (): void => {
    if (this.#closed) return;
    const step = this.#step;
    if (step.step === "checking") {
      void this.#check(step.target);
      return;
    }
    const waiting = this.#pending;
    if (waiting === null || waiting.stopped || !this.#activity.active()) return;
    if (waiting.poll !== null) {
      waiting.poll.abort();
    } else if (waiting.timer !== null) {
      this.#clock.clearTimeout(waiting.timer);
      waiting.timer = null;
      this.#settle(this.#poll(waiting));
    }
  };

  // Confirming

  /** The last step of a pairing the Host confirmed, and only a local one: choosing its Host here.
   * Chosen only while this pairing is still the user's (the registry checks `signal` under its
   * lock, before writing), so a choice of a pairing left never displaces a later one. Failing,
   * only this step is left (`resume` takes it again). */
  async #choose(entry: HostEntry, signal: AbortSignal, fresh: () => boolean): Promise<void> {
    if (this.#pages === 0) {
      // No page shows it: chosen once one does, never behind another page's back.
      this.#unchosen = { entry, signal, fresh };
      this.#show({ step: "confirming", entryId: entry.id });
      return;
    }
    const choosing = new AbortController();
    const ended = () => choosing.abort();
    signal.addEventListener("abort", ended);
    this.#choosing = choosing;
    try {
      await this.#registry.select(entry.id, { signal: choosing.signal });
    } catch (error) {
      if (fresh()) this.#interrupted(entry.id, error);
      return;
    } finally {
      signal.removeEventListener("abort", ended);
      if (this.#choosing === choosing) this.#choosing = null;
    }
    if (!fresh()) return;
    if (choosing.signal.aborted && this.#registry.snapshot().selectedId !== entry.id) {
      // Its page left before the choice was written, and none was: taken up again, at once if a
      // page is back (its `attach` came while this was ending, and found nothing waiting), else
      // waiting for one. Only one choosing runs at a time; the page leaving again ends it again.
      await this.#choose(entry, signal, fresh);
      return;
    }
    // Written (before the page left, if it did): what storage holds is said as it is.
    this.#show({ step: "saved", entryId: entry.id, scopes: entry.credential.scopes, persistence: entry.credential.persistence });
    this.#next();
  }

  /** Approved: kept so, then the device confirms it holds its credential, and the Host is
   * chosen. Not approved after all (the Host refuses the credential), it ends. */
  async #confirmDevice(
    entryId: string,
    held: HeldCredential,
    deviceId: string | null,
    resend: { readonly target: PairingTarget | null } | null = null,
  ): Promise<void> {
    const { signal, fresh } = this.#begin();
    this.#show(resend === null ? { step: "confirming", entryId } : { step: "recovering", entryId });
    try {
      if (deviceId !== null) await this.#registry.advance(entryId, held.requestId, { stage: "approved", deviceId });
    } catch (error) {
      if (fresh()) this.#interrupted(entryId, error);
      return;
    }

    let device;
    let asked = false;
    let via: Via | null = null;
    try {
      const reached = await this.#reach(entryId, held, signal);
      const { sending } = reached;
      via = reached.via;
      await this.#prove(sending, held, signal);
      this.#stillConnected(entryId);
      asked = true;
      device = await sending.withCredential(held.credential).confirmSelf({ signal });
      this.#after(via, null);
    } catch (error) {
      this.#after(via, error);
      if (!fresh()) return;
      if (asked && error instanceof HostError && error.kind === "unauthorized") {
        // The Host does not know the credential, as confirming it answers (not the identity or
        // the challenge before it): never approved, or revoked since.
        if (resend !== null) {
          // Not approved: the request is sent again as it was (the Host finds it, if it has it).
          this.#show({ step: "requesting", target: resend.target, phase: "sending" });
          await this.#submit(entryId, held, resend.target, signal, fresh);
          return;
        }
        await this.#registry.clearCredential(entryId, held.requestId).catch(() => undefined);
        if (fresh()) this.#show({ step: "invalidated", entryId });
      } else {
        const kept = this.#kept(entryId, error);
        if (kept !== null) this.#show(kept);
        else this.#interrupted(entryId, null);
      }
      this.#next();
      return;
    }
    if (!fresh()) return;

    let entry: HostEntry;
    try {
      entry = await this.#registry.advance(entryId, held.requestId, { stage: "confirmed", deviceId: device.id, scopes: device.scopes });
    } catch (error) {
      if (fresh()) this.#interrupted(entryId, error, true);
      return;
    }
    if (!fresh()) return;
    await this.#choose(entry, signal, fresh);
  }

  #interrupted(entryId: string, error: unknown, confirmed = false): void {
    const storage = error instanceof HostRegistryError ? error.storage : null;
    const outcome = error instanceof HostRegistryError ? error.outcome : null;
    this.#show({ step: "interrupted", entryId, storage, outcome, ...(confirmed ? { confirmed } : {}) });
    this.#next();
  }

  // Leaving

  /** Withdraw the request on the Host, or, approved, revoke the device; only once the Host
   * said so is the credential dropped here. Without an answer it stays kept, as `leaving`. */
  async #leave(entryId: string, held: HeldCredential): Promise<void> {
    const { signal, fresh } = this.#begin();
    const of = { kind: held.kind, requestId: held.requestId, address: this.#addressOf(entryId), deviceName: held.deviceName };
    this.#show({ step: "leaving", entryId, interrupted: false, of });
    try {
      await this.#registry.advance(entryId, held.requestId, { stage: "leaving" });
    } catch (error) {
      if (fresh()) this.#interrupted(entryId, error);
      return;
    }

    let withdrawn = false;
    // What the Host's answers show of the request's history, nothing inferred beyond them.
    let approved: true | null = null;
    let ended: "revoked" | "not_accepted" = "revoked";
    let via: Via | null = null;
    try {
      const reached = await this.#reach(entryId, held, signal);
      const { sending } = reached;
      via = reached.via;
      const authorized = sending.withCredential(held.credential);
      // Before each challenge, and again before the change it is for: nothing is sent to a Host
      // disconnected meanwhile (leaving is kept as it is, and goes on with the same intent later).
      this.#stillConnected(entryId);
      await this.#prove(sending, held, signal);
      this.#stillConnected(entryId);
      try {
        const answer = await authorized.withdrawPairing(held.requestId, { signal });
        withdrawn = answer.state !== "approved" && answer.state !== "completed";
        if (!withdrawn) approved = true;
      } catch (error) {
        // Approved first (or gone with a restart, approved or not): the device revokes itself.
        const code = error instanceof HostError ? error.detail.code : undefined;
        if (code !== "already_approved" && !(error instanceof HostError && error.kind === "not_found")) throw error;
        if (code === "already_approved") approved = true;
      }
      if (!withdrawn) {
        // Disconnected since the withdrawal was answered: neither its challenge nor the revocation
        // is sent; leaving is kept as it is (its stage, its credential).
        this.#stillConnected(entryId);
        await this.#prove(sending, held, signal);
        this.#stillConnected(entryId);
        try {
          await authorized.revokeSelf({ signal });
          approved = true; // The Host had this device: it had been approved
        } catch (error) {
          // A credential the Host does not know, as revoking answers (not the challenge before
          // it): no device to revoke, as after an answer lost. Whether it ever was, not known.
          if (!(error instanceof HostError && error.kind === "unauthorized")) throw error;
          ended = "not_accepted";
        }
      }
    } catch (error) {
      this.#after(via, error);
      if (fresh()) this.#show(this.#kept(entryId, error) ?? { step: "leaving", entryId, interrupted: true, of });
      this.#next();
      return;
    }
    this.#after(via, null);
    if (!fresh()) return;

    try {
      await this.#registry.clearCredential(entryId, held.requestId);
    } catch (error) {
      if (fresh()) this.#interrupted(entryId, error);
      return;
    }
    if (fresh()) this.#show(withdrawn ? { step: "withdrawn", entryId, of } : { step: "left", entryId, of, ended, approved });
    this.#next();
  }

  /** Stop waiting here only: the request stays on the Host, and kept here to wait again. */
  stopWaiting(): void {
    if (this.#closed) return;
    const waiting = this.#pending;
    if (this.#step.step !== "waiting" || waiting === null) return;
    waiting.stopped = true;
    if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
    waiting.timer = null;
    this.#show({ step: "stopped", request: waiting.request });
    this.#next();
  }

  /**
   * Withdraw the pairing kept for `entryId` (the one waited for, if not given): the request on
   * the Host, or the device if it was approved. Its credential is dropped here only once the
   * Host answered; until then it is kept, and leaving goes on at the next `resume`. Given
   * `requestId` (a withdrawal asked about that request), nothing is done unless the pairing kept
   * for the Host is that very request; given null (asked about none), nothing is done at all.
   * Not given: the leaving already under way for the Host goes on (Check status).
   */
  async withdraw(entryId?: string, requestId?: string | null): Promise<void> {
    if (this.#closed) return;
    const id = entryId ?? this.#pending?.request.entryId ?? null;
    if (id === null) return;
    // Asked about one request (`requestId` given): withdrawn only while the pairing kept is that very
    // one; none named (null) is none to withdraw, never "whichever is kept now", which may be
    // another made since for the same Host, here or in another tab.
    if (requestId === null) return;
    if (requestId !== undefined && this.#pending !== null && this.#pending.request.entryId === id && this.#pending.request.requestId !== requestId) return;
    if (this.#pending !== null && this.#pending.request.entryId === id) this.#forget(this.#pending);
    let held: HeldCredential | null;
    try {
      held = await this.#registry.credential(id);
    } catch {
      return;
    }
    if (held === null || !this.#saved(id) || held.stage === "confirmed") return;
    if (requestId !== undefined && held.requestId !== requestId) return;
    if (this.#transport === null || this.#crypto === null) return;
    await this.#leave(id, held);
  }

  /**
   * Go on with the pairing kept for `entryId` (or with the wait shown): as far as it went, it
   * is sent again, waited for, confirmed or left. One kept for another identity than its saved
   * Host's now is never sent there.
   */
  async resume(entryId?: string): Promise<void> {
    if (this.#closed) return;
    const current = this.#pending;
    if (current !== null && (entryId === undefined || current.request.entryId === entryId)) {
      this.#wait(current);
      return;
    }
    if (entryId === undefined || this.#transport === null || this.#crypto === null) return;
    // A pairing confirmed with the Host whose choosing here failed goes on from this very page
    // only: a confirmed Host is never chosen by any other resume.
    const was = this.#step;
    const choosing = was.step === "interrupted" && was.entryId === entryId;
    const { signal, fresh } = this.#begin();
    let held: HeldCredential | null;
    try {
      held = await this.#registry.credential(entryId);
    } catch (error) {
      if (fresh() && error instanceof HostRegistryError && error.kind === "identity_changed") {
        this.#show({ step: "not_requested", reason: "saved_changed", target: null, entryId: null });
      }
      return;
    }
    if (!fresh() || held === null || !this.#saved(entryId)) return;

    switch (held.stage) {
      case "unsent":
        // It may have been sent (its answer lost), approved, and the Host restarted since: its
        // credential is confirmed first, never a second request made for it.
        await this.#confirmDevice(entryId, held, null, { target: null });
        return;
      case "sent": {
        const request: PendingRequest = {
          entryId,
          requestId: held.requestId,
          kind: held.kind,
          comparisonCode: null,
          expiresAt: held.expiresAt,
          scopes: held.scopes,
          deviceName: held.deviceName,
        };
        if (fresh()) this.#wait(this.#waiting(request, held));
        return;
      }
      case "approved":
        await this.#confirmDevice(entryId, held, held.deviceId);
        return;
      case "leaving":
        await this.#leave(entryId, held);
        return;
      case "confirmed": {
        // Confirmed with the Host already: nothing is asked of it again (no request, no
        // confirmation); choosing reads storage back, and writes only what is not there yet.
        const entry = this.#registry.snapshot().hosts.find((saved) => saved.id === entryId);
        if (!choosing || entry === undefined) return;
        this.#show({ step: "confirming", entryId });
        await this.#choose(entry, signal, fresh);
        return;
      }
      default:
        return;
    }
  }

  /** A pairing page shows this pairing (while it is mounted): the Host of a pairing confirmed
   * may be chosen here now, and a choosing left waiting for it goes on (nothing asked of the
   * Host again). One its page left that has not ended yet goes on as it ends (`#choose`). */
  attach(): void {
    this.#pages += 1;
    this.#watch();
    const waiting = this.#unchosen;
    if (this.#closed || waiting === null) return;
    this.#unchosen = null;
    this.#settle(this.#choose(waiting.entry, waiting.signal, waiting.fresh));
  }

  /** A pairing page left: a choosing not written yet is not written (one already written stays
   * so), and the platform is no longer watched for the step shown (watched again when a page
   * comes back to it). Nothing else ends: the step shown, waiting, confirming and what is kept
   * (requests sent, their credentials) go on. */
  detach(): void {
    this.#pages = Math.max(0, this.#pages - 1);
    if (this.#pages > 0) return;
    this.#choosing?.abort();
    this.#unwatch();
  }

  /** Leave the flow on this device: a check abandoned; a pairing kept stays kept (to resume or
   * withdraw later), as nothing on the Host ends with it. */
  cancel(): void {
    if (this.#closed) return;
    const waiting = this.#pending;
    if (waiting !== null) this.#forget(waiting);
    this.#end();
    this.#found = null;
    this.#show({ step: "idle" });
    this.#next();
  }

  // Lifecycle

  async #close(): Promise<void> {
    this.#closed = true;
    this.#unsubscribe();
    this.#queued = null;
    const waiting = this.#pending;
    if (waiting !== null) {
      waiting.stopped = true;
      if (waiting.timer !== null) this.#clock.clearTimeout(waiting.timer);
      waiting.timer = null;
    }
    // What runs is abandoned: everything a later run needs is kept already.
    this.#end();
    if (this.#pending !== null) this.#forget(this.#pending);
    while (this.#settling.size > 0) await Promise.all([...this.#settling]);
  }

  /**
   * Close the service, as the App's runtime ends: no flow begins or goes on afterwards, and
   * nothing changes on the Host. What runs is abandoned, its answers dropped: the credential and
   * how far its pairing went were kept before anything was sent, so a later run goes on from
   * there. Closing again waits for the same close.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }
}
