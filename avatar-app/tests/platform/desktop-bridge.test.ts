/**
 * The App window's side of the desktop application's bridge (`platform/desktop`): which pages
 * get it, what each platform part sends through it (the native transport's contract, records,
 * the Keychain, this computer's Host), and that what the native side answers or dispatches is
 * read as its schema says. The native side is a stand-in handler: neither WKWebView nor the
 * application is here. Every value is synthetic.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { desktopBridge, desktopOver } from "../../src/platform/desktop/app-window";
import { TransportError } from "../../src/platform/http/types";
import { keychainSecretStore } from "../../src/platform/storage/keychain-secret-store";
import { asyncStorageStore } from "../../src/platform/storage/key-value-store";

type Message = { op: string; args: Record<string, unknown> };

function handler(answer: (message: Message) => unknown) {
  return { postMessage: jest.fn(async (message: Message) => answer(message)) };
}

const ops = (native: ReturnType<typeof handler>) => native.postMessage.mock.calls.map(([message]) => message.op);
const event = (detail: unknown) => new CustomEvent("alphaavatar-app", { detail });

describe("the desktop application's bridge, as the App window sees it", () => {
  it("exists only in the App's own window there (its scheme), with its handler; never the Host window's", () => {
    const page = globalThis as { location?: unknown; webkit?: unknown };
    const had = { location: page.location, webkit: page.webkit };
    try {
      page.webkit = { messageHandlers: { alphaavatarApp: handler(() => null) } };
      page.location = { protocol: "http:" };
      expect(desktopBridge()).toBeNull(); // A browser: none
      page.location = { protocol: "alphaavatar-host:" };
      expect(desktopBridge()).toBeNull(); // The Host window: not this bridge
      page.location = { protocol: "alphaavatar-app:" };
      expect(desktopBridge()).not.toBeNull();
      expect(desktopBridge()).toBe(desktopBridge()); // Made once per window
    } finally {
      page.location = had.location;
      page.webkit = had.webkit;
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("alphaavatar.desktop.bridge")];
    }
    const fresh = globalThis as { location?: unknown; webkit?: unknown };
    fresh.location = { protocol: "alphaavatar-app:" };
    fresh.webkit = { messageHandlers: { alphaavatarHost: handler(() => null) } };
    try {
      expect(desktopBridge()).toBeNull(); // Only the Host window's handler: nothing
    } finally {
      fresh.location = had.location;
      fresh.webkit = had.webkit;
    }
  });

  it("this computer's Host: the path only, an answer as its schema says, a refusal never an answer", async () => {
    const native = handler((message) => {
      if (message.op === "transport.networkKind") return "wifi";
      if (message.args.path === "/api/host/status") return { ok: true, status: 200, text: "{}" };
      return { ok: false, failure: "refused" };
    });
    const { localHost } = desktopOver(native, new EventTarget(), "Test Mac");
    const answer = await localHost.transport.send({ method: "GET", url: "http://this-computer.invalid/api/host/status", headers: {}, timeoutMs: 1000 });
    expect(answer).toEqual({ status: 200, text: "{}", tls: null, spki: null });
    expect(native.postMessage).toHaveBeenCalledWith({ op: "local.send", args: { method: "GET", path: "/api/host/status", body: null } });
    await expect(localHost.transport.send({ method: "POST", url: "http://this-computer.invalid/api/pairing/local/open", headers: {}, body: "{}", timeoutMs: 1000 })).rejects.toMatchObject({ failure: "network" });
    const lying = desktopOver(handler(() => ({ ok: true, status: 200 })), new EventTarget(), "Test Mac"); // No text
    await expect(lying.localHost.transport.send({ method: "GET", url: "http://x.invalid/hello", headers: {}, timeoutMs: 1000 })).rejects.toBeInstanceOf(TransportError);
    expect(localHost.computerName).toBe("Test Mac");
  });

  it("a link request ends at its deadline or its caller's cancellation, whatever comes later", async () => {
    jest.useFakeTimers();
    try {
      const { localHost } = desktopOver({ postMessage: jest.fn(() => new Promise(() => undefined)) }, new EventTarget(), "Test Mac");
      const late = localHost.transport.send({ method: "GET", url: "http://x.invalid/hello", headers: {}, timeoutMs: 500 });
      const expecting = expect(late).rejects.toMatchObject({ failure: "timeout" });
      await jest.advanceTimersByTimeAsync(501);
      await expecting;
      const cancel = new AbortController();
      const canceled = localHost.transport.send({ method: "GET", url: "http://x.invalid/hello", headers: {}, timeoutMs: 500, signal: cancel.signal });
      cancel.abort();
      await expect(canceled).rejects.toMatchObject({ failure: "aborted" });
    } finally {
      jest.useRealTimers();
    }
  });

  it("the native transport's contract: each call as the iOS module takes it; no answer is a failed exchange", async () => {
    const native = handler((message) => {
      if (message.op === "transport.networkKind") return "wired";
      if (message.op === "transport.send") return { ok: true, status: 200, text: "{}", tls: "pinned", spki: "k", failure: null, message: null };
      if (message.op === "crypto.verifyP256") return true;
      if (message.op === "transport.observe") throw new Error("gone");
      return {};
    });
    const events = new EventTarget();
    const { transport } = desktopOver(native, events, "Test Mac");
    transport.open("runtime", "owner");
    const request = { method: "GET", url: "https://h.test/hello", headers: {}, body: null, timeoutMs: 1000, pin: "k" };
    await expect(transport.send("owner", "owner/1", request)).resolves.toMatchObject({ ok: true, tls: "pinned", spki: "k" });
    await expect(transport.observe("owner", "owner/2", { url: "https://h.test/hello", version: "v", protocol: "p", timeoutMs: 1000 })).resolves.toMatchObject({ ok: false, failure: "network" });
    await expect(transport.verifyP256("s", "g", "d")).resolves.toBe(true);
    expect(ops(native)).toEqual(expect.arrayContaining(["transport.open", "transport.send", "transport.observe", "crypto.verifyP256"]));

    await Promise.resolve();
    expect(transport.networkKind()).toBe("wired");
    const told = jest.fn();
    const subscription = transport.addListener("onNetworkChange", told);
    events.dispatchEvent(event({ type: "network", kind: "wifi" }));
    events.dispatchEvent(event({ type: "network" })); // Not as its schema says: dropped
    expect(told).toHaveBeenCalledTimes(1);
    expect(transport.networkKind()).toBe("wifi");
    subscription.remove();
    events.dispatchEvent(event({ type: "network", kind: "cellular" }));
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("records and secrets: the application's own (Application Support, the Keychain), as iOS keeps them", async () => {
    const kept = new Map<string, string>();
    const vault = new Map<string, string>();
    const native = handler((message) => {
      const { key, value } = message.args as { key: string; value?: string };
      switch (message.op) {
        case "records.get":
          return kept.get(key) ?? null;
        case "records.set":
          kept.set(key, value!);
          return {};
        case "secrets.get":
          return vault.get(key) ?? null;
        case "secrets.set":
          vault.set(key, value!);
          return {};
        case "secrets.delete":
          vault.delete(key);
          return {};
        default:
          return "unknown";
      }
    });
    const bridge = desktopOver(native, new EventTarget(), "Test Mac");
    const records = asyncStorageStore(bridge.records);
    await records.set("alphaavatar.hosts", "{}");
    await expect(records.get("alphaavatar.hosts")).resolves.toBe("{}");
    const secrets = keychainSecretStore(bridge.secrets);
    expect(secrets.persistences).toEqual(["remembered"]);
    await secrets.set("alphaavatar.credential.a.b", "synthetic-secret", "remembered");
    await expect(secrets.get("alphaavatar.credential.a.b")).resolves.toBe("synthetic-secret");
    await expect(secrets.names()).resolves.toEqual(["alphaavatar.credential.a.b"]);
    await secrets.delete("alphaavatar.credential.a.b");
    await expect(secrets.persistenceOf("alphaavatar.credential.a.b")).resolves.toBeNull();
    expect(kept.has("alphaavatar.credential.a.b")).toBe(false); // A secret never goes to the records

    const failing = asyncStorageStore(desktopOver(handler(() => Promise.reject(new Error("disk"))), new EventTarget(), "Mac").records);
    await expect(failing.set("k", "v")).rejects.toMatchObject({ failure: "write_failed", outcome: "unknown" });
  });

  it("the service and Devices & access: their answers checked, a change told only for this computer's Host", async () => {
    const native = handler((message) => (message.op === "local.service" ? { state: "running", owned: true, problem: null } : message.op === "local.start" ? { state: "running", owned: true } : {}));
    const events = new EventTarget();
    const { localHost } = desktopOver(native, events, "Test Mac");
    await expect(localHost.service()).resolves.toEqual({ state: "running", owned: true, problem: null });
    await expect(localHost.start()).rejects.toThrow(); // Not as its schema says
    await localHost.devicesAndAccess();
    expect(ops(native)).toContain("local.devicesAndAccess");
    const told = jest.fn();
    const off = localHost.subscribe(told);
    events.dispatchEvent(event({ type: "network", kind: "wifi" }));
    events.dispatchEvent(event({ type: "local" }));
    expect(told).toHaveBeenCalledTimes(1);
    off();
  });
});

describe("the desktop application's browse of this network (KD-63)", () => {
  it("starts and ends a browse by its ID, and tells each browse's findings as the module's own event", async () => {
    const native = handler(() => ({}));
    const events = new EventTarget();
    const { transport } = desktopOver(native, events, "Test Mac");
    const told: unknown[] = [];
    const subscription = transport.addListener("onNearby", (found) => told.push(found));

    transport.browse!("b1");
    const found = [{ name: "Studio", hostId: "a".repeat(32), address: "https://192.168.1.20:8092" }];
    events.dispatchEvent(event({ type: "nearby", id: "b1", state: "ready", problem: null, found }));
    events.dispatchEvent(event({ type: "nearby", id: "b1", state: "ready" })); // Not as its schema says: dropped
    events.dispatchEvent(event({ type: "network", kind: "wifi" })); // Another event's
    transport.endBrowse!("b1");
    subscription.remove();
    events.dispatchEvent(event({ type: "nearby", id: "b1", state: "blocked", problem: null, found: [] }));

    await Promise.resolve();
    expect(ops(native)).toEqual(expect.arrayContaining(["nearby.browse", "nearby.end"]));
    expect(native.postMessage).toHaveBeenCalledWith({ op: "nearby.browse", args: { id: "b1" } });
    expect(told).toEqual([{ id: "b1", state: "ready", problem: null, found }]);
  });
});
