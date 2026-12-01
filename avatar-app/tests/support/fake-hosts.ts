/**
 * Hosts on a fake network, answering as the Host management API does (its bootstrap `/hello`,
 * and under `/api/` only requests of its own version and protocol), with synthetic data only. A test changes what a Host says (its identity, its Avatar, which tokens it accepts),
 * holds a request until it lets it go, or makes one fail; the network keeps every request it
 * received, honours each one's cancellation, and ends it at its timeout on the test's clock.
 */
import { createHash } from "node:crypto";

import { TransportError, type HttpRequest, type HttpResponse, type OwnedTransport, type TransportFailure } from "../../src/platform/http";
import { Exchanges } from "../../src/platform/http/types";
import { APP_VERSIONS, PROTOCOL_HEADER, VERSION_HEADER, type AvatarView, type ConfigList } from "../../src/protocol";
import type { FakeClock } from "./clock";

/** A certificate an HTTPS address serves: its SPKI pin, whether the system trusts it, and
 * whether it is the Host's own (the Host then names its pin as `tls_spki`). */
export interface FakeCertificate {
  readonly key: string;
  readonly trusted: boolean;
  readonly own: boolean;
}

/** A pairing request as the Host keeps it. */
export interface FakeRequest {
  state: "pending" | "approved" | "rejected" | "expired" | "invalidated";
  readonly key: string;
  readonly scopes: string[];
  readonly deviceName: string;
  token: string | null;
  deviceId: string | null;
}

export class FakeHost {
  hostId: string;
  /** The active pairing code, if any; and the requests made, by ID. */
  code: string | null = null;
  readonly requests = new Map<string, FakeRequest>();
  #requested = 0;
  /** Its release version and protocol revision: this App's unless a test says otherwise. */
  version = APP_VERSIONS.version;
  protocol = APP_VERSIONS.protocol;
  /** Its bootstrap: `/hello` as a Host answers it, none (a Host from before it: a plain 404),
   * or one no App can read. */
  bootstrap: "hello" | "none" | "unreadable" = "hello";
  startedAt = "2026-12-01T00:00:00Z";
  /** What it serves over HTTPS; a CA-signed proxy's by default. */
  certificate: FakeCertificate = { key: "p".repeat(43), trusted: true, own: false };
  /** Tokens it accepts: any other is refused (401). */
  readonly accepted = new Set<string>();
  /** Tokens it accepts without the scope its reads need (403). */
  readonly limited = new Set<string>();
  avatar: AvatarView = {
    state: "stopped",
    run: null,
    operation: null,
    status: null,
    restart_required: false,
    changed_files: [],
  };
  configs: ConfigList = { default_bundle: null, settings_problem: null, bundles: [], profiles: [] };

  constructor(hostId: string) {
    this.hostId = hostId;
  }

  /** The Host's user approves request `id`: a token, given once to the device that polls. */
  approve(id: string, token: string): void {
    const request = this.requests.get(id)!;
    Object.assign(request, { state: "approved", token, deviceId: `device-${id}` });
    this.accepted.add(token);
    this.code = null;
  }

  decide(id: string, state: "rejected" | "expired" | "invalidated"): void {
    this.requests.get(id)!.state = state;
  }

  /** The only request made, or the last. */
  get lastRequest(): string {
    return [...this.requests.keys()].slice(-1)[0]!;
  }

  pairingRequest(body: { code?: string; device_name?: string; device_key?: string; scopes?: string[] }) {
    if (this.code === null) return { status: 409, error: "pairing_unavailable", body: null };
    if (body.code !== this.code) return { status: 403, error: "pairing_refused", body: null };
    this.#requested += 1;
    const id = `request-${this.#requested}`;
    const key = body.device_key ?? "";
    this.requests.set(id, {
      state: "pending",
      key,
      scopes: body.scopes ?? ["manage"],
      deviceName: body.device_name ?? "",
      token: null,
      deviceId: null,
    });
    const digest = createHash("sha256").update(key).digest("hex").slice(0, 16).toUpperCase();
    return {
      status: 201,
      error: null,
      body: {
        id,
        generation: "g1",
        device_name: body.device_name,
        fingerprint: (digest.match(/.{4}/g) ?? []).join("-"),
        scopes: body.scopes ?? ["manage"],
        state: "pending",
        created_at: "2026-12-01T00:00:00Z",
        expires_at: "2026-12-01T00:10:00Z",
        decided_at: null,
        device_id: null,
        host_fingerprint: `fingerprint-of-${this.hostId.slice(0, 8)}`,
      },
    };
  }

  /** A poll with `key`: the request's state, and its token once. */
  poll(id: string, key: string | null) {
    const request = this.requests.get(id);
    if (request === undefined || request.key !== key) return null;
    const view = { id, state: request.state, device_id: request.deviceId, token: request.token };
    request.token = null;
    return view;
  }

  hello() {
    return { product: "alphaavatar", version: this.version, protocol: this.protocol, build: null };
  }

  identity(url: string) {
    return {
      host_id: this.hostId,
      version: this.version,
      url,
      tls: url.startsWith("https:") && this.certificate.own,
      fingerprint: `fingerprint-of-${this.hostId.slice(0, 8)}`,
      tls_spki: url.startsWith("https:") && this.certificate.own ? this.certificate.key : null,
      pairing: { active: false },
    };
  }

  status(url: string) {
    return {
      ...this.identity(url),
      pid: 4242,
      home: "/synthetic/home",
      started_at: this.startedAt,
      bound: true,
      build: null,
      protocol: this.protocol,
      management: { listen: url, bind: "127.0.0.1", port: 8091, origins: [] },
      avatar: this.avatar,
      operations: [],
    };
  }
}

export interface Received {
  readonly method: string;
  readonly origin: string;
  readonly path: string;
  /** The token it carried, if any. */
  readonly token: string | null;
  /** The pairing device key it carried, if any. */
  readonly deviceKey: string | null;
}

type Fault = TransportFailure | { readonly status: number; readonly code: string } | { readonly status: number; readonly body: unknown };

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
  /** As the App's runtime's transport: times opened and closed. */
  opened = 0;
  closes = 0;
  readonly #exchanges = new Exchanges();
  readonly #holds = new Map<string, Promise<void>[]>();
  readonly #delays = new Map<string, Promise<void>[]>();
  readonly #faults = new Map<string, Fault[]>();

  constructor(private readonly clock: FakeClock) {}

  /** The requests that carried a token, to `origin` if given. */
  authenticated(origin?: string): Received[] {
    return this.received.filter((request) => request.token !== null && (origin === undefined || request.origin === origin));
  }

  count(path: string): number {
    return this.received.filter((request) => request.path === path).length;
  }

  /** The next request to `path` waits until the returned function is called. */
  hold(path: string): () => void {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    this.#holds.set(path, [...(this.#holds.get(path) ?? []), held]);
    return release;
  }

  /** The next request to `path` is answered by the Host at once (a token it carries is given),
   * but the answer reaches the App only when the returned function is called. */
  delay(path: string): () => void {
    let release: () => void = () => undefined;
    const delayed = new Promise<void>((done) => (release = done));
    this.#delays.set(path, [...(this.#delays.get(path) ?? []), delayed]);
    return release;
  }

  /** The next `times` requests to `path` fail so. */
  fail(path: string, fault: Fault, times = 1): void {
    this.#faults.set(path, [...(this.#faults.get(path) ?? []), ...Array<Fault>(times).fill(fault)]);
  }

  #answer(origin: string, path: string, token: string | null, request: HttpRequest): HttpResponse {
    const pin = request.pin ?? null;
    const fault = this.#faults.get(path)?.shift();
    if (typeof fault === "string") throw new TransportError(fault, `Synthetic ${fault}`);
    if (fault !== undefined && "code" in fault) return envelope(fault.status, fault.code);
    if (fault !== undefined) return { status: fault.status, text: JSON.stringify(fault.body), tls: null };

    const host = this.hosts.get(origin);
    if (host === undefined) throw new TransportError("network", "Synthetic: nothing listens there");
    const tls = this.#trust(origin, pin);
    const spki = tls === null ? null : host.certificate.key;
    const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body), tls, spki });
    if (path === "/hello") {
      if (host.bootstrap === "none") return { status: 404, text: "404: Not Found", tls, spki };
      return ok(host.bootstrap === "hello" ? host.hello() : { product: "something else" });
    }
    if (path.startsWith("/api/")) {
      // As a Host checks a request's version before anything else: before its token, its body.
      const version = request.headers[VERSION_HEADER];
      const protocol = request.headers[PROTOCOL_HEADER];
      if (host.bootstrap === "none") return { status: 404, text: "404: Not Found", tls, spki };
      if (version === undefined || protocol === undefined) return { ...envelope(400, "version_required"), tls, spki };
      if (version !== host.version || protocol !== host.protocol) {
        const details = { host: { version: host.version, protocol: host.protocol }, client: { version, protocol } };
        return { ...envelope(426, "version_mismatch", details), tls, spki };
      }
    }
    if (path === "/api/host") return ok(host.identity(origin));
    if (path === "/api/pairing/requests" && request.method === "POST") {
      const made = host.pairingRequest(JSON.parse(request.body ?? "{}"));
      if (made.error !== null) return { ...envelope(made.status, made.error), tls, spki };
      return { status: made.status, text: JSON.stringify(made.body), tls, spki };
    }
    if (path.startsWith("/api/pairing/requests/") && request.method === "GET") {
      const view = host.poll(path.slice("/api/pairing/requests/".length), request.headers["X-Device-Key"] ?? null);
      return view === null ? { ...envelope(404, "not_found"), tls, spki } : ok(view);
    }
    if (token === null || !(host.accepted.has(token) || host.limited.has(token))) {
      return { ...envelope(401, "unauthorized"), tls };
    }
    if (host.limited.has(token)) return { ...envelope(403, "forbidden"), tls };
    if (path === "/api/host/status") return ok(host.status(origin));
    if (path === "/api/configs") return ok(host.configs);
    return { ...envelope(404, "not_found"), tls };
  }

  /**
   * How a native transport trusts the certificate at `origin`: with a pin, only that key (an
   * authority vouching for another key changes nothing); without, only the system's trust.
   * Throws `untrusted` otherwise. Null for plain HTTP.
   */
  #trust(origin: string, pin: string | null): "system" | "pinned" | null {
    const host = this.hosts.get(origin);
    if (!origin.startsWith("https:") || host === undefined) return null;
    const { key, trusted } = host.certificate;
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
    const token = request.headers.Authorization?.replace(/^Bearer /, "") ?? null;
    const deviceKey = request.headers["X-Device-Key"] ?? null;
    this.received.push({ method: request.method, origin: url.origin, path: url.pathname, token, deviceKey });
    if (request.signal?.aborted) {
      this.aborted += 1;
      throw new TransportError("aborted", "Canceled before it was sent");
    }

    this.inFlight += 1;
    const held = this.#holds.get(url.pathname)?.shift();
    const delayed = this.#delays.get(url.pathname)?.shift();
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
            answer = this.#answer(url.origin, url.pathname, token, request);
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
