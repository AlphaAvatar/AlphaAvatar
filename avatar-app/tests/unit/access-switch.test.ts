/**
 * Devices on this network allowed from a page of devices and access (KD-63): the whole access sent
 * once, the other parts as read, written down first; a change not known read back by its request,
 * never sent again, and one held from an earlier page taken up as not known; the owner's lapsed
 * verification a refusal, nothing sent.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import type { RemoteSetting, RemoteStatus } from "../../src/protocol";
import { HeldChanges } from "../../src/services/hosts/host/access/held-changes";
import type { AccessPort, Change, RemoteChange, RemoteRead } from "../../src/services/hosts/host/access/ports";
import { AccessSwitch } from "../../src/services/hosts/host/access/remote/access-switch";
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
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, after: expect.any(Number) });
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
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, after: 1 }); // One reading begun before it
    expect(control.snapshot()).toMatchObject({ readAt: 1_000, setting: { nearby: false } }); // As last read, its own time

    // The reading after it: the setting as it found it, at its own time.
    now = 3_000;
    reading.release({ outcome: "done", value: { setting: settingOf(true, 2), status: STATUS } });
    await settle();
    expect(control.snapshot()).toMatchObject({ readAt: 3_000, stale: false, readOrder: 2, setting: { nearby: true } });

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
    expect(control.snapshot()).toMatchObject({ readAt: 5_000, stale: false, read: "ready", readOrder: 3, setting: { nearby: true, revision: 2 } });
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, after: 2 }); // The read-back itself began after it
    expect(given.sent).toHaveBeenCalledTimes(1); // Read back, never sent again
  });

  it("review of 329a18af, P2: a reading begun before a change, its answer late, is never evidence of the setting since; a reading is begun after the change; each of its outcomes", async () => {
    const lost: Change<RemoteRead> = { outcome: "unknown" };
    for (const outcome of ["on", "off", "failed"] as const) {
      let now = 1_000;
      const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
      const given = port(async (change) => ({ outcome: "done", value: settingOf(true, 2, { request_id: change.requestId, state: "applied", revision: 2, access: change.access }) }));
      const before = held<Change<RemoteRead>>();
      const after = held<Change<RemoteRead>>();
      try {
        const control = new AccessSwitch(given.port, () => HOST, { clock });
        await control.load(); // Order 1: off, revision 1
        given.remote.mockImplementationOnce(() => before.promise).mockImplementationOnce(() => after.promise);
        const under = control.load(); // Order 2, begun before the change: its answer held
        now = 2_000;
        await control.set("nearby", true);
        expect(control.snapshot().change).toMatchObject({ step: "done", what: "nearby", on: true });
        expect(given.remote).toHaveBeenCalledTimes(2); // None begun yet: the one under way ends first

        // Its answer, off as read before the change, arrives after it: a reading is begun after
        // the change, and the late answer is shown as its own reading's, never as one since.
        now = 3_000;
        before.release({ outcome: "done", value: { setting: settingOf(false, 1), status: STATUS } });
        await under;
        await settle();
        expect(given.remote).toHaveBeenCalledTimes(3); // Begun after the change
        expect(given.remote.mock.calls[2]![1]).toBeNull(); // A reading, not the change sent or read back
        expect(control.snapshot()).toMatchObject({ readAt: 3_000, setting: { nearby: false, revision: 1 } });
        expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, after: 2 });
        expect(control.snapshot().readOrder).toBe(2); // Begun before the change (after: 2): not since

        now = 4_000;
        if (outcome === "failed") after.release(lost);
        else after.release({ outcome: "done", value: { setting: settingOf(outcome === "on", outcome === "on" ? 2 : 3), status: STATUS } });
        await settle();
        if (outcome === "failed") {
          // The evidence kept with its own time, not confirmed now.
          expect(control.snapshot()).toMatchObject({ readOrder: 2, readAt: 3_000, stale: true, setting: { nearby: false } });
        } else {
          expect(control.snapshot()).toMatchObject({ readOrder: 3, readAt: 4_000, stale: false, setting: { nearby: outcome === "on" } });
        }
        expect(given.sent).toHaveBeenCalledTimes(1); // The change sent once
      } finally {
        before.release(lost);
        after.release(lost);
      }
    }
  });

  it.each(["failed", "not_verified"] as const)(
    "review of d828e41e, P2: a read-back answering after a newer reading %s: the change applied and its record let go; the newer word stays, the read-back's setting as last read under its own order; a new reading brings it current",
    async (outcome) => {
      let now = 1_000;
      const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
      const given = port(async () => ({ outcome: "unknown" })); // Its answer lost
      const back = held<Change<RemoteRead>>();
      try {
        const control = new AccessSwitch(given.port, () => HOST, { clock, newRequest: () => "request-000000000000001" });
        await control.load(); // Order 1: off, revision 1
        await control.set("nearby", true);
        expect(control.snapshot().change).toMatchObject({ step: "unknown" });
        expect(await given.port.held.list()).toHaveLength(1);

        // Read back (order 2), held; a reading begun after it (order 3) answers first, failing.
        given.remote.mockImplementationOnce(() => back.promise).mockImplementationOnce(async () => (outcome === "failed" ? { outcome: "unknown" } : { outcome: "not_verified" }));
        const checking = control.checkOriginal();
        await settle();
        now = 2_000;
        await control.load();
        expect(control.snapshot()).toMatchObject({ stale: true, read: outcome, readOrder: 1, readAt: 1_000 });

        // The read-back's answer: applied there, the setting at revision 2.
        now = 3_000;
        back.release({ outcome: "done", value: { setting: settingOf(true, 2, { request_id: "request-000000000000001", state: "applied", revision: 2, access: { nearby: true, outside: true, relay: false } }), status: STATUS } });
        await checking;
        await settle();
        expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, after: 1 });
        expect(await given.port.held.list()).toEqual([]); // Its record let go
        // The newer reading's word kept: never current again by an older answer; the setting the
        // read-back found, under the read-back's own order and time (never the failure's order).
        expect(control.snapshot()).toMatchObject({ stale: true, read: outcome, readOrder: 2, readAt: 3_000, setting: { nearby: true, revision: 2 } });

        // A new reading (order 4) answering: current.
        now = 4_000;
        await control.load();
        expect(control.snapshot()).toMatchObject({ stale: false, read: "ready", readOrder: 4, readAt: 4_000 });
        expect(given.sent).toHaveBeenCalledTimes(1); // Sent once
        expect(given.remote.mock.calls.filter((call) => call[1] !== null)).toEqual([[HOST, { id: "request-000000000000001", baseRevision: 1 }, expect.anything()]]); // Read back by its request, once
      } finally {
        back.release({ outcome: "unknown" });
      }
    },
  );

  it.each(["failed", "not_verified"] as const)(
    "review of 093712bd, P2: a read-back %s is a reading in its order: an older reading answering after it is never current; the change stays not known, its record kept, never sent again",
    async (outcome) => {
      let now = 1_000;
      const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
      const given = port(async () => ({ outcome: "unknown" })); // Its answer lost
      const older = held<Change<RemoteRead>>();
      try {
        const control = new AccessSwitch(given.port, () => HOST, { clock, newRequest: () => "request-000000000000001" });
        await control.load(); // Order 1: off, revision 1
        await control.set("nearby", true);
        expect(control.snapshot().change).toMatchObject({ step: "unknown" });

        // A reading (order 2) held; the read-back begun after it (order 3) answers first, failing.
        given.remote.mockImplementationOnce(() => older.promise).mockImplementationOnce(async () => (outcome === "failed" ? { outcome: "unknown" } : { outcome: "not_verified" }));
        const under = control.load();
        await settle();
        now = 2_000;
        await control.checkOriginal();
        expect(control.snapshot()).toMatchObject({ stale: true, read: outcome, readOrder: 1, readAt: 1_000 });
        expect(control.snapshot().change).toMatchObject({ step: "unknown", checking: false, unread: true });

        // The older reading's answer: its setting as last read, under its own order and time;
        // never current over the newer failure.
        now = 3_000;
        older.release({ outcome: "done", value: { setting: settingOf(false, 1), status: STATUS } });
        await under;
        await settle();
        expect(control.snapshot()).toMatchObject({ stale: true, read: outcome, readOrder: 2, readAt: 3_000, setting: { nearby: false } });
        expect(control.snapshot().change).toMatchObject({ step: "unknown", unread: true });
        expect(await given.port.held.list()).toHaveLength(1); // Its record kept

        // A new reading answering: current.
        now = 4_000;
        await control.load();
        expect(control.snapshot()).toMatchObject({ stale: false, read: "ready", readOrder: 4, readAt: 4_000 });
        expect(given.sent).toHaveBeenCalledTimes(1); // Never sent again
      } finally {
        older.release({ outcome: "unknown" });
      }
    },
  );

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
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true, after: expect.any(Number) });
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
