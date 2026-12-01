/**
 * The App's side of the iOS transport, against stand-ins of the native module: what it asks the
 * module, how its outcomes become answers and failures, cancellation, and whose exchanges and
 * sessions are whose (FakeNativeModule models the Swift side's ownership rules). The native
 * module itself (URLSession, certificate trust, redirects, reclaiming) runs on iOS only.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import type { NativeOutcome, NativeRequest, NativeTransportModule } from "../../modules/alphaavatar-transport";
import { nativeTransport } from "../../src/platform/http/native-transport";
import { TransportError, type HttpRequest } from "../../src/platform/http/types";
import { settle } from "../support/clock";
import { answered, FakeNativeModule } from "../support/native-module";

const RUNTIME = "runtime-1";

const REQUEST: HttpRequest = {
  method: "POST",
  url: "https://192.168.1.20:8091/api/pairing/requests",
  headers: { "Content-Type": "application/json" },
  body: '{"code":"ABCD-EFGH"}',
  timeoutMs: 10_000,
  pin: "k".repeat(43),
};

function standIn(answer: (id: string, request: NativeRequest) => Promise<NativeOutcome>) {
  const sent: { owner: string; id: string; request: NativeRequest }[] = [];
  const cancelled: string[] = [];
  const module: NativeTransportModule = {
    open: () => undefined,
    send(owner, id, request) {
      sent.push({ owner, id, request });
      return answer(id, request);
    },
    cancel: (_owner, id) => void cancelled.push(id),
    close: async () => undefined,
  };
  return { module, sent, cancelled };
}

const transportOf = (module: NativeTransportModule, owner = "owner-a", runtime = RUNTIME) =>
  nativeTransport(module, runtime, owner);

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
    const answer = await transportOf(module).send(REQUEST);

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
    expect((await failure(transportOf(module).send(REQUEST))).failure).toBe(kind);
  });

  it("fails as untrusted with the key the address showed, for the user to compare", async () => {
    const { module } = standIn(async () => ({ ...ok(), ok: false, failure: "untrusted", message: "Untrusted", spki: "x".repeat(43) }));
    const error = await failure(transportOf(module).send(REQUEST));
    expect(error).toMatchObject({ failure: "untrusted", spki: "x".repeat(43) });
  });

  it("drops an answer to a pinned request that did not come over the pinned key", async () => {
    for (const answered of [{ tls: "system" as const }, { tls: "pinned" as const, spki: "c".repeat(43) }]) {
      const { module } = standIn(async () => ok(answered));
      expect((await failure(transportOf(module).send(REQUEST))).failure).toBe("untrusted");
    }
  });

  it("cancels the exchange natively when aborted, and drops what it still answers", async () => {
    let finish: (outcome: NativeOutcome) => void = () => undefined;
    const { module, sent, cancelled } = standIn(() => new Promise((resolve) => (finish = resolve)));
    const controller = new AbortController();
    const sending = transportOf(module).send({ ...REQUEST, signal: controller.signal });
    controller.abort();

    expect((await failure(sending)).failure).toBe("aborted");
    expect(cancelled).toEqual([sent[0]?.id]);
    finish(ok()); // Late: nobody waits for it.
  });

  it("sends nothing for a request aborted before it is sent", async () => {
    const { module, sent } = standIn(async () => ok());
    const controller = new AbortController();
    controller.abort();
    expect((await failure(transportOf(module).send({ ...REQUEST, signal: controller.signal }))).failure).toBe("aborted");
    expect(sent).toEqual([]);
  });

  it("ends an exchange the module never ends, a little after its deadline", async () => {
    jest.useFakeTimers();
    const { module, cancelled } = standIn(() => new Promise(() => undefined));
    const sending = transportOf(module).send(REQUEST);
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
    const transport = transportOf(module);
    await transport.send(REQUEST);
    const error = await failure(transport.send(REQUEST));

    expect(new Set(sent.map((exchange) => exchange.id)).size).toBe(2);
    expect(sent.every((exchange) => exchange.owner === "owner-a" && exchange.id.startsWith("owner-a/"))).toBe(true);
    expect(error.failure).toBe("network");
    expect(error.message).not.toContain("synthetic-device-key");
  });
});

describe("whose exchanges are whose", () => {
  const GET: HttpRequest = { method: "GET", url: "https://192.168.1.20:8091/api/host", headers: {}, timeoutMs: 10_000, pin: null };

  it("two transports of one JS runtime run side by side: their IDs never meet, cancelling one's leaves the other's", async () => {
    const native = new FakeNativeModule();
    const first = transportOf(native, "owner-a");
    const second = transportOf(native, "owner-b"); // Opening it in the same runtime reclaims nothing.
    const controller = new AbortController();
    const one = first.send({ ...GET, signal: controller.signal });
    const other = second.send(GET);
    await settle();

    expect(native.owners()).toEqual(["owner-a", "owner-b"]);
    const [a, b] = native.sent.map((exchange) => exchange.id);
    expect(a).not.toBe(b); // Both the owner's first: told apart by their owners.
    controller.abort();
    expect((await failure(one)).failure).toBe("aborted");
    expect(native.running("owner-b")).toEqual([b]);
    native.answer(b!, answered({ tls: "system", spki: null, text: '{"ok":1}' }));
    expect((await other).text).toBe('{"ok":1}');
  });

  it("closing one ends its exchanges at once and natively, and leaves the other's to their answers", async () => {
    const native = new FakeNativeModule();
    const first = transportOf(native, "owner-a");
    const second = transportOf(native, "owner-b");
    const closing = [first.send(GET), first.send({ ...GET, url: "https://192.168.1.30:8091/api/host" })];
    const staying = second.send(GET);
    await settle();

    await first.close();
    for (const ended of closing) expect(await failure(ended)).toMatchObject({ failure: "aborted", message: "The transport was closed" });
    expect(native.owners()).toEqual(["owner-b"]);
    expect(native.invalidated).toEqual([{ owner: "owner-a", sessions: 2, why: "closed" }]);
    native.answer(native.running("owner-b")[0]!, answered({ tls: "system", spki: null }));
    expect((await staying).status).toBe(200);
  });

  it("closing again waits for the same close, asked of the module once; nothing is sent afterwards", async () => {
    const native = new FakeNativeModule();
    const transport = transportOf(native);
    await transport.send({ ...GET, timeoutMs: 1 }).catch(() => undefined); // Opened by a send.
    const sentBefore = native.sent.length;

    const closing = transport.close();
    expect(transport.close()).toBe(closing);
    await closing;
    expect(native.closes).toEqual(["owner-a"]);
    expect(await failure(transport.send(GET))).toMatchObject({ failure: "aborted", message: "The transport was closed" });
    expect(native.sent).toHaveLength(sentBefore);
  });

  it("drops an answer that comes after its exchange ended: no later exchange is answered by it", async () => {
    const native = new FakeNativeModule();
    const transport = transportOf(native, "owner-a");
    const controller = new AbortController();
    const first = transport.send({ ...GET, signal: controller.signal });
    await settle();
    const [ended] = native.sent.map((exchange) => exchange.id);
    controller.abort();
    expect((await failure(first)).failure).toBe("aborted");

    const second = transport.send(GET);
    await settle();
    native.answer(ended!, answered({ text: '{"late":true}' })); // Late, for the first: taken by nobody.
    const [, current] = native.sent.map((exchange) => exchange.id);
    expect(current).not.toBe(ended);
    native.answer(current!, answered({ text: '{"current":true}' }));
    expect((await second).text).toBe('{"current":true}');
  });

  it("closing a transport that never sent asks nothing of the module", async () => {
    const native = new FakeNativeModule();
    await transportOf(native).close();
    expect(native.closes).toEqual([]);
    expect(native.owners()).toEqual([]);
  });

  it("after a reload, the new JS runtime's first transport reclaims all the old one left, whose JS never closed it", async () => {
    const native = new FakeNativeModule();
    // The old runtime: two transports with exchanges under way, then the JS is gone.
    const old = [transportOf(native, "old-a", "runtime-1"), transportOf(native, "old-b", "runtime-1")];
    const abandoned = old.map((transport) => transport.send(GET).catch((error: unknown) => error));
    await settle();
    expect(native.owners()).toEqual(["old-a", "old-b"]);

    // The new runtime opens its transport (its runtime starting): the old owners are reclaimed.
    const fresh = transportOf(native, "new-a", "runtime-2");
    fresh.open();
    expect(native.owners()).toEqual(["new-a"]);
    expect(native.invalidated.map(({ owner, why }) => [owner, why])).toEqual([
      ["old-a", "reclaimed"],
      ["old-b", "reclaimed"],
    ]);
    for (const ended of await Promise.all(abandoned)) expect(ended).toMatchObject({ failure: "aborted" });

    // A second transport of the new runtime leaves the first alone.
    const sending = fresh.send(GET);
    await settle();
    transportOf(native, "new-b", "runtime-2").open();
    expect(native.owners()).toEqual(["new-a", "new-b"]);
    native.answer(native.running("new-a")[0]!, answered({ tls: "system", spki: null }));
    expect((await sending).status).toBe(200);
  });
});
