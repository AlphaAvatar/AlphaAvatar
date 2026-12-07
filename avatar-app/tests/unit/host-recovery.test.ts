/**
 * Devices & access and the Host application's own page, as services over a stand-in bridge:
 * their steps, what each asks of the native side, and nothing begun beside an operation under
 * way. The native side (the system's verification, the Host's socket) is not here.
 */
import { describe, expect, it, jest } from "@jest/globals";

import type { HostWindowBridge, LocalChange, Verification } from "../../src/platform/desktop";
import type { LocalWindow, PairingRequest, PairingView } from "../../src/protocol";
import { HostHome } from "../../src/services/pairing/host-home";
import { HostRecovery } from "../../src/services/pairing/host-recovery";
import { HOST_INFO, nativeRest } from "../support/host-bridge";

const WINDOW: LocalWindow = { generation: "g2", opened_at: "2026-12-07T00:00:00Z", expires_at: "2026-12-07T00:10:00Z", reopened: true };
const REQUEST: PairingRequest = {
  id: "Zm9yLXRoZS10ZXN0LTAwMQ",
  kind: "local",
  generation: "g2",
  device_name: "Family browser",
  fingerprint: "AAAA-BBBB-CCCC-DDDD",
  comparison_code: "714206",
  credential_sha256: "a".repeat(64),
  scopes: ["manage", "pair"],
  state: "pending",
  created_at: "2026-12-07T00:01:00Z",
  expires_at: "2026-12-07T00:10:00Z",
  decided_at: null,
  device_id: null,
};

function view(window: LocalWindow | null, ...requests: PairingRequest[]): PairingView {
  return { code: null, requests, first_authorization: "closed", local_window: window };
}

function bridge(more: { verification?: Verification; opened?: LocalChange; closed?: LocalChange; views?: PairingView[] } = {}) {
  const views = [...(more.views ?? [view(WINDOW)])];
  return {
    pairing: jest.fn(async () => (views.length > 1 ? views.shift()! : views[0]!)),
    decision: jest.fn(async () => ({ request: null, device: null })),
    approve: jest.fn(async () => ({ outcome: "unknown" as const })),
    reject: jest.fn(async () => ({ outcome: "unknown" as const })),
    close: jest.fn(),
    ...nativeRest(more),
  } satisfies HostWindowBridge;
}

function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

async function verified(given: ReturnType<typeof bridge>): Promise<HostRecovery> {
  const recovery = new HostRecovery(given);
  await recovery.verify();
  expect(recovery.snapshot()).toEqual({ step: "verified" });
  return recovery;
}

describe("Devices & access", () => {
  it("outside the Host's application: nothing to verify or open", async () => {
    const recovery = new HostRecovery(null);
    await recovery.verify();
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "unavailable" });
  });

  it("is locked until the system verifies whoever uses this computer: cancelled or failed, still locked", async () => {
    for (const [verification, step] of [["canceled", "canceled"], ["not_verified", "not_verified"]] as const) {
      const given = bridge({ verification });
      const recovery = new HostRecovery(given);
      await recovery.allowBrowser(); // Not before verifying
      expect(given.openLocal).not.toHaveBeenCalled();
      await recovery.verify();
      expect(recovery.snapshot()).toEqual({ step });
      await recovery.allowBrowser();
      expect(given.openLocal).not.toHaveBeenCalled();
    }
  });

  it("the system's prompt can be cancelled while it is open, at no other step", async () => {
    const answer = held<Verification>();
    const given = { ...bridge(), verify: jest.fn(() => answer.promise) };
    const recovery = new HostRecovery(given);
    recovery.cancelVerification();
    expect(given.cancelAuthentication).not.toHaveBeenCalled();
    const verifying = recovery.verify();
    expect(recovery.snapshot()).toEqual({ step: "verifying" });
    recovery.cancelVerification();
    expect(given.cancelAuthentication).toHaveBeenCalledTimes(1);
    answer.release("canceled");
    await verifying;
    expect(recovery.snapshot()).toEqual({ step: "canceled" });
  });

  it("verified, opens the window for one request: open as the Host confirmed it, once however often asked", async () => {
    const opened = held<LocalChange>();
    const given = { ...bridge(), openLocal: jest.fn(() => opened.promise) };
    const recovery = await verified(given);
    const opening = recovery.allowBrowser();
    void recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "opening" });
    expect(given.openLocal).toHaveBeenCalledTimes(1);
    opened.release({ outcome: "done", window: WINDOW });
    await opening;
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: null });
  });

  it("its verification lapsed: locked again, nothing opened", async () => {
    const recovery = await verified(bridge({ opened: { outcome: "not_verified" } }));
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "entry" });
  });

  it("opening not known is read from the Host, never done again: open, or not open", async () => {
    const given = bridge({ opened: { outcome: "unknown" }, views: [view(WINDOW)] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "unknown", doing: "open", unread: false });
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: null });
    expect(given.openLocal).toHaveBeenCalledTimes(1);

    const none = bridge({ opened: { outcome: "unknown" }, views: [view(null)] });
    const other = await verified(none);
    await other.allowBrowser();
    await other.check();
    expect(other.snapshot()).toEqual({ step: "closed", waiting: null });
  });

  it("open: a request arriving is offered for review; the time ending with none taken is expiry", async () => {
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, views: [view(WINDOW), view(WINDOW, REQUEST)] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: REQUEST });

    const ends = bridge({ opened: { outcome: "done", window: WINDOW }, views: [view(WINDOW), view(null)] });
    const other = await verified(ends);
    await other.allowBrowser();
    await other.check();
    expect(other.snapshot()).toEqual({ step: "expired" });
  });

  it("closed before its time; a request already received stays, to be decided", async () => {
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, closed: { outcome: "done", window: null }, views: [view(WINDOW)] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.closeWindow();
    expect(recovery.snapshot()).toEqual({ step: "closed", waiting: null });

    const kept = bridge({ opened: { outcome: "done", window: WINDOW }, closed: { outcome: "done", window: WINDOW }, views: [view(WINDOW), view(WINDOW, REQUEST)] });
    const other = await verified(kept);
    await other.allowBrowser();
    await other.closeWindow();
    expect(other.snapshot()).toEqual({ step: "closed", waiting: REQUEST });
  });

  it("a page left takes no result that arrives after it", async () => {
    const opened = held<LocalChange>();
    const given = { ...bridge(), openLocal: jest.fn(() => opened.promise) };
    const recovery = await verified(given);
    const opening = recovery.allowBrowser();
    recovery.leave();
    opened.release({ outcome: "done", window: WINDOW });
    await opening;
    expect(recovery.snapshot()).toEqual({ step: "entry" });
  });
});

describe("the Host application's own page", () => {
  it("reads the Host and, while its service runs, a request waiting; read again when the native side says so", async () => {
    const given = bridge({ views: [view(WINDOW, REQUEST)] });
    const home = new HostHome(given);
    await home.load();
    expect(home.snapshot()).toEqual({ step: "ready", host: HOST_INFO, waiting: REQUEST, busy: false });
    given.changed();
    await Promise.resolve();
    expect(given.host).toHaveBeenCalledTimes(2);
    home.leave();
    given.changed();
    expect(given.host).toHaveBeenCalledTimes(2);

    const stopped = { ...bridge(), host: jest.fn(async () => ({ ...HOST_INFO, service: { ...HOST_INFO.service, state: "stopped" as const, local: null } })) };
    const idle = new HostHome(stopped);
    await idle.load();
    expect(idle.snapshot()).toMatchObject({ step: "ready", waiting: null });
    expect(stopped.pairing).not.toHaveBeenCalled(); // Nothing to read with no service
  });

  it("starts or stops the management service once at a time", async () => {
    const answer = held<typeof HOST_INFO>();
    const given = { ...bridge(), service: jest.fn((_action: "start" | "stop") => answer.promise) };
    const home = new HostHome(given);
    await home.load();
    const stopping = home.service("stop");
    void home.service("stop");
    expect(home.snapshot()).toMatchObject({ busy: true });
    expect(given.service).toHaveBeenCalledTimes(1);
    answer.release({ ...HOST_INFO, service: { ...HOST_INFO.service, state: "stopped", local: null } });
    await stopping;
    expect(home.snapshot()).toMatchObject({ step: "ready", busy: false, host: { service: { state: "stopped" } } });
  });
});
