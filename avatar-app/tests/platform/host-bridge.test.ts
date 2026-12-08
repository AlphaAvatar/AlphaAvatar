/**
 * The page's side of the Host application's bridge (`platform/desktop/host-window`): which pages get it,
 * what they send, and that what the native side answers or dispatches is read as its schema
 * says. The native side is a stand-in handler: neither WKWebView nor the application is here.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { bridgeOver, hostWindowBridge } from "../../src/platform/desktop/host-window";

const OUTCOME = { outcome: "approved", deviceId: "d1" };
const SHOWN = { comparisonCode: "714206", credentialSha256: "a".repeat(64), scopes: ["manage", "pair"] };

function handler(answer: (message: { op: string; args: Record<string, unknown> }) => unknown) {
  return { postMessage: jest.fn(async (message: { op: string; args: Record<string, unknown> }) => answer(message)) };
}

const phase = (requestId: string, phase: string) => new CustomEvent("alphaavatar-host", { detail: { type: "phase", requestId, phase } });

const HOST = "abcdefghijklmnopqrstuvwxyz234567";

describe("the Host application's bridge, as a page sees it", () => {
  it("exists only on the application's own pages (its scheme), with its native handler", () => {
    const page = globalThis as { location?: unknown; webkit?: unknown };
    const had = { location: page.location, webkit: page.webkit };
    try {
      page.webkit = { messageHandlers: { alphaavatarHost: handler(() => ({})) } };
      page.location = { protocol: "http:" };
      expect(hostWindowBridge()).toBeNull(); // A browser at the local entry: none
      page.location = { protocol: "alphaavatar-host:" };
      expect(hostWindowBridge()).not.toBeNull();
      page.webkit = undefined;
      expect(hostWindowBridge()).toBeNull(); // Its scheme, but no native side
    } finally {
      page.location = had.location;
      page.webkit = had.webkit;
    }
  });

  it("sends an operation and what the page showed, never anything said to be authenticated", async () => {
    const native = handler(() => OUTCOME);
    const bridge = bridgeOver(native, new EventTarget());
    await expect(bridge.approve("r1", SHOWN, HOST)).resolves.toEqual(OUTCOME);
    expect(native.postMessage).toHaveBeenCalledWith({ op: "approve", args: { requestId: "r1", ...SHOWN, hostId: HOST } });
  });

  it("refuses an answer that is not what its schema says", async () => {
    const bridge = bridgeOver(handler(() => ({ outcome: "approved" })), new EventTarget()); // No device ID
    await expect(bridge.approve("r1", SHOWN, HOST)).rejects.toThrow();
    const info = bridgeOver(handler(() => ({ name: "Mac", authenticated: true })), new EventTarget());
    await expect(info.host()).rejects.toThrow();
  });

  it("says recording as the native side dispatches it for this approval only, and stops listening once answered", async () => {
    const events = new EventTarget();
    let answer!: (value: unknown) => void;
    const bridge = bridgeOver({ postMessage: jest.fn(() => new Promise((resolve) => (answer = resolve))) }, events);
    const recording = jest.fn();
    const approving = bridge.approve("r1", SHOWN, HOST, recording);
    events.dispatchEvent(phase("r2", "recording")); // Another request's
    events.dispatchEvent(phase("r1", "authenticating"));
    expect(recording).not.toHaveBeenCalled();
    events.dispatchEvent(phase("r1", "recording"));
    expect(recording).toHaveBeenCalledTimes(1);
    answer(OUTCOME);
    await approving;
    events.dispatchEvent(phase("r1", "recording"));
    expect(recording).toHaveBeenCalledTimes(1);
  });

  it("tells subscribers of changes the native side dispatches, nothing it does not recognize", () => {
    const events = new EventTarget();
    const bridge = bridgeOver(handler(() => ({})), events);
    const changed = jest.fn();
    const stop = bridge.subscribe(changed);
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "changed" } }));
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "approved_everything" } }));
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "changed" } }));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("tells which request waits, as the native side dispatches it; an event not as its schema says is dropped", () => {
    const events = new EventTarget();
    const bridge = bridgeOver(handler(() => ({})), events);
    const told = jest.fn();
    const off = bridge.waiting(told);
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "request", requestId: "r2" } }));
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "request" } }));
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "changed" } }));
    expect(told.mock.calls).toEqual([["r2"]]);
    off();
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "request", requestId: "r3" } }));
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("opens and closes the local window under the page's operation ID, each meant for its Host, and reads that operation; none known is null", async () => {
    const native = handler((message) => (message.op === "localOperation" ? null : { outcome: "unknown" }));
    const bridge = bridgeOver(native, new EventTarget());
    await expect(bridge.openLocal("b3Blbi1vcGVyYXRpb24tMQ", HOST)).resolves.toEqual({ outcome: "unknown" });
    await expect(bridge.closeLocal("Y2xvc2Utb3BlcmF0aW9uLQ", HOST)).resolves.toEqual({ outcome: "unknown" });
    await expect(bridge.localOperation("b3Blbi1vcGVyYXRpb24tMQ", HOST)).resolves.toBeNull();
    expect(native.postMessage.mock.calls.map(([message]) => message)).toEqual([
      { op: "openLocal", args: { operation: "b3Blbi1vcGVyYXRpb24tMQ", hostId: HOST } },
      { op: "closeLocal", args: { operation: "Y2xvc2Utb3BlcmF0aW9uLQ", hostId: HOST } },
      { op: "localOperation", args: { operation: "b3Blbi1vcGVyYXRpb24tMQ", hostId: HOST } },
    ]);
    const lying = bridgeOver(handler(() => ({ operation: "x", kind: "open", state: "done" })), new EventTarget()); // No window, no request
    await expect(lying.localOperation("x", HOST)).rejects.toThrow();
  });

  it("another Host answering, as the native side says it: its own value, never null nor a record", async () => {
    const bridge = bridgeOver(handler(() => ({ other_host: true })), new EventTarget());
    await expect(bridge.localOperation("b3Blbi1vcGVyYXRpb24tMQ", HOST)).resolves.toBe("other_host");
    await expect(bridge.decision("r1", "a".repeat(64), HOST)).resolves.toBe("other_host");
    const held = bridgeOver(handler(() => ({ decision: "approve", phase: "unknown", hostId: null, request: { other_host: true } })), new EventTarget());
    await expect(held.held()).rejects.toThrow();
  });

  it("tells the page it is shown again, as the native side dispatches it; nothing else taken for it", () => {
    const events = new EventTarget();
    const bridge = bridgeOver(handler(() => ({})), events);
    const told = jest.fn();
    const off = bridge.shown(told);
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "changed" } }));
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "shown" } }));
    expect(told).toHaveBeenCalledTimes(1);
    off();
    events.dispatchEvent(new CustomEvent("alphaavatar-host", { detail: { type: "shown" } }));
    expect(told).toHaveBeenCalledTimes(1);
  });
});
