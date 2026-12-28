/**
 * Changes held apart from pages (reviews of 69161a32 and 4e7903e3): written down before they are
 * sent, kept until known, per scope and Host; what stops another being sent; a change sent again
 * let go only once done (a refusal of that attempt says nothing of the first); letting one go that
 * fails said so; and a store that cannot be read is never taken for an empty one.
 */
import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import type { PairingRequest } from "../../src/protocol";
import { HeldChanges, type HeldChange } from "../../src/services/hosts/host/access/held-changes";
import type { Change } from "../../src/services/hosts/host/access/ports";
import { MemoryRecords } from "../support/stores";

const A = "a".repeat(32);
const B = "b".repeat(32);
const request = (id: string): PairingRequest => ({
  id,
  kind: "invitation",
  generation: "0123456789abcdef",
  device_name: "Studio iPhone",
  fingerprint: "AAAA-BBBB",
  comparison_code: "714206",
  credential_sha256: "a".repeat(64),
  scopes: ["manage"],
  state: "pending",
  created_at: "2026-12-09T00:01:00Z",
  expires_at: "2026-12-09T00:10:00Z",
  decided_at: null,
  device_id: null,
});
const approve = (id: string, hostId = A): HeldChange => ({ kind: "approve", hostId, request: request(id) });
const lost = async (): Promise<Change<unknown>> => ({ outcome: "unknown" });
const done = async (): Promise<Change<unknown>> => ({ outcome: "done", value: null });
const first = (outcome: Change<unknown>, settled: boolean) => ({ outcome, resent: false, settled });

let locks = 0;
function store(records = new MemoryRecords()) {
  locks += 1;
  return new HeldChanges({ records, lock: runtimeLock(`held-${locks}`) });
}

describe("changes held apart from pages", () => {
  it("one decision at a time on a Host: another held stops a second, on that Host only", async () => {
    const held = store().scope("entry-1");
    expect(await held.send(approve("r1"), lost)).toEqual(first({ outcome: "unknown" }, false));
    expect(await held.send(approve("r2"), done)).toBe("held");
    expect(await held.send(approve("r1"), done)).toBe("held"); // The same one: checked, never sent again
    expect(await held.send(approve("r3", B), done)).toEqual(first({ outcome: "done", value: null }, true));
    expect((await held.list()).map((change) => (change as { request: PairingRequest }).request.id)).toEqual(["r1"]);
  });

  it("invitations do not stop one another (the Host makes one only while the code it replaces is current); the same device's revocation sent again", async () => {
    const held = store().scope("entry-1");
    const invite = (operation: string): HeldChange => ({ kind: "invite", hostId: A, operation, before: null });
    const revoke: HeldChange = { kind: "revoke", hostId: A, deviceId: "0123456789abcdef" };
    expect(await held.send(invite("b3BlcmF0aW9uLTAwMDAwMDE"), lost)).toEqual(first({ outcome: "unknown" }, false));
    // Made: kept, its page letting it go once a reading after its answer says what became of it
    expect(await held.send(invite("b3BlcmF0aW9uLTAwMDAwMDI"), done)).toEqual(first({ outcome: "done", value: null }, false));
    expect(await held.send(revoke, lost)).toEqual(first({ outcome: "unknown" }, false));
    expect(await held.send(revoke, done)).toEqual({ outcome: { outcome: "done", value: null }, resent: true, settled: true });
    expect((await held.list()).map((change) => change.kind)).toEqual(["invite", "invite"]);
  });

  it("scopes apart: one saved Host's changes are never another's", async () => {
    const changes = store();
    await changes.scope("entry-1").send(approve("r1"), lost);
    expect(await changes.scope("entry-2").list()).toEqual([]);
    expect(await changes.scope("entry-2").send(approve("r2"), done)).toEqual(first({ outcome: "done", value: null }, true));
  });

  it("a store that cannot be read is said so, never taken for none held; nothing is sent then", async () => {
    const records = new MemoryRecords();
    records.values.set("alphaavatar.access", "{not json");
    const held = store(records).scope("entry-1");
    await expect(held.list()).rejects.toMatchObject({ failure: "corrupt" });
    let sent = false;
    await expect(
      held.send(approve("r1"), async () => {
        sent = true;
        return { outcome: "done", value: null };
      }),
    ).rejects.toBeTruthy();
    expect(sent).toBe(false);
  });

  it("review of f1bcea33, store upgrade: one written before the relay (version 1) is read, its remote change read back by the same request ID, and new changes go on", async () => {
    // Version 1, empty: was "not in a known form", so every new management change was refused.
    const records = new MemoryRecords();
    records.values.set("alphaavatar.access", JSON.stringify({ version: 1, held: {} }));
    const empty = store(records).scope("entry-1");
    expect(await empty.list()).toEqual([]);
    expect(await empty.send(approve("r1"), done)).toEqual(first({ outcome: "done", value: null }, true));
    expect(JSON.parse(records.values.get("alphaavatar.access")!).version).toBe(2);

    // A change of remote access still unknown: its one switch from outside, its request kept.
    const requestId = "cmVxdWVzdC0wMDAwMDAwMDA";
    const remote = { kind: "remote", hostId: A, requestId, enabled: true, baseRevision: 3 };
    records.values.set("alphaavatar.access", JSON.stringify({ version: 1, held: { "entry-1": [remote, approve("r2")] } }));
    const kept = store(records).scope("entry-1");
    expect(await kept.list()).toEqual([
      { kind: "remote", hostId: A, requestId, access: { nearby: false, outside: true, relay: false }, what: "outside", baseRevision: 3 },
      approve("r2"),
    ]);
    // Still held: another change of remote access waits for it; letting it go writes version 2.
    const again: HeldChange = { kind: "remote", hostId: A, requestId: "cmVxdWVzdC0wMDAwMDAwMDE", access: { nearby: false, outside: false, relay: false }, what: "outside", baseRevision: 3 };
    expect(await kept.send(again, done)).toBe("held");
    await kept.settle((await kept.list())[0]!);
    const stored = JSON.parse(records.values.get("alphaavatar.access")!);
    expect(stored.version).toBe(2);
    expect(stored.held["entry-1"]).toEqual([approve("r2")]);
  });

  it("review of 4e7903e3, item 2: sent again and refused (another Host, the verification ended, no route): the first is still held", async () => {
    const held = store().scope("entry-1");
    const revoke: HeldChange = { kind: "revoke", hostId: A, deviceId: "0123456789abcdef" };
    await held.send(revoke, lost);
    for (const refused of [{ outcome: "refused", code: "other_host" }, { outcome: "not_verified" }, { outcome: "refused", code: "unreachable" }] as Change<unknown>[]) {
      expect(await held.send(revoke, async () => refused)).toEqual({ outcome: refused, resent: true, settled: false });
      expect(await held.list()).toEqual([revoke]);
    }
    // First sent and refused, nothing was done: let go.
    const other: HeldChange = { kind: "revoke", hostId: A, deviceId: "fedcba9876543210" };
    expect(await held.send(other, async () => ({ outcome: "refused", code: "other_host" }))).toEqual(first({ outcome: "refused", code: "other_host" }, true));
    expect(await held.list()).toEqual([revoke]);
  });

  it("review of 4e7903e3, item 3: the Host's result known, letting it go failed: said so, still held, and let go when asked again", async () => {
    const records = new MemoryRecords();
    const held = store(records).scope("entry-1");
    records.faults.fail("set", 1, { skip: 1 }); // Written down; letting it go fails once
    expect(await held.send(approve("r1"), done)).toEqual(first({ outcome: "done", value: null }, false));
    expect(await held.list()).toHaveLength(1);
    await held.settle(approve("r1"));
    expect(await held.list()).toEqual([]);
  });
});
