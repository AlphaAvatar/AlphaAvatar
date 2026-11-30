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
}

/** No usable HTTP answer: `network` (refused, unreachable, TLS, in a browser also CORS),
 * `timeout`, `aborted` by the caller, or `redirected`: the address answered with a redirect,
 * which a transport never follows. */
export type TransportFailure = "network" | "timeout" | "aborted" | "redirected";

export class TransportError extends Error {
  override readonly name = "TransportError";

  constructor(
    readonly failure: TransportFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface HttpTransport {
  send(request: HttpRequest): Promise<HttpResponse>;
}
