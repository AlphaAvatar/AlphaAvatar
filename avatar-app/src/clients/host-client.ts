import type { z } from "zod";

import { TransportError, type HttpMethod, type HttpTransport, type TlsTrust } from "../platform/http";
import {
  API_VERSION,
  avatarViewSchema,
  configsSchema,
  devicesSchema,
  hostIdentitySchema,
  hostStatusSchema,
  HostError,
  pairingPollSchema,
  pairingRequestSchema,
  refusal,
  type AvatarView,
  type Configs,
  type Device,
  type HostIdentity,
  type HostStatus,
  type PairingRequest,
  type PairingRequestState,
  type Scope,
} from "../protocol";
import { DeviceToken, type DeviceKey } from "./secrets";

/** How long each kind of call may take, the answer's body included (plan §13.10). */
export interface Timeouts {
  readonly identity: number;
  readonly read: number;
  readonly pairing: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = { identity: 5_000, read: 10_000, pairing: 10_000 };

export interface HostClientOptions {
  /** The Host's management URL, such as `http://127.0.0.1:8091` or `https://host.example`. */
  readonly baseUrl: string;
  readonly transport: HttpTransport;
  readonly token?: DeviceToken;
  readonly timeouts?: Partial<Timeouts>;
  /** The SPKI pin the user confirmed for this Host's certificate, if it is not one the system
   * trusts (see `HttpRequest.pin`). */
  readonly pin?: string | null;
}

export interface CallOptions {
  readonly signal?: AbortSignal;
}

export interface PairingInput {
  /** The one-time code the Host shows; spaces and case do not matter to the Host. */
  readonly code: string;
  /** A name the Host's user sees beside the request; untrusted until they approve it. */
  readonly deviceName: string;
  readonly deviceKey: DeviceKey;
  readonly scopes: readonly Scope[];
}

/** What `GET /v1/host` answered, and how the TLS endpoint that answered was trusted. */
export interface IdentityProbe {
  readonly identity: HostIdentity;
  readonly tls: TlsTrust | null;
  /** The pin of the certificate that answered, when the transport sees it (native). */
  readonly spki: string | null;
}

export interface PairingProgress {
  readonly id: string;
  readonly state: PairingRequestState;
  readonly deviceId: string | null;
  /** Given once, on the first poll after approval; `null` before and after. */
  readonly token: DeviceToken | null;
}

/** A Host address that cannot be used: not http(s), with a user name or password, a query or a
 * fragment. */
export class HostAddressError extends Error {
  override readonly name = "HostAddressError";
}

// scheme://authority[/path], the authority without user information.
const BASE_URL = /^(https?):\/\/([^/?#@\s]+)(\/[^?#\s]*)?$/i;

/** A Host address as the App keeps and calls it: lowercase scheme, no trailing slash. Refuses
 * what `HostAddressError` describes. */
export function normalizeHostAddress(value: string): string {
  const found = BASE_URL.exec(value.trim());
  if (found === null) {
    throw new HostAddressError(
      "A Host address is an http:// or https:// URL without a user name, query or fragment",
    );
  }

  const [, scheme = "", authority = "", path = ""] = found;
  return `${scheme.toLowerCase()}://${authority}${path.replace(/\/+$/, "")}`;
}

const TRANSPORT_KINDS = {
  network: "unreachable",
  timeout: "timeout",
  aborted: "aborted",
  redirected: "redirected",
  untrusted: "untrusted",
} as const;

/**
 * One Host's management API v1. Each method is one HTTP exchange through the platform's
 * transport, bounded by its timeout and the caller's signal. It never retries and never sends
 * a request on its own: whether and when to call again is the caller's decision, and a
 * dropped client stops nothing on the Host.
 */
export class HostClient {
  readonly baseUrl: string;
  readonly #transport: HttpTransport;
  readonly #token: DeviceToken | undefined;
  readonly #timeouts: Timeouts;
  readonly #pin: string | null;

  constructor(options: HostClientOptions) {
    this.baseUrl = normalizeHostAddress(options.baseUrl);
    this.#transport = options.transport;
    this.#token = options.token;
    this.#timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
    this.#pin = options.pin ?? null;
  }

  /** Whether this client holds a device token for the routes that need one. */
  get authenticated(): boolean {
    return this.#token !== undefined;
  }

  /** The same Host, called with `token`. */
  withToken(token: DeviceToken): HostClient {
    return new HostClient({
      baseUrl: this.baseUrl,
      transport: this.#transport,
      token,
      timeouts: this.#timeouts,
      pin: this.#pin,
    });
  }

  toJSON(): { baseUrl: string; authenticated: boolean } {
    return { baseUrl: this.baseUrl, authenticated: this.authenticated };
  }

  async #exchange<T extends z.ZodType>(
    method: HttpMethod,
    path: string,
    schema: T,
    timeoutMs: number,
    options: CallOptions & { auth?: boolean; body?: unknown; deviceKey?: DeviceKey },
  ): Promise<{ value: z.infer<T>; tls: TlsTrust | null; spki: string | null }> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (options.auth) {
      if (this.#token === undefined) {
        throw new HostError("unauthorized", "This App holds no device token for this Host");
      }
      headers.Authorization = `Bearer ${this.#token.reveal()}`;
    }
    if (options.deviceKey !== undefined) {
      headers["X-Device-Key"] = options.deviceKey.reveal();
    }

    let body: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }

    let response;
    try {
      response = await this.#transport.send({
        method,
        url: `${this.baseUrl}${path}`,
        headers,
        body,
        signal: options.signal,
        timeoutMs,
        pin: this.#pin,
      });
    } catch (error) {
      if (error instanceof TransportError) {
        const detail = error.spki === null ? {} : { spki: error.spki };
        throw new HostError(TRANSPORT_KINDS[error.failure], error.message, detail);
      }
      throw error;
    }

    if (response.status < 200 || response.status >= 300) {
      throw refusal(response.status, response.text);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.text);
    } catch {
      throw new HostError("incompatible", `The answer to ${method} ${path} is not JSON`, {
        status: response.status,
      });
    }

    const checked = schema.safeParse(parsed);
    if (!checked.success) {
      // Where it differs, never what it holds: an answer may carry values not to repeat.
      const issues = checked.error.issues.map((issue) => ({
        path: issue.path.join("."),
        code: issue.code,
      }));
      throw new HostError("incompatible", `The answer to ${method} ${path} is not API v1's`, {
        status: response.status,
        details: issues,
      });
    }
    return { value: checked.data, tls: response.tls, spki: response.spki ?? null };
  }

  async #call<T extends z.ZodType>(
    method: HttpMethod,
    path: string,
    schema: T,
    timeoutMs: number,
    options: CallOptions & { auth?: boolean; body?: unknown; deviceKey?: DeviceKey },
  ): Promise<z.infer<T>> {
    return (await this.#exchange(method, path, schema, timeoutMs, options)).value;
  }

  /**
   * `GET /v1/host`, never with a token: who answers at the address, and how its transport was
   * trusted. Whether its API version is this App's is the caller's to judge, so a Host of
   * another version still says who it is.
   */
  async probe(options: CallOptions = {}): Promise<IdentityProbe> {
    const { value, tls, spki } = await this.#exchange(
      "GET",
      "/v1/host",
      hostIdentitySchema,
      this.#timeouts.identity,
      options,
    );
    return { identity: value, tls, spki };
  }

  /** `GET /v1/host`: who the Host is. Refuses a Host speaking another API version. */
  async identity(options: CallOptions = {}): Promise<HostIdentity> {
    const { identity } = await this.probe(options);
    if (identity.api !== API_VERSION) {
      throw new HostError(
        "incompatible",
        `This Host speaks management API ${identity.api}; this App speaks ${API_VERSION}`,
      );
    }
    return identity;
  }

  /** `GET /v1/host/status` (scope `manage`). */
  status(options: CallOptions = {}): Promise<HostStatus> {
    return this.#call("GET", "/v1/host/status", hostStatusSchema, this.#timeouts.read, {
      ...options,
      auth: true,
    });
  }

  /** `GET /v1/avatar` (scope `manage`). */
  avatar(options: CallOptions = {}): Promise<AvatarView> {
    return this.#call("GET", "/v1/avatar", avatarViewSchema, this.#timeouts.read, {
      ...options,
      auth: true,
    });
  }

  /** `GET /v1/configs` (scope `manage`). */
  configs(options: CallOptions = {}): Promise<Configs> {
    return this.#call("GET", "/v1/configs", configsSchema, this.#timeouts.read, {
      ...options,
      auth: true,
    });
  }

  /** `GET /v1/devices` (scope `pair`). */
  async devices(options: CallOptions = {}): Promise<Device[]> {
    const listed = await this.#call("GET", "/v1/devices", devicesSchema, this.#timeouts.read, {
      ...options,
      auth: true,
    });
    return listed.devices;
  }

  /** `POST /v1/pairing/requests`: ask to pair with the Host's current code. */
  requestPairing(input: PairingInput, options: CallOptions = {}): Promise<PairingRequest> {
    return this.#call(
      "POST",
      "/v1/pairing/requests",
      pairingRequestSchema,
      this.#timeouts.pairing,
      {
        ...options,
        body: {
          code: input.code,
          device_name: input.deviceName,
          device_key: input.deviceKey.reveal(),
          scopes: [...input.scopes],
        },
      },
    );
  }

  /** `GET /v1/pairing/requests/{id}`, with the key the request was made with. */
  async pollPairing(
    requestId: string,
    deviceKey: DeviceKey,
    options: CallOptions = {},
  ): Promise<PairingProgress> {
    const path = `/v1/pairing/requests/${encodeURIComponent(requestId)}`;
    const view = await this.#call("GET", path, pairingPollSchema, this.#timeouts.pairing, {
      ...options,
      deviceKey,
    });
    return {
      id: view.id,
      state: view.state,
      deviceId: view.device_id,
      token: view.token === undefined ? null : new DeviceToken(view.token),
    };
  }
}
