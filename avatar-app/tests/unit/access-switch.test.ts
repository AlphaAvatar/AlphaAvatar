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
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true });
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
    expect(control.snapshot().change).toEqual({ step: "done", what: "nearby", on: true });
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
