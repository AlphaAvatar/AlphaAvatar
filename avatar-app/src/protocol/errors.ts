import { errorEnvelopeSchema, versionMismatchSchema, type VersionMismatch } from "./generated";

/**
 * Why a call to a Host did not give its answer. Callers decide what to do with each; the client
 * that raises them never retries.
 *
 * - `unreachable`: no HTTP answer at all: connection refused, no route, name not found, TLS
 *   failure. A stopped Host looks the same as an unreachable one. In a browser a refused
 *   cross-origin request is also this: browsers do not tell the two apart.
 * - `timeout`, `aborted`: no answer in time; the caller canceled.
 * - `redirected`: the address answered with a redirect, not followed, so nothing meant for the
 *   chosen Host went elsewhere. The App asks for the address that answers itself.
 * - `untrusted`: its certificate is neither trusted by the system nor the one pinned (native
 *   transports only); `detail.spki` is the pin of the one it showed.
 * - `unauthorized` (401): no device credential, or one the Host does not accept (revoked, or
 *   never approved).
 * - `forbidden` (403): the device lacks the route's scope; also a wrong pairing code
 *   (`pairing_refused`).
 * - `not_found` (404), `conflict` (409), `invalid_request` (400, 422): the Host refused the call.
 * - `host_stopping` (503): the Host is shutting down.
 * - `version_mismatch` (426): the Host refused this App's release version or protocol revision
 *   before anything ran; `detail.versions` holds both, when the Host said them.
 * - `unconfirmed`: the Host's bootstrap (`GET /hello`) is missing or not one this App can read:
 *   whether the two may talk cannot be confirmed, and nothing else is sent.
 * - `incompatible`: the Host answered what this protocol cannot read.
 * - `server`: another server failure.
 */
export type HostErrorKind =
  | "unreachable"
  | "timeout"
  | "aborted"
  | "redirected"
  | "untrusted"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid_request"
  | "host_stopping"
  | "version_mismatch"
  | "unconfirmed"
  | "incompatible"
  | "server";

/** What the Host said, when it answered. Never a request header or credential. */
export interface HostErrorDetail {
  readonly status?: number;
  readonly code?: string;
  readonly details?: unknown;
  /** For `untrusted`: the SPKI pin of the certificate the address showed. */
  readonly spki?: string;
  /** For `version_mismatch`: the Host's release version and protocol revision, and this App's. */
  readonly versions?: VersionMismatch;
}

export class HostError extends Error {
  override readonly name = "HostError";

  constructor(
    readonly kind: HostErrorKind,
    message: string,
    readonly detail: HostErrorDetail = {},
  ) {
    super(message);
  }

  /** No answer came from the Host: the connection, not the Host's decision. */
  get transport(): boolean {
    return (
      this.kind === "unreachable" ||
      this.kind === "timeout" ||
      this.kind === "aborted" ||
      this.kind === "redirected" ||
      this.kind === "untrusted"
    );
  }
}

function kindOf(status: number, code: string | undefined): HostErrorKind {
  if (status === 503 && code === "host_stopping") return "host_stopping";
  if (status === 426 && code === "version_mismatch") return "version_mismatch";
  switch (status) {
    case 400:
    case 422:
      return "invalid_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    default:
      return "server";
  }
}

/** The error a Host's refusal (a status other than 2xx) stands for. */
export function refusal(status: number, text: string): HostError {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }

  const envelope = errorEnvelopeSchema.safeParse(body);
  if (!envelope.success) {
    // Not a management API refusal: a proxy, or something else answering at this address.
    const kind = status >= 500 ? "server" : "incompatible";
    return new HostError(kind, `Unexpected answer (HTTP ${status})`, { status });
  }

  const { code, message, details } = envelope.data.error;
  const kind = kindOf(status, code);
  if (kind === "version_mismatch") {
    const versions = versionMismatchSchema.safeParse(details);
    return new HostError(kind, message, { status, code, ...(versions.success ? { versions: versions.data } : {}) });
  }
  return new HostError(kind, message, { status, code, details });
}
