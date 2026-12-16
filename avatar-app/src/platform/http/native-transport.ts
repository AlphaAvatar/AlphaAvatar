import type { NativeOutcome, NativeRequest, NativeTransportModule } from "../../../modules/alphaavatar-transport";
import type { Diagnostics } from "../environment/diagnostics";
import {
  Exchanges,
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type ObserveRequest,
  type OwnedTransport,
} from "./types";

const OBSERVED = new Set(["/hello", "/api/host/identity"]);

// The native side ends every exchange at its deadline; this one waits a little longer, so a
// native exchange that never resolves still ends.
const GRACE_MS = 2_000;

/**
 * An `HttpTransport` over the App's native module on iOS (modules/alphaavatar-transport):
 * URLSession, redirects refused before they are followed, a certificate trusted by the system
 * or by the request's SPKI pin.
 *
 * It is the native owner `owner` of JS runtime `runtime`: its exchanges are named by its ID, so
 * no other instance's (in this runtime or a later one) can be cancelled or answered as its own.
 * A request aborted by its caller is cancelled natively too; closing cancels them all natively
 * and invalidates its URLSessions. Whatever the native side still answers afterwards is dropped.
 * With `diagnostics`, each exchange's start (its ID, the route attempt it is for, its method,
 * origin and path: never a query), its abort, deadline and outcome are noted.
 */
export function nativeTransport(module: NativeTransportModule, runtime: string, owner: string, diagnostics: Diagnostics | null = null): OwnedTransport {
  const exchanges = new Exchanges();
  let opened = false;
  let closing: Promise<void> | null = null;
  let sent = 0;

  const open = () => {
    if (opened || exchanges.closed) return;
    opened = true;
    module.open(runtime, owner);
  };

  // An exchange's start, for diagnostics: its origin and path, never its query.
  const noted = (id: string, signal: AbortSignal | undefined, method: string, url: string, timeoutMs: number) => {
    if (diagnostics === null) return;
    let where = "-";
    try {
      const parsed = new URL(url);
      where = `${parsed.origin}${parsed.pathname}`;
    } catch {
      // An address that is no URL: the native side refuses it.
    }
    diagnostics.note(`exchange ${id} start trace=${diagnostics.traceOf(signal) ?? "-"} ${method} ${where} ms=${timeoutMs}`);
  };

  /** One native exchange named `id`, bounded by `timeoutMs` (a little more natively) and the
   * caller's signal, and ended at once by closing. */
  const exchange = async (
    id: string,
    started: Promise<NativeOutcome>,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<NativeOutcome> => {
    let stop: () => void = () => undefined;
    const ended = new Promise<never>((_, reject) => {
      const cancel = () => {
        diagnostics?.note(`exchange ${id} abort`);
        module.cancel(owner, id);
        reject(new TransportError("aborted", "Canceled"));
      };
      const timer = setTimeout(() => {
        diagnostics?.note(`exchange ${id} deadline ms=${timeoutMs + GRACE_MS}`);
        module.cancel(owner, id);
        reject(new TransportError("timeout", `No answer within ${timeoutMs} ms`));
      }, timeoutMs + GRACE_MS);
      signal?.addEventListener("abort", cancel, { once: true });
      // Closing ends it here at once; natively, the owner's close cancels it.
      const forget = exchanges.begin(() => reject(new TransportError("aborted", "The transport was closed")));
      stop = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        forget();
      };
    });
    ended.catch(() => undefined);
    try {
      const outcome = await Promise.race([started, ended]);
      diagnostics?.note(`exchange ${id} ${outcome.ok ? `answer status=${outcome.status}` : `failure ${outcome.failure ?? "network"}`}`);
      if (!outcome.ok) {
        throw new TransportError(outcome.failure ?? "network", outcome.message ?? "No answer", outcome.spki);
      }
      return outcome;
    } catch (error) {
      if (error instanceof TransportError) throw error;
      // The native error is not passed on: it can quote the request.
      throw new TransportError("network", "The Host could not be reached");
    } finally {
      stop();
    }
  };

  return {
    seesKeys: true,

    open,

    close() {
      closing ??= (async () => {
        exchanges.close();
        if (opened) await module.close(owner);
      })();
      return closing;
    },

    async send(request: HttpRequest): Promise<HttpResponse> {
      if (request.signal?.aborted) {
        throw new TransportError("aborted", "Canceled before it was sent");
      }
      if (exchanges.closed) throw new TransportError("aborted", "The transport was closed");
      open();
      sent += 1;
      const id = `${owner}/${sent}`;
      const given: NativeRequest = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body ?? null,
        timeoutMs: request.timeoutMs,
        pin: request.pin ?? null,
        relay: request.relay ?? null,
      };

      noted(id, request.signal, request.method, request.url, request.timeoutMs);
      const outcome = await exchange(id, module.send(owner, id, given), request.timeoutMs, request.signal);
      // The pin is enforced natively, in the handshake, before anything is sent. An answer to a
      // pinned request that says otherwise is dropped all the same.
      const pin = request.pin ?? null;
      if (pin !== null && (outcome.tls !== "pinned" || outcome.spki !== pin)) {
        throw new TransportError("untrusted", "The answer did not come over the pinned key", outcome.spki);
      }
      return { status: outcome.status, text: outcome.text, tls: outcome.tls, spki: outcome.spki };
    },

    async observe(request: ObserveRequest): Promise<HttpResponse> {
      if (!OBSERVED.has(request.path)) throw new TransportError("aborted", "Only a Host's identity is observed");
      if (request.signal?.aborted) throw new TransportError("aborted", "Canceled before it was sent");
      if (exchanges.closed) throw new TransportError("aborted", "The transport was closed");
      open();
      sent += 1;
      const id = `${owner}/${sent}`;
      const given = {
        url: `${request.origin}${request.path}`,
        version: request.version,
        protocol: request.protocol,
        timeoutMs: request.timeoutMs,
        relay: request.relay ?? null,
      };
      noted(id, request.signal, "OBSERVE", given.url, request.timeoutMs);
      const outcome = await exchange(id, module.observe(owner, id, given), request.timeoutMs, request.signal);
      // Observed: whatever certificate answered, by its key, trusted by nothing yet.
      return { status: outcome.status, text: outcome.text, tls: null, spki: outcome.spki };
    },
  };
}
