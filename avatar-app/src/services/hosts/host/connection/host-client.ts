import type { z } from "zod";

import { TransportError, type HttpMethod, type HttpResponse, type HttpTransport, type TlsTrust } from "../../../../platform/http";
import {
  ANSWERS,
  APP_VERSIONS,
  type AvatarView,
  type CheckConfiguration,
  type ChooseDefault,
  type CleanUpSignIns,
  type CodeOperation,
  type ConfigList,
  type ConfigText,
  type CreatedBundle,
  type Credentials,
  type DefaultBundle,
  DeviceCredential,
  type DeviceView,
  type EndpointId,
  ENDPOINTS,
  type Hello,
  HELLO_PATH,
  helloSchema,
  HostError,
  type HostStatus,
  type InstallPlan,
  type IssuedCode,
  type Journal,
  type LocalState,
  normalizeHostAddress,
  type OperationList,
  type OperationRequestAnswer,
  type OperationSummary,
  type OperationView,
  type PairingDecision,
  type PairingPoll,
  type PairingRequest,
  type PairingView,
  PROTOCOL_HEADER,
  refusal,
  relayRoute,
  type RelayRoute,
  type RemoteAccess,
  type RemoteSetting,
  type RemoteStatus,
  type RestartHost,
  type RunDoctor,
  type SaveConfig,
  type InstallForm,
  type SaveForm,
  type SaveReview,
  type Scope,
  type SetupForm,
  type SetupParts,
  type SignedChallenge,
  type SignedDocument,
  type SignIns,
  type SignInStep,
  type StartAvatar,
  type StartSignIn,
  type StopAvatar,
  type UpgradeAnswer,
  VERSION_HEADER,
  type WriteCredentials,
} from "../../../../protocol";

/** How long each kind of call may take, the answer's body included (plan §13.10). */
export interface Timeouts {
  readonly identity: number;
  readonly read: number;
  readonly pairing: number;
  /** A Setup form read or a save checked: the Host loads the bundle in a process of its own. */
  readonly form: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = { identity: 5_000, read: 10_000, pairing: 10_000, form: 60_000 };

export interface HostClientOptions {
  /** The Host's management URL, such as `http://127.0.0.1:8091` or `https://host.example`. */
  readonly baseUrl: string;
  readonly transport: HttpTransport;
  /** The credential this device made for the Host, sent as a bearer where a route needs one. */
  readonly credential?: DeviceCredential;
  readonly timeouts?: Partial<Timeouts>;
  /** The SPKI pin the user confirmed for this Host's certificate, if it is not one the system
   * trusts (see `HttpRequest.pin`). */
  readonly pin?: string | null;
  /** Over the desktop application's link to this computer's Host (its local socket, this
   * user's own): the link carries the access of the Host's own user, and no credential goes. */
  readonly local?: boolean;
  /** Asked right before each request goes, throwing to refuse it, nothing sent: whether this
   * device still allows the way it goes (a relay's route, KD-63). */
  readonly guard?: () => void;
}

export interface CallOptions {
  readonly signal?: AbortSignal;
}

/** What a long operation is asked for: the endpoint that starts it, its body, and what its
 * path names (a configuration file's kind and name, a bundle's name). */
export type OperationAsk =
  | { readonly endpoint: "avatar.start"; readonly body: StartAvatar }
  | { readonly endpoint: "avatar.stop"; readonly body: StopAvatar }
  | { readonly endpoint: "configs.check"; readonly body: CheckConfiguration }
  | { readonly endpoint: "configs.write"; readonly params: { readonly kind: ConfigText["kind"]; readonly name: string }; readonly body: SaveConfig }
  | { readonly endpoint: "setup.save"; readonly params: { readonly name: string }; readonly body: SaveForm }
  | { readonly endpoint: "setup.install"; readonly params: { readonly name: string }; readonly body: InstallForm }
  | { readonly endpoint: "credentials.write"; readonly body: WriteCredentials }
  | { readonly endpoint: "credentials.sign_in"; readonly body: StartSignIn }
  | { readonly endpoint: "credentials.sign_in_cleanup"; readonly body: CleanUpSignIns }
  | { readonly endpoint: "host.restart"; readonly body: RestartHost }
  | { readonly endpoint: "doctor.run"; readonly body: RunDoctor };

/** A pairing request as this device makes it: its own ID, and the hash of the credential it
 * made and keeps; the Host keeps only that hash. */
export interface PairingInput {
  /** The one-time code the Host shows; spaces and case do not matter to the Host. */
  readonly code: string;
  /** The invitation's code generation, when there is one (not a code entered by hand). */
  readonly generation?: string | null;
  /** A name the Host's user sees beside the request; untrusted until they approve it. */
  readonly deviceName: string;
  readonly scopes: readonly Scope[];
  readonly credentialSha256: string;
}

/** A first device's request on the Host's own computer, without a code: its own ID and the
 * hash of the credential it made and keeps. */
export interface LocalPairingInput {
  readonly deviceName: string;
  readonly scopes: readonly Scope[];
  readonly credentialSha256: string;
}

/** What `GET /hello` answered, and how the TLS server that answered was trusted. */
export interface HelloProbe {
  readonly hello: Hello;
  readonly tls: TlsTrust | null;
  readonly spki: string | null;
}

/** A signed answer, and how the TLS server that answered was trusted, with its key when the
 * transport sees it (native): what a challenge is bound to. */
export interface SignedAnswer<T> {
  readonly signed: T;
  readonly tls: TlsTrust | null;
  readonly spki: string | null;
}

const TRANSPORT_KINDS = {
  network: "unreachable",
  timeout: "timeout",
  aborted: "aborted",
  redirected: "redirected",
  untrusted: "untrusted",
  // A route this platform cannot take (a relay in a browser): that route not reached, the others
  // tried as ever.
  unsupported: "unreachable",
} as const;

/** The error a transport's failure stands for; a relay this platform cannot use says so
 * (`relay_unsupported`), for the page to say instead of offering it. */
function failed(error: unknown): unknown {
  if (!(error instanceof TransportError)) return error;
  const detail = { ...(error.spki === null ? {} : { spki: error.spki }), ...(error.failure === "unsupported" ? { code: "relay_unsupported" } : {}) };
  return new HostError(TRANSPORT_KINDS[error.failure], error.message, detail);
}

/**
 * `GET <relay>/v1/hosts/<host_id>/document` (KD-63, log §117): the Host's signed document as its
 * relay service keeps it, read from that service itself, not through the Host's tunnel (where
 * none can be made: a browser, an older system). Over TLS the system trusts (the relay's own
 * certificate; no pin, no observing: the relay is no Host) and as a simple request: no version,
 * no credential, nothing of this device's. The relay vouches for nothing: what it keeps counts
 * only once the saved identity verified it (`verifyDocument`). `not_found`: it keeps none.
 */
export async function relayDocument(transport: HttpTransport, route: RelayRoute, timeoutMs: number, { signal }: CallOptions = {}): Promise<SignedAnswer<SignedDocument>> {
  let response: HttpResponse;
  try {
    response = await transport.send({ method: "GET", url: `${route.service}/v1/hosts/${route.hostId}/document`, headers: { Accept: "application/json" }, signal, timeoutMs, pin: null, relay: null });
  } catch (error) {
    throw failed(error);
  }
  if (response.status === 404) throw new HostError("not_found", "The relay keeps no document of this Host", { status: 404 });
  if (response.status < 200 || response.status >= 300) {
    throw new HostError(response.status >= 500 ? "server" : "incompatible", `Unexpected answer from the relay (HTTP ${response.status})`, { status: response.status });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    throw new HostError("incompatible", "The relay's answer is not JSON", { status: response.status });
  }
  const checked = ANSWERS["host.identity"].safeParse(parsed);
  if (!checked.success) throw new HostError("incompatible", "The relay's answer is not a signed document", { status: response.status });
  return { signed: checked.data, tls: response.tls, spki: null };
}

/**
 * One Host's management API, as its contract describes it (`src/protocol/generated.ts`). Each
 * method is one HTTP exchange through the platform's transport, bounded by its timeout and the
 * caller's signal. Each request under `/api/` carries this App's release version and protocol
 * revision; `hello` carries neither, nor any credential. It never retries and never sends a
 * request on its own: whether and when to call again is the caller's decision, and a dropped
 * client stops nothing on the Host.
 */
/** How a path parameter of `endpoint` takes its value: one segment, or (`many`) several. */
function segmentsOf(endpoint: (typeof ENDPOINTS)[EndpointId], name: string): "one" | "many" {
  const params = (endpoint as { readonly pathParams?: readonly { readonly name: string; readonly segments: "one" | "many" }[] }).pathParams ?? [];
  return params.find((param) => param.name === name)?.segments ?? "one";
}

/** A path parameter as sent: each of its segments encoded (a `many` value keeps its own `/`
 * between them; a `one` value's `/` is encoded). An empty segment, `.` or `..` is refused
 * before anything is sent: an address resolves those (encoded or not) to another path. */
function pathValue(value: string, segments: "one" | "many"): string {
  const parts = segments === "many" ? value.split("/") : [value];
  if (parts.some((part) => part === "" || /^(\.|%2e){1,2}$/i.test(part))) {
    throw new HostError("invalid_request", "A name in the address has an empty, . or .. part");
  }
  return parts.map(encodeURIComponent).join("/");
}

export class HostClient {
  readonly baseUrl: string;
  readonly #transport: HttpTransport;
  readonly #credential: DeviceCredential | undefined;
  readonly #timeouts: Timeouts;
  readonly #pin: string | null;
  readonly #local: boolean;
  readonly #guard: (() => void) | undefined;

  constructor(options: HostClientOptions) {
    this.baseUrl = normalizeHostAddress(options.baseUrl);
    this.#transport = options.transport;
    this.#credential = options.credential;
    this.#timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
    this.#pin = options.pin ?? null;
    this.#local = options.local === true;
    this.#guard = options.guard;
  }

  /** Whether this client holds a device credential for the routes that need one. */
  get authenticated(): boolean {
    return this.#credential !== undefined;
  }

  /** Whether answers say the TLS key they came over, and requests can be held to one (native). */
  get seesKeys(): boolean {
    return this.#transport.seesKeys;
  }

  /** Whether an observing connection can be made (native). */
  get canObserve(): boolean {
    return this.#transport.observe !== undefined;
  }

  /** The key every request of this client is held to, if any. */
  get pin(): string | null {
    return this.#pin;
  }

  /** The same Host, every request held to the TLS key `pin`: any other is refused in the
   * handshake, before anything is sent. */
  withPin(pin: string): HostClient {
    return new HostClient({
      baseUrl: this.baseUrl,
      transport: this.#transport,
      timeouts: this.#timeouts,
      pin,
      local: this.#local,
      guard: this.#guard,
      ...(this.#credential === undefined ? {} : { credential: this.#credential }),
    });
  }

  /** The same client, each request asking `guard` right before it goes (throwing refuses it,
   * nothing sent): a relay's route, while this device still allows it. */
  guarded(guard: () => void): HostClient {
    return new HostClient({
      baseUrl: this.baseUrl,
      transport: this.#transport,
      timeouts: this.#timeouts,
      pin: this.#pin,
      local: this.#local,
      guard,
      ...(this.#credential === undefined ? {} : { credential: this.#credential }),
    });
  }

  /** The same Host, called with `credential`. */
  withCredential(credential: DeviceCredential): HostClient {
    return new HostClient({
      baseUrl: this.baseUrl,
      transport: this.#transport,
      credential,
      timeouts: this.#timeouts,
      pin: this.#pin,
      local: this.#local,
      guard: this.#guard,
    });
  }

  /** The origin this client reaches, as a challenge binds it. */
  get origin(): string {
    return new URL(this.baseUrl).origin;
  }

  toJSON(): { baseUrl: string; authenticated: boolean } {
    return { baseUrl: this.baseUrl, authenticated: this.authenticated };
  }

  async #exchange<T extends z.ZodType>(
    method: HttpMethod,
    path: string,
    schema: T,
    timeoutMs: number,
    options: CallOptions & { auth?: boolean; body?: unknown; headers?: Record<string, string> },
  ): Promise<{ value: z.infer<T>; tls: TlsTrust | null; spki: string | null }> {
    const headers: Record<string, string> = { ...options.headers, Accept: "application/json" };
    if (path !== HELLO_PATH) {
      headers[VERSION_HEADER] = APP_VERSIONS.version;
      headers[PROTOCOL_HEADER] = APP_VERSIONS.protocol;
    }
    if (options.auth && !this.#local) {
      if (this.#credential === undefined) {
        throw new HostError("unauthorized", "This App holds no credential for this Host");
      }
      headers.Authorization = `Bearer ${this.#credential.reveal()}`;
    }

    // Every change is JSON, one of no fields `{}`: the Host refuses any other.
    let body: string | undefined;
    if (options.body !== undefined || method !== "GET") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body ?? {});
    }

    // A relay route is reached through its service, by CONNECT to the Host's tunnel name.
    const relay = relayRoute(this.baseUrl);
    this.#guard?.(); // Refused right before it goes: nothing sent
    let response;
    try {
      response = await this.#transport.send({
        method,
        url: `${relay?.tunnel ?? this.baseUrl}${path}`,
        headers,
        body,
        signal: options.signal,
        timeoutMs,
        pin: this.#pin,
        relay: relay === null ? null : { host: relay.host, port: relay.port },
      });
    } catch (error) {
      throw failed(error);
    }
    return { value: this.#read(method, path, schema, response), tls: response.tls, spki: response.spki ?? null };
  }

  /** What an answer holds, as `schema` reads it: a refusal, or what this protocol cannot read,
   * as the error it stands for. */
  #read<T extends z.ZodType>(method: HttpMethod, path: string, schema: T, response: HttpResponse): z.infer<T> {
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
    return checked.data;
  }

  async #call<Id extends EndpointId>(
    id: Id,
    timeoutMs: number,
    options: CallOptions & {
      auth?: boolean;
      body?: unknown;
      headers?: Record<string, string>;
      params?: Record<string, string>;
      query?: Record<string, string>;
    },
  ): Promise<z.infer<(typeof ANSWERS)[Id]>> {
    const endpoint = ENDPOINTS[id];
    const named = endpoint.path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = options.params?.[name];
      if (value === undefined) throw new Error(`${id}: no ${name}`);
      return pathValue(value, segmentsOf(endpoint, name));
    });
    const query = options.query === undefined ? "" : `?${new URLSearchParams(options.query).toString()}`;
    const path = named + query;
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

  /** `GET /api/host/identity`, never with a credential: the Host's document, signed, for the
   * caller to verify (`readDocument`). */
  async identity(options: CallOptions = {}): Promise<SignedAnswer<SignedDocument>> {
    const { value, tls, spki } = await this.#exchange(
      "GET",
      ENDPOINTS["host.identity"].path,
      ANSWERS["host.identity"],
      this.#timeouts.identity,
      options,
    );
    return { signed: value, tls, spki };
  }

  /**
   * `GET /api/host/identity` over an observing connection (native only): whatever certificate
   * answers, its key seen (`spki`), nothing trusted yet and nothing sent but the request. Null
   * where the platform makes none (the Web). Its answer is evidence only once verified.
   */
  async observeIdentity(options: CallOptions = {}): Promise<SignedAnswer<SignedDocument> | null> {
    const observe = this.#transport.observe;
    if (observe === undefined) return null;
    const path = ENDPOINTS["host.identity"].path;
    const relay = relayRoute(this.baseUrl);
    this.#guard?.();
    let response: HttpResponse;
    try {
      response = await observe.call(this.#transport, {
        origin: relay?.tunnel ?? this.baseUrl,
        relay: relay === null ? null : { host: relay.host, port: relay.port },
        path: "/api/host/identity",
        version: APP_VERSIONS.version,
        protocol: APP_VERSIONS.protocol,
        timeoutMs: this.#timeouts.identity,
        signal: options.signal,
      });
    } catch (error) {
      throw failed(error);
    }
    const signed = this.#read("GET", path, ANSWERS["host.identity"], response);
    return { signed, tls: null, spki: response.spki ?? null };
  }

  /** `POST /api/host/challenge`: `nonce` signed by the Host's identity, with `origin` and the
   * TLS key this connection presented (`tlsSpki`, where it is seen), each signed only when the
   * Host's (`readChallenge`). Never with a credential. */
  async challenge(
    nonce: string,
    origin: string,
    tlsSpki: string | null,
    options: CallOptions = {},
  ): Promise<SignedAnswer<SignedChallenge>> {
    const body = tlsSpki === null ? { nonce, origin } : { nonce, origin, tls_spki: tlsSpki };
    const { value, tls, spki } = await this.#exchange(
      "POST",
      ENDPOINTS["host.challenge"].path,
      ANSWERS["host.challenge"],
      this.#timeouts.identity,
      { ...options, body },
    );
    return { signed: value, tls, spki };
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

  /** `GET /api/configs/{kind}/{name}` (scope `manage`): a bundle or a profile as written, a
   * profile named by its whole path (`my-avatar/plugins/foundation/voice/main`). */
  readConfig(kind: ConfigText["kind"], name: string, options: CallOptions = {}): Promise<ConfigText> {
    return this.#call("configs.read", this.#timeouts.read, { ...options, auth: true, params: { kind, name } });
  }

  /** `GET /api/setup/parts` (scope `manage`): what each part can select here, whether this Host's
   * Setup installs packages, and the environment it runs (a restart pending to use another). */
  setupParts(options: CallOptions = {}): Promise<SetupParts> {
    return this.#call("setup.parts", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/setup/upgrade` (scope `manage`): how the last upgrade of the Host's installation
   * ended, as it keeps it. */
  setupUpgrade(options: CallOptions = {}): Promise<UpgradeAnswer> {
    return this.#call("setup.upgrade", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/setup/bundles/{name}` (scope `manage`): the bundle as Setup's form shows it, read
   * as start reads it in a process of its own: it may take a while, so it has the long bound. */
  setupForm(name: string, options: CallOptions = {}): Promise<SetupForm> {
    return this.#call("setup.form", this.#timeouts.form, { ...options, auth: true, params: { name } });
  }

  /** `POST /api/configs/bundles` (scope `manage`): a new bundle `name` for the Avatar
   * `avatarId`, with its profiles, created only: never made the default, even where none is set
   * (enabling it is asked apart, once it is checked); the default after it as it was. */
  createBundle(name: string, avatarId: string, options: CallOptions = {}): Promise<CreatedBundle> {
    return this.#call("configs.create_bundle", this.#timeouts.read, { ...options, auth: true, body: { name, avatar_id: avatarId, create_only: true } });
  }

  /** `PUT /api/configs/default` (scope `manage`): `bundle` made the one an Avatar starts; given
   * `reviewed` (each file's revision as a check read it), only while those files are unchanged,
   * the Host comparing them under the lock its writes take (`configuration_changed` otherwise). */
  setDefault(bundle: ChooseDefault["bundle"], options: CallOptions & { readonly reviewed?: Readonly<Record<string, string>> } = {}): Promise<DefaultBundle> {
    const { reviewed, ...call } = options;
    const body = reviewed === undefined ? { bundle } : { bundle, reviewed: { ...reviewed } };
    return this.#call("configs.set_default", this.#timeouts.read, { ...call, auth: true, body });
  }

  /** `GET /api/credentials` (scope `manage`): each credential the Host knows of by its name,
   * where a start reads it from and whether it is stored; never a value. */
  credentials(options: CallOptions = {}): Promise<Credentials> {
    return this.#call("credentials.get", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/credentials/sign-in` (scope `manage`): the sign-ins the Host offers, whether each
   * can run there, and what earlier ones left (`pending`). */
  signIns(options: CallOptions = {}): Promise<SignIns> {
    return this.#call("credentials.sign_ins", this.#timeouts.read, { ...options, auth: true });
  }

  /** `GET /api/credentials/sign-in/{operation}` (scope `manage`, for the device that asked for it
   * alone): where a sign-in stands; the link to approve it at, the projects to choose from. */
  signInStep(operation: string, options: CallOptions = {}): Promise<SignInStep> {
    return this.#call("credentials.sign_in_step", this.#timeouts.read, { ...options, auth: true, params: { operation } });
  }

  /** `POST /api/credentials/sign-in/{operation}/choice` (scope `manage`): the project chosen, once;
   * the same again answers as before (`sign_in_chosen` for another). */
  chooseProject(operation: string, project: string, options: CallOptions = {}): Promise<SignInStep> {
    return this.#call("credentials.sign_in_choose", this.#timeouts.read, { ...options, auth: true, params: { operation }, body: { project } });
  }

  /** `POST /api/setup/bundles/{name}/plan` (scope `manage`): what installing for the form's
   * configuration would do, before it is asked; planned in a process of its own. */
  setupPlan(name: string, body: InstallForm, options: CallOptions = {}): Promise<InstallPlan> {
    return this.#call("setup.plan", this.#timeouts.form, { ...options, auth: true, params: { name }, body });
  }

  /** `POST /api/setup/bundles/{name}/review` (scope `manage`): a save checked and not made. */
  reviewSetup(name: string, body: SaveForm, options: CallOptions = {}): Promise<SaveReview> {
    return this.#call("setup.review", this.#timeouts.form, { ...options, auth: true, params: { name }, body });
  }

  /**
   * Start a long operation (scope `manage`) under `key`, the request ID the caller made and
   * wrote down first (22 base64url characters, `Idempotency-Key`), asked against `reading`,
   * the Host's record of operations as read before (`AlphaAvatar-Journal`; the same on every
   * copy). Sent again, the same request answers the operation it started, never a second one;
   * another request under the same ID is refused (`request_conflict`), and one found nowhere
   * once the record moved past its reading too (`request_expired`: whether an earlier copy ran
   * cannot be told). The Host has recorded the operation before it answers. A lost answer is
   * read back with `operationRequest`, never by sending another.
   */
  startOperation(ask: OperationAsk, key: string, reading: Journal | null, options: CallOptions = {}): Promise<OperationView> {
    const headers: Record<string, string> = { "Idempotency-Key": key };
    if (reading !== null) headers["AlphaAvatar-Journal"] = `${reading.epoch}:${reading.sequence}`;
    const params = "params" in ask ? { params: ask.params } : {};
    return this.#call(ask.endpoint, this.#timeouts.pairing, { ...options, auth: true, ...params, body: ask.body, headers }).then((answer) => answer.operation);
  }

  /** `GET /api/operations` (scope `manage`): the operations the Host keeps whole, newest
   * first, of `kind` if given, and where its record of operations stands (`journal`): a
   * reading taken before a request, against which a read-back of that request proves it was
   * never accepted. */
  operations(kind: OperationSummary["kind"] | null = null, options: CallOptions = {}): Promise<OperationList> {
    return this.#call("operations.list", this.#timeouts.read, { ...options, auth: true, ...(kind === null ? {} : { query: { kind } }) });
  }

  /** `GET /api/operations/{id}` (scope `manage`): an operation; with `wait`, once its revision
   * passes `wait.after`, or as it is when `wait.seconds` (up to 60) end. `not_found`: no
   * longer kept whole, its end in `details.ended` when the Host still has it. */
  operation(id: string, wait: { readonly seconds: number; readonly after: number } | null = null, options: CallOptions = {}): Promise<OperationView> {
    const query = wait === null ? undefined : { wait: String(wait.seconds), after: String(wait.after) };
    const timeout = this.#timeouts.read + (wait === null ? 0 : wait.seconds * 1000);
    return this.#call("operations.get", timeout, { ...options, auth: true, params: { id }, ...(query === undefined ? {} : { query }) }).then((answer) => answer.operation);
  }

  /** `POST /api/operations/{id}/cancel` (scope `manage`): asks it to stop; it is
   * `cancel_requested` until its work settles, which may still end it otherwise. */
  cancelOperation(id: string, options: CallOptions = {}): Promise<OperationView> {
    return this.#call("operations.cancel", this.#timeouts.pairing, { ...options, auth: true, params: { id }, body: {} }).then((answer) => answer.operation);
  }

  /** `GET /api/operations/requests/{key}` (scope `manage`): what became of the request named
   * `key`: its operation kept whole, or ended without its result, or none, with where the
   * record stands. Never starts anything. */
  operationRequest(key: string, options: CallOptions = {}): Promise<OperationRequestAnswer> {
    return this.#call("operations.request", this.#timeouts.read, { ...options, auth: true, params: { key } });
  }

  /** `POST /api/pairing/codes` (scope `pair`): a new invitation, the code before it invalidated
   * (and the requests made with it), as `operation` (an ID the caller made), replacing the code
   * the caller saw (`replaces`: its generation, null for none): made only while that is still the
   * Host's current code (else `pairing_code_changed`, nothing made). */
  newCode(operation: string, replaces: string | null, options: CallOptions = {}): Promise<IssuedCode> {
    return this.#call("pairing.new_code", this.#timeouts.pairing, { ...options, auth: true, body: { operation, replaces } });
  }

  /** `GET /api/pairing` (scope `pair`): the current code's state, the requests made with it or in
   * the local window, and the Host that answered. */
  pairing(options: CallOptions = {}): Promise<PairingView> {
    return this.#call("pairing.get", this.#timeouts.read, { ...options, auth: true });
  }

  /** `POST /api/pairing/requests/{id}/approve` (scope `pair`): naming the request as it was shown
   * (its comparison code, credential hash and scopes); the Host refuses any other. */
  approve(request: Pick<PairingRequest, "id" | "comparison_code" | "credential_sha256" | "scopes">, options: CallOptions = {}): Promise<DeviceView> {
    const body = { comparison_code: request.comparison_code, credential_sha256: request.credential_sha256, scopes: [...request.scopes] };
    return this.#call("pairing.approve", this.#timeouts.pairing, { ...options, auth: true, params: { id: request.id }, body }).then((answer) => answer.device);
  }

  /** `POST /api/pairing/requests/{id}/reject` (scope `pair`). */
  reject(requestId: string, options: CallOptions = {}): Promise<PairingRequest> {
    return this.#call("pairing.reject", this.#timeouts.pairing, { ...options, auth: true, params: { id: requestId }, body: {} }).then((answer) => answer.request);
  }

  /** `GET /api/pairing/requests/{id}/decision` (scope `pair`): what became of a request, read
   * after an answer was lost: its record while the Host keeps it, the device holding its
   * credential now. */
  decision(requestId: string, credentialSha256: string, options: CallOptions = {}): Promise<PairingDecision> {
    return this.#call("pairing.decision", this.#timeouts.read, { ...options, auth: true, params: { id: requestId }, query: { credential_sha256: credentialSha256 } });
  }

  /** `GET /api/pairing/codes/operations/{operation}` (scope `pair`): what became of the
   * invitation asked for as `operation`, as it is now; never makes one. `not_found`: the Host has
   * no record of it now (not arrived yet, restarted since, no longer kept), which says neither
   * that it ended nor that it was never made. */
  codeOperation(operation: string, options: CallOptions = {}): Promise<CodeOperation> {
    return this.#call("pairing.code_operation", this.#timeouts.read, { ...options, auth: true, params: { operation } });
  }

  /** `DELETE /api/devices/{id}` (scope `pair`): another device's access revoked. */
  revokeDevice(deviceId: string, options: CallOptions = {}): Promise<DeviceView> {
    return this.#call("devices.revoke", this.#timeouts.pairing, { ...options, auth: true, params: { id: deviceId } }).then((answer) => answer.device);
  }

  /** `GET /api/devices` (scope `pair`). */
  async devices(options: CallOptions = {}): Promise<DeviceView[]> {
    const listed = await this.#call("devices.list", this.#timeouts.read, { ...options, auth: true });
    return listed.devices;
  }

  /** `PUT /api/pairing/requests/{id}`: ask to pair under this device's own request ID. The same
   * request again finds the same request: what a retry after an answer lost sends. */
  submitPairing(requestId: string, input: PairingInput, options: CallOptions = {}): Promise<PairingRequest> {
    return this.#call("pairing.submit", this.#timeouts.pairing, {
      ...options,
      params: { id: requestId },
      body: {
        code: input.code,
        ...(input.generation == null ? {} : { generation: input.generation }),
        device_name: input.deviceName,
        scopes: [...input.scopes],
        credential_sha256: input.credentialSha256,
      },
    });
  }

  /** `GET /api/pairing/local`, on the Host's own computer (its local entry): whether a first
   * device may ask now, and whether one request waits already. */
  localState(options: CallOptions = {}): Promise<LocalState> {
    return this.#call("pairing.local_state", this.#timeouts.read, options);
  }

  /** `PUT /api/pairing/local/{id}`: a first device asks without a code, on the Host's own
   * computer, under its own request ID. The same request again finds the same request, even once
   * the first authorization closed. */
  submitLocal(requestId: string, input: LocalPairingInput, options: CallOptions = {}): Promise<PairingRequest> {
    return this.#call("pairing.submit_local", this.#timeouts.pairing, {
      ...options,
      params: { id: requestId },
      body: { device_name: input.deviceName, scopes: [...input.scopes], credential_sha256: input.credentialSha256 },
    });
  }

  /** `GET /api/pairing/requests/{id}`, with this client's credential, the request's own. */
  pollPairing(requestId: string, options: CallOptions = {}): Promise<PairingPoll> {
    return this.#call("pairing.poll", this.#timeouts.pairing, { ...options, auth: true, params: { id: requestId } });
  }

  /** `DELETE /api/pairing/requests/{id}`, with this client's credential: withdraw it. */
  withdrawPairing(requestId: string, options: CallOptions = {}): Promise<PairingPoll> {
    return this.#call("pairing.withdraw", this.#timeouts.pairing, { ...options, auth: true, params: { id: requestId } });
  }

  /** `POST /api/devices/self/confirm`: this device holds its credential (again: no change). */
  confirmSelf(options: CallOptions = {}): Promise<DeviceView> {
    return this.#call("devices.confirm_self", this.#timeouts.pairing, { ...options, auth: true }).then((answer) => answer.device);
  }

  /** `GET /api/remote/setting`: remote access's setting; with `request`, what became of that
   * change (its ID and the revision it was made on), read back: never sent again. */
  remoteSetting(request: { readonly id: string; readonly baseRevision: number } | null, options: CallOptions = {}): Promise<RemoteSetting> {
    const query = request === null ? undefined : { request_id: request.id, base_revision: String(request.baseRevision) };
    return this.#call("remote.setting", this.#timeouts.read, { ...options, auth: true, ...(query === undefined ? {} : { query }) });
  }

  /** `PUT /api/remote/setting`: enable remote access or not, over the revision read, under a
   * request ID of this App's (22 base64url characters), sent once. */
  changeRemote(change: { readonly access: RemoteAccess; readonly baseRevision: number; readonly requestId: string }, options: CallOptions = {}): Promise<RemoteSetting> {
    const { nearby, outside, relay } = change.access;
    const body = { nearby, outside, relay, base_revision: change.baseRevision, request_id: change.requestId };
    return this.#call("remote.change", this.#timeouts.pairing, { ...options, auth: true, body });
  }

  /** `GET /api/remote/status`: how remote access stands, as the Host can tell it (never that
   * a route reaches it: only a device can). */
  remoteStatus(options: CallOptions = {}): Promise<RemoteStatus> {
    return this.#call("remote.status", this.#timeouts.read, { ...options, auth: true });
  }

  /** `DELETE /api/devices/self`: this device stops being authorized, as it leaves. */
  revokeSelf(options: CallOptions = {}): Promise<DeviceView> {
    return this.#call("devices.revoke_self", this.#timeouts.pairing, { ...options, auth: true }).then((answer) => answer.device);
  }
}
