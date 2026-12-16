/**
 * Hosts on a fake network, answering as the Host management API does (its bootstrap `/hello`,
 * and under `/api/` only requests of its own version and protocol), with synthetic data only.
 * Each Host has its own P-256 identity key, made here, and signs its document and challenges
 * with it as a Host does (log §42.2); pairing is v2: a device's own request ID and credential,
 * of which the Host keeps the hash. A test changes what a Host says (its identity, its Avatar,
 * which devices it accepts), holds a request until it lets it go, or makes one fail; the
 * network keeps every request it received, honours each one's cancellation, and ends it at its
 * timeout on the test's clock.
 */
import { createHash, createPublicKey, generateKeyPairSync, sign, verify as verifySignature, webcrypto, type KeyObject } from "node:crypto";

import { webCrypto, type PlatformCrypto } from "../../src/platform/crypto";
import {
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type ObserveRequest,
  type OwnedTransport,
  type TransportFailure,
} from "../../src/platform/http";
import { Exchanges } from "../../src/platform/http/types";
import type { DeviceNetwork, NetworkKind, NetworkState } from "../../src/platform/network";
import type { SecretPersistence } from "../../src/platform/storage/types";
import { APP_VERSIONS, DeviceCredential, PROTOCOL_HEADER, VERSION_HEADER, type AvatarView, type ConfigList, type Scope } from "../../src/protocol";
import type { HostEntry, HostRegistry } from "../../src/services/hosts/host-registry";
import type { FakeClock } from "./clock";

/** The platform's cryptography as a browser has it, run by Node: WebCrypto, whose work runs off
 * the event loop (on a thread pool). What the integration tests use, and the identity vectors
 * hold to. */
export const webTestCrypto: PlatformCrypto = webCrypto(webcrypto.subtle as unknown as SubtleCrypto);

/**
 * The same checks with Node's own crypto, settled within the event loop's turn: what tests on a
 * `FakeClock` use, so that `settle` never waits on a thread pool a busy machine slows. Held to the
 * same identity vectors as WebCrypto (identity.test.ts): a P-256 key, a P1363 signature.
 */
export const testCrypto: PlatformCrypto = {
  async sha256(data) {
    return new Uint8Array(createHash("sha256").update(data).digest());
  },
  async verify(spki, signature, data) {
    try {
      const key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" });
      if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return false;
      return verifySignature("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
    } catch {
      return false;
    }
  },
};

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** `bytes` bytes, base64url, made from a counter: distinct, and the same in every run. */
export function counterKey(): (bytes: number) => string {
  let made = 0;
  return (bytes) => {
    made += 1;
    return createHash("sha256").update(`key-${made}`).digest().subarray(0, bytes).toString("base64url");
  };
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function text(content: Record<string, unknown>): string {
  const sorted = Object.fromEntries(Object.entries(content).sort(([a], [b]) => (a < b ? -1 : 1)));
  return JSON.stringify(sorted);
}

/** A P-256 identity, as a Host keeps one: its key, `identity_key`, `host_id`, fingerprint. */
export class FakeIdentity {
  readonly identityKey: string;
  readonly hostId: string;
  readonly fingerprint: string;
  readonly #key: KeyObject;

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.#key = privateKey;
    const spki = publicKey.export({ type: "spki", format: "der" });
    this.identityKey = spki.toString("base64url");
    const digest = createHash("sha256").update(spki).digest();
    this.hostId = base32(digest.subarray(0, 20));
    const hex = digest.toString("hex").slice(0, 16).toUpperCase();
    this.fingerprint = (hex.match(/.{4}/g) ?? []).join("-");
  }

  /** `content` as signed text, and its signature (P1363, base64url). */
  signed(content: Record<string, unknown>): { readonly text: string; readonly signature: string } {
    const written = text(content);
    const signature = sign("sha256", Buffer.from(written), { key: this.#key, dsaEncoding: "ieee-p1363" });
    return { text: written, signature: signature.toString("base64url") };
  }
}

/** A certificate an HTTPS address serves: its SPKI pin, whether the system trusts it, and
 * whether it is the Host's own (its document then lists its pin in `tls_spki`). */
export interface FakeCertificate {
  readonly key: string;
  readonly trusted: boolean;
  readonly own: boolean;
}

/** A pairing request as the Host keeps it. */
export interface FakeRequest {
  state: "pending" | "approved" | "rejected" | "expired" | "invalidated" | "withdrawn" | "completed";
  /** With an invitation's code, or a first device's on the Host's own computer, without one. */
  readonly kind: "invitation" | "local";
  /** The comparison code the Host chose for it. */
  readonly comparison: string;
  readonly code: string;
  readonly credentialSha256: string;
  readonly scopes: string[];
  readonly deviceName: string;
  deviceId: string | null;
  /** When it lapses, pending (ms): the Host marks it expired as it is next asked about. */
  readonly expiresAt: number;
}

/** A device the Host authorizes, by its credential's hash. */
export interface FakeDevice {
  readonly id: string;
  readonly name: string;
  readonly scopes: string[];
  confirmed: boolean;
  /** Without the scope reads need (403). */
  limited: boolean;
}

const ISO = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export class FakeHost {
  /** Its identity: a new one unless given; replaced, another Host answers. */
  identity: FakeIdentity;
  /** The active pairing code, if any, and its generation (as its invitation names it); and the
   * requests made, by ID. */
  code: string | null = null;
  generation = "0123456789abcdef";
  readonly requests = new Map<string, FakeRequest>();
  /** Whether a first device may ask without a code (until one is granted `pair`; kept across a
   * restart, as the Host stores it with the devices). */
  firstOpen = true;
  /** Whether the Host application's window is shown, as that application said (null: none). */
  hostWindow: "shown" | "closed" | null = null;
  /** Wrong codes tried against its current code. */
  wrongCodes = 0;
  #comparisons = 0;
  /** The devices it authorizes, by their credential's SHA-256 (hex). */
  readonly devices = new Map<string, FakeDevice>();
  #devices = 0;
  /** Its release version and protocol revision: this App's unless a test says otherwise. */
  version = APP_VERSIONS.version;
  protocol = APP_VERSIONS.protocol;
  /** Its bootstrap: `/hello` as a Host answers it, none (a Host from before it: a plain 404),
   * or one no App can read. */
  bootstrap: "hello" | "none" | "unreadable" = "hello";
  startedAt = "2026-12-01T00:00:00Z";
  /** What it serves over HTTPS; a CA-signed proxy's by default. */
  certificate: FakeCertificate = { key: "p".repeat(43), trusted: true, own: false };
  /** The keys of its proxy's certificates, which its identity signs as its own
   * (`management.proxy_certificate`): the default proxy's. */
  proxyKeys: string[] = ["p".repeat(43)];
  /** Set: every TLS key its identity signs as its own, whatever route it is reached by (its own
   * listener's and a proxy's, for a Host with routes of both). */
  vouches: string[] | null = null;
  /** Set: the key its challenges sign whatever is claimed, as a challenge answered for another
   * connection would be. */
  signsKey: string | null = null;
  /** Its document's sequence, and the routes it lists (null: the address it is reached at). */
  sequence = 1;
  routes: string[] | null = null;
  /** When its document was issued (ms); null: now on the test's clock. */
  issuedAt: number | null = null;
  avatar: AvatarView = {
    state: "stopped",
    run: null,
    operation: null,
    status: null,
    restart_required: false,
    changed_files: [],
  };
  configs: ConfigList = { default_bundle: null, settings_problem: null, bundles: [], profiles: [] };

  constructor(identity: FakeIdentity = new FakeIdentity()) {
    this.identity = identity;
  }

  get hostId(): string {
    return this.identity.hostId;
  }

  /** A device it authorizes, holding `credential` (made by the test, as a paired device's). */
  authorize(credential: string, { scopes = ["manage"], limited = false } = {}): FakeDevice {
    this.#devices += 1;
    const device = { id: `device-${this.#devices}`, name: "Synthetic phone", scopes, confirmed: true, limited };
    this.devices.set(sha256Hex(credential), device);
    return device;
  }

  /** The Host's user approves request `id`: its credential's hash becomes a device's. */
  approve(id: string): void {
    const request = this.requests.get(id)!;
    this.#devices += 1;
    const device = { id: `device-${this.#devices}`, name: request.deviceName, scopes: request.scopes, confirmed: false, limited: false };
    this.devices.set(request.credentialSha256, device);
    Object.assign(request, { state: "approved", deviceId: device.id });
    this.code = null;
    if (request.scopes.includes("pair") && this.firstOpen) {
      this.firstOpen = false;
      for (const other of this.requests.values()) {
        if (other.kind === "local" && other.state === "pending") other.state = "invalidated";
      }
    }
  }

  decide(id: string, state: "rejected" | "expired" | "invalidated"): void {
    this.requests.get(id)!.state = state;
  }

  /** Revoke every device: their credentials are refused. */
  revokeAll(): void {
    this.devices.clear();
  }

  /** As a restart leaves it: no request; devices kept. */
  restart(at: string): void {
    this.requests.clear();
    this.startedAt = at;
  }

  /** The only request made, or the last. */
  get lastRequest(): string {
    return [...this.requests.keys()].slice(-1)[0]!;
  }

  #view(id: string, request: FakeRequest) {
    const hex = sha256Hex(request.credentialSha256).slice(0, 16).toUpperCase();
    return {
      id,
      generation: "g1",
      kind: request.kind,
      device_name: request.deviceName,
      fingerprint: (hex.match(/.{4}/g) ?? []).join("-"),
      comparison_code: request.comparison,
      credential_sha256: request.credentialSha256,
      scopes: request.scopes,
      state: request.state,
      created_at: "2026-12-01T00:00:00Z",
      expires_at: ISO(request.expiresAt),
      decided_at: null,
      device_id: request.deviceId,
    };
  }

  /** Its pending requests whose time is up, expired now, as a Host finds them when asked. */
  #lapse(now: number): void {
    for (const request of this.requests.values()) {
      if (request.state === "pending" && now >= request.expiresAt) request.state = "expired";
    }
  }

  submit(id: string, body: { code?: string; generation?: string; device_name?: string; scopes?: string[]; credential_sha256?: string }, now: number) {
    this.#lapse(now);
    const existing = this.requests.get(id);
    const scopes = body.scopes ?? ["manage"];
    if (existing !== undefined) {
      const same =
        existing.code === body.code &&
        existing.deviceName === body.device_name &&
        existing.credentialSha256 === body.credential_sha256 &&
        JSON.stringify(existing.scopes) === JSON.stringify(scopes);
      if (!same) return { status: 409, error: "request_conflict", body: null };
      return { status: 200, error: null, body: this.#view(id, existing) };
    }
    if (this.devices.has(body.credential_sha256 ?? "")) return { status: 409, error: "already_paired", body: null };
    if (this.code === null) return { status: 409, error: "pairing_unavailable", body: null };
    // A code that ended, named by its generation: told so, never counted as a wrong one.
    if (body.generation !== undefined && body.generation !== this.generation) return { status: 409, error: "pairing_unavailable", body: null };
    if (body.code !== this.code) {
      this.wrongCodes += 1;
      return { status: 403, error: "pairing_refused", body: null };
    }
    const request: FakeRequest = {
      state: "pending",
      kind: "invitation",
      comparison: this.#comparison(),
      code: body.code,
      credentialSha256: body.credential_sha256 ?? "",
      scopes,
      deviceName: body.device_name ?? "",
      deviceId: null,
      expiresAt: now + 10 * 60_000,
    };
    this.requests.set(id, request);
    return { status: 200, error: null, body: this.#view(id, request) };
  }

  #comparison(): string {
    this.#comparisons += 1;
    return String(100_000 + this.#comparisons);
  }

  /** What a visitor of its local entry may know: whether a first device may ask now. */
  localState(now: number) {
    this.#lapse(now);
    const waiting = [...this.requests.values()].some((request) => request.kind === "local" && request.state === "pending");
    return { open: this.firstOpen && !waiting, waiting, expires_at: null, host_window: this.hostWindow };
  }

  /** A first device's request, without a code: the same again finds it, closed or not. */
  submitLocal(id: string, body: { device_name?: string; scopes?: string[]; credential_sha256?: string }, now: number) {
    this.#lapse(now);
    const existing = this.requests.get(id);
    const scopes = [...(body.scopes ?? ["manage"])].sort();
    if (existing !== undefined) {
      const same =
        existing.kind === "local" &&
        existing.deviceName === body.device_name &&
        existing.credentialSha256 === body.credential_sha256 &&
        JSON.stringify(existing.scopes) === JSON.stringify(scopes);
      if (!same) return { status: 409, error: "request_conflict", body: null };
      return { status: 200, error: null, body: this.#view(id, existing) };
    }
    if (this.devices.has(body.credential_sha256 ?? "")) return { status: 409, error: "already_paired", body: null };
    if (!this.firstOpen) return { status: 409, error: "bootstrap_closed", body: null };
    if ([...this.requests.values()].some((request) => request.kind === "local" && request.state === "pending")) {
      return { status: 409, error: "local_request_pending", body: null };
    }
    const request: FakeRequest = {
      state: "pending",
      kind: "local",
      comparison: this.#comparison(),
      code: "",
      credentialSha256: body.credential_sha256 ?? "",
      scopes,
      deviceName: body.device_name ?? "",
      deviceId: null,
      expiresAt: now + 10 * 60_000,
    };
    this.requests.set(id, request);
    return { status: 200, error: null, body: this.#view(id, request) };
  }

  /** The request `id`, if `credential` is its own. */
  owned(id: string, credential: string | null, now: number): FakeRequest | null {
    this.#lapse(now);
    const request = this.requests.get(id);
    if (request === undefined || credential === null || request.credentialSha256 !== sha256Hex(credential)) return null;
    return request;
  }

  withdraw(id: string, credential: string | null, now: number): { status: number; error: string | null; body: unknown } {
    const request = this.owned(id, credential, now);
    if (request === null) return { status: 404, error: "not_found", body: null };
    if (request.state === "approved" || request.state === "completed") {
      return { status: 409, error: "already_approved", body: null };
    }
    if (request.state === "pending") request.state = "withdrawn";
    return { status: 200, error: null, body: { id, state: request.state, comparison_code: request.comparison, device_id: request.deviceId } };
  }

  hello() {
    return { product: "alphaavatar", version: this.version, protocol: this.protocol, build: null };
  }

  /** The TLS keys its identity signs as its own: its listener's certificate's when it serves
   * its own (no proxy before it then), else its proxy's. */
  #tlsKeys(origin: string): string[] {
    if (this.vouches !== null) return [...this.vouches];
    if (origin.startsWith("https:") && this.certificate.own) return [this.certificate.key];
    return [...this.proxyKeys];
  }

  /** Its document, signed, as reached at `origin` at `now`. */
  document(origin: string, now: number) {
    const issued = this.issuedAt ?? now;
    const signed = this.identity.signed({
      v: 1,
      host_id: this.hostId,
      identity_key: this.identity.identityKey,
      sequence: this.sequence,
      issued_at: ISO(issued),
      expires_at: ISO(issued + 24 * 3600_000),
      tls_spki: this.#tlsKeys(origin),
      routes: this.routes ?? [origin],
      version: this.version,
      protocol: this.protocol,
    });
    return { document: signed.text, signature: signed.signature };
  }

  /** `nonce` signed, with the key the client says it saw if it is one of the Host's own, and
   * `asked`, the origin it reached, if it is one of its routes. */
  challenge(origin: string, nonce: string, asked: string | null, claimed: string | null, now: number) {
    const routes = (this.routes ?? [origin]).map((route) => new URL(route).origin);
    const signed = this.identity.signed({
      v: 1,
      purpose: "alphaavatar.challenge",
      host_id: this.hostId,
      nonce,
      tls_spki: this.signsKey ?? (claimed !== null && this.#tlsKeys(origin).includes(claimed) ? claimed : null),
      origin: asked !== null && routes.includes(asked) ? asked : null,
      issued_at: ISO(now),
    });
    return { challenge: signed.text, signature: signed.signature };
  }

  status(origin: string) {
    const own = origin.startsWith("https:") && this.certificate.own;
    return {
      host_id: this.hostId,
      identity_key: this.identity.identityKey,
      fingerprint: this.identity.fingerprint,
      version: this.version,
      url: origin,
      tls: own,
      tls_spki: own ? this.certificate.key : null,
      pairing: { active: this.code !== null },
      pid: 4242,
      home: "/synthetic/home",
      started_at: this.startedAt,
      bound: true,
      build: null,
      protocol: this.protocol,
      management: { local: "http://127.0.0.1:8091", listen: origin, bind: "127.0.0.1", port: 8092, origins: [] },
      avatar: this.avatar,
      operations: [],
    };
  }

  deviceView(device: FakeDevice) {
    return {
      id: device.id,
      name: device.name,
      fingerprint: "AAAA-BBBB-CCCC-DDDD",
      scopes: device.scopes,
      created_at: "2026-12-01T00:00:00Z",
      confirmed_at: device.confirmed ? "2026-12-01T00:01:00Z" : null,
      last_seen_at: null,
    };
  }
}

export interface Received {
  readonly method: string;
  readonly origin: string;
  readonly path: string;
  /** The credential it carried (`Authorization: Bearer`), if any. */
  readonly credential: string | null;
  /** Its body, as sent. */
  readonly body: string | null;
  /** Sent over an observing connection. */
  readonly observed: boolean;
  /** The TLS key it was held to, if any. */
  readonly pin: string | null;
}

type Fault = TransportFailure | { readonly status: number; readonly code: string } | { readonly status: number; readonly body: unknown };

/** What is planned for `path`: planned for it exactly, or for a prefix of it (`/api/x/*`). */
function planned<T>(plans: Map<string, T[]>, path: string): T | undefined {
  const exact = plans.get(path);
  if (exact !== undefined && exact.length > 0) return exact.shift();
  for (const [key, list] of plans) {
    if (key.endsWith("*") && path.startsWith(key.slice(0, -1)) && list.length > 0) return list.shift();
  }
  return undefined;
}

function envelope(status: number, code: string, details: unknown = null): HttpResponse {
  return { status, text: JSON.stringify({ error: { code, message: `Synthetic ${code}`, details } }), tls: null };
}

export class FakeNetwork implements OwnedTransport {
  readonly hosts = new Map<string, FakeHost>();
  readonly received: Received[] = [];
  inFlight = 0;
  aborted = 0;
  /** Origins whose certificate was refused in the handshake: no request reached them. */
  readonly refused: string[] = [];
  /** False: a transport that ignores cancellation, and delivers an answer however late. */
  honoursAborts = true;
  /** As the native transport: each answer says the TLS key it came over (`asBrowser`: not). */
  seesKeys = true;
  /** As the App's runtime's transport: times opened and closed. */
  opened = 0;
  closes = 0;
  readonly #exchanges = new Exchanges();
  readonly #holds = new Map<string, Promise<void>[]>();
  readonly #delays = new Map<string, Promise<void>[]>();
  readonly #faults = new Map<string, (Fault | null)[]>();
  /** Origins that take every request and never answer (a LAN address nothing routes to, a
   * firewall dropping it): each ends at its timeout, or when aborted. */
  readonly silent = new Set<string>();
  /** The certificate each origin presents, where not its Host's own (a route through a proxy). */
  readonly certificates = new Map<string, FakeCertificate>();
  /** Origins reached as the Host's own user (the desktop application's link to its socket):
   * its reads answered with no credential asked. */
  readonly owners = new Set<string>();
  /** Relay services, by their origin: the documents each keeps, by host_id, as a relay keeps what
   * a linked Host published (its document as the Host gives it at `origin`, one of its routes).
   * A relay's certificate is set in `certificates` (one the system trusts, as a relay's is). */
  readonly relays = new Map<string, Map<string, { readonly host: FakeHost; readonly origin: string }>>();

  constructor(private readonly clock: FakeClock) {}

  #certificate(origin: string): FakeCertificate | null {
    return this.certificates.get(origin) ?? this.hosts.get(origin)?.certificate ?? null;
  }

  /** The requests sent to `origin`. */
  at(origin: string): Received[] {
    return this.received.filter((request) => request.origin === origin);
  }

  /** The requests that carried a credential, to `origin` if given. */
  authenticated(origin?: string): Received[] {
    return this.received.filter((request) => request.credential !== null && (origin === undefined || request.origin === origin));
  }

  /** The paths asked, in order. */
  paths(): string[] {
    return this.received.map((request) => request.path);
  }

  count(path: string): number {
    return this.received.filter((request) => request.path === path).length;
  }

  /** The next request to `path` (or to a path it is a prefix of, given as `/api/x/*`; or,
   * given with its origin, to that origin only) waits until the returned function is called. */
  hold(path: string): () => void {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    this.#holds.set(path, [...(this.#holds.get(path) ?? []), held]);
    return release;
  }

  /** The next request to `path` is answered by the Host at once (what it changes is changed),
   * but the answer reaches the App only when the returned function is called. */
  delay(path: string): () => void {
    let release: () => void = () => undefined;
    const delayed = new Promise<void>((done) => (release = done));
    this.#delays.set(path, [...(this.#delays.get(path) ?? []), delayed]);
    return release;
  }

  /** After `skip` requests to `path` (or under a `/api/x/*` prefix; or, given with its origin,
   * such as `https://host:8443/hello`, to that origin only) that pass, the next `times` fail so. */
  fail(path: string, fault: Fault, times = 1, skip = 0): void {
    const planned = [...Array<null>(skip).fill(null), ...Array<Fault>(times).fill(fault)];
    this.#faults.set(path, [...(this.#faults.get(path) ?? []), ...planned]);
  }

  #answer(origin: string, path: string, credential: string | null, request: HttpRequest): HttpResponse {
    const pin = request.pin ?? null;
    const fault = planned(this.#faults, `${origin}${path}`) ?? planned(this.#faults, path) ?? undefined;
    if (typeof fault === "string") throw new TransportError(fault, `Synthetic ${fault}`);
    if (fault !== undefined && "code" in fault) return envelope(fault.status, fault.code);
    if (fault !== undefined) return { status: fault.status, text: JSON.stringify(fault.body), tls: null };

    const relay = this.relays.get(origin);
    if (relay !== undefined) {
      // A relay service: a Host's document as it keeps it, or none (as the relay answers).
      const tls = this.#trust(origin, pin);
      const kept = relay.get(/^\/v1\/hosts\/([a-z2-7]{32})\/document$/.exec(path)?.[1] ?? "");
      if (kept === undefined) return { status: 404, text: JSON.stringify({ error: "no_document" }), tls };
      return { status: 200, text: JSON.stringify(kept.host.document(kept.origin, this.clock.now())), tls };
    }
    const host = this.hosts.get(origin);
    if (host === undefined) throw new TransportError("network", "Synthetic: nothing listens there");
    const tls = this.#trust(origin, pin);
    const spki = tls === null || !this.seesKeys ? null : this.#certificate(origin)!.key;
    const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body), tls, spki });
    const refused = (status: number, code: string): HttpResponse => ({ ...envelope(status, code), tls, spki });
    if (path === "/hello") {
      if (host.bootstrap === "none") return { status: 404, text: "404: Not Found", tls, spki };
      return ok(host.bootstrap === "hello" ? host.hello() : { product: "something else" });
    }
    if (path.startsWith("/api/")) {
      // As a Host checks a request's version before anything else: before its credential, its body.
      const version = request.headers[VERSION_HEADER];
      const protocol = request.headers[PROTOCOL_HEADER];
      if (host.bootstrap === "none") return { status: 404, text: "404: Not Found", tls, spki };
      if (version === undefined || protocol === undefined) return refused(400, "version_required");
      if (version !== host.version || protocol !== host.protocol) {
        const details = { host: { version: host.version, protocol: host.protocol }, client: { version, protocol } };
        return { ...envelope(426, "version_mismatch", details), tls, spki };
      }
    }
    // Every change is JSON, as the Host takes it (one of no fields `{}`).
    if (request.method !== "GET" && (request.headers["Content-Type"] !== "application/json" || request.body === undefined)) {
      return refused(415, "invalid_media_type");
    }
    const now = this.clock.now();
    if (path === "/api/host/identity") return ok(host.document(origin, now));
    if (path === "/api/pairing/local" && request.method === "GET") return ok(host.localState(now));
    const local = /^\/api\/pairing\/local\/([^/]+)$/.exec(path);
    if (local !== null && request.method === "PUT") {
      const made = host.submitLocal(local[1]!, JSON.parse(request.body ?? "{}"), now);
      return made.error !== null ? refused(made.status, made.error) : ok(made.body);
    }
    if (path === "/api/host/challenge") {
      const body = JSON.parse(request.body ?? "{}") as { nonce?: string; origin?: string | null; tls_spki?: string | null };
      return ok(host.challenge(origin, body.nonce ?? "", body.origin ?? null, body.tls_spki ?? null, now));
    }
    const requested = /^\/api\/pairing\/requests\/([^/]+)$/.exec(path);
    if (requested !== null) {
      const id = requested[1]!;
      if (request.method === "PUT") {
        const made = host.submit(id, JSON.parse(request.body ?? "{}"), now);
        return made.error !== null ? refused(made.status, made.error) : ok(made.body);
      }
      if (request.method === "GET") {
        const owned = host.owned(id, credential, now);
        return owned === null ? refused(404, "not_found") : ok({ id, state: owned.state, comparison_code: owned.comparison, device_id: owned.deviceId });
      }
      if (request.method === "DELETE") {
        const withdrawn = host.withdraw(id, credential, now);
        return withdrawn.error !== null ? refused(withdrawn.status, withdrawn.error) : ok(withdrawn.body);
      }
    }

    if (this.owners.has(origin)) {
      // The Host's own user, over its socket: no credential asked.
      if (path === "/api/host/status") return ok(host.status(origin));
      if (path === "/api/configs") return ok(host.configs);
      return refused(404, "not_found");
    }
    const hash = credential === null ? null : sha256Hex(credential);
    const device = hash === null ? undefined : host.devices.get(hash);
    if (device === undefined) return refused(401, "unauthorized");
    if (path === "/api/devices/self/confirm" && request.method === "POST") {
      device.confirmed = true;
      for (const kept of host.requests.values()) {
        if (kept.deviceId === device.id && kept.state === "approved") kept.state = "completed";
      }
      return ok({ device: host.deviceView(device) });
    }
    if (path === "/api/devices/self" && request.method === "DELETE") {
      host.devices.delete(hash!);
      return ok({ device: host.deviceView(device) });
    }
    if (device.limited) return refused(403, "forbidden");
    if (path === "/api/host/status") return ok(host.status(origin));
    if (path === "/api/configs") return ok(host.configs);
    return refused(404, "not_found");
  }

  /**
   * How a native transport trusts the certificate at `origin`: with a pin, only that key (an
   * authority vouching for another key changes nothing); without, only the system's trust.
   * Throws `untrusted` otherwise. Null for plain HTTP.
   */
  #trust(origin: string, pin: string | null): "system" | "pinned" | null {
    const certificate = this.#certificate(origin);
    if (!origin.startsWith("https:") || certificate === null) return null;
    const { key, trusted } = certificate;
    if (!this.seesKeys) {
      // A browser: its own trust only, no pin; a certificate it does not trust is a failed
      // request, saying nothing of the key.
      if (!trusted) throw new TransportError("network", "Synthetic: the browser refused the certificate");
      return "system";
    }
    if (pin !== null ? key !== pin : !trusted) {
      throw new TransportError("untrusted", "Synthetic: untrusted", key);
    }
    return pin !== null ? "pinned" : "system";
  }

  open(): void {
    this.opened += 1;
  }

  /** As a platform transport closes: the exchanges under way end `aborted`, none begins. */
  async close(): Promise<void> {
    this.closes += 1;
    this.#exchanges.close();
  }

  async #send(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url);
    try {
      this.#trust(url.origin, request.pin ?? null);
    } catch (error) {
      // Refused in the handshake: the request itself is never sent.
      this.refused.push(url.origin);
      throw error;
    }
    const credential = request.headers.Authorization?.replace(/^Bearer /, "") ?? null;
    this.received.push({ method: request.method, origin: url.origin, path: url.pathname, credential, body: request.body ?? null, observed: false, pin: request.pin ?? null });
    if (request.signal?.aborted) {
      this.aborted += 1;
      throw new TransportError("aborted", "Canceled before it was sent");
    }

    this.inFlight += 1;
    const at = `${url.origin}${url.pathname}`;
    const held = this.silent.has(url.origin) ? new Promise<void>(() => undefined) : (planned(this.#holds, at) ?? planned(this.#holds, url.pathname));
    const delayed = planned(this.#delays, at) ?? planned(this.#delays, url.pathname);
    try {
      return await new Promise<HttpResponse>((resolve, reject) => {
        let done = false;
        const finish = () => {
          done = true;
          this.clock.clearTimeout(timer);
          request.signal?.removeEventListener("abort", abort);
        };
        const timer = this.clock.setTimeout(() => {
          if (done) return;
          finish();
          reject(new TransportError("timeout", `No answer within ${request.timeoutMs} ms`));
        }, request.timeoutMs);
        const abort = () => {
          if (done) return;
          finish();
          this.aborted += 1;
          reject(new TransportError("aborted", "Canceled"));
        };
        if (this.honoursAborts) request.signal?.addEventListener("abort", abort, { once: true });

        void (async () => {
          if (held !== undefined) await held;
          if (done) return;
          let answer: HttpResponse | null = null;
          let failed: unknown = null;
          try {
            answer = this.#answer(url.origin, url.pathname, credential, request);
          } catch (error) {
            failed = error;
          }
          if (delayed !== undefined) await delayed;
          if (done) return;
          finish();
          if (answer !== null) resolve(answer);
          else reject(failed);
        })();
      });
    } finally {
      this.inFlight -= 1;
    }
  }

  /**
   * An observing exchange, as the native transport makes one: any certificate accepted, its
   * key reported, nothing but the request's path and versions sent. Set to undefined for a
   * platform without one (the Web).
   */
  observe: ((request: ObserveRequest) => Promise<HttpResponse>) | undefined = async (request) => {
    const host = this.hosts.get(request.origin);
    this.received.push({ method: "GET", origin: request.origin, path: request.path, credential: null, body: null, observed: true, pin: null });
    if (request.signal?.aborted) throw new TransportError("aborted", "Canceled before it was sent");
    if (this.silent.has(request.origin)) {
      await new Promise<never>((_, reject) => request.signal?.addEventListener("abort", () => reject(new TransportError("aborted", "Canceled")), { once: true }));
    }
    if (host === undefined) throw new TransportError("network", "Synthetic: nothing listens there");
    const spki = request.origin.startsWith("https:") ? this.#certificate(request.origin)!.key : null;
    const answer = this.#answer(request.origin, request.path, null, {
      method: "GET",
      url: `${request.origin}${request.path}`,
      headers: { [VERSION_HEADER]: request.version, [PROTOCOL_HEADER]: request.protocol },
      timeoutMs: request.timeoutMs,
      pin: spki,
    });
    return { status: answer.status, text: answer.text, tls: null, spki };
  };

  /** Where a page's policy lets it connect (`HttpTransport.reaches`); unset: anywhere. */
  reaches?: (origin: string) => boolean;

  /** As a browser's fetch: no key seen, none held to, no observing. */
  asBrowser(): this {
    this.seesKeys = false;
    this.observe = undefined;
    return this;
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    const closing = new AbortController();
    const forget = this.#exchanges.begin(() => closing.abort());
    try {
      const signal = request.signal === undefined ? closing.signal : AbortSignal.any([request.signal, closing.signal]);
      return await this.#send({ ...request, signal });
    } finally {
      forget();
    }
  }
}

/** The device's network, as the test says: each `change` is one, of the kind given. */
export class FakeDeviceNetwork implements DeviceNetwork {
  #state: NetworkState;
  readonly #listeners = new Set<(state: NetworkState) => void>();

  constructor(kind: NetworkKind = "wifi") {
    this.#state = { kind, epoch: 0 };
  }

  current = (): NetworkState => this.#state;

  subscribe = (listener: (state: NetworkState) => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  change(kind: NetworkKind): void {
    this.#state = { kind, epoch: this.#state.epoch + 1 };
    [...this.#listeners].forEach((listener) => listener(this.#state));
  }

  get listeners(): number {
    return this.#listeners.size;
  }
}

/** Whether the App is in use, as the test says. */
export class FakeActivity {
  #active = true;
  readonly #listeners = new Set<(active: boolean) => void>();

  active = (): boolean => this.#active;

  subscribe = (listener: (active: boolean) => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  set(active: boolean): void {
    this.#active = active;
    this.#listeners.forEach((listener) => listener(active));
  }

  get listeners(): number {
    return this.#listeners.size;
  }
}

let paired = 0;

/**
 * `host`, reached at `url`, saved in `registry` with its identity and a confirmed credential the
 * Host authorizes, as a finished pairing leaves it: trusted as plain loopback HTTP, by its own
 * certificate's key (pinned) or by the system, as the Host serves it.
 */
export async function savePaired(
  registry: HostRegistry,
  host: FakeHost,
  url: string,
  credential: string,
  { persistence = "session", scopes = ["manage"] }: { persistence?: SecretPersistence; scopes?: Scope[] } = {},
): Promise<HostEntry> {
  paired += 1;
  const requestId = createHash("sha256").update(`request-${paired}`).digest().subarray(0, 16).toString("base64url");
  const own = url.startsWith("https:") && host.certificate.own && !host.certificate.trusted;
  const kind = url.startsWith("http:") ? ("loopback" as const) : own ? ("pinned" as const) : ("system" as const);
  const { hostId, identityKey, fingerprint } = host.identity;
  const entry = await registry.beginPairing(
    {
      address: url,
      manual: true,
      record: null,
      name: `Host at ${url}`,
      identity: { hostId, identityKey, fingerprint, sequence: host.sequence },
      listed: { routes: host.routes ?? [url], tlsSpki: host.vouches ?? (own ? [host.certificate.key] : host.proxyKeys) },
      trust: { kind, pins: kind === "pinned" ? [host.certificate.key] : [] },
    },
    {
      requestId,
      credential: new DeviceCredential(credential),
      kind: "invitation",
      code: "SYNTHETIC",
      deviceName: "Synthetic phone",
      scopes,
      persistence,
      expiresAt: null,
    },
  );
  const device = host.authorize(credential, { scopes: [...scopes] });
  return registry.advance(entry.id, requestId, { stage: "confirmed", deviceId: device.id, scopes });
}
