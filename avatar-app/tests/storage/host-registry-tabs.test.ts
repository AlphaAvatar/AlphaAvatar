/**
 * Two tabs of one browser over the same storage, holding real Web Locks (Node's LockManager,
 * the API browsers give): a write late from one tab can never undo a forget the other tab
 * finished, whatever point it was held at. And a browser without Web Locks keeps no saved
 * Hosts at all, rather than ones another tab can overwrite. Every credential is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import { locks } from "node:worker_threads";

import { webLock, type WebLocks } from "../../src/platform/storage/lock";
import { DeviceToken } from "../../src/protocol";
import { HostRegistry, HostRegistryError } from "../../src/services/hosts/host-registry";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const TOKEN = "synthetic-token-of-host-a-0123456789";
const HOST_ID = "a".repeat(32);

let records: MemoryRecords;
let secrets: MemorySecrets;
let ids: number;

/** A tab: its own registry, over the browser's storage and its Web Locks. */
async function tab(browserLocks: WebLocks | undefined = locks as WebLocks): Promise<HostRegistry> {
  const hosts = new HostRegistry({
    records,
    secrets,
    newId: () => `id-${(ids += 1)}`,
    lock: webLock("alphaavatar.hosts", browserLocks),
  });
  await hosts.load();
  return hosts;
}

async function failure(call: Promise<unknown>): Promise<HostRegistryError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostRegistryError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  ids = 0;
});

describe("two tabs holding Web Locks", () => {
  it("a rename held after all its reads, at its write, ends before the other tab's forget starts", async () => {
    const tabA = await tab();
    const host = await tabA.confirmTarget({
      address: "http://127.0.0.1:8091",
      record: null,
      name: "Mac",
      hostId: HOST_ID,
      fingerprint: "F",
      trust: { kind: "loopback", spki: null },
    });
    await tabA.storeToken(host.id, {
      token: new DeviceToken(TOKEN),
      deviceId: "device-1",
      scopes: ["manage"],
      hostId: HOST_ID,
      address: "http://127.0.0.1:8091",
      pin: null,
      persistence: "remembered",
    });
    const tabB = await tab();

    // The review's timing: tab A has read everything its rename needs, and is held at the write.
    const release = records.faults.hold("set");
    const renaming = tabA.rename(host.id, "Renamed late");
    await settle();
    let forgot = false;
    const forgetting = tabB.forget(host.id).then(() => (forgot = true));
    await settle();
    expect(forgot).toBe(false); // Tab B waits for the lock tab A holds; it has read nothing yet.

    release();
    await renaming;
    await forgetting;

    const reloaded = await tab();
    expect(reloaded.snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
    expect((await failure(reloaded.rename(host.id, "Back"))).kind).toBe("forgotten");
    expect(JSON.parse(records.values.get("alphaavatar.hosts")!)).toMatchObject({
      hosts: [],
      forgotten: [host.id],
    });
  });

  it("a forget held at its write is never undone by the other tab's rename asked meanwhile", async () => {
    const tabA = await tab();
    const host = await tabA.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    const tabB = await tab();

    const release = records.faults.hold("set");
    const forgetting = tabB.forget(host.id);
    await settle();
    const renaming = tabA.rename(host.id, "Renamed late");
    await settle();
    release();
    await forgetting;

    expect((await failure(renaming)).kind).toBe("forgotten");
    expect((await tab()).snapshot().hosts).toEqual([]);
  });
});

describe("a browser without Web Locks", () => {
  it("keeps no saved Hosts: loading fails as unavailable, and nothing is read or written", async () => {
    records.values.set("alphaavatar.hosts", "{}");
    const used: string[] = [];
    const read = records.get.bind(records);
    records.get = (key) => (used.push(key), read(key));
    const hosts = new HostRegistry({
      records,
      secrets,
      newId: () => `id-${(ids += 1)}`,
      lock: webLock("alphaavatar.hosts", undefined),
    });

    const error = await failure(hosts.load());
    expect(error).toMatchObject({ kind: "storage", storage: "unavailable", outcome: "unchanged" });
    expect(error.message).toMatch(/Web Locks/);
    expect(hosts.snapshot()).toMatchObject({ state: "failed", failure: "unavailable", hosts: [] });
    // Every change is refused the same way, by the lock, before anything is read.
    const adding = await failure(hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" }));
    expect(adding).toMatchObject({ kind: "storage", storage: "unavailable", outcome: "unchanged" });
    expect(used).toEqual([]);
    expect(records.values.get("alphaavatar.hosts")).toBe("{}");
    expect(secrets.values.size).toBe(0);
  });
});
