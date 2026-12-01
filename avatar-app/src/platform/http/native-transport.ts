import type { NativeRequest, NativeTransportModule } from "../../../modules/alphaavatar-transport";
import { TransportError, type HttpRequest, type HttpResponse, type HttpTransport } from "./types";

// The native side ends every exchange at its deadline; this one waits a little longer, so a
// native exchange that never resolves still ends.
const GRACE_MS = 2_000;

/**
 * An `HttpTransport` over the App's native module on iOS (modules/alphaavatar-transport):
 * URLSession, redirects refused before they are followed, a certificate trusted by the system
 * or by the request's SPKI pin. A request aborted by its caller is cancelled natively too, and
 * whatever the native side still answers is dropped.
 */
export function nativeTransport(module: NativeTransportModule): HttpTransport {
  let sent = 0;

  return {
    async send(request: HttpRequest): Promise<HttpResponse> {
      if (request.signal?.aborted) {
        throw new TransportError("aborted", "Canceled before it was sent");
      }
      sent += 1;
      const id = `exchange-${sent}`;
      const given: NativeRequest = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body ?? null,
        timeoutMs: request.timeoutMs,
        pin: request.pin ?? null,
      };

      let stop: () => void = () => undefined;
      const ended = new Promise<never>((_, reject) => {
        const cancel = () => {
          module.cancel(id);
          reject(new TransportError("aborted", "Canceled"));
        };
        const timer = setTimeout(() => {
          module.cancel(id);
          reject(new TransportError("timeout", `No answer within ${request.timeoutMs} ms`));
        }, request.timeoutMs + GRACE_MS);
        request.signal?.addEventListener("abort", cancel, { once: true });
        stop = () => {
          clearTimeout(timer);
          request.signal?.removeEventListener("abort", cancel);
        };
      });
      ended.catch(() => undefined);

      try {
        const outcome = await Promise.race([module.send(id, given), ended]);
        if (!outcome.ok) {
          throw new TransportError(outcome.failure ?? "network", outcome.message ?? "No answer", outcome.spki);
        }
        // The pin is enforced natively, in the handshake, before anything is sent. An answer to a
        // pinned request that says otherwise is dropped all the same.
        const pin = request.pin ?? null;
        if (pin !== null && (outcome.tls !== "pinned" || outcome.spki !== pin)) {
          throw new TransportError("untrusted", "The answer did not come over the pinned key", outcome.spki);
        }
        return { status: outcome.status, text: outcome.text, tls: outcome.tls, spki: outcome.spki };
      } catch (error) {
        if (error instanceof TransportError) throw error;
        // The native error is not passed on: it can quote the request.
        throw new TransportError("network", "The Host could not be reached");
      } finally {
        stop();
      }
    },
  };
}
