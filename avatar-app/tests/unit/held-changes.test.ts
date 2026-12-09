/**
 * Changes held apart from pages (review of 69161a32, items 2 and 3): written down before they are
 * sent, kept until known, per scope and Host; what stops another being sent; and a store that
 * cannot be read is never taken for an empty one (its recovery material would be lost).
 */
import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import type { PairingRequest } from "../../src/protocol";
import { HeldChanges, type HeldChange } from "../../src/services/access/held-changes";
import type { Change } from "../../src/services/access/ports";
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

let locks = 0;
function store(records = new MemoryRecords()) {
  locks += 1;
  return new HeldChanges({ records, lock: runtimeLock(`held-${locks}`) });
}

describe("changes held apart from pages", () => {
  it("one decision at a time on a Host: another held stops a second, on that Host only", async () => {
    const held = store().scope("entry-1");
    expect(await held.send(approve("r1"), lost)).toEqual({ outcome: "unknown" });
    expect(await held.send(approve("r2"), done)).toBe("held");
    expect(await held.send(approve("r1"), done)).toBe("held"); // The same one: checked, never sent again
    expect(await held.send(approve("r3", B), done)).toEqual({ outcome: "done", value: null });
    expect((await held.list()).map((change) => (change as { request: PairingRequest }).request.id)).toEqual(["r1"]);
  });

  it("one invitation at a time on a Host; the same device's revocation sent again", async () => {
    const held = store().scope("entry-1");
    const invite = (operation: string): HeldChange => ({ kind: "invite", hostId: A, operation, before: null });
    const revoke: HeldChange = { kind: "revoke", hostId: A, deviceId: "0123456789abcdef" };
    expect(await held.send(invite("b3BlcmF0aW9uLTAwMDAwMDE"), lost)).toEqual({ outcome: "unknown" });
    expect(await held.send(invite("b3BlcmF0aW9uLTAwMDAwMDI"), done)).toBe("held");
    expect(await held.send(revoke, lost)).toEqual({ outcome: "unknown" });
    expect(await held.send(revoke, done)).toEqual({ outcome: "done", value: null });
    expect((await held.list()).map((change) => change.kind)).toEqual(["invite"]);
  });

  it("scopes apart: one saved Host's changes are never another's", async () => {
    const changes = store();
    await changes.scope("entry-1").send(approve("r1"), lost);
    expect(await changes.scope("entry-2").list()).toEqual([]);
    expect(await changes.scope("entry-2").send(approve("r2"), done)).toEqual({ outcome: "done", value: null });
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
});
