/**
 * The native side of the App's Host transport on iOS: URLSession and Network.framework (a direct
 * route judged by a pin, or observed: apple/DirectRoute.swift), redirects never followed,
 * certificates trusted by the system or by the SPKI pin the user confirmed. Its Swift is in
 * apple/ (shared with the macOS desktop application: the transport, SPKI pins, identity
 * signatures, the network path) and ios/ (this module's alone: its Expo registration, the Local
 * Network check). The App reaches it through `nativeTransport`
 * (src/platform/http/native-transport.ts), never directly.
 *
 * Ownership: each JS transport instance is an owner, with an ID of its own, within the JS
 * runtime that opened it (a code made once per runtime; a reload makes another). An owner's
 * exchanges and URLSessions are its own: only it cancels or closes them. One JS runtime runs at
 * a time, so the first open from a new one reclaims everything every other runtime's owners
 * left; the module reclaims its runtimes' owners when it is destroyed too.
 *
 * It also watches the device's network path (`NWPathMonitor`) for as long as it lives: its kind,
 * and each change of it, which route probing follows
 * (src/platform/network/device-network.native.ts); and tells whether the Local Network privacy
 * setting lets the App reach an address there now, or waits until it does
 * (src/platform/network/local-network.native.ts).
 */
import { requireOptionalNativeModule } from "expo-modules-core";

/** A relay a request goes through (KD-63): an HTTPS proxy speaking HTTP/1.1 CONNECT at
 * `host`:`port`, its certificate trusted by the system. The request's TLS inside the tunnel is
 * the Host's own, judged by its pin as on any route. */
export interface NativeRelay {
  readonly host: string;
  readonly port: number;
}

export interface NativeRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly timeoutMs: number;
  readonly pin: string | null;
  /** Through a relay (iOS 17 and later; earlier: `unsupported`, unsent); null or absent: direct. */
  readonly relay?: NativeRelay | null;
}

/** One exchange's result: an answer, or why there is none. It never rejects. */
export interface NativeOutcome {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  /** How the certificate that answered was trusted: `system`, `pinned`, or null for HTTP. */
  readonly tls: "system" | "pinned" | null;
  /** The answering certificate's SPKI pin; for `untrusted`, the one it showed. */
  readonly spki: string | null;
  /** `unsupported`: this system cannot send it that way (a relay before iOS 17), nothing sent. */
  readonly failure: "network" | "timeout" | "aborted" | "redirected" | "untrusted" | "unsupported" | null;
  readonly message: string | null;
}

export interface NativeTransportModule {
  /** Open `owner` of JS runtime `runtime`: owners of any other runtime are reclaimed first (each
   * exchange resolves `aborted`, each URLSession is invalidated). Another owner of the same
   * runtime is left alone. Opening an open owner again changes nothing. */
  open(runtime: string, owner: string): void;
  /** One exchange of `owner`, named `id` (unique in the module: the owner's ID and a sequence
   * number). An owner not open (closed, reclaimed, never opened) gets `aborted` at once. */
  send(owner: string, id: string, request: NativeRequest): Promise<NativeOutcome>;
  /** End `owner`'s exchange `id`: it resolves as `aborted`, whatever it would have answered.
   * Another owner's exchange is never touched. */
  cancel(owner: string, id: string): void;
  /** End every exchange of `owner` (each resolves `aborted`), invalidate its URLSessions and
   * forget it; resolves once that is done. For an owner not open: nothing. */
  close(owner: string): Promise<void>;
  /**
   * An observing exchange of `owner`, named `id`: a GET of `url`, whose path must be `/hello` or
   * `/api/host/identity` (anything else resolves `aborted` unsent), with no header but the two
   * version headers, no body, no cookie and no redirect, over a connection of its own (directly
   * over HTTPS, Network.framework; otherwise an ephemeral URLSession) that accepts any
   * certificate only to report its SPKI pin, and ends once it answers.
   */
  observe(owner: string, id: string, request: NativeObserve): Promise<NativeOutcome>;
  /** Whether `signature` (P1363, base64url) is the P-256 key `spki`'s (DER, base64url) over
   * `data` (base64url): CryptoKit's verification, for the Host identity's signatures. */
  verifyP256(spki: string, signature: string, data: string): Promise<boolean>;
  /** The network path's kind as last reported: `wifi`, `wired`, `cellular`, `none` (not
   * satisfied), or `unknown` (another kind, or none reported yet). */
  networkKind(): string;
  /** Whether this build has diagnostics (made with `ALPHAAVATAR_DIAGNOSTICS=1`), and a line for
   * them, as given (src/platform/environment/diagnostics.native.ts). Absent where the platform
   * has none (the desktop application's bridge). */
  diagnosing?(): boolean;
  diagnose?(line: string): void;
  /** Whether iOS's Local Network privacy setting lets this App reach `host`:`port` now, as a TCP
   * connection there finds it within `timeoutMs` (TN3179: no API reads the setting, and while its
   * alert is up the system may deny before the person answers): `blocked` when its path waits
   * unsatisfied for `localNetworkDenied`; `allowed` once it got through (ready, or refused by the
   * host itself); `unknown` otherwise. Sends nothing over it. Absent where the platform has no
   * such setting (the desktop application's bridge). */
  localNetwork?(host: string, port: number, timeoutMs: number): Promise<string>;
  /** Watch `id`: a connection to `host`:`port` let wait, no deadline (the system retries it once
   * access is granted, in its alert or in Settings), registered and started before this returns.
   * Its end comes once as `onLocalNetwork`: `allowed` once it gets through; `ended` when it fails
   * or `endLocalNetwork` ends it. Sends nothing over it. Synchronous, as `endLocalNetwork` is: an
   * end called after it always reaches it. */
  watchLocalNetwork?(id: string, host: string, port: number): void;
  endLocalNetwork?(id: string): void;
  /** `onNetworkChange`: each change of the path (its kind or its interfaces) after the first
   * report, which is what it was when the module began. */
  addListener(event: "onNetworkChange", listener: (change: { readonly kind: string }) => void): { remove(): void };
  /** `onLocalNetwork`: a watch's end (`watchLocalNetwork`), once. */
  addListener(event: "onLocalNetwork", listener: (end: { readonly id: string; readonly said: string }) => void): { remove(): void };
  /** Browse as `id` the Hosts announced on this network (DNS-SD `_alphaavatar._tcp`), registered
   * and started before this returns (a browse of that ID already running is ended first); each
   * change of what it found comes as `onNearby`, until `endBrowse`. Candidates only: nothing found
   * is trusted or fetched. Absent where the platform has no browsing. */
  browse?(id: string): void;
  endBrowse?(id: string): void;
  /** `onNearby`: what a browse found, each time it changes. */
  addListener(event: "onNearby", listener: (event: NativeNearby) => void): { remove(): void };
}

/** One Host announced on this network, as announced: `hostId` the announcement's `id` when it
 * has a Host ID's form; `address` an `https://` address where it answered a TCP connection
 * (nothing sent), null until resolved or when it could not be. */
export interface NativeNearbyFound {
  readonly name: string;
  readonly hostId: string | null;
  readonly address: string | null;
  /** Where finding its address stands: `resolving` (no try ended yet), `resolved` (`address`
   * set), or `failed` from the first try that found none (tried again on its own at 5, 15 and
   * 45 s, still `failed` meanwhile, then left until the browse starts again or the service is
   * announced anew); absent from a build before it. */
  readonly resolution?: "resolving" | "resolved" | "failed";
}

/** What a browse found: `ready` (browsing), `blocked` (the Local Network privacy setting refuses
 * it) or `failed` (`problem`). At most 32 Hosts. */
export interface NativeNearby {
  readonly id: string;
  readonly state: "ready" | "blocked" | "failed";
  readonly problem: string | null;
  readonly found: readonly NativeNearbyFound[];
}

/** An observing exchange's request: nothing in it can carry a secret. */
export interface NativeObserve {
  readonly url: string;
  readonly version: string;
  readonly protocol: string;
  readonly timeoutMs: number;
  /** Through a relay, as `NativeRequest.relay`. */
  readonly relay?: NativeRelay | null;
}

/** The module, when this build of the App has it (an iOS build made with `pnpm ios`); null in
 * one without it, such as Expo Go. */
export function nativeTransportModule(): NativeTransportModule | null {
  return requireOptionalNativeModule<NativeTransportModule>("AlphaAvatarTransport");
}
