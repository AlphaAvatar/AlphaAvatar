/**
 * The App's HTTP boundary. Each platform supplies one: `fetch` here; on iOS later a Swift
 * module that applies the certificate trust policy (plan §13.10). Nothing above it calls
 * `fetch` directly.
 */
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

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
}

/** How the TLS endpoint that answered was trusted: `system` (a certificate the system or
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
 * trusts nor matching the pin (native only; `spki` is its pin, for the user to compare).
 */
export type TransportFailure = "network" | "timeout" | "aborted" | "redirected" | "untrusted";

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

export interface HttpTransport {
  send(request: HttpRequest): Promise<HttpResponse>;
}
