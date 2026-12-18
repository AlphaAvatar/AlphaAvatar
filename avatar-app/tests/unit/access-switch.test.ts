/**
 * Devices on this network allowed from a page of devices and access (KD-63): the whole access sent
 * once, the other parts as read, written down first; a change not known read back by its request,
 * never sent again, and one held from an earlier page taken up as not known; the owner's lapsed
 * verification a refusal, nothing sent.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import type { RemoteSetting, RemoteStatus } from "../../src/protocol";
import { HeldChanges } from "../../src/services/access/held-changes";
import type { AccessPort, Change, RemoteChange, RemoteRead } from "../../src/services/access/ports";
import { AccessSwitch } from "../../src/services/access/remote/access-switch";
import { settle } from "../support/clock";
import { MemoryRecords } from "../support/stores";

const HOST = "a".repeat(32);
const STATUS = {
  host_id: HOST,
  state: "off",
  revision: 1,
  entries: [],
  reason: null,
  routes: [],
  facts: [],
  mappings: [],
  checked_at: null,
  problem: null,
  nearby: { state: "off", reason: null, name: null, at: null },
  relay: { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null },
} as RemoteStatus;

const settingOf = (nearby: boolean, revision: number, request: RemoteSetting["request"] = null): RemoteSetting => ({
  host_id: HOST,
  setting: { nearby, outside: true, relay: false, revision, request_id: null, changed_at: null },
  request,
});

/** A step held until released. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((done) => (release = done));
  return { promise, release };
}

let locks = 0;
function port(changeRemote: (change: RemoteChange) => Promise<Change<RemoteSetting>>, records = new MemoryRecords()) {
  locks += 1;
  const held = new HeldChanges({ records, lock: runtimeLock(`switch-${locks}`) }).scope("owner");
  const remote = jest.fn(async (_hostId: string, request: { readonly id: string; readonly baseRevision: number } | null): Promise<Change<RemoteRead>> => ({
    outcome: "done",
    value: { setting: settingOf(request !== null, request === null ? 1 : 2, request === null ? null : { request_id: request.id, state: "applied", revision: 2, access: { nearby: true, outside: true, relay: false } }), status: STATUS },
  }));
  const sent = jest.fn(async (_hostId: string, change: RemoteChange, _signal: AbortSignal) => changeRemote(change));
  return { port: { held, remote, changeRemote: sent } as unknown as AccessPort, remote, sent, records };
}

describe("devices on this network, allowed where devices are invited", () => {
  it("sends the whole access once, the other parts as read, and reads the Host again once done", async () => {
    const given = port(async (change) => ({ outcome: "done", value: settingOf(true, 2, { request_id: change.requestId, state: "applied", revision: 2, access: change.access }) }));
    const control = new AccessSwitch(given.port, () => HOST, { newRequest: () => "request-000000000000001" });
    await control.load();
    expect(control.snapshot().setting).toMatchObject({ nearby: false, outside: true, relay: false, revision: 1 });

    await control.set("nearby", true);
    await settle();
    expect(given.sent).toHaveBeenCalledTimes(1);
    expect(given.sent.mock.calls[0]![1]).toEqual({ access: { nearby: true, outside: true, relay: false }, baseRevision: 1, requestId: "request-000000000000001" });
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, at: expect.any(Number) });
  });

  it("review of f3518692, P2: a change applied is history; the setting stays as read, with its own time, until the reading after it", async () => {
    let now = 1_000;
    const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
    let reading = held<Change<RemoteRead>>();
    const given = port(async (change) => ({ outcome: "done", value: settingOf(true, 2, { request_id: change.requestId, state: "applied", revision: 2, access: change.access }) }));
    const control = new AccessSwitch(given.port, () => HOST, { clock });
    await control.load();
    expect(control.snapshot()).toMatchObject({ readAt: 1_000, setting: { nearby: false } });

    // The reading after the answer held: the answer's setting is never taken for a reading.
    given.remote.mockImplementationOnce(() => reading.promise);
    now = 2_000;
    await control.set("nearby", true);
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, at: 2_000 });
    expect(control.snapshot()).toMatchObject({ readAt: 1_000, setting: { nearby: false } }); // As last read, its own time

    // The reading after it: the setting as it found it, at its own time.
    now = 3_000;
    reading.release({ outcome: "done", value: { setting: settingOf(true, 2), status: STATUS } });
    await settle();
    expect(control.snapshot()).toMatchObject({ readAt: 3_000, stale: false, setting: { nearby: true } });

    // A reading failing since: what was read stays, marked stale, its time unchanged.
    given.remote.mockResolvedValueOnce({ outcome: "unknown" });
    now = 4_000;
    await control.load();
    expect(control.snapshot()).toMatchObject({ readAt: 3_000, stale: true, read: "failed", setting: { nearby: true } });
    reading = held();
  });

  it("review of f3518692, P2: a change read back brings the setting as that reading found it: its time, not stale, read", async () => {
    let now = 1_000;
    const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
    const given = port(async () => ({ outcome: "unknown" }));
    const control = new AccessSwitch(given.port, () => HOST, { clock, newRequest: () => "request-000000000000003" });
    await control.load();
    now = 2_000;
    await control.set("nearby", true);
    given.remote.mockResolvedValueOnce({ outcome: "unknown" }); // A reading failing meanwhile: stale
    now = 3_000;
    await control.load();
    expect(control.snapshot()).toMatchObject({ readAt: 1_000, stale: true, read: "failed" });

    now = 5_000;
    await control.checkOriginal();
    expect(control.snapshot()).toMatchObject({ readAt: 5_000, stale: false, read: "ready", setting: { nearby: true, revision: 2 } });
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, at: 5_000 });
    expect(given.sent).toHaveBeenCalledTimes(1); // Read back, never sent again
  });

  it("not known: read back by its request, never sent again; taken up as such by a later page", async () => {
    const records = new MemoryRecords();
    const given = port(async () => ({ outcome: "unknown" }), records);
    const control = new AccessSwitch(given.port, () => HOST, { newRequest: () => "request-000000000000002" });
    await control.load();
    await control.set("nearby", true);
    expect(control.snapshot().change).toMatchObject({ step: "unknown", checking: false, held: { requestId: "request-000000000000002", what: "nearby" } });

    const later = new AccessSwitch(port(async () => ({ outcome: "unknown" }), records).port, () => HOST);
    await later.load();
    expect(later.snapshot().change).toMatchObject({ step: "unknown", held: { requestId: "request-000000000000002" } });

    await control.checkOriginal();
    expect(given.sent).toHaveBeenCalledTimes(1);
    expect(given.remote.mock.calls.at(-1)![1]).toEqual({ id: "request-000000000000002", baseRevision: 1 });
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, at: expect.any(Number) });
  });

  it("the owner's verification lapsed: refused, nothing changed; and nothing is sent before a reading", async () => {
    const given = port(async () => ({ outcome: "not_verified" }));
    const control = new AccessSwitch(given.port, () => HOST);
    await control.set("nearby", true);
    expect(control.snapshot().change).toEqual({ step: "refused", code: "not_read" });
    expect(given.sent).not.toHaveBeenCalled();

    await control.load();
    await control.set("nearby", true);
    expect(control.snapshot().change).toEqual({ step: "refused", code: "not_verified" });
  });
});
