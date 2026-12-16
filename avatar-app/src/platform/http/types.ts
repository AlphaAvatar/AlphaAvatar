/**
 * The App's HTTP boundary. Each platform supplies one: the browser's `fetch` on the Web, the
 * Swift module that applies the certificate trust policy on iOS (plan §13.10). Nothing above it
 * calls `fetch` directly.
 */
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A relay service, as an HTTPS proxy a request is sent through (HTTP CONNECT to the request's
 * own host, `<host_id>.relay.invalid`): TLS to the service as the system trusts it, then end
 * to end to the Host, pinned as on any route. */
export interface HttpRelay {
  readonly host: string;
  readonly port: number;
}

export interface HttpRequest {
  readonly method: HttpMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** The SPKI pin (base64url SHA-256) the user confirmed for this address, trusted when no
   * authority vouches for its certificate. Only a native transport can apply it: a browser
   * trusts what it trusts. */
  readonly pin?: string | null;
  /** The caller's cancellation; the request ends as `aborted`. */
  readonly signal?: AbortSignal;
  /** The whole exchange, answer body included, ends as `timeout` after this long. */
  readonly timeoutMs: number;
  /** Through a relay service, for a relay route (`relayRoute`); none: directly. */
  readonly relay?: HttpRelay | null;
}

/** How the TLS server that answered was trusted: `system` (a certificate the system or
 * browser validated), `pinned` (a native transport matched a confirmed SPKI pin), or null for
 * plain HTTP. */
export type TlsTrust = "system" | "pinned";

export interface HttpResponse {
  readonly status: number;
  readonly text: string;
  readonly tls: TlsTrust | null;
  /** The pin of the certificate that answered, when the transport can see it (native). */
  readonly spki?: string | null;
}

/**
 * No usable HTTP answer: `network` (refused, unreachable; in a browser also CORS and any TLS
 * failure), `timeout`, `aborted` by the caller, `redirected` (the address answered with a
 * redirect, which a transport never follows), or `untrusted`: a certificate neither the system
 * trusts nor matching the pin (native only; `spki` is its pin, for the user to compare); or
 * `unsupported`: what was asked this transport cannot do (a relay in a browser, or on a system
 * too old for one), nothing sent.
 */
export type TransportFailure = "network" | "timeout" | "aborted" | "redirected" | "untrusted" | "unsupported";

export class TransportError extends Error {
  override readonly name = "TransportError";

  constructor(
    readonly failure: TransportFailure,
    message: string,
    readonly spki: string | null = null,
  ) {
    super(message);
  }
}

/**
 * An observing exchange (native only): one of the two public GETs a Host is identified by,
 * over a connection that accepts whatever certificate is shown, only to read its key. It has
 * no header or body to give: no credential can go with it, nothing but what names the request
 * (the release version and protocol revision, which `/api/` requests carry). What it answers
 * is evidence only once the Host's identity signature over it is checked; no other request
 * ever goes over such a connection.
 */
export interface ObserveRequest {
  /** The Host's address, as for any request. */
  readonly origin: string;
  readonly path: "/hello" | "/api/host/identity";
  readonly version: string;
  readonly protocol: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** Through a relay service, as for any request. */
  readonly relay?: HttpRelay | null;
}

/** A transport as the services borrow it: they send through it, and never close it. */
export interface HttpTransport {
  /**
   * Whether each answer over TLS says the key it came over (`spki`) and a request can be held
   * to one key (`pin`): the native transport's can. A browser's cannot: its connections are
   * bound to the origin reached, and trusted as far as a certificate the browser trusts goes.
   */
  readonly seesKeys: boolean;
  /**
   * Whether this platform may connect to `origin` at all, where something other than the network
   * decides it: a page's content security policy. Absent: any origin (the native transport).
   */
  reaches?(origin: string): boolean;
  send(request: HttpRequest): Promise<HttpResponse>;
  /** An observing exchange, where the platform can make one (native); absent on the Web, where
   * a browser shows no certificate key. Its answer carries the key it saw (`spki`). */
  observe?(request: ObserveRequest): Promise<HttpResponse>;
}

/**
 * A transport as its owner, the App's runtime, holds it: opened when the runtime starts,
 * closed when it ends.
 */
export interface OwnedTransport extends HttpTransport {
  /** Make it ready. On iOS this also reclaims what an earlier JS runtime left natively. */
  open(): void;
  /**
   * End every exchange under way (each ends `aborted`, whatever comes for it later) and release
   * what the transport holds; a send afterwards ends `aborted` at once. Closing again waits for
   * the same close.
   */
  close(): Promise<void>;
}

/** The exchanges a transport has under way, so that closing it ends every one of them. */
export class Exchanges {
  #closed = false;
  readonly #under = new Set<() => void>();

  get closed(): boolean {
    return this.#closed;
  }

  /** One exchange begins: `end` ends it when the transport closes. Returns the function that
   * forgets it when it ends by itself. A closed transport begins none: `aborted`. */
  begin(end: () => void): () => void {
    if (this.#closed) throw new TransportError("aborted", "The transport was closed");
    this.#under.add(end);
    return () => this.#under.delete(end);
  }

  /** Closed: no exchange begins any more, and those under way end. */
  close(): void {
    this.#closed = true;
    const ending = [...this.#under];
    this.#under.clear();
    ending.forEach((end) => end());
  }
}
