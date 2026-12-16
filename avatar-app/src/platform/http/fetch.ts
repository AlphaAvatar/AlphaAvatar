import { relayRoute } from "../../protocol/address";

import { Exchanges, TransportError, type HttpRequest, type HttpResponse, type OwnedTransport } from "./types";

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** `work`, or a rejection as soon as `signal` aborts: a fetch whose body ignores the abort
 * still ends at the deadline. `work` may still reject after the abort, as a body read does:
 * that rejection is handled here, so it is never reported as unhandled. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined);
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("aborted"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}

/** Where a redirect points: its HTTP(S) origin, as URL parsing reads it, resolved against the
 * request's URL. Never its path, query or user information; null when it names no such origin
 * or does not parse. */
function redirectOrigin(location: string | null, from: string): string | null {
  if (location === null) return null;
  try {
    const target = new URL(location, from);
    if (target.protocol !== "http:" && target.protocol !== "https:") return null;
    return typeof target.origin === "string" && target.origin !== "null" ? target.origin : null;
  } catch {
    return null;
  }
}

/** React Native's fetch (XMLHttpRequest underneath) follows redirects itself, before the App
 * sees them, whatever the request's redirect mode. */
function reactNative(): boolean {
  return typeof navigator !== "undefined" && navigator.product === "ReactNative";
}

/**
 * An `HttpTransport` over `fetch`: the browser's on the Web, Node's in tests. One request per
 * call, no retry.
 *
 * It never follows a redirect: what a request carries for the chosen Host (its credential,
 * pairing code or body) must not reach whatever address the Host's address points to.
 * A redirect ends the request as `redirected` before anything is sent there. React Native's
 * fetch cannot promise that, so on iOS Host calls go through the native transport instead
 * (plan §13.14 step 5); this one refuses to be made there without an explicit `fetch`.
 */
/**
 * The origins the Web App's page connects to, as the page a Host serves allows them
 * (`connect-src 'self' https: http://127.0.0.1:* http://localhost:*`, avatar-host
 * management/components/entries/web_app.py): its own, any over HTTPS, and plain HTTP on this computer at
 * 127.0.0.1 or localhost only. Not another 127.x address, nor [::1] (which a policy cannot name):
 * the browser would refuse them before sending anything.
 */
function pageReaches(origin: string): boolean {
  if (relayRoute(origin) !== null) return false; // A page makes no CONNECT through a relay
  const url = new URL(origin);
  if (url.protocol === "https:" || url.origin === globalThis.location?.origin) return true;
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

export function fetchTransport(fetchImpl?: typeof fetch): OwnedTransport {
  if (fetchImpl === undefined && reactNative()) {
    throw new Error(
      "React Native's fetch follows redirects before they can be refused; Host calls on this " +
        "platform need the native transport",
    );
  }
  const fetching = fetchImpl ?? globalThis.fetch;
  const exchanges = new Exchanges();

  return {
    // A browser shows no certificate key, nor lets one be pinned.
    seesKeys: false,

    // A page (not a fetch outside one, as in tests) connects only where its policy allows.
    ...(typeof document === "undefined" ? {} : { reaches: pageReaches }),

    open() {},

    async close() {
      exchanges.close();
    },

    async send(request: HttpRequest): Promise<HttpResponse> {
      if (request.signal?.aborted) {
        throw new TransportError("aborted", "Canceled before it was sent");
      }
      if (request.relay != null) {
        throw new TransportError("unsupported", "A browser cannot reach a Host through a relay");
      }

      const controller = new AbortController();
      let closed = false;
      const forget = exchanges.begin(() => {
        closed = true;
        controller.abort();
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, request.timeoutMs);
      const cancel = () => controller.abort();
      request.signal?.addEventListener("abort", cancel, { once: true });

      try {
        const response = await untilAborted(
          fetching(request.url, {
            method: request.method,
            headers: request.headers,
            body: request.body,
            redirect: "manual",
            signal: controller.signal,
          }),
          controller.signal,
        );

        // A browser gives an opaque redirect, Node the 3xx itself; either way, not followed.
        // A response that says it was redirected came from a fetch that ignored the mode.
        if (
          response.type === "opaqueredirect" ||
          REDIRECTS.has(response.status) ||
          response.redirected
        ) {
          response.body?.cancel().catch(() => undefined);
          const to = redirectOrigin(response.headers?.get("Location") ?? null, request.url);
          throw new TransportError(
            "redirected",
            to === null
              ? "The address answers with a redirect, which is not followed"
              : `The address redirects to ${to}, which is not followed`,
          );
        }

        // The body is part of the answer: it is read under the same deadline and cancellation.
        const text = await untilAborted(response.text(), controller.signal);
        // fetch answers over HTTPS only when the browser (or Node) validated the certificate.
        const tls = request.url.toLowerCase().startsWith("https:") ? "system" : null;
        return { status: response.status, text, tls };
      } catch (error) {
        if (error instanceof TransportError) throw error;
        if (timedOut) {
          throw new TransportError("timeout", `No answer within ${request.timeoutMs} ms`);
        }
        if (closed) {
          throw new TransportError("aborted", "The transport was closed");
        }
        if (request.signal?.aborted) {
          throw new TransportError("aborted", "Canceled");
        }
        // The underlying error is not passed on: it can quote the request.
        throw new TransportError("network", "The Host could not be reached");
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", cancel);
        forget();
      }
    },
  };
}
