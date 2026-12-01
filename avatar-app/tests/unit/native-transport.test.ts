/**
 * The App's side of the iOS transport, against a stand-in of the native module: what it asks
 * the module, how its outcomes become answers and failures, and cancellation. The native module
 * itself (URLSession, certificate trust, redirects) runs on iOS only.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import type { NativeOutcome, NativeRequest, NativeTransportModule } from "../../modules/alphaavatar-transport";
import { nativeTransport } from "../../src/platform/http/native-transport";
import { TransportError, type HttpRequest } from "../../src/platform/http/types";

const REQUEST: HttpRequest = {
  method: "POST",
  url: "https://192.168.1.20:8091/v1/pairing/requests",
  headers: { "Content-Type": "application/json" },
  body: '{"code":"ABCD-EFGH"}',
  timeoutMs: 10_000,
  pin: "k".repeat(43),
};

function standIn(answer: (id: string, request: NativeRequest) => Promise<NativeOutcome>) {
  const sent: { id: string; request: NativeRequest }[] = [];
  const cancelled: string[] = [];
  const module: NativeTransportModule = {
    send(id, request) {
      sent.push({ id, request });
      return answer(id, request);
    },
    cancel: (id) => void cancelled.push(id),
  };
  return { module, sent, cancelled };
}

const ok = (more: Partial<NativeOutcome> = {}): NativeOutcome => ({
  ok: true,
  status: 201,
  text: "{}",
  tls: "pinned",
  spki: "k".repeat(43),
  failure: null,
  message: null,
  ...more,
});

async function failure(call: Promise<unknown>): Promise<TransportError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof TransportError) return error;
    throw error;
  }
  throw new Error("The request succeeded");
}

afterEach(() => {
  jest.useRealTimers();
});

describe("the native transport", () => {
  it("asks the module with the request's pin, and gives its answer with how TLS was trusted", async () => {
    const { module, sent } = standIn(async () => ok());
    const answer = await nativeTransport(module).send(REQUEST);

    expect(sent[0]?.request).toEqual({
      method: "POST",
      url: REQUEST.url,
      headers: REQUEST.headers,
      body: REQUEST.body,
      timeoutMs: 10_000,
      pin: "k".repeat(43),
    });
    expect(answer).toEqual({ status: 201, text: "{}", tls: "pinned", spki: "k".repeat(43) });
  });

  it.each(["network", "timeout", "aborted", "redirected"] as const)("fails as %s when the module says so", async (kind) => {
    const { module } = standIn(async () => ({ ...ok(), ok: false, failure: kind, message: `Synthetic ${kind}`, spki: null }));
    expect((await failure(nativeTransport(module).send(REQUEST))).failure).toBe(kind);
  });

  it("fails as untrusted with the key the address showed, for the user to compare", async () => {
    const { module } = standIn(async () => ({ ...ok(), ok: false, failure: "untrusted", message: "Untrusted", spki: "x".repeat(43) }));
    const error = await failure(nativeTransport(module).send(REQUEST));
    expect(error).toMatchObject({ failure: "untrusted", spki: "x".repeat(43) });
  });

  it("drops an answer to a pinned request that did not come over the pinned key", async () => {
    for (const answered of [{ tls: "system" as const }, { tls: "pinned" as const, spki: "c".repeat(43) }]) {
      const { module } = standIn(async () => ok(answered));
      expect((await failure(nativeTransport(module).send(REQUEST))).failure).toBe("untrusted");
    }
  });

  it("cancels the exchange natively when aborted, and drops what it still answers", async () => {
    let finish: (outcome: NativeOutcome) => void = () => undefined;
    const { module, sent, cancelled } = standIn(() => new Promise((resolve) => (finish = resolve)));
    const controller = new AbortController();
    const sending = nativeTransport(module).send({ ...REQUEST, signal: controller.signal });
    controller.abort();

    expect((await failure(sending)).failure).toBe("aborted");
    expect(cancelled).toEqual([sent[0]?.id]);
    finish(ok()); // Late: nobody waits for it.
  });

  it("sends nothing for a request aborted before it is sent", async () => {
    const { module, sent } = standIn(async () => ok());
    const controller = new AbortController();
    controller.abort();
    expect((await failure(nativeTransport(module).send({ ...REQUEST, signal: controller.signal }))).failure).toBe("aborted");
    expect(sent).toEqual([]);
  });

  it("ends an exchange the module never ends, a little after its deadline", async () => {
    jest.useFakeTimers();
    const { module, cancelled } = standIn(() => new Promise(() => undefined));
    const sending = nativeTransport(module).send(REQUEST);
    const ended = failure(sending);
    await jest.advanceTimersByTimeAsync(12_000);

    expect((await ended).failure).toBe("timeout");
    expect(cancelled).toHaveLength(1);
  });

  it("gives each exchange its own ID, and passes no native error on", async () => {
    const { module, sent } = standIn(async (id) => {
      if (id.endsWith("2")) throw new Error("native said synthetic-device-key");
      return ok();
    });
    const transport = nativeTransport(module);
    await transport.send(REQUEST);
    const error = await failure(transport.send(REQUEST));

    expect(new Set(sent.map((exchange) => exchange.id)).size).toBe(2);
    expect(error.failure).toBe("network");
    expect(error.message).not.toContain("synthetic-device-key");
  });
});
