import { describe, expect, it, jest } from "@jest/globals";

import { fetchTransport, TransportError, type HttpRequest } from "../../src/platform/http";

const REQUEST: HttpRequest = {
  method: "GET",
  url: "http://127.0.0.1:8091/api/host",
  headers: { Accept: "application/json" },
  timeoutMs: 50,
};

/** A fetch that never answers until its signal aborts, as a stalled connection. */
const stalled = ((_url: unknown, init?: RequestInit) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  })) as unknown as typeof fetch;

async function failure(call: Promise<unknown>): Promise<TransportError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof TransportError) return error;
    throw error;
  }
  throw new Error("The request succeeded");
}

describe("fetchTransport", () => {
  it("gives the status and the body", async () => {
    const fake = jest.fn(async () => new Response('{"ok":true}', { status: 201 }));
    const answer = await fetchTransport(fake as unknown as typeof fetch).send(REQUEST);

    expect(answer).toEqual({ status: 201, text: '{"ok":true}', tls: null });
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it("says an answer over HTTPS came over a certificate fetch validated, and one over HTTP not", async () => {
    const fake = jest.fn(async () => new Response("{}", { status: 200 }));
    const transport = fetchTransport(fake as unknown as typeof fetch);

    expect((await transport.send({ ...REQUEST, url: "https://host.example/api/host" })).tls).toBe("system");
    expect((await transport.send({ ...REQUEST, url: "http://127.0.0.1:8091/api/host" })).tls).toBeNull();
  });

  it("ends a request that takes too long as a timeout", async () => {
    const error = await failure(fetchTransport(stalled).send(REQUEST));
    expect(error.failure).toBe("timeout");
  });

  it("reads the body under the same deadline, even when the body ignores the abort", async () => {
    const neverBody = (async () => ({
      status: 200,
      text: () => new Promise(() => undefined),
    })) as unknown as typeof fetch;
    const error = await failure(fetchTransport(neverBody).send(REQUEST));

    expect(error.failure).toBe("timeout");
  });

  it("ends as aborted when the caller cancels, and sends nothing already canceled", async () => {
    const canceled = new AbortController();
    setTimeout(() => canceled.abort(), 10);
    const during = await failure(
      fetchTransport(stalled).send({ ...REQUEST, timeoutMs: 5_000, signal: canceled.signal }),
    );
    expect(during.failure).toBe("aborted");

    const fake = jest.fn(stalled);
    const before = await failure(
      fetchTransport(fake as unknown as typeof fetch).send({ ...REQUEST, signal: canceled.signal }),
    );
    expect(before.failure).toBe("aborted");
    expect(fake).not.toHaveBeenCalled();
  });

  it("calls an unreachable Host a network failure, without quoting the request", async () => {
    const refused = (async () => {
      throw new TypeError(`fetch failed: ${REQUEST.url}?secret=leak`);
    }) as unknown as typeof fetch;
    const error = await failure(fetchTransport(refused).send(REQUEST));

    expect(error.failure).toBe("network");
    expect(error.message).not.toContain("secret");
    expect(error.message).not.toContain("8091");
  });

  it("asks fetch not to follow redirects", async () => {
    const fake = jest.fn(async (_url: string, _init?: RequestInit) => new Response("{}"));
    await fetchTransport(fake as unknown as typeof fetch).send(REQUEST);

    expect(fake.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it.each([
    ["a browser's opaque redirect", { type: "opaqueredirect", status: 0 }],
    ["a fetch that followed one anyway", { type: "basic", status: 200, redirected: true }],
  ])("ends %s as redirected", async (_label, shape) => {
    const answered = (async () => ({
      ...shape,
      headers: new Headers(),
      body: null,
      text: async () => "{}",
    })) as unknown as typeof fetch;
    const error = await failure(fetchTransport(answered).send(REQUEST));

    expect(error.failure).toBe("redirected");
  });

  it("is not made over React Native's own fetch, which follows redirects itself", () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: { product: "ReactNative" },
      configurable: true,
    });
    try {
      expect(() => fetchTransport()).toThrow(/native transport/);
      // A fetch given explicitly is the caller's choice, as in these tests.
      expect(() => fetchTransport(stalled)).not.toThrow();
    } finally {
      if (saved === undefined) Reflect.deleteProperty(globalThis, "navigator");
      else Object.defineProperty(globalThis, "navigator", saved);
    }
  });
});

describe("a page's fetch transport", () => {
  it("connects only where the page a Host serves may: its own origin, HTTPS, plain HTTP at 127.0.0.1 or localhost", () => {
    const page = globalThis as { document?: unknown; location?: unknown };
    const had = { document: page.document, location: page.location };
    page.document = {};
    page.location = { origin: "http://127.0.0.1:8091" };
    try {
      const transport = fetchTransport(jest.fn<typeof fetch>());
      const reaches = transport.reaches!;
      for (const allowed of ["http://127.0.0.1:8091", "http://127.0.0.1:9000", "http://localhost:9000", "https://mac.example:8443", "https://192.168.1.20:8092"]) {
        expect([allowed, reaches(allowed)]).toEqual([allowed, true]);
      }
      // What the policy cannot allow: the browser would refuse them before sending anything.
      for (const refused of ["http://127.0.0.2:8091", "http://[::1]:8091", "http://192.168.1.20:8091"]) {
        expect([refused, reaches(refused)]).toEqual([refused, false]);
      }
    } finally {
      page.document = had.document;
      page.location = had.location;
    }
    expect(fetchTransport(jest.fn<typeof fetch>()).reaches).toBeUndefined(); // No page: no policy
  });
});

describe("a relay in a browser (KD-63)", () => {
  it("is not reached: unsupported, nothing fetched", async () => {
    const fake = jest.fn();
    const error = await failure(fetchTransport(fake as unknown as typeof fetch).send({ ...REQUEST, url: `https://${"a".repeat(32)}.relay.invalid/hello`, relay: { host: "relay.example.org", port: 443 } }));
    expect(error.failure).toBe("unsupported");
    expect(fake).not.toHaveBeenCalled();
  });
});
