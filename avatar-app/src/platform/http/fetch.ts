import { TransportError, type HttpRequest, type HttpResponse, type HttpTransport } from "./types";

/** `work`, or a rejection as soon as `signal` aborts: a fetch whose body ignores the abort
 * still ends at the deadline. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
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

/**
 * An `HttpTransport` over `fetch`: the browser's on the Web, React Native's on iOS until the
 * Swift transport replaces it there, Node's in tests. One request at a time per call, no retry.
 */
export function fetchTransport(fetchImpl: typeof fetch = globalThis.fetch): HttpTransport {
  return {
    async send(request: HttpRequest): Promise<HttpResponse> {
      if (request.signal?.aborted) {
        throw new TransportError("aborted", "Canceled before it was sent");
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, request.timeoutMs);
      const cancel = () => controller.abort();
      request.signal?.addEventListener("abort", cancel, { once: true });

      try {
        const response = await untilAborted(
          fetchImpl(request.url, {
            method: request.method,
            headers: request.headers,
            body: request.body,
            signal: controller.signal,
          }),
          controller.signal,
        );
        // The body is part of the answer: it is read under the same deadline and cancellation.
        const text = await untilAborted(response.text(), controller.signal);
        return { status: response.status, text };
      } catch {
        if (timedOut) {
          throw new TransportError("timeout", `No answer within ${request.timeoutMs} ms`);
        }
        if (request.signal?.aborted) {
          throw new TransportError("aborted", "Canceled");
        }
        // The underlying error is not passed on: it can quote the request.
        throw new TransportError("network", "The Host could not be reached");
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", cancel);
      }
    },
  };
}
