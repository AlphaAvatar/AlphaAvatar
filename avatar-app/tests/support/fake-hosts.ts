/**
 * Hosts on a fake network, answering as the Host management API v1 does, with synthetic data
 * only. A test changes what a Host says (its identity, its Avatar, which tokens it accepts),
 * holds a request until it lets it go, or makes one fail; the network keeps every request it
 * received, honours each one's cancellation, and ends it at its timeout on the test's clock.
 */
import { TransportError, type HttpRequest, type HttpResponse, type HttpTransport, type TransportFailure } from "../../src/platform/http";
import type { AvatarView, Configs } from "../../src/protocol";
import type { FakeClock } from "./clock";

export class FakeHost {
  hostId: string;
  api = 1;
  version = "0.7.0";
  startedAt = "2026-12-01T00:00:00Z";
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
  configs: Configs = { default_bundle: null, settings_problem: null, bundles: [], profiles: [] };

  constructor(hostId: string) {
    this.hostId = hostId;
  }

  identity(url: string) {
    return {
      host_id: this.hostId,
      api: this.api,
      version: this.version,
      url,
      tls: url.startsWith("https:"),
      fingerprint: `fingerprint-of-${this.hostId.slice(0, 8)}`,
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
}

type Fault = TransportFailure | { readonly status: number; readonly code: string } | { readonly status: number; readonly body: unknown };

function envelope(status: number, code: string): HttpResponse {
  return { status, text: JSON.stringify({ error: { code, message: `Synthetic ${code}` } }), tls: null };
}

export class FakeNetwork implements HttpTransport {
  readonly hosts = new Map<string, FakeHost>();
  readonly received: Received[] = [];
  inFlight = 0;
  aborted = 0;
  /** False: a transport that ignores cancellation, and delivers an answer however late. */
  honoursAborts = true;
  readonly #holds = new Map<string, Promise<void>[]>();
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

  /** The next `times` requests to `path` fail so. */
  fail(path: string, fault: Fault, times = 1): void {
    this.#faults.set(path, [...(this.#faults.get(path) ?? []), ...Array<Fault>(times).fill(fault)]);
  }

  #answer(origin: string, path: string, token: string | null): HttpResponse {
    const fault = this.#faults.get(path)?.shift();
    if (typeof fault === "string") throw new TransportError(fault, `Synthetic ${fault}`);
    if (fault !== undefined && "code" in fault) return envelope(fault.status, fault.code);
    if (fault !== undefined) return { status: fault.status, text: JSON.stringify(fault.body), tls: null };

    const host = this.hosts.get(origin);
    if (host === undefined) throw new TransportError("network", "Synthetic: nothing listens there");
    const tls = origin.startsWith("https:") ? "system" : null;
    const ok = (body: unknown): HttpResponse => ({ status: 200, text: JSON.stringify(body), tls });
    if (path === "/v1/host") return ok(host.identity(origin));
    if (token === null || !(host.accepted.has(token) || host.limited.has(token))) {
      return { ...envelope(401, "unauthorized"), tls };
    }
    if (host.limited.has(token)) return { ...envelope(403, "forbidden"), tls };
    if (path === "/v1/host/status") return ok(host.status(origin));
    if (path === "/v1/configs") return ok(host.configs);
    return { ...envelope(404, "not_found"), tls };
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url);
    const token = request.headers.Authorization?.replace(/^Bearer /, "") ?? null;
    this.received.push({ method: request.method, origin: url.origin, path: url.pathname, token });
    if (request.signal?.aborted) {
      this.aborted += 1;
      throw new TransportError("aborted", "Canceled before it was sent");
    }

    this.inFlight += 1;
    const held = this.#holds.get(url.pathname)?.shift();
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
          try {
            const answer = this.#answer(url.origin, url.pathname, token);
            finish();
            resolve(answer);
          } catch (error) {
            finish();
            reject(error);
          }
        })();
      });
    } finally {
      this.inFlight -= 1;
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
