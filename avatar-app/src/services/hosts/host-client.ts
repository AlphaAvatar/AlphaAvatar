import type { z } from "zod";

import { TransportError, type HttpMethod, type HttpTransport, type TlsTrust } from "../../platform/http";
import {
  ANSWERS,
  APP_VERSIONS,
  DeviceToken,
  ENDPOINTS,
  HELLO_PATH,
  HostError,
  PROTOCOL_HEADER,
  VERSION_HEADER,
  helloSchema,
  normalizeHostAddress,
  refusal,
  type AvatarView,
  type ConfigList,
  type DeviceKey,
  type DeviceView,
  type EndpointId,
  type Hello,
  type HostIdentity,
  type HostStatus,
  type MadeRequest,
  type PairingRequestState,
  type Scope,
} from "../../protocol";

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

/** What `GET /hello` answered, and how the TLS server that answered was trusted. */
export interface HelloProbe {
  readonly hello: Hello;
  readonly tls: TlsTrust | null;
  readonly spki: string | null;
}

/** What `GET /api/host` answered, and how the TLS server that answered was trusted. */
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

const TRANSPORT_KINDS = {
  network: "unreachable",
  timeout: "timeout",
  aborted: "aborted",
  redirected: "redirected",
  untrusted: "untrusted",
} as const;

/**
 * One Host's management API, as its contract describes it (`src/protocol/generated.ts`). Each
 * method is one HTTP exchange through the platform's transport, bounded by its timeout and the
 * caller's signal. Each request under `/api/` carries this App's release version and protocol
 * revision; `hello` carries neither, nor any credential. It never retries and never sends a
 * request on its own: whether and when to call again is the caller's decision, and a dropped
 * client stops nothing on the Host.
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
    if (path !== HELLO_PATH) {
      headers[VERSION_HEADER] = APP_VERSIONS.version;
      headers[PROTOCOL_HEADER] = APP_VERSIONS.protocol;
    }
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
      throw new HostError("incompatible", `The answer to ${method} ${path} is not this protocol's`, {
        status: response.status,
        details: issues,
      });
    }
    return { value: checked.data, tls: response.tls, spki: response.spki ?? null };
  }

  async #call<Id extends EndpointId>(
    id: Id,
    timeoutMs: number,
    options: CallOptions & { auth?: boolean; body?: unknown; deviceKey?: DeviceKey; params?: Record<string, string> },
  ): Promise<z.infer<(typeof ANSWERS)[Id]>> {
    const endpoint = ENDPOINTS[id];
    const path = endpoint.path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = options.params?.[name];
      if (value === undefined) throw new Error(`${id}: no ${name}`);
      return encodeURIComponent(value);
    });
    const schema = ANSWERS[id] as (typeof ANSWERS)[Id];
    return (await this.#exchange(endpoint.method, path, schema, timeoutMs, options)).value as z.infer<(typeof ANSWERS)[Id]>;
  }

  /**
   * `GET /hello`, with no credential and no version: the Host's release version and protocol
   * revision, for the caller to compare with this App's before sending anything else.
   *
   * `unconfirmed` is only a Host without it (404, 410: one from before it) or a success this
   * App cannot read: nothing older is tried. Any other answer keeps its kind, as for any
   * request: a server error, the Host stopping, a proxy refusing while the Host restarts is a
   * failure to retry, never taken for the Host's version.
   */
  async hello(options: CallOptions = {}): Promise<HelloProbe> {
    try {
      const { value, tls, spki } = await this.#exchange("GET", HELLO_PATH, helloSchema, this.#timeouts.identity, options);
      return { hello: value, tls, spki };
    } catch (error) {
      const status = error instanceof HostError ? error.detail.status : undefined;
      const missing = status === 404 || status === 410;
      const unreadable = status !== undefined && status >= 200 && status < 300;
      if (missing || unreadable) {
        throw new HostError("unconfirmed", "The Host does not say its version in a way this App can read", { status });
      }
      throw error;
    }
  }

  /**
   * `GET /api/host`, never with a token: who answers at the address, and how its transport was
   * trusted. Asked once `hello` found the Host's version this App's.
   */
  async probe(options: CallOptions = {}): Promise<IdentityProbe> {
    const { value, tls, spki } = await this.#exchange(
      "GET",
      ENDPOINTS["host.identity"].path,
      ANSWERS["host.identity"],
      this.#timeouts.identity,
      options,
    );
    return { identity: value, tls, spki };
  }

  /** `GET /api/host/status` (scope `manage`). */
  status(options: CallOptions = {}): Promise<HostStatus> {
    return this.#call("host.status", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/avatar` (scope `manage`). */
  avatar(options: CallOptions = {}): Promise<AvatarView> {
    return this.#call("avatar.get", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/configs` (scope `manage`). */
  configs(options: CallOptions = {}): Promise<ConfigList> {
    return this.#call("configs.list", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/devices` (scope `pair`). */
  async devices(options: CallOptions = {}): Promise<DeviceView[]> {
    const listed = await this.#call("devices.list", this.#timeouts.read, { ...options, auth: true });
    return listed.devices;
  }

  /** `POST /api/pairing/requests`: ask to pair with the Host's current code. */
  requestPairing(input: PairingInput, options: CallOptions = {}): Promise<MadeRequest> {
    return this.#call("pairing.request", this.#timeouts.pairing, {
      ...options,
      body: {
        code: input.code,
        device_name: input.deviceName,
        device_key: input.deviceKey.reveal(),
        scopes: [...input.scopes],
      },
    });
  }

  /** `GET /api/pairing/requests/{id}`, with the key the request was made with. */
  async pollPairing(requestId: string, deviceKey: DeviceKey, options: CallOptions = {}): Promise<PairingProgress> {
    const view = await this.#call("pairing.poll", this.#timeouts.pairing, {
      ...options,
      deviceKey,
      params: { id: requestId },
    });
    return {
      id: view.id,
      state: view.state,
      deviceId: view.device_id,
      token: view.token === null ? null : new DeviceToken(view.token),
    };
  }
}
