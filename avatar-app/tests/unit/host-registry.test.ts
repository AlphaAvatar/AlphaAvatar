/**
 * The saved Hosts: records apart from secrets, tokens bound to their Host and address, forget,
 * registries in two tabs, failures that change nothing, part of it or an unknown amount, and
 * reloads after each. Every credential here is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock, type StorageLock } from "../../src/platform/storage/lock";
import { DeviceKey, DeviceToken } from "../../src/protocol";
import {
  HostRegistry,
  HostRegistryError,
  type ConfirmedTarget,
  type HostEntry,
  type TokenInput,
} from "../../src/services/hosts/host-registry";
import { hostViews } from "../../src/services/hosts/host-views";
import { settle } from "../support/clock";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const TOKEN_A = "synthetic-token-of-host-a-0123456789";
const TOKEN_B = "synthetic-token-of-host-b-0123456789";
const KEY = "synthetic-pairing-device-key-0123456789";
const HOST_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HOST_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let records: MemoryRecords;
let secrets: MemorySecrets;
let ids: number;

/** Every registry here holds one lock, as a browser's tabs hold Web Locks (see
 * tests/storage/host-registry-tabs.test.ts for them, and for a browser without). */
function registry(store: MemorySecrets = secrets, lock: StorageLock = runtimeLock("hosts")): HostRegistry {
  return new HostRegistry({
    records,
    secrets: store,
    newId: () => `id-${(ids += 1)}`,
    now: () => new Date("2026-11-30T12:00:00Z"),
    lock,
  });
}

async function loaded(store?: MemorySecrets, lock?: StorageLock): Promise<HostRegistry> {
  const made = registry(store, lock);
  await made.load();
  return made;
}

type Given = Omit<TokenInput, "address" | "pin">;

function token(
  value: string,
  hostId: string,
  persistence: TokenInput["persistence"] = "session",
  deviceId = `device-of-${hostId.slice(0, 4)}`,
): Given {
  return { token: new DeviceToken(value), deviceId, scopes: ["manage"], hostId, persistence };
}

/** Keep a token as asked for at the Host's address and pinned key as the record has them now:
 * what pairing does when nothing changed meanwhile (see "a token asked for elsewhere"). */
function keep(hosts: HostRegistry, id: string, given: Given) {
  const entry = hosts.snapshot().hosts.find((host) => host.id === id);
  const pin = entry?.transport?.kind === "pinned" ? entry.transport.spki : null;
  return hosts.storeToken(id, { ...given, address: entry?.address ?? "", pin });
}

/** A pairing request made to `host` as the record has it (its address, Host and pin). */
function pairing(host: HostEntry, requestId = "r1", persistence: "session" | "remembered" = "session") {
  const pin = host.transport?.kind === "pinned" ? host.transport.spki : null;
  return {
    deviceKey: new DeviceKey(KEY),
    requestId,
    address: host.address,
    hostId: host.identity.hostId ?? HOST_A,
    pin,
    persistence,
    expiresAt: null,
  };
}

/** What a check found at `address`, as pairing records it: the Host identity, and how the
 * connection was trusted (plain HTTP on loopback, else the system's, unless a key was pinned).
 * Made for no saved record: it goes on the record at the address, or a new one. */
function found(address: string, hostId: string, pin: string | null = null): ConfirmedTarget {
  const kind = pin !== null ? "pinned" : address.startsWith("http://") ? "loopback" : "system";
  return { address, record: null, hostId, fingerprint: "79CC-80D5-EC05-CD23", trust: { kind, spki: pin } };
}

/** A Host saved, its identity confirmed and its token kept, as pairing will leave it. */
async function paired(hosts: HostRegistry, address: string, hostId: string, value: string) {
  const host = await hosts.confirmTarget({ ...found(address, hostId), name: `Host at ${address}` });
  return keep(hosts, host.id, token(value, hostId));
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

function everythingPrinted(hosts: HostRegistry): string {
  return [JSON.stringify(hosts), JSON.stringify(hosts.snapshot()), ...records.values.values()].join("\n");
}

/** The names of a Host's token secrets in the store. */
function tokenNames(id: string): string[] {
  return [...secrets.values.keys()].filter((name) => name.startsWith(`alphaavatar.token.${id}.`));
}

/** The Host's one token secret, as stored. */
function tokenSecret(id: string): string {
  const names = tokenNames(id);
  expect(names).toHaveLength(1);
  return secrets.values.get(names[0]!)!.value;
}

/** What a fresh registry reads: the token and its details always belong together. */
async function reloaded(id: string) {
  const hosts = await loaded();
  const host = hosts.snapshot().hosts.find((saved) => saved.id === id);
  return { host, token: (await hosts.token(id).catch(() => null))?.reveal() ?? null };
}

beforeEach(() => {
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  ids = 0;
});

describe("saved Hosts", () => {
  it("are added, renamed, chosen, and read back the same after a reload", async () => {
    const hosts = await loaded();
    const mac = await hosts.add({ name: "  My Mac ", address: "HTTPS://my-mac.example:8443/" });
    await hosts.add({ name: "Lab", address: "http://127.0.0.1:8091" });
    await hosts.rename(mac.id, "Studio Mac");
    await hosts.select(mac.id);

    expect(hosts.snapshot().hosts.map((host) => [host.name, host.address])).toEqual([
      ["Studio Mac", "https://my-mac.example:8443"],
      ["Lab", "http://127.0.0.1:8091"],
    ]);
    expect(hosts.snapshot().selectedId).toBe(mac.id);
    expect((await loaded()).snapshot()).toEqual(hosts.snapshot());
  });

  it("keep each axis apart, and what nobody asked unknown", async () => {
    const hosts = await loaded();
    const added = await hosts.add({ name: "Lab", address: "http://127.0.0.1:8091" });

    expect(added.identity.state).toBe("unconfirmed");
    expect(added.token.state).toBe("none");
    expect(added.pairing).toBe("none");
    expect(hostViews(hosts.snapshot())[0]?.link).toBe("unknown");
  });

  it("refuse a name or an address that cannot be used, and a second Host at one address", async () => {
    const hosts = await loaded();
    await hosts.add({ name: "Lab", address: "http://127.0.0.1:8091" });

    for (const input of [
      { name: " ", address: "http://127.0.0.1:9000" },
      { name: "x".repeat(65), address: "http://127.0.0.1:9000" },
      { name: "Bell\u0007", address: "http://127.0.0.1:9000" },
      { name: "Lab", address: "127.0.0.1:9000" },
      { name: "Lab", address: "http://user:secret@127.0.0.1:9000" },
    ]) {
      expect((await failure(hosts.add(input))).kind).toBe("invalid");
    }
    expect((await failure(hosts.add({ name: "Again", address: "http://127.0.0.1:8091/" }))).kind).toBe("exists");
    expect(hosts.snapshot().hosts).toHaveLength(1);
  });

  it("tell their listeners of each change and keep one snapshot between changes", async () => {
    const hosts = await loaded();
    let calls = 0;
    const stop = hosts.subscribe(() => (calls += 1));
    const before = hosts.snapshot();

    await hosts.select(null); // Nothing to change: the same snapshot, nobody told.
    expect(hosts.snapshot()).toBe(before);
    await hosts.add({ name: "Lab", address: "http://127.0.0.1:8091" });
    expect(calls).toBe(1);
    expect(hosts.snapshot()).not.toBe(before);
    stop();
    await hosts.add({ name: "Mac", address: "http://127.0.0.1:8092" });
    expect(calls).toBe(1);
  });
});

describe("secrets", () => {
  it("never reach the records, the snapshot or anything printed", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await hosts.storePairing(host.id, pairing(host));
    const refused = await failure(keep(hosts, "id-unknown", token(TOKEN_B, HOST_B)));

    const printed = [everythingPrinted(hosts), refused.message, String(await hosts.token(host.id))].join("\n");
    expect(printed).not.toContain(TOKEN_A);
    expect(printed).not.toContain(TOKEN_B);
    expect(printed).not.toContain(KEY);
    // Where they are: the secret store alone.
    expect(secrets.secretValues().join()).toContain(TOKEN_A);
  });

  it("stay with their Host: one Host's token is never another's", async () => {
    const hosts = await loaded();
    const a = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const b = await paired(hosts, "http://127.0.0.1:8092", HOST_B, TOKEN_B);

    expect((await hosts.token(a.id))?.reveal()).toBe(TOKEN_A);
    expect((await hosts.token(b.id))?.reveal()).toBe(TOKEN_B);

    await hosts.forget(a.id);
    expect((await hosts.token(b.id))?.reveal()).toBe(TOKEN_B);
    expect([...secrets.values.keys()]).toEqual(tokenNames(b.id));
  });

  it("are kept for this browser session unless the user chose to be remembered", async () => {
    const hosts = await loaded();
    const session = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const remembered = await hosts.add({ name: "Remembered", address: "http://127.0.0.1:8092" });
    await hosts.confirmTarget(found(remembered.address, HOST_B));
    await keep(hosts, remembered.id, token(TOKEN_B, HOST_B, "remembered"));

    expect(session.token.persistence).toBe("session");
    secrets.endSession();
    const next = await loaded();

    const [first, second] = next.snapshot().hosts;
    expect(first?.token).toEqual({ state: "none", persistence: null, deviceId: null, scopes: [], credential: null });
    expect(second?.token).toMatchObject({ state: "held", persistence: "remembered" });
    expect((await next.token(remembered.id))?.reveal()).toBe(TOKEN_B);
  });

  it("are all remembered where the platform keeps them one way (the Keychain)", async () => {
    const keychain = new MemorySecrets(["remembered"]);
    const hosts = await loaded(keychain);
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmTarget(found(host.address, HOST_A));

    const kept = await keep(hosts, host.id, token(TOKEN_A, HOST_A, "session"));
    expect(kept.token.persistence).toBe("remembered");
  });

  it("are saved only for the identity confirmed at the current address", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });

    expect((await failure(keep(hosts, host.id, token(TOKEN_A, HOST_A)))).kind).toBe("identity_unconfirmed");
    await hosts.confirmTarget(found(host.address, HOST_A));
    expect((await failure(keep(hosts, host.id, token(TOKEN_B, HOST_B)))).kind).toBe("identity_unconfirmed");
    expect(secrets.values.size).toBe(0);
  });

  it("are replaced whole: the new token with its details, the old one removed", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const replaced = await keep(hosts, host.id, token(TOKEN_B, HOST_A, "session", "device-2"));

    expect(replaced.token.deviceId).toBe("device-2");
    expect((await hosts.token(host.id))?.reveal()).toBe(TOKEN_B);
    expect(tokenSecret(host.id)).toContain(TOKEN_B);
  });
});

describe("a changed address", () => {
  let hosts: HostRegistry;
  let host: HostEntry;

  beforeEach(async () => {
    hosts = await loaded();
    host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
  });

  it("withholds the token until the same Host is confirmed there, then lets it follow", async () => {
    const moved = await hosts.changeAddress(host.id, "http://127.0.0.1:9000");
    expect(moved.identity.state).toBe("confirmed_elsewhere");
    expect(moved.token.state).toBe("withheld");
    expect(moved.transport).toBeNull();
    expect(await hosts.token(host.id)).toBeNull();

    const confirmed = await hosts.confirmTarget(found("http://127.0.0.1:9000", HOST_A));
    expect(confirmed.token.state).toBe("held");
    expect((await hosts.token(host.id))?.reveal()).toBe(TOKEN_A);
    expect(tokenSecret(host.id)).toContain('"address":"http://127.0.0.1:9000"');
  });

  it("never gives the token to another Host identity found there", async () => {
    await hosts.changeAddress(host.id, "http://127.0.0.1:9000");
    const other = await hosts.confirmTarget(found("http://127.0.0.1:9000", HOST_B));

    expect(other.token.state).toBe("withheld");
    expect(await hosts.token(host.id)).toBeNull();
    expect(tokenSecret(host.id)).toContain('"address":"http://127.0.0.1:8091"');
  });

  it("is refused when another saved Host has it", async () => {
    await hosts.add({ name: "Other", address: "http://127.0.0.1:9000" });
    expect((await failure(hosts.changeAddress(host.id, "http://127.0.0.1:9000/"))).kind).toBe("exists");
  });

  it("leaves a pairing begun at the old address unused", async () => {
    await hosts.storePairing(host.id, pairing(host));
    expect((await hosts.pairing(host.id))?.requestId).toBe("r1");

    await hosts.changeAddress(host.id, "http://127.0.0.1:9000");
    expect((await failure(hosts.pairing(host.id))).kind).toBe("target_changed");
  });
});

describe("choosing a Host", () => {
  it("does not write a choice whose signal was aborted while it waited for the lock", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    const release = records.faults.hold("set");
    const renaming = hosts.rename(host.id, "Mac mini"); // Holds the lock: its write is held.
    await settle();
    const controller = new AbortController();
    const choosing = hosts.select(host.id, { signal: controller.signal });
    controller.abort(); // Its caller gives up while it waits.
    release();
    await Promise.all([renaming, choosing]);

    expect((await loaded()).snapshot().selectedId).toBeNull();
    await hosts.select(host.id); // Without a signal, or one not aborted: written.
    expect((await loaded()).snapshot().selectedId).toBe(host.id);
  });
});

describe("closing", () => {
  it("lets the operations admitted end, waits for them, and admits none afterwards; closing again is the same close", async () => {
    const hosts = await loaded();
    const release = records.faults.hold("set");
    const adding = hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" }); // Admitted, held.
    await settle();

    let closed = false;
    const closing = hosts.close().then(() => (closed = true));
    expect(hosts.close()).toBe(hosts.close());
    await expect(hosts.select(null)).rejects.toMatchObject({ kind: "closed" });
    await settle();
    expect(closed).toBe(false);
    release();
    await closing;

    expect((await adding).name).toBe("Mac");
    expect((await loaded()).snapshot().hosts.map((host) => host.name)).toEqual(["Mac"]);
    await expect(hosts.load()).rejects.toMatchObject({ kind: "closed" });
  });
});

describe("what a check found", () => {
  it("pins a key only for a pinned server, and trusts plain HTTP on loopback only", async () => {
    const hosts = await loaded();
    const remote = found("https://host.example", HOST_A);

    for (const trust of [
      { kind: "pinned" as const, spki: null },
      { kind: "system" as const, spki: "abc" },
      { kind: "loopback" as const, spki: null },
    ]) {
      expect((await failure(hosts.confirmTarget({ ...remote, trust }))).kind).toBe("invalid");
    }
    // Plain HTTP: trusted only on loopback, and only as loopback.
    const plain = found("http://127.0.0.1:8091", HOST_A);
    expect((await failure(hosts.confirmTarget({ ...plain, trust: { kind: "system", spki: null } }))).kind).toBe("invalid");
    expect((await failure(hosts.confirmTarget(found("http://192.0.2.10:8091", HOST_A)))).kind).toBe("invalid");
    expect(hosts.snapshot().hosts).toEqual([]);

    const pinned = await hosts.confirmTarget({ ...remote, trust: { kind: "pinned", spki: "c3BraS1kaWdlc3Q=" } });
    expect(pinned.transport?.spki).toBe("c3BraS1kaWdlc3Q=");
    expect((await hosts.confirmTarget(found("http://127.0.0.1:8091", HOST_A))).transport?.kind).toBe("loopback");
  });

  it("made for a saved record, goes on it only while storage holds it at that address", async () => {
    const hosts = await loaded();
    const kept = await hosts.add({ name: "Mac", address: "https://192.168.1.20:8091" });
    const forgotten = await hosts.add({ name: "Old", address: "https://192.168.1.21:8091" });
    await hosts.forget(forgotten.id);
    const written = records.writes;

    const forgottenCheck = { ...found(forgotten.address, HOST_A), record: forgotten.id };
    expect((await failure(hosts.confirmTarget(forgottenCheck))).kind).toBe("forgotten");
    const unknownCheck = { ...found("https://192.168.1.22:8091", HOST_A), record: "never-saved" };
    expect((await failure(hosts.confirmTarget(unknownCheck))).kind).toBe("not_found");
    await hosts.changeAddress(kept.id, "https://192.168.1.30:8091");
    const movedCheck = { ...found("https://192.168.1.20:8091", HOST_A), record: kept.id };
    expect((await failure(hosts.confirmTarget(movedCheck))).kind).toBe("target_changed");

    // Nothing written but the address change; no record made for any of them.
    expect(records.writes).toBe(written + 1);
    expect(hosts.snapshot().hosts.map((host) => host.address)).toEqual(["https://192.168.1.30:8091"]);

    const confirmed = await hosts.confirmTarget({ ...found("https://192.168.1.30:8091", HOST_A), record: kept.id });
    expect(confirmed).toMatchObject({ id: kept.id, identity: { state: "confirmed", hostId: HOST_A } });
  });

  it("is recorded on the record at the address checked, as storage holds it now, in one write", async () => {
    const hosts = await loaded();
    const saved = await hosts.add({ name: "Mac", address: "https://192.168.1.20:8091" });
    const otherTab = await loaded();
    // Another tab points the record elsewhere after this tab's check of the first address.
    await otherTab.changeAddress(saved.id, "https://192.168.1.30:8091");
    const written = records.writes;

    const entry = await hosts.confirmTarget({ ...found("https://192.168.1.20:8091", HOST_A, "k".repeat(43)), name: "Checked" });
    expect(records.writes).toBe(written + 1);
    expect(entry.id).not.toBe(saved.id); // A record of its own for the address checked.
    expect(entry).toMatchObject({ address: "https://192.168.1.20:8091", name: "Checked", identity: { hostId: HOST_A } });
    const moved = hosts.snapshot().hosts.find((host) => host.id === saved.id);
    expect(moved).toMatchObject({ address: "https://192.168.1.30:8091", identity: { state: "unconfirmed" }, transport: null });
  });
});

describe("forgetting a Host", () => {
  it("removes its record, token, pairing key, identity and trust, and the choice of it", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await hosts.storePairing(host.id, pairing(host, "r1", "remembered"));
    await hosts.select(host.id);
    // An earlier token's secret a failure left behind is the Host's too.
    await secrets.set(`alphaavatar.token.${host.id}.left-behind`, "{}", "remembered");

    await hosts.forget(host.id);

    expect(hosts.snapshot()).toMatchObject({ hosts: [], selectedId: null });
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
    expect((await failure(hosts.forget(host.id))).kind).toBe("forgotten");
  });

  it("refuses a token or a pairing key arriving after it, so nothing comes back", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await hosts.forget(host.id);

    expect((await failure(keep(hosts, host.id, token(TOKEN_B, HOST_A)))).kind).toBe("forgotten");
    expect((await failure(hosts.storePairing(host.id, pairing(host)))).kind).toBe("forgotten");
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("runs after a token write already under way, which therefore does not outlive it", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmTarget(found(host.address, HOST_A));

    const release = secrets.faults.hold("set");
    const storing = keep(hosts, host.id, token(TOKEN_A, HOST_A));
    const forgetting = hosts.forget(host.id);
    release();
    await storing;
    await forgetting;

    expect(secrets.values.size).toBe(0);
    expect(hosts.snapshot().hosts).toEqual([]);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("calls no Host: the registry holds no transport at all", () => {
    const hosts = registry();
    // Forgetting is local: revoking the device on the Host, or stopping its Avatar, are other
    // operations, on the Host, through the management API.
    expect(Object.keys(hosts)).not.toContain("transport");
    expect(HostRegistry.prototype).not.toHaveProperty("revoke");
    expect(HostRegistry.prototype).not.toHaveProperty("stopAvatar");
  });
});

describe("two registries over the same storage (two tabs)", () => {
  it("sharing the lock: a token stored late, from an old view, never brings a forgotten Host back", async () => {
    const tabA = await loaded();
    const host = await paired(tabA, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const tabB = await loaded();
    expect(tabB.snapshot().hosts[0]?.token.state).toBe("held");

    await tabA.forget(host.id);
    // Tab B still shows the Host; what it asks for next starts from storage.
    expect(tabB.snapshot().hosts).toHaveLength(1);
    expect((await failure(keep(tabB, host.id, token(TOKEN_B, HOST_A)))).kind).toBe("forgotten");
    expect((await failure(tabB.rename(host.id, "Back"))).kind).toBe("forgotten");
    expect(await failure(tabB.token(host.id))).toMatchObject({ kind: "forgotten" });

    expect(tabB.snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("sharing the lock: a token write in one tab and a forget in the other run one after the other", async () => {
    const tabA = await loaded();
    const host = await tabA.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await tabA.confirmTarget(found(host.address, HOST_A));
    const tabB = await loaded();

    const release = secrets.faults.hold("delete");
    const forgetting = tabA.forget(host.id); // Waits on its first secret removal...
    const storing = keep(tabB, host.id, token(TOKEN_B, HOST_A)); // ...and this on the lock.
    release();
    await forgetting;

    expect((await failure(storing)).kind).toBe("forgotten");
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("sharing the lock: a rename held at its very write finishes before a forget begins, never after it", async () => {
    const tabA = await loaded();
    const host = await paired(tabA, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const tabB = await loaded();

    const release = records.faults.hold("set"); // Tab A's rename, read and checked, about to write.
    const renaming = tabA.rename(host.id, "Renamed late");
    let forgot = false;
    const forgetting = tabB.forget(host.id).then(() => (forgot = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(forgot).toBe(false); // Tab B waits on the lock tab A holds.
    release();
    await renaming;
    await forgetting;

    const fresh = await loaded();
    expect(fresh.snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
    expect((await failure(fresh.rename(host.id, "Back"))).kind).toBe("forgotten");
  });

  it("sharing the lock: a forget held at its very write is never undone by a rename asked meanwhile", async () => {
    const tabA = await loaded();
    const host = await paired(tabA, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const tabB = await loaded();

    const release = records.faults.hold("set"); // Tab B's forget, secrets gone, about to write.
    const forgetting = tabB.forget(host.id);
    const renaming = tabA.rename(host.id, "Renamed late");
    release();
    await forgetting;

    expect((await failure(renaming)).kind).toBe("forgotten");
    expect((await loaded()).snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
  });
});

describe("interleaved operations", () => {
  it("run one after another, in the order asked", async () => {
    const hosts = await loaded();
    const release = records.faults.hold("set");
    const adding = [
      hosts.add({ name: "One", address: "http://127.0.0.1:8091" }),
      hosts.add({ name: "Two", address: "http://127.0.0.1:8091/" }),
      hosts.add({ name: "Three", address: "http://127.0.0.1:8093" }),
    ];
    release();
    const settled = await Promise.allSettled(adding);

    expect(settled.map((result) => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(hosts.snapshot().hosts.map((host) => host.name)).toEqual(["One", "Three"]);
  });

  it("a rename asked before a forget is not written back after it", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    const renaming = hosts.rename(host.id, "Renamed");
    const forgetting = hosts.forget(host.id);
    const renamingLater = hosts.rename(host.id, "Too late");

    await renaming;
    await forgetting;
    expect((await failure(renamingLater)).kind).toBe("forgotten");
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });
});

describe("storage that fails", () => {
  it("never reports a Host saved, and changes nothing", async () => {
    const hosts = await loaded();
    records.faults.fail("set");
    const error = await failure(hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" }));

    expect(error).toMatchObject({ kind: "storage", storage: "write_failed", outcome: "unchanged" });
    expect(error.message).toMatch(/nothing was changed/);
    expect(hosts.snapshot().hosts).toEqual([]);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("reads back a write whose result storage could not tell: done is done, undone is undone", async () => {
    const hosts = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    const saved = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    expect(hosts.snapshot().hosts.map((host) => host.id)).toEqual([saved.id]);

    records.faults.fail("set", 1, { done: false, outcome: "unknown" });
    const error = await failure(hosts.add({ name: "Lab", address: "http://127.0.0.1:8092" }));
    expect(error.outcome).toBe("unchanged");
    expect((await loaded()).snapshot().hosts.map((host) => host.name)).toEqual(["Mac"]);
  });

  it("says unknown when a write's result cannot be read back either", async () => {
    const hosts = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    // The refresh's read passes; reading back after the write fails.
    records.faults.fail("get", 1, { skip: 1 });

    const error = await failure(hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" }));
    expect(error).toMatchObject({ kind: "storage", outcome: "unknown" });
    expect(error.message).toMatch(/unknown until the Hosts are loaded again/);
    // Loaded again, it is known: the write was done.
    expect((await loaded()).snapshot().hosts.map((host) => host.name)).toEqual(["Mac"]);
  });

  it("never reports a token saved when the secret store fails, and keeps it nowhere else", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmTarget(found(host.address, HOST_A));
    secrets.faults.fail("set");

    const error = await failure(keep(hosts, host.id, token(TOKEN_A, HOST_A)));
    expect(error).toMatchObject({ kind: "storage", outcome: "unchanged" });
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("none");
    expect(everythingPrinted(hosts)).not.toContain(TOKEN_A);
    expect(secrets.values.size).toBe(0);
  });

  it("keeps the token it had, with its details, when the new one's record cannot be written", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set");

    const error = await failure(keep(hosts, host.id, token(TOKEN_B, HOST_A, "session", "device-2")));
    expect(error.outcome).toBe("unchanged");
    expect((await hosts.token(host.id))?.reveal()).toBe(TOKEN_A);
    expect(hosts.snapshot().hosts[0]?.token.deviceId).toBe("device-of-aaaa");
    expect(tokenSecret(host.id)).toContain(TOKEN_A);

    const after = await reloaded(host.id);
    expect([after.token, after.host?.token.deviceId]).toEqual([TOKEN_A, "device-of-aaaa"]);
  });

  it("never mixes a new token with old details when taking the new one back fails too", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set");
    secrets.faults.fail("delete");

    const error = await failure(keep(hosts, host.id, token(TOKEN_B, HOST_A, "session", "device-2")));
    expect(error.outcome).toBe("unchanged");
    expect(error.message).toMatch(/new secret could not be removed.*never used.*next load removes it/);
    expect(tokenNames(host.id)).toHaveLength(2); // The new one is left, named by nothing.

    const after = await reloaded(host.id);
    expect([after.token, after.host?.token.deviceId]).toEqual([TOKEN_A, "device-of-aaaa"]);
    expect(tokenSecret(host.id)).toContain(TOKEN_A); // The load removed the unused one.
  });

  it("keeps the new token, with its details, when its record was written after all", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });

    const stored = await keep(hosts, host.id, token(TOKEN_B, HOST_A, "session", "device-2"));
    expect(stored.token.deviceId).toBe("device-2");
    const after = await reloaded(host.id);
    expect([after.token, after.host?.token.deviceId]).toEqual([TOKEN_B, "device-2"]);
    expect(tokenSecret(host.id)).toContain(TOKEN_B);
  });

  it("keeps a Host it could not forget, to be forgotten again", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    secrets.faults.fail("delete");

    const error = await failure(hosts.forget(host.id));
    expect(error).toMatchObject({ kind: "storage", outcome: "unchanged" });
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("held");
    expect((await loaded()).snapshot().hosts).toHaveLength(1);

    await hosts.forget(host.id);
    expect(secrets.values.size).toBe(0);
  });

  it("goes on forgetting when a removal that reported failure did remove the secret", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    secrets.faults.fail("delete", 1, { done: true, outcome: "unknown" });

    await hosts.forget(host.id);
    expect(hosts.snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
  });

  it("shows a token whose removal cannot be told as unknown, never as held", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    secrets.faults.fail("delete", 1, { done: true, outcome: "unknown" });
    // The refresh's check passes; reading back after the removal fails.
    secrets.faults.fail("persistenceOf", 1, { skip: 1 });

    const error = await failure(hosts.forget(host.id));
    expect(error.outcome).toBe("unknown");
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("unknown");

    // Reloaded, it is known again: gone.
    const after = await reloaded(host.id);
    expect(after.host?.token.state).toBe("none");
  });

  it("says a forget is partial when its token went and its pairing key stayed", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await hosts.storePairing(host.id, pairing(host));
    secrets.faults.fail("delete", 1, { skip: 1 }); // The token's removal passes; the key's fails.

    const error = await failure(hosts.forget(host.id));
    expect(error.outcome).toBe("partial");
    expect(error.message).toMatch(/token was removed/);
    expect(hosts.snapshot().hosts[0]).toMatchObject({ token: { state: "none" }, pairing: "kept" });
    expect((await reloaded(host.id)).host).toMatchObject({ token: { state: "none" }, pairing: "kept" });
  });

  it("says a forget is partial when the secrets went but the record stayed", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set");

    expect(await failure(hosts.forget(host.id))).toMatchObject({ kind: "storage", outcome: "partial" });
    expect(secrets.values.size).toBe(0);
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("none");

    const reloaded = await loaded();
    expect(reloaded.snapshot().hosts[0]?.token.state).toBe("none");
    await reloaded.forget(host.id);
    expect(reloaded.snapshot().hosts).toEqual([]);
  });

  it("keeps a token only for the address and pinned key it was asked for over, as the record has them now", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmTarget(found("https://192.168.1.20:8091", HOST_A, "k".repeat(43)));
    const given = { ...token(TOKEN_A, HOST_A), address: "https://192.168.1.20:8091", pin: "k".repeat(43) };

    for (const elsewhere of [
      { address: "https://192.168.1.30:8091" },
      { pin: "o".repeat(43) },
      { pin: null },
    ]) {
      expect((await failure(hosts.storeToken(host.id, { ...given, ...elsewhere }))).kind).toBe("target_changed");
    }
    expect(secrets.values.size).toBe(0);
    expect((await hosts.storeToken(host.id, given)).token.state).toBe("held");
  });

  it("keeps a pairing with what its request was made to, how its token is to be kept, and when it ends", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmTarget(found("https://192.168.1.20:8091", HOST_A, "k".repeat(43)));
    await hosts.storePairing(host.id, { ...pairing(host, "r9", "remembered"), expiresAt: 1_234 });

    const kept = await (await loaded()).pairing(host.id);
    expect(kept).toMatchObject({
      requestId: "r9",
      address: "https://192.168.1.20:8091",
      hostId: HOST_A,
      pin: "k".repeat(43),
      persistence: "remembered",
      expiresAt: 1_234,
    });
    expect(kept?.deviceKey.reveal()).toBe(KEY);
    expect([...secrets.values.values()][0]?.persistence).toBe("remembered");
  });

  it("keeps a pairing request only while the record is the target it was made to", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);

    for (const elsewhere of [
      { address: "http://127.0.0.1:9000" },
      { hostId: HOST_B },
      { pin: "k".repeat(43) },
    ]) {
      const error = await failure(hosts.storePairing(host.id, { ...pairing(host), ...elsewhere }));
      expect(error.kind).toBe("target_changed");
    }
    expect(hosts.snapshot().hosts[0]?.pairing).toBe("none");
  });

  it("never reads a kept pairing back as the record's when the record became another target", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "https://192.168.1.20:8091", HOST_A, TOKEN_A);
    await hosts.storePairing(host.id, pairing(host));

    // The same address, another Host identity confirmed there: the kept request is not its.
    await hosts.confirmTarget(found(host.address, HOST_B));
    expect((await failure(hosts.pairing(host.id))).kind).toBe("target_changed");

    // The same identity over a connection pinned to a key: refused too.
    await hosts.confirmTarget(found(host.address, HOST_A, "k".repeat(43)));
    expect((await failure(hosts.pairing(host.id))).kind).toBe("target_changed");

    // As it was made to: read back.
    await hosts.confirmTarget(found(host.address, HOST_A));
    expect((await hosts.pairing(host.id))?.hostId).toBe(HOST_A);
  });

  it("clears only the token that was refused, never one stored since", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await keep(hosts, host.id, token(TOKEN_B, HOST_A));

    const kept = await hosts.clearToken(host.id, new DeviceToken(TOKEN_A));
    expect(kept.token.state).toBe("held");
    expect((await hosts.token(host.id))?.reveal()).toBe(TOKEN_B);
    expect((await hosts.clearToken(host.id, new DeviceToken(TOKEN_B))).token.state).toBe("none");
  });

  it("says a cleared token is gone even when its record could not follow", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set");

    expect((await failure(hosts.clearToken(host.id))).outcome).toBe("partial");
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("none");
    expect((await reloaded(host.id)).host?.token.state).toBe("none");
  });

  it("fails loading as it fails, and refuses changes until a load succeeds", async () => {
    records.faults.fail("get");
    const hosts = registry();
    expect((await failure(hosts.load())).storage).toBe("read_failed");
    expect(hosts.snapshot()).toMatchObject({ state: "failed", failure: "read_failed" });
    expect((await failure(hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" }))).kind).toBe("not_ready");

    records.values.set("alphaavatar.hosts", "{not json");
    expect((await failure(registry().load())).storage).toBe("corrupt");
    records.values.set("alphaavatar.hosts", JSON.stringify({ version: 2, hosts: [] }));
    expect((await failure(registry().load())).storage).toBe("corrupt");
  });
});

describe("loading", () => {
  it("removes secrets no saved Host refers to, and keeps those it does", async () => {
    const hosts = await loaded();
    const kept = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    // Left by a crash, or by an app removed and installed again.
    await secrets.set("alphaavatar.token.id-gone.1", "{}", "remembered");
    await secrets.set("alphaavatar.pairing.id-gone.1", "{}", "remembered");
    await secrets.set(`alphaavatar.pairing.${kept.id}.1`, "{}", "remembered"); // No pairing recorded.
    await secrets.set(`alphaavatar.token.${kept.id}.old`, "{}", "remembered"); // Not the one in use.
    await secrets.set("someone.elses", "kept", "remembered");

    await loaded();
    expect([...secrets.values.keys()].sort()).toEqual([...tokenNames(kept.id), "someone.elses"]);
    expect(tokenSecret(kept.id)).toContain(TOKEN_A);
  });

  it("shows a token it could not check as unknown, and still loads", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    secrets.faults.fail("persistenceOf");

    const next = await loaded();
    expect(next.snapshot().hosts[0]?.token).toMatchObject({ state: "unknown", persistence: null });
    expect((await next.token(host.id))?.reveal()).toBe(TOKEN_A);
  });
});
