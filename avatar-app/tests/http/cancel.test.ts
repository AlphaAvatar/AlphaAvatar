/**
 * Deadlines and cancellation over real HTTP: a request ends as `timeout` or `aborted`, and
 * every promise the transport creates along the way is settled and handled, whenever the
 * cancellation comes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport, TransportError, type HttpRequest } from "../../src/platform/http";
import { HostError } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { serve, type Running } from "./support";

async function hostFailure(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

async function transportFailure(call: Promise<unknown>): Promise<TransportError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof TransportError) return error;
    throw error;
  }
  throw new Error("The request succeeded");
}

describe("a Host that never answers", () => {
  let silent: Running;

  beforeAll(async () => {
    silent = await serve(() => undefined); // Accepts, reads, never replies.
  });

  afterAll(async () => {
    await silent.close();
  });

  it("times out", async () => {
    const client = new HostClient({
      baseUrl: silent.url,
      transport: fetchTransport(),
      timeouts: { identity: 300 },
    });

    expect((await hostFailure(client.identity())).kind).toBe("timeout");
  });

  it("stops waiting when the caller cancels", async () => {
    const client = new HostClient({ baseUrl: silent.url, transport: fetchTransport() });
    const canceled = new AbortController();
    setTimeout(() => canceled.abort(), 100);

    expect((await hostFailure(client.identity({ signal: canceled.signal }))).kind).toBe("aborted");
  });
});

describe("a cancellation between the answer's headers and its body", () => {
  let slow: Running;
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => unhandled.push(reason);

  beforeAll(async () => {
    // The headers at once, the body a moment later.
    slow = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.flushHeaders();
      setTimeout(() => response.end("{}"), 200);
    });
    process.on("unhandledRejection", record);
  });

  afterEach(() => {
    unhandled.length = 0;
  });

  afterAll(async () => {
    process.off("unhandledRejection", record);
    await slow.close();
  });

  it("ends as aborted and leaves no unhandled rejection", async () => {
    const caller = new AbortController();
    // Fetch as the platform gives it, but the caller cancels exactly as the body is read.
    const timed = (async (url: string, init?: RequestInit) => {
      const response = await fetch(url, init);
      const text = response.text.bind(response);
      response.text = () => {
        caller.abort();
        return text();
      };
      return response;
    }) as unknown as typeof fetch;
    const request: HttpRequest = {
      method: "GET",
      url: `${slow.url}/api/host`,
      headers: {},
      signal: caller.signal,
      timeoutMs: 5_000,
    };

    expect((await transportFailure(fetchTransport(timed).send(request))).failure).toBe("aborted");
    // Give a rejection nobody handled the time to be reported.
    await new Promise((done) => setTimeout(done, 100));
    expect(unhandled).toEqual([]);
  });

  it("is the same when the deadline, not the caller, ends it", async () => {
    let started: () => void = () => undefined;
    const reading = new Promise<void>((done) => (started = done));
    const timed = (async (url: string, init?: RequestInit) => {
      const response = await fetch(url, init);
      const text = response.text.bind(response);
      response.text = () => {
        started();
        return text();
      };
      return response;
    }) as unknown as typeof fetch;
    const request: HttpRequest = {
      method: "GET",
      url: `${slow.url}/api/host`,
      headers: {},
      timeoutMs: 100,
    };

    const sent = transportFailure(fetchTransport(timed).send(request));
    await reading;
    expect((await sent).failure).toBe("timeout");
    await new Promise((done) => setTimeout(done, 100));
    expect(unhandled).toEqual([]);
  });
});
