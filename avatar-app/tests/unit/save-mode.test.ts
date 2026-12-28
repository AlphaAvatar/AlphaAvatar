/**
 * Moving a Host's credential to another save mode within this origin (Figma O42–O47): the new
 * copy written and read back before the record names it, the earlier copy kept until then and
 * removed after; a failure keeps the earlier copy in use, an outcome not known keeps both until
 * the record is read, and a restart settles whatever was left. Nothing is sent to a Host.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceCredential } from "../../src/protocol";
import { HostRegistry, HostRegistryError, type HostEntry } from "../../src/services/hosts/host-registry";
import { SaveModes } from "../../src/services/hosts/host/connection/save-mode/save-mode";
import { settle } from "../support/clock";
import { FakeIdentity } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const CRED = "synthetic-credential-of-host-a-0123456789";
const REQUEST = "request-0000000000001";
const ADDRESS = "https://my-mac.local:8091";
const IDENTITY = new FakeIdentity();

let records: MemoryRecords;
let secrets: MemorySecrets;
let ids: number;
let locks = 0;
let lockName: string;

beforeEach(() => {
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  ids = 0;
  locks += 1;
  lockName = `save-mode-${locks}`;
});

/** One registry per tab; every tab of the test holds the same lock, as a browser's tabs do. */
async function tab(): Promise<HostRegistry> {
  const made = new HostRegistry({ records, secrets, newId: () => `id-${(ids += 1)}`, now: () => new Date("2026-12-12T12:00:00Z"), lock: runtimeLock(lockName) });
  await made.load();
  return made;
}

async function paired(hosts: HostRegistry): Promise<HostEntry> {
  const { hostId, identityKey, fingerprint } = IDENTITY;
  const begun = await hosts.beginPairing(
    { address: ADDRESS, manual: true, record: null, identity: { hostId, identityKey, fingerprint, sequence: 1 }, trust: { kind: "system", pins: [] }, listed: { routes: [ADDRESS], tlsSpki: [] }, network: null, name: "My Mac" },
    { requestId: REQUEST, credential: new DeviceCredential(CRED), kind: "invitation", code: "SYNTHETIC-CODE", deviceName: "Synthetic phone", scopes: ["manage"], persistence: "session", expiresAt: null },
  );
  return hosts.advance(begun.id, REQUEST, { stage: "confirmed", deviceId: "device-1", scopes: ["manage"] });
}

/** The Host's credential secrets: name → how each is kept. */
const copies = (id: string) => Object.fromEntries([...secrets.values].filter(([name]) => name.startsWith(`alphaavatar.credential.${id}.`)).map(([name, kept]) => [name, kept.persistence]));
const kept = async (hosts: HostRegistry, id: string) => {
  const held = await hosts.credential(id);
  return held === null ? null : { credential: held.credential.reveal(), requestId: held.requestId, stage: held.stage, persistence: held.persistence };
};

async function failure(call: Promise<unknown>): Promise<HostRegistryError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostRegistryError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe("moving a credential to another save mode", () => {
  it("writes and reads back a new copy, has the record name it, then removes the earlier one: the same credential and request", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    expect(Object.values(copies(id))).toEqual(["session"]);

    const moved = await hosts.moveCredential(id, "remembered");
    expect(moved.cleanup).toBe("done");
    expect(moved.entry.credential.persistence).toBe("remembered");
    expect(Object.values(copies(id))).toEqual(["remembered"]);
    expect(await kept(hosts, id)).toEqual({ credential: CRED, requestId: REQUEST, stage: "confirmed", persistence: "remembered" });

    // Another tab, and the next start, read the same; a new browser session keeps it.
    secrets.endSession();
    expect(await kept(await tab(), id)).toMatchObject({ credential: CRED, persistence: "remembered" });
  });

  it("the destination not written: nothing changed, the earlier copy in use, the new one taken back", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const before = copies(id);
    secrets.faults.fail("set");

    const failed = await failure(hosts.moveCredential(id, "remembered"));
    expect([failed.kind, failed.outcome]).toEqual(["storage", "unchanged"]);
    expect(copies(id)).toEqual(before);
    expect(await kept(hosts, id)).toMatchObject({ credential: CRED, persistence: "session" });
  });

  it("the new copy not reading back as written: nothing changed, and it is taken back", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const before = copies(id);
    secrets.faults.fail("get", 1, { skip: 1 }); // The earlier copy reads; the new one does not.

    const failed = await failure(hosts.moveCredential(id, "remembered"));
    expect(failed.outcome).toBe("unchanged");
    expect(copies(id)).toEqual(before);
  });

  it("the new copy read back kept another way than asked (a store that fell back): nothing changed, the earlier copy in use", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const before = copies(id);
    const set = secrets.set.bind(secrets);
    secrets.set = (name, value) => set(name, value, "session"); // Asked to remember, it keeps it for the session

    const failed = await failure(hosts.moveCredential(id, "remembered"));
    expect(failed.outcome).toBe("unchanged");
    expect(copies(id)).toEqual(before);
    expect(hosts.snapshot().hosts[0]!.credential.persistence).toBe("session");
  });

  it("the record's write not known: both copies kept; reading the record settles it either way, never moving again", async () => {
    for (const written of [true, false]) {
      records = new MemoryRecords();
      secrets = new MemorySecrets();
      const hosts = await tab();
      const { id } = await paired(hosts);
      records.faults.fail("set", 1, { done: written, outcome: "unknown" });
      records.faults.fail("get", 1, { skip: 1 }); // Read first under the lock; then its read-back fails: not known.

      const unknown = await failure(hosts.moveCredential(id, "remembered"));
      expect(unknown.outcome).toBe("unknown");
      expect(Object.values(copies(id)).sort()).toEqual(["remembered", "session"]);

      const writes = secrets.values.size;
      const settled = await hosts.settleMove(id);
      expect(settled.entry.credential.persistence).toBe(written ? "remembered" : "session");
      expect(settled.cleanup).toBe("done");
      expect(Object.values(copies(id))).toEqual([written ? "remembered" : "session"]);
      expect(secrets.values.size).toBe(writes - 1);
      expect(await kept(hosts, id)).toMatchObject({ credential: CRED, requestId: REQUEST });
    }
  });

  it("the earlier copy not removed: the move stands, its cleanup incomplete; settling or the next start removes it", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    secrets.faults.fail("delete");

    const moved = await hosts.moveCredential(id, "remembered");
    expect([moved.entry.credential.persistence, moved.cleanup]).toEqual(["remembered", "incomplete"]);
    expect(Object.values(copies(id)).sort()).toEqual(["remembered", "session"]);
    expect(await kept(hosts, id)).toMatchObject({ credential: CRED, persistence: "remembered" });

    secrets.faults.fail("delete");
    expect((await hosts.settleMove(id)).cleanup).toBe("incomplete"); // Failing again: still said
    await tab(); // The next start
    expect(Object.values(copies(id))).toEqual(["remembered"]);
  });

  it("a restart while the outcome is not known: the copy the record names is the one kept, the credential never lost", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    await failure(hosts.moveCredential(id, "remembered"));

    const next = await tab();
    expect(Object.values(copies(id))).toEqual(["remembered"]);
    expect(await kept(next, id)).toMatchObject({ credential: CRED, persistence: "remembered" });
  });

  it("two tabs at once: one move, the other finds it done; a Host forgotten meanwhile is not brought back", async () => {
    const first = await tab();
    const { id } = await paired(first);
    const second = await tab();

    const [a, b] = await Promise.all([first.moveCredential(id, "remembered"), second.moveCredential(id, "remembered")]);
    expect([a.entry.credential.persistence, b.entry.credential.persistence]).toEqual(["remembered", "remembered"]);
    expect(Object.values(copies(id))).toEqual(["remembered"]);

    const release = secrets.faults.hold("set");
    const moving = first.moveCredential(id, "session");
    await settle();
    const forgetting = second.forget(id);
    release();
    await moving;
    await forgetting;
    expect(copies(id)).toEqual({});
    expect((await tab()).snapshot().hosts).toEqual([]);
  });

  it("only where the platform keeps secrets two ways", async () => {
    secrets = new MemorySecrets(["remembered"]);
    const hosts = await tab();
    const { id } = await paired(hosts);
    expect((await failure(hosts.moveCredential(id, "session"))).kind).toBe("invalid");
  });
});

describe("a save-mode move as the pages follow it", () => {
  it("kept apart from any page: moving, then moved; dismissed once seen", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0001-extra" });
    const release = secrets.faults.hold("set");
    const moving = moves.move(id, "remembered");
    await settle();
    expect(moves.of(id)).toEqual({ step: "moving", move: "move-000", to: "remembered" });
    void moves.move(id, "remembered"); // Asked again while under way: nothing more
    release();
    await moving;
    expect(moves.of(id)).toEqual({ step: "moved", move: "move-000", to: "remembered", cleanup: "done" });
    moves.dismiss(id);
    expect(moves.of(id)).toEqual({ step: "idle" });
  });

  it("not known, then checked: the same move settled; unreadable again, still not known", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0002" });
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    await moves.move(id, "remembered");
    expect(moves.of(id).step).toBe("unknown");

    records.faults.fail("get");
    await moves.check(id);
    expect(moves.of(id).step).toBe("unknown");
    await moves.check(id);
    expect(moves.of(id)).toEqual({ step: "moved", move: "move-000", to: "remembered", cleanup: "done" });
  });

  it("written but not known, the check unable to say the copy is there: still not known, checked again (review of 79730374, P4)", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0004" });
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    await moves.move(id, "remembered");
    expect(moves.of(id).step).toBe("unknown");

    secrets.faults.fail("persistenceOf"); // The check reads the record; whether its copy is there, it cannot say
    await moves.check(id);
    expect(moves.of(id)).toMatchObject({ step: "unknown", to: "remembered" });
    expect(Object.values(copies(id))).toEqual(["remembered"]); // Only the new copy left: nothing lost

    await moves.check(id);
    expect(moves.of(id)).toEqual({ step: "moved", move: "move-000", to: "remembered", cleanup: "done" });
  });

  it("not known, then the credential removed (the Host refused it) and its record not cleared: missing, never moved (review of fec75feb, P3)", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0005" });
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    await moves.move(id, "remembered");
    expect(moves.of(id).step).toBe("unknown");

    records.faults.fail("set"); // Its credential removed; clearing the record fails
    await failure(hosts.clearCredential(id));
    await moves.check(id);
    expect(copies(id)).toEqual({}); // No copy left at all
    expect(moves.of(id)).toMatchObject({ step: "missing", to: "remembered" });
    moves.dismiss(id);
    expect(moves.of(id)).toEqual({ step: "idle" });
  });

  it("not known, then the record read naming the earlier copy: failed as this device's record kept it, a code the page words", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0006" });
    records.faults.fail("set", 1, { done: false, outcome: "unknown" }); // Not written, and it cannot say
    records.faults.fail("get", 1, { skip: 1 });
    await moves.move(id, "remembered");
    expect(moves.of(id).step).toBe("unknown");

    await moves.check(id);
    expect(moves.of(id)).toEqual({ step: "failed", move: "move-000", to: "remembered", reason: "kept" });
    expect(Object.values(copies(id))).toEqual(["session"]);
  });

  it("no credential of the Host here to move: missing, not a failure to retry", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    await hosts.clearCredential(id);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0007" });
    await moves.move(id, "remembered");
    expect(moves.of(id)).toEqual({ step: "missing", move: "move-000", to: "remembered" });
  });

  it("failed: the earlier mode kept and said so; moving again is a new attempt", async () => {
    const hosts = await tab();
    const { id } = await paired(hosts);
    const moves = new SaveModes({ registry: hosts, newId: () => "move-0003" });
    secrets.faults.fail("set");
    await moves.move(id, "remembered");
    expect(moves.of(id)).toEqual({ step: "failed", move: "move-000", to: "remembered", reason: "not_saved" });
    expect(hosts.snapshot().hosts[0]!.credential.persistence).toBe("session");
    await moves.move(id, "remembered");
    expect(moves.of(id)).toMatchObject({ step: "moved", cleanup: "done" });
  });
});
