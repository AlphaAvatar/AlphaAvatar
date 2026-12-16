/**
 * Remote access of one Host as a service over a stand-in supervisor and the real stores of held
 * changes and evidence (over memory records): the setting and the status read apart, each fact
 * with its own time; a change written down first and sent once; one whose answer was lost read
 * back by its request ID and never sent again, across a page left or an App restarted; and a
 * connection check that counts only a route reached over cellular as verified from outside.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type RemoteAccess, type RemoteSetting, type RemoteStatus } from "../../src/protocol";
import { HeldChanges } from "../../src/services/access/held-changes";
import { FRESH_MS, ReachEvidence, outside, type Evidence } from "../../src/services/access/remote/evidence";
import { HostRemoteAccess } from "../../src/services/access/remote/remote-access";
import { EMPTY_VIEW } from "../../src/services/connection/connection-view";
import type { BorrowedSupervisor } from "../../src/services/connection/connection-supervisor";
import type { HostClient } from "../../src/services/hosts/host-client";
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

/** A Host's answers, each test's own; every change sent counted. */
function client(more: Partial<Record<"remoteSetting" | "remoteStatus" | "changeRemote", unknown>> = {}) {
  const base = {
    remoteSetting: jest.fn(async (_request: { id: string; baseRevision: number } | null, _options?: unknown): Promise<RemoteSetting> => settingOf(false, 0)),
    remoteStatus: jest.fn(async (): Promise<RemoteStatus> => statusOf("off")),
    changeRemote: jest.fn(async (change: { access: RemoteAccess; baseRevision: number; requestId: string }): Promise<RemoteSetting> =>
      settingOf(change.access.outside, change.baseRevision + 1, { request_id: change.requestId, state: "applied", revision: change.baseRevision + 1, access: change.access }),
    ),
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
  const remote = new HostRemoteAccess(() => saved.entry, made.borrowed, kept.held.scope(saved.entry.id), kept.evidence, {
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

describe("changing", () => {
  it("writes a change down first, sends it once over the revision read, and lets it go once answered", async () => {
    const host = client();
    const made = supervisor(host);
    const { remote, kept, entry } = service(made);
    await remote.load();
    let heldWhileSending: unknown[] = [];
    host.changeRemote.mockImplementationOnce(async (change) => {
      heldWhileSending = [...(await kept.held.scope(entry.id).list())];
      return settingOf(true, 1, { request_id: change.requestId, state: "applied", revision: 1, access: { nearby: false, outside: true, relay: false } });
    });

    await remote.change("outside", true);
    expect(host.changeRemote).toHaveBeenCalledTimes(1);
    expect(host.changeRemote.mock.calls[0]![0]).toEqual({ access: { nearby: false, outside: true, relay: false }, baseRevision: 0, requestId: "cmVxdWVzdC0wMDAwMDAw01" });
    expect(heldWhileSending).toEqual([{ kind: "remote", hostId: "hostid-a", requestId: "cmVxdWVzdC0wMDAwMDAw01", access: { nearby: false, outside: true, relay: false }, what: "outside", baseRevision: 0 }]);
    expect(remote.snapshot().change).toEqual({ step: "done", access: { nearby: false, outside: true, relay: false }, what: "outside", revision: 1 });
    expect(remote.snapshot().setting.freshness === "current" && remote.snapshot().setting).toMatchObject({ value: { outside: true, revision: 1 } });
    expect(await kept.held.scope(entry.id).list()).toEqual([]);
  });

  it("says a refusal: forbidden ends as refused, a revision changed since reads again", async () => {
    const host = client({ changeRemote: jest.fn(async () => Promise.reject(new HostError("forbidden", "needs pair", { status: 403, code: "forbidden" }))) });
    const made = supervisor(host);
    const { remote, kept, entry } = service(made, stores(), { scopes: ["manage"] });
    await remote.load();
    expect(remote.mayChange).toBe(false);
    await remote.change("outside", true);
    expect(remote.snapshot().change).toEqual({ step: "refused", code: "forbidden" });
    expect(await kept.held.scope(entry.id).list()).toEqual([]);

    host.changeRemote = jest.fn(async () => Promise.reject(new HostError("conflict", "changed", { status: 409, code: "revision_conflict" })));
    const reads = host.remoteSetting.mock.calls.length;
    await remote.change("outside", true);
    await settle();
    expect(remote.snapshot().change).toEqual({ step: "refused", code: "revision_conflict" });
    expect(host.remoteSetting.mock.calls.length).toBeGreaterThan(reads);
  });

  it("keeps a change whose answer was lost, finds it again after a restart, reads it back and never sends it again", async () => {
    const host = client();
    const made = supervisor(host);
    const kept = stores();
    const first = service(made, kept);
    await first.remote.load();
    made.state.fail = { error: new HostError("timeout", "no answer"), sent: true };
    await first.remote.change("outside", false);
    const unknown = first.remote.snapshot().change;
    expect(unknown).toMatchObject({ step: "unknown", checking: false, unread: false, held: { access: { nearby: false, outside: false, relay: false }, baseRevision: 0 } });
    expect(host.changeRemote).toHaveBeenCalledTimes(1);

    // Another change meanwhile is not made.
    await first.remote.change("outside", true);
    expect(host.changeRemote).toHaveBeenCalledTimes(1);

    // The page left, the App restarted: the same change is found, not known.
    first.remote.leave();
    made.state.fail = null;
    const again = service(made, stores(kept.records));
    again.remote.start();
    await settle();
    again.remote.leave();
    const restarted = service(made, stores(kept.records));
    restarted.remote.start();
    await settle();
    const step = restarted.remote.snapshot().change;
    expect(step.step).toBe("unknown");

    // Read back by its request ID, over the revision it was made on: applied.
    const requestId = step.step === "unknown" ? step.held.requestId : "";
    host.remoteSetting.mockImplementation(async (request) => settingOf(false, 1, request === null ? null : { request_id: request.id, state: "applied", revision: 1, access: { nearby: false, outside: false, relay: false } }));
    await restarted.remote.checkOriginal();
    expect(host.remoteSetting).toHaveBeenLastCalledWith({ id: requestId, baseRevision: 0 }, expect.anything());
    expect(restarted.remote.snapshot().change).toEqual({ step: "done", access: { nearby: false, outside: false, relay: false }, what: "outside", revision: 1 });
    expect(host.changeRemote).toHaveBeenCalledTimes(1); // Never sent again
    expect(await kept.held.scope(restarted.entry.id).list()).toEqual([]);
    restarted.remote.leave();
  });

  it("reads back a change never applied, or one that can no longer be told, and one unread stays held", async () => {
    for (const [answer, shown] of [
      [{ state: "not_applied", revision: null, access: null }, { step: "not_applied", access: { nearby: false, outside: true, relay: false }, what: "outside" }],
      [{ state: "unknown", revision: null, access: null }, { step: "untold" }],
    ] as const) {
      const host = client();
      const made = supervisor(host);
      const { remote, kept, entry } = service(made);
      await remote.load();
      made.state.fail = { error: new HostError("unreachable", "closed"), sent: true };
      await remote.change("outside", true);
      made.state.fail = { error: new HostError("unreachable", "gone"), sent: false };
      await remote.checkOriginal();
      expect(remote.snapshot().change).toMatchObject({ step: "unknown", unread: true });
      expect(await kept.held.scope(entry.id).list()).toHaveLength(1);

      made.state.fail = null;
      host.remoteSetting.mockImplementation(async (request) => settingOf(false, 0, request === null ? null : { request_id: request.id, ...answer }));
      await remote.checkOriginal();
      expect(remote.snapshot().change).toEqual(shown);
      expect(await kept.held.scope(entry.id).list()).toEqual([]);
      expect(host.changeRemote).toHaveBeenCalledTimes(1);
    }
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

describe("enabling and checking", () => {
  it("checks the connection once, when the Host's status of the new revision is no longer checking", async () => {
    const statuses = [statusOf("off"), { ...statusOf("checking"), revision: 1 }, { ...statusOf("candidate", [OUTSIDE]), revision: 1 }];
    const host = client({ remoteStatus: jest.fn(async () => statuses.shift() ?? { ...statusOf("candidate", [OUTSIDE]), revision: 1 }) });
    const made = supervisor(host);
    const { remote } = service(made);
    await remote.load();
    await remote.change("outside", true);
    remote.checkWhenRead();
    await settle();
    expect(made.borrowed.reachOver).not.toHaveBeenCalled(); // Still checking at revision 1
    await remote.load();
    await settle();
    expect(made.borrowed.reachOver).toHaveBeenCalledTimes(1);
    await remote.load();
    await settle();
    expect(made.borrowed.reachOver).toHaveBeenCalledTimes(1); // Once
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
