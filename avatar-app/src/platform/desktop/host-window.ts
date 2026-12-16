/**
 * The bridge to the desktop application's owner window (macOS: AlphaAvatar's Devices & access and
 * a local request's review), given only to its own pages: the application serves them itself,
 * from its bundle, under the owner window's own scheme (`alphaavatar-host://`), in that window
 * (WKWebView), and answers only the page's main frame there. The App's own window has another
 * bridge (`app-window.ts`), which has none of this. Its native side calls the Host through the
 * Host's local socket, as the Host's own user, and owns what it starts: a decision (the system's authentication, then its recording) goes on
 * when the page closes, and one whose result is not known is kept (on disk) until a page has
 * read what became of it. A page passes no "authenticated" mark, and none is taken from it:
 * approving, the native side reads the request itself, has the operating system authenticate
 * whoever uses this computer, reads it again, checks it is the one shown and still pending, and
 * approves it naming it in full. Anywhere else (a browser, the native App) there is no bridge.
 */
import { z } from "zod";

import {
  codeOperationSchema,
  deviceAnswerSchema,
  deviceListSchema,
  issuedCodeSchema,
  localOperationSchema,
  localWindowSchema,
  pairingDecisionSchema,
  pairingRequestSchema,
  pairingViewSchema,
  remoteSettingSchema,
  remoteStatusSchema,
  type CodeOperation,
  type DeviceView,
  type IssuedCode,
  type LocalOperation,
  type LocalWindow,
  type RemoteAccess,
  type RemoteSetting,
  type RemoteStatus,
  type PairingDecision,
  type PairingRequest,
  type PairingView,
} from "../../protocol";

/** What the Host's local authorization window was asked to decide, as its native side says it.
 * `canceled` (the operator cancelled the system's authentication) and `not_verified` (it failed)
 * decide nothing; `refused`: the Host refused the decision (another request than the one shown,
 * one decided or ended meanwhile); `unknown`: no reliable answer came, and what the Host decided
 * is read again; `busy`: another decision is held (under way, or its result not known), and none
 * is begun beside it. */
export type HostWindowOutcome =
  | { readonly outcome: "approved"; readonly deviceId: string }
  | { readonly outcome: "rejected" }
  | { readonly outcome: "canceled" }
  | { readonly outcome: "not_verified" }
  | { readonly outcome: "refused"; readonly code: string }
  | { readonly outcome: "unknown" }
  | { readonly outcome: "busy" };

/** A request as the window showed it: what the native side compares with the request it reads
 * itself before approving it. */
export interface ShownRequest {
  readonly comparisonCode: string;
  readonly credentialSha256: string;
  readonly scopes: readonly string[];
}

/** A decision the native side holds: under way (`authenticating`, `recording`), or recorded with
 * no reliable answer (`unknown`, kept across the window and the application's restart until a
 * page settles it). `request`: the request as it was shown. */
export interface HeldDecision {
  readonly decision: "approve" | "reject";
  readonly phase: "authenticating" | "recording" | "unknown";
  /** The Host it was made on (its `host_id`); null for one kept from before Hosts were named. */
  readonly hostId: string | null;
  readonly request: PairingRequest;
}

/** Another Host than the one a call was meant for answers this computer's socket now: it
 * refused the call, having done nothing, and nothing of its records is given. */
export type OtherHost = "other_host";

/** A protected read refused, nothing read: the owner was never verified (or the verification was
 * cancelled or failed: `unverified`), or the verification ended since (`lapsed`). */
export type Unverified = "unverified" | "lapsed";

/** The owner's verification as it stands, told without asking any Host: verified until `endsAt`
 * (milliseconds since 1970), lapsed since, or never verified (cancelled, failed). */
export type OwnerSession = { readonly state: "verified"; readonly endsAt: number } | { readonly state: Unverified; readonly endsAt: null };

/** A change of the Host's own user's (an invitation, a revocation), verified only: done, with
 * what the Host answered; `not_verified` (the verification lapsed: nothing sent); refused (the
 * Host's code: `other_host` when another Host answers here); or not known (read again, never
 * sent again). */
export type OwnerChange<T> =
  | { readonly outcome: "done"; readonly answer: T }
  | { readonly outcome: "not_verified" }
  | { readonly outcome: "refused"; readonly code: string }
  | { readonly outcome: "unknown" };

/** The management service as the Host application sees it. `owned`: the application started it
 * (quitting the application stops it); otherwise it was running already (a terminal, a service
 * unit) and is left running. `other_version`: a Host of another release runs for this home. */
export interface HostService {
  readonly state: "running" | "starting" | "stopping" | "stopped" | "failed" | "other_version";
  readonly owned: boolean;
  /** The local entry, while it runs: `http://127.0.0.1:<port>`. */
  readonly local: string | null;
  /** Why it stopped or could not start, as the Host said it. */
  readonly problem: string | null;
}

/** This computer's Host as its application shows it: the computer's own name, and the Host's
 * identity while its service runs. */
export interface HostInfo {
  readonly name: string;
  readonly hostId: string | null;
  readonly fingerprint: string | null;
  readonly service: HostService;
}

/** Verifying the person at this computer for Devices & access (recovery): the native side keeps
 * the verification for a short while; a page is told only its outcome. */
export type Verification = "verified" | "canceled" | "not_verified";

/** Opening or closing the local window for one request, once verified. */
export type LocalChange =
  | { readonly outcome: "done"; readonly window: LocalWindow | null }
  | { readonly outcome: "not_verified" }
  | { readonly outcome: "refused"; readonly code: string }
  | { readonly outcome: "unknown" };

export interface HostWindowBridge {
  /** The Host's pairing as its own user reads it. */
  pairing(): Promise<PairingView>;
  /** What became of a request, named by its ID and the credential hash shown, as Host `hostId`
   * (the one it was decided on) has it: the request while that Host still has it, the device
   * holding that credential if any (`pairing.decision`); `other_host` when another Host answers
   * now. `hostId` null (a decision kept from before Hosts were named): whichever Host answers. */
  decision(requestId: string, credentialSha256: string, hostId: string | null): Promise<PairingDecision | OtherHost>;
  /** The decision the native side holds, if any: one a page left, or one from before the
   * application restarted. */
  held(): Promise<HeldDecision | null>;
  /** `recording`, said once the system authenticated the operator and the Host is recording the
   * approval (until then it is authenticating). */
  approve(requestId: string, shown: ShownRequest, hostId: string, recording?: () => void): Promise<HostWindowOutcome>;
  /** Approve or reject request `requestId` of Host `hostId`, the one the page showed it from:
   * another Host answering refuses (`refused` `other_host`), nothing decided anywhere. */
  reject(requestId: string, hostId: string): Promise<HostWindowOutcome>;
  /** The outcome of the decision held under way, once it ends (at once for one not known). */
  outcome(): Promise<HostWindowOutcome>;
  /** End the system's authentication prompt under way, deciding nothing. */
  cancelAuthentication(): Promise<void>;
  /** A held decision whose result a page has now read from Host `hostId`: the native side
   * forgets it, if it was that Host's (another Host's reading never ends it). */
  settled(requestId: string, hostId: string | null): Promise<void>;
  /** Close the window: the requesting browser or App, wherever it is, goes on by itself. */
  close(): void;

  /** This computer's Host and its management service. */
  host(): Promise<HostInfo>;
  /** Start or stop the management service; the Avatar is another matter. */
  service(action: "start" | "stop"): Promise<HostInfo>;
  /** Show the App's own window of the desktop application. */
  openApp(): Promise<void>;

  /** Verify the person at this computer (Devices & access). */
  verify(): Promise<Verification>;
  /** The verification as it stands (no Host asked). */
  session(): Promise<OwnerSession>;
  /** What became of the invitation asked for as `operation` on Host `hostId` (verified only):
   * asked, never made again; null when that Host has no record of it now (which says neither
   * that it ended nor that it was never made); `other_host` when another Host answers here now. */
  codeOperation(operation: string, hostId: string): Promise<CodeOperation | null | OtherHost | Unverified>;
  /** Open the local window for one request (verified only), as operation `operation` (an ID
   * the page made: what became of it is read by it, `localOperation`). */
  openLocal(operation: string, hostId: string): Promise<LocalChange>;
  /** Close a window opened for one request before its time (verified only), as `operation`, on
   * Host `hostId` (another Host answering refuses: `refused` `other_host`, nothing closed). */
  closeLocal(operation: string, hostId: string): Promise<LocalChange>;
  /** What became of an open or a close, by its operation, on Host `hostId`, the one it was made
   * on: null when that Host keeps no record of it (it restarted since, or never received it),
   * which says nothing of whether it was done; `other_host` when another Host answers now. */
  localOperation(operation: string, hostId: string): Promise<LocalOperation | null | OtherHost>;
  /** A new invitation on Host `hostId` (verified only); the code before it invalidated. */
  invite(hostId: string, operation: string, replaces: string | null): Promise<OwnerChange<IssuedCode>>;
  /** Host `hostId`'s devices, verified only (a protected review: nothing read otherwise);
   * `other_host` when another Host answers here now. */
  devices(hostId: string): Promise<readonly DeviceView[] | OtherHost | Unverified>;
  /** Revoke device `deviceId` on Host `hostId` (verified only). */
  revoke(deviceId: string, hostId: string): Promise<OwnerChange<DeviceView>>;
  /** Host `hostId`'s remote access, verified only (KD-63): its setting and how it stands; with
   * `request`, what became of the change that request made, read back, never sent again. */
  remote(hostId: string, request: { readonly id: string; readonly baseRevision: number } | null): Promise<OwnerChange<{ readonly setting: RemoteSetting; readonly status: RemoteStatus }>>;
  /** The access remote access allows, set whole over `baseRevision` under `requestId`, verified
   * only, sent once: not known, it is read back (`remote` with its request). */
  changeRemote(hostId: string, change: { readonly access: RemoteAccess; readonly baseRevision: number; readonly requestId: string }): Promise<OwnerChange<RemoteSetting>>;
  /** Told when something the pages show changed on the native side (its service, a decision's
   * phase): they read again. */
  subscribe(listener: () => void): () => void;
  /** Told when the window, hidden with its page kept, is shown again: what it shows is read
   * again (whichever Host answers this computer now). */
  shown(listener: () => void): () => void;
  /** Told, while a first device's request waits, which one: the application says so each time
   * it reads the Host, so that a window kept while hidden (its page with it) shows a request that
   * arrived since. */
  waiting(listener: (requestId: string) => void): () => void;
}

const outcomeSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("approved"), deviceId: z.string() }),
  z.strictObject({ outcome: z.literal("rejected") }),
  z.strictObject({ outcome: z.literal("canceled") }),
  z.strictObject({ outcome: z.literal("not_verified") }),
  z.strictObject({ outcome: z.literal("refused"), code: z.string() }),
  z.strictObject({ outcome: z.literal("unknown") }),
  z.strictObject({ outcome: z.literal("busy") }),
]);
const heldSchema = z
  .strictObject({
    decision: z.enum(["approve", "reject"]),
    phase: z.enum(["authenticating", "recording", "unknown"]),
    hostId: z.string().nullable(),
    request: pairingRequestSchema,
  })
  .nullable();
const otherHostSchema = z.strictObject({ other_host: z.literal(true) }).transform((): OtherHost => "other_host");
/** An owner change's answer, its done value read by `value`. */
function ownerChangeSchema<T>(value: z.ZodType<T>) {
  return z.discriminatedUnion("outcome", [
    z.strictObject({ outcome: z.literal("done"), answer: value }),
    z.strictObject({ outcome: z.literal("not_verified") }),
    z.strictObject({ outcome: z.literal("refused"), code: z.string() }),
    z.strictObject({ outcome: z.literal("unknown") }),
  ]);
}
const invitedSchema = ownerChangeSchema(issuedCodeSchema);
const remoteChangedSchema = ownerChangeSchema(remoteSettingSchema);
const remoteReadSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("done"), setting: remoteSettingSchema, status: remoteStatusSchema }).transform(({ setting, status }) => ({ outcome: "done" as const, answer: { setting, status } })),
  z.strictObject({ outcome: z.literal("not_verified") }),
  z.strictObject({ outcome: z.literal("refused"), code: z.string() }),
  z.strictObject({ outcome: z.literal("unknown") }),
]);
const revokedSchema = ownerChangeSchema(deviceAnswerSchema.transform((answer) => answer.device));
const unverifiedSchema = z.strictObject({ outcome: z.literal("not_verified"), lapsed: z.boolean() }).transform(({ lapsed }): Unverified => (lapsed ? "lapsed" : "unverified"));
const devicesSchema = z.union([otherHostSchema, unverifiedSchema, deviceListSchema.transform((listed) => listed.devices)]);
const sessionSchema = z.union([
  z.strictObject({ state: z.literal("verified"), endsAt: z.number() }),
  z.strictObject({ state: z.enum(["unverified", "lapsed"]), endsAt: z.null() }),
]);
const codeOperationAnswer = z.union([otherHostSchema, unverifiedSchema, codeOperationSchema.nullable()]);
const infoSchema = z.strictObject({
  name: z.string(),
  hostId: z.string().nullable(),
  fingerprint: z.string().nullable(),
  service: z.strictObject({
    state: z.enum(["running", "starting", "stopping", "stopped", "failed", "other_version"]),
    owned: z.boolean(),
    local: z.string().nullable(),
    problem: z.string().nullable(),
  }),
});
const verificationSchema = z.enum(["verified", "canceled", "not_verified"]);
const localChangeSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("done"), window: localWindowSchema.nullable() }),
  z.strictObject({ outcome: z.literal("not_verified") }),
  z.strictObject({ outcome: z.literal("refused"), code: z.string() }),
  z.strictObject({ outcome: z.literal("unknown") }),
]);
const nothing = z.strictObject({});

/** The scheme the Host application serves its own pages under. */
export const HOST_APP_SCHEME = "alphaavatar-host:";
/** The name of the native message handler, as the application registers it. */
const HANDLER = "alphaavatarHost";
/** The event the native side dispatches on the page's window: `{ type: "phase", requestId,
 * phase }` as a decision moves on, `{ type: "request", requestId }` while a request waits,
 * `{ type: "shown" }` when the window is shown again, `{ type: "changed" }` for anything else to
 * read again. */
const EVENT = "alphaavatar-host";

/** WKWebView's handler with a reply: `postMessage` answers with what the native side returns. */
interface ReplyingHandler {
  postMessage(message: { readonly op: string; readonly args: Record<string, unknown> }): Promise<unknown>;
}

/** The native handler, when this page is the Host application's own (its scheme, its window). */
function handlerOf(): ReplyingHandler | null {
  const page = globalThis as { location?: { protocol?: string }; webkit?: { messageHandlers?: Record<string, ReplyingHandler | undefined> } };
  if (page.location?.protocol !== HOST_APP_SCHEME) return null;
  return page.webkit?.messageHandlers?.[HANDLER] ?? null;
}

const eventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("phase"), requestId: z.string(), phase: z.enum(["authenticating", "recording", "unknown"]) }),
  z.strictObject({ type: z.literal("changed") }),
  z.strictObject({ type: z.literal("request"), requestId: z.string() }),
  z.strictObject({ type: z.literal("shown") }),
]);

/** A bridge over the native handler, its events dispatched on `events` (the page's window): each
 * answer and event read as its schema says, never taken as is. */
export function bridgeOver(handler: ReplyingHandler, events: EventTarget): HostWindowBridge {
  const ask = async <T>(op: string, schema: z.ZodType<T>, args: Record<string, unknown> = {}): Promise<T> => schema.parse(await handler.postMessage({ op, args }));
  const on = (listener: (event: z.infer<typeof eventSchema>) => void): (() => void) => {
    const heard = (event: Event) => {
      const read = eventSchema.safeParse((event as CustomEvent).detail);
      if (read.success) listener(read.data);
    };
    events.addEventListener(EVENT, heard);
    return () => events.removeEventListener(EVENT, heard);
  };
  return {
    pairing: () => ask("pairing", pairingViewSchema),
    decision: (requestId, credentialSha256, hostId) => ask("decision", z.union([otherHostSchema, pairingDecisionSchema]), { requestId, credentialSha256, hostId }),
    held: () => ask("held", heldSchema),
    approve: async (requestId, shown, hostId, recording) => {
      const off = on((event) => {
        if (event.type === "phase" && event.requestId === requestId && event.phase === "recording") recording?.();
      });
      try {
        return await ask("approve", outcomeSchema, { requestId, comparisonCode: shown.comparisonCode, credentialSha256: shown.credentialSha256, scopes: [...shown.scopes], hostId });
      } finally {
        off();
      }
    },
    reject: (requestId, hostId) => ask("reject", outcomeSchema, { requestId, hostId }),
    outcome: () => ask("outcome", outcomeSchema),
    cancelAuthentication: async () => {
      await ask("cancelAuthentication", nothing);
    },
    settled: async (requestId, hostId) => {
      await ask("settled", nothing, { requestId, hostId });
    },
    close: () => {
      void handler.postMessage({ op: "close", args: {} }).catch(() => undefined);
    },
    host: () => ask("host", infoSchema),
    service: (action) => ask("service", infoSchema, { action }),
    openApp: async () => {
      await ask("openApp", nothing);
    },
    verify: () => ask("verify", verificationSchema),
    openLocal: (operation, hostId) => ask("openLocal", localChangeSchema, { operation, hostId }),
    closeLocal: (operation, hostId) => ask("closeLocal", localChangeSchema, { operation, hostId }),
    localOperation: (operation, hostId) => ask("localOperation", z.union([otherHostSchema, localOperationSchema.nullable()]), { operation, hostId }),
    session: () => ask("session", sessionSchema, {}),
    codeOperation: (operation, hostId) => ask("codeOperation", codeOperationAnswer, { operation, hostId }),
    invite: (hostId, operation, replaces) => ask("invite", invitedSchema, { hostId, operation, replaces }) as Promise<OwnerChange<IssuedCode>>,
    devices: (hostId) => ask("devices", devicesSchema, { hostId }),
    revoke: (deviceId, hostId) => ask("revoke", revokedSchema, { deviceId, hostId }) as Promise<OwnerChange<DeviceView>>,
    remote: (hostId, request) =>
      ask("remote", remoteReadSchema, request === null ? { hostId } : { hostId, requestId: request.id, baseRevision: request.baseRevision }) as Promise<
        OwnerChange<{ readonly setting: RemoteSetting; readonly status: RemoteStatus }>
      >,
    changeRemote: (hostId, change) =>
      ask("changeRemote", remoteChangedSchema, { hostId, ...change.access, baseRevision: change.baseRevision, requestId: change.requestId }) as Promise<OwnerChange<RemoteSetting>>,
    subscribe: (listener) => on((event) => event.type === "changed" && listener()),
    shown: (listener) => on((event) => event.type === "shown" && listener()),
    waiting: (listener) => on((event) => event.type === "request" && listener(event.requestId)),
  };
}

/** The Host window's bridge, where the page runs inside the Host's application; null in any
 * other browser, where these pages say to open the Host on this computer. */
export function hostWindowBridge(): HostWindowBridge | null {
  const handler = handlerOf();
  return handler === null ? null : bridgeOver(handler, globalThis as unknown as EventTarget);
}
