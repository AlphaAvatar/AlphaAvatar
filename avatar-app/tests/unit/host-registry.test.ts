/**
 * The saved Hosts: records apart from secrets, tokens bound to their Host and address, forget,
 * failures and interleavings. Every credential here is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { DeviceKey, DeviceToken } from "../../src/clients";
import {
  HostRegistry,
  HostRegistryError,
  type HostEntry,
  type TokenInput,
} from "../../src/services/host-registry";
import { hostViews } from "../../src/state/hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const TOKEN_A = "synthetic-token-of-host-a-0123456789";
const TOKEN_B = "synthetic-token-of-host-b-0123456789";
const KEY = "synthetic-pairing-device-key-0123456789";
const HOST_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HOST_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let records: MemoryRecords;
let secrets: MemorySecrets;
let ids: number;

function registry(store: MemorySecrets = secrets): HostRegistry {
  return new HostRegistry({
    records,
    secrets: store,
    newId: () => `host-${(ids += 1)}`,
    now: () => new Date("2026-11-30T12:00:00Z"),
  });
}

async function loaded(store?: MemorySecrets): Promise<HostRegistry> {
  const made = registry(store);
  await made.load();
  return made;
}

function token(value: string, hostId: string, persistence: TokenInput["persistence"] = "session") {
  return { token: new DeviceToken(value), deviceId: `device-of-${hostId.slice(0, 4)}`, scopes: ["manage" as const], hostId, persistence };
}

/** A Host saved, its identity confirmed and its token kept, as pairing will leave it. */
async function paired(hosts: HostRegistry, address: string, hostId: string, value: string) {
  const host = await hosts.add({ name: `Host at ${address}`, address });
  await hosts.confirmIdentity(host.id, { hostId, fingerprint: "79CC-80D5-EC05-CD23" });
  return hosts.storeToken(host.id, token(value, hostId));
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
    await hosts.storePairing(host.id, { deviceKey: new DeviceKey(KEY), requestId: "r1" }, "session");
    const refused = await failure(hosts.storeToken("host-unknown", token(TOKEN_B, HOST_B)));

    const printed = [everythingPrinted(hosts), refused.message, String(await hosts.token(host.id))].join("\n");
    expect(printed).not.toContain(TOKEN_A);
    expect(printed).not.toContain(TOKEN_B);
    expect(printed).not.toContain(KEY);
    // Where they are: the secret store alone.
    expect([...secrets.values.values()].map((kept) => kept.value).join()).toContain(TOKEN_A);
  });

  it("stay with their Host: one Host's token is never another's", async () => {
    const hosts = await loaded();
    const a = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const b = await paired(hosts, "http://127.0.0.1:8092", HOST_B, TOKEN_B);

    expect((await hosts.token(a.id))?.reveal()).toBe(TOKEN_A);
    expect((await hosts.token(b.id))?.reveal()).toBe(TOKEN_B);

    await hosts.forget(a.id);
    expect((await hosts.token(b.id))?.reveal()).toBe(TOKEN_B);
    expect([...secrets.values.keys()]).toEqual([`alphaavatar.token.${b.id}`]);
  });

  it("are kept for this browser session unless the user chose to be remembered", async () => {
    const hosts = await loaded();
    const session = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const remembered = await hosts.add({ name: "Remembered", address: "http://127.0.0.1:8092" });
    await hosts.confirmIdentity(remembered.id, { hostId: HOST_B, fingerprint: "F" });
    await hosts.storeToken(remembered.id, token(TOKEN_B, HOST_B, "remembered"));

    expect(session.token.persistence).toBe("session");
    secrets.endSession();
    const next = await loaded();

    const [first, second] = next.snapshot().hosts;
    expect(first?.token.state).toBe("none");
    expect(second?.token).toMatchObject({ state: "held", persistence: "remembered" });
    expect((await next.token(remembered.id))?.reveal()).toBe(TOKEN_B);
  });

  it("are all remembered where the platform keeps them one way (the Keychain)", async () => {
    const keychain = new MemorySecrets(["remembered"]);
    const hosts = await loaded(keychain);
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmIdentity(host.id, { hostId: HOST_A, fingerprint: "F" });

    const kept = await hosts.storeToken(host.id, token(TOKEN_A, HOST_A, "session"));
    expect(kept.token.persistence).toBe("remembered");
  });

  it("are saved only for the identity confirmed at the current address", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });

    expect((await failure(hosts.storeToken(host.id, token(TOKEN_A, HOST_A)))).kind).toBe("identity_unconfirmed");
    await hosts.confirmIdentity(host.id, { hostId: HOST_A, fingerprint: "F" });
    expect((await failure(hosts.storeToken(host.id, token(TOKEN_B, HOST_B)))).kind).toBe("identity_unconfirmed");
    expect(secrets.values.size).toBe(0);
  });
});

describe("a changed address", () => {
  let hosts: HostRegistry;
  let host: HostEntry;

  beforeEach(async () => {
    hosts = await loaded();
    host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await hosts.setTransportTrust(host.id, { kind: "loopback", spki: null });
  });

  it("withholds the token until the same Host is confirmed there, then lets it follow", async () => {
    const moved = await hosts.changeAddress(host.id, "http://127.0.0.1:9000");
    expect(moved.identity.state).toBe("confirmed_elsewhere");
    expect(moved.token.state).toBe("withheld");
    expect(moved.transport).toBeNull();
    expect(await hosts.token(host.id)).toBeNull();

    const confirmed = await hosts.confirmIdentity(host.id, { hostId: HOST_A, fingerprint: "F" });
    expect(confirmed.token.state).toBe("held");
    expect((await hosts.token(host.id))?.reveal()).toBe(TOKEN_A);
    expect(secrets.values.get(`alphaavatar.token.${host.id}`)?.value).toContain('"address":"http://127.0.0.1:9000"');
  });

  it("never gives the token to another Host identity found there", async () => {
    await hosts.changeAddress(host.id, "http://127.0.0.1:9000");
    const other = await hosts.confirmIdentity(host.id, { hostId: HOST_B, fingerprint: "F" });

    expect(other.token.state).toBe("withheld");
    expect(await hosts.token(host.id)).toBeNull();
    expect(secrets.values.get(`alphaavatar.token.${host.id}`)?.value).toContain('"address":"http://127.0.0.1:8091"');
  });

  it("is refused when another saved Host has it", async () => {
    await hosts.add({ name: "Other", address: "http://127.0.0.1:9000" });
    expect((await failure(hosts.changeAddress(host.id, "http://127.0.0.1:9000/"))).kind).toBe("exists");
  });

  it("leaves a pairing begun at the old address unused", async () => {
    await hosts.storePairing(host.id, { deviceKey: new DeviceKey(KEY), requestId: "r1" }, "session");
    expect((await hosts.pairing(host.id))?.requestId).toBe("r1");

    await hosts.changeAddress(host.id, "http://127.0.0.1:9000");
    expect(await hosts.pairing(host.id)).toBeNull();
  });
});

describe("transport trust", () => {
  it("pins a key only for a pinned endpoint, and trusts plain HTTP on loopback only", async () => {
    const hosts = await loaded();
    const remote = await hosts.add({ name: "Remote", address: "https://host.example" });
    const local = await hosts.add({ name: "Local", address: "http://127.0.0.1:8091" });

    expect((await failure(hosts.setTransportTrust(remote.id, { kind: "pinned", spki: null }))).kind).toBe("invalid");
    expect((await failure(hosts.setTransportTrust(remote.id, { kind: "system", spki: "abc" }))).kind).toBe("invalid");
    expect((await failure(hosts.setTransportTrust(remote.id, { kind: "loopback", spki: null }))).kind).toBe("invalid");

    expect((await hosts.setTransportTrust(remote.id, { kind: "pinned", spki: "c3BraS1kaWdlc3Q=" })).transport?.spki).toBe("c3BraS1kaWdlc3Q=");
    expect((await hosts.setTransportTrust(local.id, { kind: "loopback", spki: null })).transport?.kind).toBe("loopback");
  });
});

describe("forgetting a Host", () => {
  it("removes its record, token, pairing key, identity and trust, and the choice of it", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    await hosts.storePairing(host.id, { deviceKey: new DeviceKey(KEY), requestId: "r1" }, "remembered");
    await hosts.select(host.id);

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

    expect((await failure(hosts.storeToken(host.id, token(TOKEN_B, HOST_A)))).kind).toBe("forgotten");
    expect((await failure(hosts.storePairing(host.id, { deviceKey: new DeviceKey(KEY), requestId: null }, "session"))).kind).toBe("forgotten");
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("runs after a token write already under way, which therefore does not outlive it", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmIdentity(host.id, { hostId: HOST_A, fingerprint: "F" });

    const release = secrets.faults.hold("set");
    const storing = hosts.storeToken(host.id, token(TOKEN_A, HOST_A));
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

    expect(error).toMatchObject({ kind: "storage", storage: "write_failed" });
    expect(hosts.snapshot().hosts).toEqual([]);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("never reports a token saved when the secret store fails, and keeps it nowhere else", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmIdentity(host.id, { hostId: HOST_A, fingerprint: "F" });
    secrets.faults.fail("set");

    const error = await failure(hosts.storeToken(host.id, token(TOKEN_A, HOST_A)));
    expect(error.kind).toBe("storage");
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("none");
    expect(everythingPrinted(hosts)).not.toContain(TOKEN_A);
    expect(secrets.values.size).toBe(0);
  });

  it("takes back a token whose record could not be written", async () => {
    const hosts = await loaded();
    const host = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    await hosts.confirmIdentity(host.id, { hostId: HOST_A, fingerprint: "F" });
    records.faults.fail("set");

    expect((await failure(hosts.storeToken(host.id, token(TOKEN_A, HOST_A)))).kind).toBe("storage");
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts[0]?.token.state).toBe("none");
  });

  it("says so when a token it replaced is gone too", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set");

    const error = await failure(hosts.storeToken(host.id, token(TOKEN_B, HOST_A)));
    expect(error.message).toMatch(/replaced was removed/);
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("none");
    expect((await loaded()).snapshot().hosts[0]?.token.state).toBe("none");
  });

  it("keeps a Host it could not forget, to be forgotten again", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    secrets.faults.fail("delete");

    expect((await failure(hosts.forget(host.id))).kind).toBe("storage");
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("held");
    expect((await loaded()).snapshot().hosts).toHaveLength(1);

    await hosts.forget(host.id);
    expect(secrets.values.size).toBe(0);
  });

  it("says a forget is incomplete when the secrets went but the record stayed", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", HOST_A, TOKEN_A);
    records.faults.fail("set");

    expect((await failure(hosts.forget(host.id))).kind).toBe("incomplete");
    expect(secrets.values.size).toBe(0);
    expect(hosts.snapshot().hosts[0]?.token.state).toBe("none");

    const reloaded = await loaded();
    expect(reloaded.snapshot().hosts[0]?.token.state).toBe("none");
    await reloaded.forget(host.id);
    expect(reloaded.snapshot().hosts).toEqual([]);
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
    await secrets.set("alphaavatar.token.host-gone", "{}", "remembered");
    await secrets.set("alphaavatar.pairing.host-gone", "{}", "remembered");
    await secrets.set(`alphaavatar.pairing.${kept.id}`, "{}", "remembered"); // No pairing recorded.
    await secrets.set("someone.elses", "kept", "remembered");

    await loaded();
    expect([...secrets.values.keys()].sort()).toEqual([`alphaavatar.token.${kept.id}`, "someone.elses"]);
  });
});
