/**
 * Remote access of one Host as this device reads it, over a stand-in supervisor and the real
 * stores of held changes and evidence (over memory records): the setting and the status read
 * apart, each fact with its own time; answers in any order, each fact the newest evidence of it;
 * nothing ever asked to change it, nor a change read back, whatever this device holds (the Host's
 * own user alone changes it); and a connection check that counts only a route reached over
 * cellular as verified from outside.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type RemoteSetting, type RemoteStatus } from "../../src/protocol";
import { HeldChanges } from "../../src/services/hosts/host/access/held-changes";
import { FRESH_MS, ReachEvidence, outside, type Evidence } from "../../src/services/hosts/host/access/remote/evidence";
import { HostRemoteAccess } from "../../src/services/hosts/host/access/remote/remote-access";
import { EMPTY_VIEW } from "../../src/services/hosts/host/connection/connection-view";
import type { BorrowedSupervisor } from "../../src/services/hosts/host/connection/connection-supervisor";
import type { HostClient } from "../../src/services/hosts/host/connection/host-client";
import type { HostEntry } from "../../src/services/hosts/host-registry";
import { settle } from "../support/clock";
import { savedHost } from "../support/screens";
import { MemoryRecords } from "../support/stores";

const OUTSIDE = "https://8.8.4.4:8092";
const NOW = Date.parse("2026-12-15T10:30:00Z");

const settingOf = (enabled: boolean, revision: number, request: RemoteSetting["request"] = null): RemoteSetting => ({
  host_id: "hostid-a",
  setting: { nearby: false, outside: enabled, relay: false, revision, request_id: revision === 0 ? null : `request-${revision}`, changed_at: revision === 0 ? null : "2026-12-15T10:00:00+00:00" },
  request,
});

const statusOf = (state: RemoteStatus["state"], routes: string[] = [], reason: RemoteStatus["reason"] = null): RemoteStatus => ({
  host_id: "hostid-a",
  state,
  revision: 1,
  reason,
  routes,
  entries: routes.map((address) => ({ address, source: "automatic" as const, reach: "public" as const, switched: true })),
  facts: [],
  mappings: [],
  checked_at: "2026-12-15T10:29:00+00:00",
  problem: null,
  nearby: { state: "off", reason: null, name: null, at: null },
  relay: { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null },
});

/** A Host's answers, each test's own: what it is asked to read, with what. */
function client(more: Partial<Record<"remoteSetting" | "remoteStatus", unknown>> = {}) {
  const base = {
    remoteSetting: jest.fn(async (_request: { id: string; baseRevision: number } | null, _options?: unknown): Promise<RemoteSetting> => settingOf(false, 0)),
    remoteStatus: jest.fn(async (): Promise<RemoteStatus> => statusOf("off")),
  };
  return { ...base, ...more } as typeof base; // Each override is a stand-in too
}

/** A supervisor that operates on `host` (or fails as `fail` says), and reaches routes as `reach` says. */
function supervisor(host: ReturnType<typeof client>, reach: (address: string) => Promise<{ network: "cellular" | "wifi"; changed: boolean }> = async () => ({ network: "cellular", changed: false })) {
  const state = { fail: null as null | { error: unknown; sent: boolean } };
  const borrowed = {
    subscribe: () => () => undefined,
    snapshot: () => EMPTY_VIEW,
    refresh: () => undefined,
    toJSON: () => EMPTY_VIEW,
    operate: jest.fn(async <T>(work: (c: HostClient, signal: AbortSignal) => Promise<T>): Promise<T> => {
      const failing = state.fail;
      if (failing !== null && !failing.sent) throw failing.error;
      const done = work(host as unknown as HostClient, new AbortController().signal);
      if (failing !== null) {
        await done.catch(() => undefined);
        throw failing.error; // Sent, the answer lost
      }
      return done;
    }),
    // As the supervisor answers: a route not reached is a result on its network, not a throw.
    reachOver: jest.fn(async (address: string) => {
      try {
        return { reached: true, problem: null, ...(await reach(address)) };
      } catch (error) {
        const problem = error instanceof HostError ? (error.detail.code ?? error.kind) : "failed";
        return { network: "cellular" as const, changed: false, reached: false, problem };
      }
    }),
  };
  return { borrowed: borrowed as unknown as BorrowedSupervisor & typeof borrowed, state };
}

let locks = 0;
function stores(records = new MemoryRecords()) {
  locks += 1;
  const lock = runtimeLock(`remote-${locks}`);
  return { records, held: new HeldChanges({ records, lock }), evidence: new ReachEvidence({ records, lock }) };
}

const still = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };

function service(
  made: ReturnType<typeof supervisor>,
  kept = stores(),
  { scopes = ["manage", "pair"] as ("manage" | "pair")[], browser = false, routes = undefined as HostEntry["routes"] | undefined } = {},
) {
  let requests = 0;
  // The saved Host as the registry has it now: a test changes it as a newer document would.
  const saved = { entry: savedHost({ credential: { scopes }, ...(routes === undefined ? {} : { routes }) }) };
  const remote = new HostRemoteAccess(() => saved.entry, made.borrowed, kept.evidence, {
    device: "AlphaAvatar on iPhone",
    browser,
    clock: still,
    newRequest: () => `cmVxdWVzdC0wMDAwMDAw${String((requests += 1)).padStart(2, "0")}`,
  });
  return { remote, kept, entry: saved.entry, saved };
}

describe("reading", () => {
  it("reads the setting and the status apart, each with its time, and keeps them as last confirmed after a failure", async () => {
    const host = client({ remoteStatus: jest.fn(async () => statusOf("candidate", [OUTSIDE])) });
    const made = supervisor(host);
    const { remote } = service(made);
    expect(await remote.load()).toBe(true);
    const state = remote.snapshot();
    expect(state.setting).toEqual({ freshness: "current", value: settingOf(false, 0).setting, at: NOW });
    expect(state.status.freshness === "current" && state.status.value.routes).toEqual([OUTSIDE]);

    made.state.fail = { error: new HostError("unreachable", "no route"), sent: false };
    expect(await remote.load()).toBe(false);
    expect(remote.snapshot().setting.freshness).toBe("last_seen");
    expect(remote.snapshot().status.freshness).toBe("last_seen");
    expect(remote.snapshot().load).toBe("ready");
  });
});

describe("read only", () => {
  it.each([["manage"], ["pair"], ["manage", "pair"]] as ("manage" | "pair")[][])("holding %p, reads it and asks nothing of it: no change, no change read back, one kept from before neither shown nor taken up", async (...scopes) => {
    const host = client({ remoteSetting: jest.fn(async () => settingOf(true, 3)), remoteStatus: jest.fn(async () => statusOf("candidate", [OUTSIDE])) });
    // Whatever it would ask of the Host, noted by name.
    const asked: string[] = [];
    const made = supervisor(new Proxy(host, { get: (target, name) => (asked.push(String(name)), target[name as keyof typeof target]) }));
    const kept = stores();
    // A change this device held before remote access was the Host's own user's to change.
    const entry = savedHost({ credential: { scopes } });
    await kept.held.scope(entry.id).send({ kind: "remote", hostId: "hostid-a", requestId: "cmVxdWVzdC0wMDAwMDAw99", access: { nearby: false, outside: true, relay: false }, what: "outside", baseRevision: 2 }, async () => ({ outcome: "unknown" as const }));
    const { remote } = service(made, kept, { scopes });
    remote.start();
    await settle();
    expect(remote.snapshot()).toMatchObject({ load: "ready", setting: { freshness: "current", value: { outside: true, revision: 3 } } });
    expect(remote.snapshot()).not.toHaveProperty("change");
    expect(host.remoteSetting.mock.calls.map((call) => call[0])).toEqual([null]); // Read, never a change read back
    expect([...new Set(asked)].sort()).toEqual(["remoteSetting", "remoteStatus"]);
    remote.leave();
  });

  it("refused reading (its credential gone): no access, nothing shown of the Host", async () => {
    const made = supervisor(client());
    made.state.fail = { error: new HostError("unauthorized", "revoked", { status: 401, code: "unauthorized" }), sent: true };
    const { remote } = service(made);
    expect(await remote.load()).toBe(false);
    expect(remote.snapshot()).toMatchObject({ load: "forbidden", setting: { freshness: "unknown" } });
  });
});

describe("checking the connection", () => {
  it("verifies from outside only over cellular, and keeps each route's result with this device and network", async () => {
    const host = client({ remoteSetting: jest.fn(async () => settingOf(true, 1)), remoteStatus: jest.fn(async () => statusOf("candidate", [OUTSIDE, "https://[2001:db8::5]:8092"])) });
    const made = supervisor(host, async (address) => {
      if (address === OUTSIDE) return { network: "cellular", changed: false };
      throw new HostError("timeout", "no answer", { code: "timeout" });
    });
    const { remote, kept } = service(made);
    await remote.load();
    await remote.check();
    const check = remote.snapshot().check;
    expect(check).toMatchObject({ step: "done", network: "cellular", changed: false });
    expect(check.step === "done" && check.results).toEqual([
      { route: OUTSIDE, reached: true, problem: null },
      { route: "https://[2001:db8::5]:8092", reached: false, problem: "timeout" },
    ]);
    expect(remote.outside(NOW)).toMatchObject({ state: "verified", evidence: { route: OUTSIDE, network: "cellular", device: "AlphaAvatar on iPhone" } });
    expect(await kept.evidence.of("hostid-a")).toHaveLength(2);
  });

  it("does not count a route reached over Wi-Fi, keeps nothing when the network changed, and says why it cannot check", async () => {
    const host = client({ remoteSetting: jest.fn(async () => settingOf(true, 1)), remoteStatus: jest.fn(async () => statusOf("candidate", [OUTSIDE])) });
    const wifi = service(supervisor(host, async () => ({ network: "wifi", changed: false })));
    await wifi.remote.load();
    await wifi.remote.check();
    expect(wifi.remote.outside(NOW)).toMatchObject({ state: "unknown", why: "not_outside" });

    const moved = service(supervisor(host, async () => ({ network: "cellular", changed: true })));
    await moved.remote.load();
    await moved.remote.check();
    expect(moved.remote.snapshot().check).toMatchObject({ step: "done", changed: true });
    expect(await moved.kept.evidence.of("hostid-a")).toEqual([]);

    const browser = service(supervisor(host), stores(), { browser: true });
    await browser.remote.load();
    await browser.remote.check();
    expect(browser.remote.snapshot().check).toEqual({ step: "unavailable", why: "not_here" });

    const none = service(supervisor(client({ remoteStatus: jest.fn(async () => statusOf("unavailable", [], "cgnat")) })));
    await none.remote.load();
    await none.remote.check();
    expect(none.remote.snapshot().check).toEqual({ step: "unavailable", why: "no_routes" });
  });
});

describe("evidence", () => {
  const found = (more: Partial<Evidence>): Evidence => ({ check: "c1", route: OUTSIDE, network: "cellular", device: "iPhone", result: "reached", at: NOW, problem: null, ...more });

  it("is verified for a day over a route still published, then history; a latest check reaching nothing is failed", () => {
    expect(outside([], [OUTSIDE], NOW)).toEqual({ state: "unknown", why: "never", last: null });
    expect(outside([found({})], [OUTSIDE], NOW + 1000).state).toBe("verified");
    expect(outside([found({})], [OUTSIDE], NOW + FRESH_MS)).toMatchObject({ state: "stale", why: "old" });
    expect(outside([found({})], ["https://8.8.8.8:8092"], NOW)).toMatchObject({ state: "stale", why: "withdrawn" });
    expect(outside([found({}), found({ check: "c2", result: "failed", at: NOW + 5 })], [OUTSIDE], NOW + 10).state).toBe("failed");
    expect(outside([found({ network: "wifi" })], [OUTSIDE], NOW)).toMatchObject({ state: "unknown", why: "not_outside" });
  });

  it("keeps the latest attempts per Host only", async () => {
    const { evidence } = stores();
    for (let n = 0; n < 30; n += 1) await evidence.record("h", [found({ check: `c${n}`, at: NOW + n })]);
    const kept = await evidence.of("h");
    expect(kept).toHaveLength(24);
    expect(kept[0]!.check).toBe("c6");
  });
});

describe("review of 074984cd", () => {
  it("R08: a check whose page was left keeps nothing, and an earlier success stays the verification", async () => {
    const host = client({ remoteSetting: jest.fn(async () => settingOf(true, 1)), remoteStatus: jest.fn(async () => statusOf("candidate", [OUTSIDE])) });
    let blocked = false;
    const made = supervisor(host, async (_address, ) => {
      if (!blocked) return { network: "cellular", changed: false };
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new HostError("aborted", "canceled");
    });
    const { remote, kept } = service(made);
    remote.start();
    await settle();
    await remote.check();
    expect(remote.outside(NOW).state).toBe("verified");

    blocked = true;
    const checking = remote.check();
    remote.leave(); // The page left while the check ran: its requests canceled
    await checking;
    expect(await kept.evidence.of("hostid-a")).toHaveLength(1); // Only the success
    remote.start();
    await settle();
    expect(remote.outside(NOW).state).toBe("verified");
    remote.leave();
  });

  it("R10: a route the Host withdrew, or one only a stale status named, verifies nothing now; one entered on this device does", async () => {
    const A = "https://8.8.4.4:8092";
    const B = "https://9.9.9.9:8092";
    const host = client({ remoteSetting: jest.fn(async () => settingOf(true, 1)), remoteStatus: jest.fn(async () => statusOf("candidate", [A])) });
    const made = supervisor(host);
    const pinned = { kind: "pinned" as const, pins: ["k"], confirmedAt: "2026-12-01T00:00:00Z" };
    const { remote, saved } = service(made, stores(), { routes: [{ address: A, source: "host", trust: pinned }] });
    await remote.load();
    await remote.check();
    expect(remote.outside(NOW)).toMatchObject({ state: "verified", evidence: { route: A } });

    // A newer document lists B instead of A, and the Host's status can no longer be read.
    saved.entry = { ...saved.entry, routes: [{ address: B, source: "host", trust: pinned }] };
    made.state.fail = { error: new HostError("unreachable", "gone"), sent: false };
    await remote.load();
    expect(remote.snapshot().status.freshness).toBe("last_seen");
    expect(remote.outside(NOW)).toMatchObject({ state: "stale", why: "withdrawn" });

    // An address entered here (a public IP, an EIP) stays a route to verify by.
    saved.entry = { ...saved.entry, routes: [{ address: A, source: "manual", trust: pinned }] };
    expect(remote.outside(NOW).state).toBe("verified");
  });
});

/** A step held until released. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((done) => (release = done));
  return { promise, release };
}

describe("answers in any order", () => {
  const lost = new HostError("unreachable", "no route");

  it("a reading a page left began, answering after the next page's (the setting changed on the Host meanwhile), shows nothing there, its success or its failure", async () => {
    for (const late of ["read", "failed"] as const) {
      const host = client();
      const made = supervisor(host);
      const { remote } = service(made);
      const reading = held<RemoteSetting>();
      try {
        // The first page's reading, its answer held: as the Host had it then (revision 0), or none.
        host.remoteSetting.mockImplementationOnce(() => reading.promise.then((value) => (late === "read" ? value : Promise.reject(lost))));
        remote.start();
        await settle();
        remote.leave();
        // The next page's, once its owner turned it on: revision 1.
        host.remoteSetting.mockImplementation(async () => settingOf(true, 1));
        remote.start();
        await settle();
        reading.release(settingOf(false, 0));
        await settle();
        expect(remote.snapshot().setting).toMatchObject({ freshness: "current", value: { outside: true, revision: 1 } });
        expect(remote.snapshot()).toMatchObject({ load: "ready", problem: null });
      } finally {
        reading.release(settingOf(false, 0));
        remote.leave();
      }
    }
  });

  it("the newest reading read the Host but found an older revision than shown: the newer setting stands, current again, never replaced", async () => {
    const host = client({ remoteSetting: jest.fn(async () => settingOf(true, 1)) });
    const made = supervisor(host);
    const { remote } = service(made);
    try {
      await remote.load(); // Revision 1
      host.remoteStatus.mockRejectedValueOnce(lost);
      await remote.load();
      expect(remote.snapshot().setting).toMatchObject({ freshness: "last_seen", value: { outside: true, revision: 1 } });
      host.remoteSetting.mockImplementation(async () => settingOf(false, 0)); // An older revision
      await remote.load();
      expect(remote.snapshot().setting).toMatchObject({ freshness: "current", value: { outside: true, revision: 1 } });
      expect(remote.snapshot()).toMatchObject({ load: "ready", problem: null });
    } finally {
      remote.leave();
    }
  });
});
