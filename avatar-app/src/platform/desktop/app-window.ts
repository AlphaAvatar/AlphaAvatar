/**
 * The desktop application's bridge (macOS: AlphaAvatar), given only to the App's own window: the
 * application serves the App from its bundle under its own scheme (`alphaavatar-app://`), in a
 * WKWebView whose message handler answers only that window's main frame. Through it the App has
 * what a browser page cannot, as the iOS App has it natively:
 *
 * - the native transport to Hosts (URLSession, redirects refused, certificates trusted by the
 *   system or an SPKI pin, observing a Host's identity, P-256): the iOS module's contract, the
 *   same Swift code (modules/alphaavatar-transport), driven by the same `nativeTransport`;
 * - the application's own storage: records in its Application Support, secrets in the Keychain
 *   (this device only), as the iOS Keychain store keeps them; never a browser's;
 * - its link to this computer's Host (`local-host.ts`).
 *
 * It has nothing of the Host window's (`host-window.ts`): no pairing decision, no opening of the
 * first authorization, no system authentication. Every answer and event is read
 * as its schema says, never taken as is.
 */
import { z } from "zod";

import type { NativeObserve, NativeOutcome, NativeRequest, NativeTransportModule } from "../../../modules/alphaavatar-transport";
import { TransportError, type HttpTransport } from "../http/types";
import type { LocalHostLink, LocalService } from "./local-host";
import type { AsyncStorageLike } from "../storage/key-value-store";
import type { SecureStoreModule } from "../storage/keychain-secret-store";

/** The scheme the desktop application serves the App's own window under. */
export const DESKTOP_SCHEME = "alphaavatar-app:";
/** The native message handler's name, as the application registers it on that window only. */
const HANDLER = "alphaavatarApp";
/** The event the native side dispatches on the window: `{ type: "network", kind }` as the
 * network path changes, `{ type: "local" }` as this computer's Host service changes, and
 * `{ type: "nearby", id, state, problem, found }` as a browse of this network finds Hosts. */
const EVENT = "alphaavatar-app";

/** WKWebView's handler with a reply: `postMessage` answers with what the native side returns,
 * and rejects with what it refused. */
export interface ReplyingHandler {
  postMessage(message: { readonly op: string; readonly args: Record<string, unknown> }): Promise<unknown>;
}

export interface DesktopBridge {
  readonly transport: NativeTransportModule;
  /** The application's records (Application Support), as AsyncStorage would be. */
  readonly records: AsyncStorageLike;
  /** The Keychain, as expo-secure-store would be on iOS. */
  readonly secrets: SecureStoreModule;
  readonly localHost: LocalHostLink;
  /** SHA-256 of `data`, natively. */
  sha256(data: Uint8Array): Promise<Uint8Array>;
}

const outcomeSchema = z.strictObject({
  ok: z.boolean(),
  status: z.number().int(),
  text: z.string(),
  tls: z.enum(["system", "pinned"]).nullable(),
  spki: z.string().nullable(),
  failure: z.enum(["network", "timeout", "aborted", "redirected", "untrusted", "unsupported"]).nullable(),
  message: z.string().nullable(),
});
const serviceSchema = z.strictObject({
  state: z.enum(["running", "starting", "stopping", "stopped", "failed", "other_version"]),
  owned: z.boolean(),
  problem: z.string().nullable(),
});
const linkSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), status: z.number().int(), text: z.string() }),
  z.strictObject({ ok: z.literal(false), failure: z.enum(["refused", "unavailable", "network", "timeout"]) }),
]);
const eventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("network"), kind: z.string() }),
  z.strictObject({ type: z.literal("local") }),
  z.strictObject({
    type: z.literal("nearby"),
    id: z.string(),
    state: z.enum(["ready", "blocked", "failed"]),
    problem: z.string().nullable(),
    found: z.array(
      z.strictObject({ name: z.string(), hostId: z.string().nullable(), address: z.string().nullable(), resolution: z.enum(["resolving", "resolved", "failed"]).optional() }),
    ),
  }),
]);
const nothing = z.strictObject({});
const text = z.string().nullable();

function b64url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => (binary += String.fromCharCode(byte)));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesOf(encoded: string): Uint8Array {
  const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** No answer from the native side: as a transport outcome, never a rejection. */
const UNANSWERED: NativeOutcome = { ok: false, status: 0, text: "", tls: null, spki: null, failure: "network", message: "No answer from the application" };

/** The link's requests: each bounded by its deadline and its caller's signal; whatever the native
 * side answers afterwards is dropped. */
function linkTransport(ask: Ask): HttpTransport {
  return {
    seesKeys: false,
    async send(request) {
      if (request.signal?.aborted) throw new TransportError("aborted", "Canceled before it was sent");
      const url = new URL(request.url);
      const answer = ask("local.send", linkSchema, { method: request.method, path: `${url.pathname}${url.search}`, body: request.body ?? null });
      answer.catch(() => undefined);
      let stop: () => void = () => undefined;
      const ended = new Promise<never>((_, reject) => {
        const abort = () => reject(new TransportError("aborted", "Canceled"));
        const timer = setTimeout(() => reject(new TransportError("timeout", `No answer within ${request.timeoutMs} ms`)), request.timeoutMs);
        request.signal?.addEventListener("abort", abort, { once: true });
        stop = () => {
          clearTimeout(timer);
          request.signal?.removeEventListener("abort", abort);
        };
      });
      ended.catch(() => undefined);
      try {
        const got = await Promise.race([answer, ended]);
        if (got.ok) return { status: got.status, text: got.text, tls: null, spki: null };
        if (got.failure === "timeout") throw new TransportError("timeout", "This computer's Host did not answer in time");
        throw new TransportError("network", got.failure === "refused" ? "Not a request the App sends to this computer's Host" : "This computer's Host could not be reached");
      } catch (error) {
        if (error instanceof TransportError) throw error;
        throw new TransportError("network", "This computer's Host could not be reached");
      } finally {
        stop();
      }
    },
  };
}

type Ask = <T>(op: string, schema: z.ZodType<T>, args?: Record<string, unknown>) => Promise<T>;

/** A bridge over the native handler, its events dispatched on `events` (the window). */
export function desktopOver(handler: ReplyingHandler, events: EventTarget, computerName: string): DesktopBridge {
  const ask: Ask = async (op, schema, args = {}) => schema.parse(await handler.postMessage({ op, args }));
  const tell = (op: string, args: Record<string, unknown>) => void handler.postMessage({ op, args }).catch(() => undefined);
  const on = (listener: (event: z.infer<typeof eventSchema>) => void): (() => void) => {
    const heard = (event: Event) => {
      const read = eventSchema.safeParse((event as CustomEvent).detail);
      if (read.success) listener(read.data);
    };
    events.addEventListener(EVENT, heard);
    return () => events.removeEventListener(EVENT, heard);
  };

  // The network path's kind, as last told: asked once, then followed.
  let kind = "unknown";
  on((event) => {
    if (event.type === "network") kind = event.kind;
  });
  void ask("transport.networkKind", z.string())
    .then((told) => (kind = told))
    .catch(() => undefined);

  const transport: NativeTransportModule = {
    open: (runtime, owner) => tell("transport.open", { runtime, owner }),
    send: (owner: string, id: string, request: NativeRequest) => ask("transport.send", outcomeSchema, { owner, id, request: { ...request } }).catch(() => UNANSWERED),
    cancel: (owner, id) => tell("transport.cancel", { owner, id }),
    close: async (owner) => {
      await ask("transport.close", nothing, { owner }).catch(() => undefined);
    },
    observe: (owner: string, id: string, request: NativeObserve) => ask("transport.observe", outcomeSchema, { owner, id, request: { ...request } }).catch(() => UNANSWERED),
    verifyP256: (spki, signature, data) => ask("crypto.verifyP256", z.boolean(), { spki, signature, data }),
    networkKind: () => kind,
    browse: (id) => tell("nearby.browse", { id }),
    endBrowse: (id) => tell("nearby.end", { id }),
    // The network path and the browses of this network (no Local Network setting on the
    // desktop): each listener is called for its own event alone.
    addListener: ((name: string, listener: (body: unknown) => void) => ({
      remove:
        name === "onNetworkChange"
          ? on((event) => event.type === "network" && listener({ kind: event.kind }))
          : name === "onNearby"
            ? on((event) => {
                if (event.type !== "nearby") return;
                const { type: _type, ...told } = event;
                listener(told);
              })
            : () => undefined,
    })) as NativeTransportModule["addListener"],
  };

  const records: AsyncStorageLike = {
    getItem: (key) => ask("records.get", text, { key }),
    setItem: async (key, value) => {
      await ask("records.set", nothing, { key, value });
    },
    removeItem: async (key) => {
      await ask("records.delete", nothing, { key });
    },
  };

  const secrets: SecureStoreModule = {
    // The application keeps every secret readable after the first unlock, on this device only.
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1 as SecureStoreModule["AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY"],
    getItemAsync: (key) => ask("secrets.get", text, { key }),
    setItemAsync: async (key, value) => {
      await ask("secrets.set", nothing, { key, value });
    },
    deleteItemAsync: async (key) => {
      await ask("secrets.delete", nothing, { key });
    },
  };

  const localHost: LocalHostLink = {
    computerName,
    service: (): Promise<LocalService> => ask("local.service", serviceSchema),
    start: (): Promise<LocalService> => ask("local.start", serviceSchema),
    transport: linkTransport(ask),
    devicesAndAccess: async () => {
      await ask("local.devicesAndAccess", nothing);
    },
    subscribe: (listener) => on((event) => event.type === "local" && listener()),
  };

  return {
    transport,
    records,
    secrets,
    localHost,
    sha256: async (data) => bytesOf(await ask("crypto.sha256", z.string(), { data: b64url(data) })),
  };
}

const MADE = Symbol.for("alphaavatar.desktop.bridge");

/** The desktop application's bridge, in the App's own window there (its scheme, its handler):
 * one per window, made on first use; null anywhere else. */
export function desktopBridge(): DesktopBridge | null {
  const page = globalThis as {
    location?: { protocol?: string };
    webkit?: { messageHandlers?: Record<string, ReplyingHandler | undefined> };
    alphaavatarComputer?: unknown;
    [MADE]?: DesktopBridge;
  };
  if (page.location?.protocol !== DESKTOP_SCHEME) return null;
  const handler = page.webkit?.messageHandlers?.[HANDLER];
  if (handler === undefined) return null;
  // The computer's name, as the application gave it before the page's scripts ran.
  const name = typeof page.alphaavatarComputer === "string" && page.alphaavatarComputer.length > 0 ? page.alphaavatarComputer : "This computer";
  const window = globalThis as unknown as Partial<EventTarget>;
  const events = typeof window.addEventListener === "function" ? (window as EventTarget) : new EventTarget();
  return (page[MADE] ??= desktopOver(handler, events, name));
}
