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
  localOperationSchema,
  localWindowSchema,
  pairingDecisionSchema,
  pairingRequestSchema,
  pairingViewSchema,
  type LocalOperation,
  type LocalWindow,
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
  readonly request: PairingRequest;
}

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
  /** What became of a request, named by its ID and the credential hash shown: the request while
   * the Host still has it, the device holding that credential if any (`pairing.decision`). */
  decision(requestId: string, credentialSha256: string): Promise<PairingDecision>;
  /** The decision the native side holds, if any: one a page left, or one from before the
   * application restarted. */
  held(): Promise<HeldDecision | null>;
  /** `recording`, said once the system authenticated the operator and the Host is recording the
   * approval (until then it is authenticating). */
  approve(requestId: string, shown: ShownRequest, recording?: () => void): Promise<HostWindowOutcome>;
  reject(requestId: string): Promise<HostWindowOutcome>;
  /** The outcome of the decision held under way, once it ends (at once for one not known). */
  outcome(): Promise<HostWindowOutcome>;
  /** End the system's authentication prompt under way, deciding nothing. */
  cancelAuthentication(): Promise<void>;
  /** A held decision whose result a page has now read from the Host: the native side forgets it. */
  settled(requestId: string): Promise<void>;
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
  /** Open the local window for one request (verified only), as operation `operation` (an ID
   * the page made: what became of it is read by it, `localOperation`). */
  openLocal(operation: string): Promise<LocalChange>;
  /** Close a window opened for one request before its time (verified only), as `operation`. */
  closeLocal(operation: string): Promise<LocalChange>;
  /** What became of an open or a close, by its operation: null when the Host keeps no record of
   * it (it restarted since, or never received it), which says nothing of whether it was done. */
  localOperation(operation: string): Promise<LocalOperation | null>;
  /** Told when something the pages show changed on the native side (its service, a decision's
   * phase): they read again. */
  subscribe(listener: () => void): () => void;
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
    request: pairingRequestSchema,
  })
  .nullable();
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
 * `{ type: "changed" }` for anything else to read again. */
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
    decision: (requestId, credentialSha256) => ask("decision", pairingDecisionSchema, { requestId, credentialSha256 }),
    held: () => ask("held", heldSchema),
    approve: async (requestId, shown, recording) => {
      const off = on((event) => {
        if (event.type === "phase" && event.requestId === requestId && event.phase === "recording") recording?.();
      });
      try {
        return await ask("approve", outcomeSchema, { requestId, comparisonCode: shown.comparisonCode, credentialSha256: shown.credentialSha256, scopes: [...shown.scopes] });
      } finally {
        off();
      }
    },
    reject: (requestId) => ask("reject", outcomeSchema, { requestId }),
    outcome: () => ask("outcome", outcomeSchema),
    cancelAuthentication: async () => {
      await ask("cancelAuthentication", nothing);
    },
    settled: async (requestId) => {
      await ask("settled", nothing, { requestId });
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
    openLocal: (operation) => ask("openLocal", localChangeSchema, { operation }),
    closeLocal: (operation) => ask("closeLocal", localChangeSchema, { operation }),
    localOperation: (operation) => ask("localOperation", localOperationSchema.nullable(), { operation }),
    subscribe: (listener) => on((event) => event.type === "changed" && listener()),
    waiting: (listener) => on((event) => event.type === "request" && listener(event.requestId)),
  };
}

/** The Host window's bridge, where the page runs inside the Host's application; null in any
 * other browser, where these pages say to open the Host on this computer. */
export function hostWindowBridge(): HostWindowBridge | null {
  const handler = handlerOf();
  return handler === null ? null : bridgeOver(handler, globalThis as unknown as EventTarget);
}
