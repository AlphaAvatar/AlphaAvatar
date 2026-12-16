/**
 * The saved Hosts: records apart from secrets, a credential bound to its Host identity (not to
 * an address), pairing stages kept before anything is sent, forget, registries in two tabs,
 * failures that change nothing, part of it or an unknown amount, and reloads after each. Every
 * credential and identity key here is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import type { NetworkKind } from "../../src/platform/network";
import { runtimeLock, type StorageLock } from "../../src/platform/storage/lock";
import { DeviceCredential } from "../../src/protocol";
import {
  HostRegistry,
  HostRegistryError,
  type ConfirmedIdentity,
  type HostEntry,
  type PairingInput,
} from "../../src/services/hosts/host-registry";
import { hostViews } from "../../src/services/hosts/host-views";
import { settle } from "../support/clock";
import { FakeIdentity } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const CRED_A = "synthetic-credential-of-host-a-0123456789";
const CRED_B = "synthetic-credential-of-host-b-0123456789";
const ID_A = new FakeIdentity();
const ID_B = new FakeIdentity();
const HOST_A = ID_A.hostId;
const CODE = "SYNTHETIC-CODE";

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

/**
 * What a check found over the route `address`, as pairing records it: the Host identity, how
 * the connection was trusted (plain HTTP on loopback, else the system's, unless a key was
 * pinned), and what its document lists (by default, that route and the key pinned). Made for
 * no saved record unless `record` is given; over a route given here (as pairing's) unless
 * `manual` is false (as supervision's).
 */
function found(
  address: string,
  identity: FakeIdentity,
  {
    pin = null as string | null,
    sequence = 1,
    record = null as string | null,
    manual = true,
    routes = [address] as string[],
    keys = null as string[] | null,
    network = null as NetworkKind | null,
  } = {},
): ConfirmedIdentity {
  const kind = pin !== null ? "pinned" : address.startsWith("http://") ? "loopback" : "system";
  const { hostId, identityKey, fingerprint } = identity;
  return {
    address,
    manual,
    record,
    identity: { hostId, identityKey, fingerprint, sequence },
    trust: { kind, pins: pin === null ? [] : [pin] },
    listed: { routes, tlsSpki: keys ?? (pin === null ? [] : [pin]) },
    network,
  };
}

/** A pairing as this device begins it, with credential `value`. */
function pairing(value: string, requestId = "request-0000000000001", persistence: PairingInput["persistence"] = "session"): PairingInput {
  return {
    requestId,
    credential: new DeviceCredential(value),
    kind: "invitation",
    code: CODE,
    deviceName: "Synthetic phone",
    scopes: ["manage"],
    persistence,
    expiresAt: null,
  };
}

/** A Host saved, its identity confirmed and its credential confirmed, as pairing leaves it. */
async function paired(hosts: HostRegistry, address: string, identity: FakeIdentity, value: string, requestId = "request-0000000000001") {
  const begun = await hosts.beginPairing({ ...found(address, identity), name: `Host at ${address}` }, pairing(value, requestId));
  return hosts.advance(begun.id, requestId, { stage: "confirmed", deviceId: "device-1", scopes: ["manage"] });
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

/** The names of a Host's credential secrets in the store. */
function credentialNames(id: string): string[] {
  return [...secrets.values.keys()].filter((name) => name.startsWith(`alphaavatar.credential.${id}.`));
}

/** The Host's one credential secret, as stored. */
function credentialSecret(id: string): string {
  const names = credentialNames(id);
  expect(names).toHaveLength(1);
  return secrets.values.get(names[0]!)!.value;
}

const reveal = async (hosts: HostRegistry, id: string) => (await hosts.credential(id))?.credential.reveal() ?? null;

/** What a fresh registry reads: the credential and its stage always belong together. */
async function reloaded(id: string) {
  const hosts = await loaded();
  const host = hosts.snapshot().hosts.find((saved) => saved.id === id);
  return { host, credential: await reveal(hosts, id).catch(() => null) };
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
    expect(added.credential).toMatchObject({ state: "none", stage: null });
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
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    const refused = await failure(hosts.beginPairing(found("http://127.0.0.1:8091", ID_A), pairing(CRED_B, "request-0000000000002")));

    const printed = [everythingPrinted(hosts), refused.message, String(await hosts.credential(host.id))].join("\n");
    expect(printed).not.toContain(CRED_A);
    expect(printed).not.toContain(CRED_B);
    expect(printed).not.toContain(CODE);
    // Where they are: the secret store alone, the credential with what its request is made of.
    expect(credentialSecret(host.id)).toContain(CRED_A);
    expect(credentialSecret(host.id)).toContain(CODE);
  });

  it("stay with their Host: one Host's credential is never another's", async () => {
    const hosts = await loaded();
    const a = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    const b = await paired(hosts, "http://127.0.0.1:8092", ID_B, CRED_B, "request-0000000000002");

    expect(await reveal(hosts, a.id)).toBe(CRED_A);
    expect(await reveal(hosts, b.id)).toBe(CRED_B);

    await hosts.forget(a.id);
    expect(await reveal(hosts, b.id)).toBe(CRED_B);
    expect([...secrets.values.keys()]).toEqual(credentialNames(b.id));
  });

  it("are kept for this browser session unless the user chose to be remembered", async () => {
    const hosts = await loaded();
    const session = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    const remembered = await hosts.beginPairing(
      { ...found("http://127.0.0.1:8092", ID_B), name: "Remembered" },
      pairing(CRED_B, "request-0000000000002", "remembered"),
    );

    expect(session.credential.persistence).toBe("session");
    secrets.endSession();
    const next = await loaded();

    const [first, second] = next.snapshot().hosts;
    expect(first?.credential).toMatchObject({ state: "none", stage: null, persistence: null, generation: null });
    expect(second?.credential).toMatchObject({ state: "pairing", stage: "unsent", persistence: "remembered" });
    expect(await reveal(next, remembered.id)).toBe(CRED_B);
  });

  it("are all remembered where the platform keeps them one way (the Keychain)", async () => {
    const keychain = new MemorySecrets(["remembered"]);
    const hosts = await loaded(keychain);
    const begun = await hosts.beginPairing({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" }, pairing(CRED_A, undefined, "session"));
    expect(begun.credential.persistence).toBe("remembered");
  });

  it("are kept, with the identity, before any request carries them: unsent, then as far as pairing went", async () => {
    const hosts = await loaded();
    const begun = await hosts.beginPairing({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" }, { ...pairing(CRED_A), expiresAt: 1_234 });
    expect(begun).toMatchObject({
      identity: { state: "confirmed", hostId: HOST_A, identityKey: ID_A.identityKey, fingerprint: ID_A.fingerprint },
      credential: { state: "pairing", stage: "unsent", requestId: "request-0000000000001", expiresAt: 1_234 },
    });
    const kept = await (await loaded()).credential(begun.id);
    expect(kept).toMatchObject({ stage: "unsent", requestId: "request-0000000000001", code: CODE, deviceName: "Synthetic phone", hostId: HOST_A });

    for (const stage of ["sent", "approved"] as const) {
      expect((await hosts.advance(begun.id, "request-0000000000001", { stage, deviceId: stage === "approved" ? "device-1" : null })).credential.stage).toBe(stage);
    }
    const approved = (await loaded()).snapshot().hosts[0]!;
    expect(approved.credential).toMatchObject({ state: "pairing", stage: "approved", deviceId: "device-1", expiresAt: null });
    const confirmed = await hosts.advance(begun.id, "request-0000000000001", { stage: "confirmed" });
    expect(confirmed.credential).toMatchObject({ state: "held", stage: "confirmed", deviceId: "device-1" });
  });

  it("replace an unfinished pairing whole; one past approval is never replaced", async () => {
    const hosts = await loaded();
    const target = { ...found("http://127.0.0.1:8091", ID_A), name: "Mac" };
    const first = await hosts.beginPairing(target, pairing(CRED_A));
    await hosts.advance(first.id, "request-0000000000001", { stage: "sent" });
    const second = await hosts.beginPairing(target, pairing(CRED_B, "request-0000000000002"));
    expect(second.credential).toMatchObject({ stage: "unsent", requestId: "request-0000000000002" });
    expect(credentialSecret(first.id)).toContain(CRED_B); // The first's secret went with it.

    await hosts.advance(second.id, "request-0000000000002", { stage: "approved", deviceId: "device-2" });
    expect((await failure(hosts.beginPairing(target, pairing(CRED_A, "request-0000000000003")))).kind).toBe("paired");
    expect(await reveal(hosts, second.id)).toBe(CRED_B);
  });

  it("move only the pairing they were made for: a request replaced since is not advanced", async () => {
    const hosts = await loaded();
    const target = { ...found("http://127.0.0.1:8091", ID_A), name: "Mac" };
    const begun = await hosts.beginPairing(target, pairing(CRED_A));
    await hosts.beginPairing(target, pairing(CRED_B, "request-0000000000002"));

    expect((await failure(hosts.advance(begun.id, "request-0000000000001", { stage: "sent" }))).kind).toBe("superseded");
    expect(hosts.snapshot().hosts[0]?.credential.stage).toBe("unsent");
    const written = records.writes;
    await hosts.advance(begun.id, "request-0000000000002", { stage: "unsent" }); // Nothing changed: nothing written.
    expect(records.writes).toBe(written);
  });

  it("go only to the identity they were made for, never another identity's at the record", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);

    // Another identity at the address: another Host, refused as such, nothing changed; checked
    // for this very record too.
    expect((await failure(hosts.confirmIdentity(found(host.address!, ID_B)))).kind).toBe("identity_changed");
    expect((await failure(hosts.confirmIdentity(found(host.address!, ID_B, { record: host.id })))).kind).toBe("identity_changed");
    expect((await failure(hosts.beginPairing(found(host.address!, ID_B, { record: host.id }), pairing(CRED_B, "request-0000000000002")))).kind).toBe("identity_changed");
    expect(hosts.snapshot().hosts[0]?.identity.identityKey).toBe(ID_A.identityKey);
    expect((await failure(hosts.beginPairing(found(host.address!, ID_B), pairing(CRED_B, "request-0000000000002")))).kind).toBe("identity_changed");
    expect(await reveal(hosts, host.id)).toBe(CRED_A);

    // A record whose identity changed under it (an earlier build, a hand-edited store) gives none.
    const stored = JSON.parse(records.values.get("alphaavatar.hosts")!);
    stored.hosts[0].identity.identityKey = ID_B.identityKey;
    records.values.set("alphaavatar.hosts", JSON.stringify(stored));
    expect((await failure((await loaded()).credential(host.id))).kind).toBe("identity_changed");
  });
});

describe("another route", () => {
  let hosts: HostRegistry;
  let host: HostEntry;

  beforeEach(async () => {
    hosts = await loaded();
    host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
  });

  it("keeps the identity and the credential, which go where the identity proves itself; each route has its own trust", async () => {
    const added = await hosts.addRoute(host.id, "http://127.0.0.1:9000");
    expect(added.identity).toMatchObject({ state: "confirmed", hostId: HOST_A });
    expect(added.credential).toMatchObject({ state: "held", stage: "confirmed" });
    expect(added.routes.map(({ address, trust }) => [address, trust?.kind ?? null])).toEqual([
      ["http://127.0.0.1:8091", "loopback"],
      ["http://127.0.0.1:9000", null],
    ]);

    const routes = ["http://127.0.0.1:8091", "http://127.0.0.1:9000"];
    const confirmed = await hosts.confirmIdentity(found("http://127.0.0.1:9000", ID_A, { record: host.id, manual: false, routes }));
    expect(confirmed.routes.map((route) => route.trust?.kind)).toEqual(["loopback", "loopback"]);
    expect(await reveal(hosts, host.id)).toBe(CRED_A);
  });

  it("is refused when another saved Host has it as a route given here; never the last removed", async () => {
    await hosts.add({ name: "Other", address: "http://127.0.0.1:9000" });
    expect((await failure(hosts.addRoute(host.id, "http://127.0.0.1:9000/"))).kind).toBe("exists");
    expect((await failure(hosts.removeRoute(host.id, "http://127.0.0.1:8091"))).kind).toBe("invalid");
    expect(hosts.snapshot().hosts.find((saved) => saved.id === host.id)?.routes).toHaveLength(1);
  });

  it("is followed by a check made for no record that finds this identity elsewhere", async () => {
    const elsewhere = await hosts.confirmIdentity({ ...found("http://127.0.0.1:9100", ID_A, { network: "wifi" }), name: "Found" });
    expect(elsewhere.id).toBe(host.id); // The identity's record, with the route it was found over.
    expect(elsewhere.routes.map((route) => [route.address, route.source])).toEqual([
      ["http://127.0.0.1:8091", "manual"],
      ["http://127.0.0.1:9100", "manual"],
    ]);
    expect(elsewhere.preferred).toEqual({ wifi: "http://127.0.0.1:9100" });
    expect(elsewhere.credential.state).toBe("held");
  });
});

describe("the routes and keys a Host's document lists", () => {
  const LAN = "https://192.168.1.20:8091";
  const REMOTE = "https://host.example";
  const OWN = "o".repeat(43);
  const PROXY = "p".repeat(43);

  it("are the Host's: added, and dropped once a newer document no longer lists them; those given here stay", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(LAN, ID_A, { pin: OWN, routes: [LAN, REMOTE], keys: [OWN, PROXY] }), name: "Mac" });
    expect(host.routes.map((route) => [route.address, route.source])).toEqual([
      [LAN, "manual"],
      [REMOTE, "host"],
    ]);

    // A newer document over the remote route lists another LAN address: the old one, given
    // here, stays; the new one is the Host's.
    const moved = "https://192.168.1.30:8091";
    const later = found(REMOTE, ID_A, { record: host.id, manual: false, sequence: 2, routes: [moved, REMOTE], keys: [OWN, PROXY] });
    const next = await hosts.confirmIdentity({ ...later, trust: { kind: "system", pins: [] } });
    expect(next.routes.map((route) => [route.address, route.source])).toEqual([
      [LAN, "manual"],
      [REMOTE, "host"],
      [moved, "host"],
    ]);

    // Then one without the remote route: it goes, at once, whatever it was trusted by.
    const latest = found(LAN, ID_A, { pin: OWN, record: host.id, manual: false, sequence: 3, routes: [moved], keys: [OWN] });
    expect((await hosts.confirmIdentity(latest)).routes.map((route) => route.address)).toEqual([LAN, moved]);
  });

  it("drop the Host's last route when its newer document withdraws it, leaving the Host with none", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(LAN, ID_A, { pin: OWN, routes: [LAN, REMOTE], keys: [OWN, PROXY], network: "wifi" }), name: "Mac" });
    await hosts.removeRoute(host.id, LAN); // Given here: removed here.
    const over = found(REMOTE, ID_A, { record: host.id, manual: false, sequence: 2, routes: [], keys: [OWN, PROXY], network: "cellular" });
    const after = await hosts.confirmIdentity({ ...over, trust: { kind: "system", pins: [] } });

    expect(after).toMatchObject({ routes: [], preferred: {}, address: null, identity: { sequence: 2 } });
    expect((await loaded()).snapshot().hosts[0]).toMatchObject({ routes: [], address: null });
  });

  it("unpin every route held to a key a newer document no longer lists, and refuse an older document", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(LAN, ID_A, { pin: OWN, routes: [LAN, REMOTE], keys: [OWN, PROXY] }), name: "Mac" });
    const proxied = found(REMOTE, ID_A, { pin: PROXY, record: host.id, manual: false, routes: [LAN, REMOTE], keys: [OWN, PROXY] });
    expect((await hosts.confirmIdentity(proxied)).routes.map((route) => route.trust?.pins)).toEqual([[OWN], [PROXY]]);

    // The proxy's key withdrawn (sequence 2), read over the LAN route: the remote route is held
    // to no key any more, and its next connection proves itself again.
    const withdrawn = found(LAN, ID_A, { pin: OWN, record: host.id, manual: false, sequence: 2, routes: [LAN, REMOTE], keys: [OWN] });
    const after = await hosts.confirmIdentity(withdrawn);
    expect(after.routes.map((route) => [route.address, route.trust?.pins ?? null])).toEqual([
      [LAN, [OWN]],
      [REMOTE, null],
    ]);
    // The document that still listed it is older now: a replay.
    expect((await failure(hosts.confirmIdentity({ ...proxied, identity: { ...proxied.identity, sequence: 1 } }))).kind).toBe("replayed");
  });

  it("prefer the route taken on each network; a route removed is preferred no more", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(LAN, ID_A, { pin: OWN, routes: [LAN, REMOTE], keys: [OWN, PROXY], network: "wifi" }), name: "Mac" });
    const away = found(REMOTE, ID_A, { record: host.id, manual: false, routes: [LAN, REMOTE], keys: [OWN, PROXY], network: "cellular" });
    const both = await hosts.confirmIdentity({ ...away, trust: { kind: "system", pins: [] } });
    expect(both.preferred).toEqual({ wifi: LAN, cellular: REMOTE });

    const written = records.writes;
    await hosts.confirmIdentity({ ...away, trust: { kind: "system", pins: [] } }); // Nothing new.
    expect(records.writes).toBe(written);
    expect((await hosts.removeRoute(host.id, REMOTE)).preferred).toEqual({ wifi: LAN });
  });

  it("never name a Host by a route only a document lists: another identity there is a Host of its own", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(LAN, ID_A, { pin: OWN, routes: [LAN, REMOTE], keys: [OWN, PROXY] }), name: "Mac" });
    expect(await hosts.recordAt(REMOTE)).toBeNull();
    expect(await hosts.recordAt(LAN)).toBe(host.id);

    // Another Host reached at the remote address, its route now (an address reassigned).
    const other = await hosts.confirmIdentity({ ...found(REMOTE, ID_B), name: "Other" });
    expect(other.id).not.toBe(host.id);
    expect(other.routes.map((route) => [route.address, route.source])).toEqual([[REMOTE, "manual"]]);
    expect(await reveal(hosts, host.id)).toBeNull(); // Nothing of the first moved to it.
  });
});

describe("a document followed where no saved route reached the Host (KD-63)", () => {
  const OLD = "https://192.168.1.20:8092";
  const MOVED = "https://192.168.1.31:8092";
  const RELAY = `https://relay.example.org/v1/hosts/${"a".repeat(32)}`;
  const OWN = "o".repeat(43);
  const NEW = "n".repeat(43);

  it("takes its routes and keys as the Host's, newer or the same, none trusted or preferred by it", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(OLD, ID_A, { pin: OWN, manual: false, routes: [OLD, RELAY], keys: [OWN], network: "wifi" }), name: "Mac" });
    expect(host.routes.map((route) => route.address)).toEqual([OLD, RELAY]);
    expect(host.preferred).toEqual({ wifi: OLD });

    // The relay's copy (or an address announced here) says the Host moved, with a new key.
    const moved = await hosts.followDocument({ record: host.id, identity: { identityKey: ID_A.identityKey, sequence: 2 }, listed: { routes: [MOVED, RELAY], tlsSpki: [NEW] } });
    expect(moved.routes.map((route) => [route.address, route.source, route.trust])).toEqual([
      [RELAY, "host", null],
      [MOVED, "host", null],
    ]);
    expect(moved.preferred).toEqual({}); // The old route preferred is gone; none preferred by this
    expect(moved.identity).toMatchObject({ sequence: 2, fingerprint: ID_A.fingerprint });
    expect(moved.relayAllowed).toBe(false); // Following routes allows no relay

    const written = records.writes;
    await hosts.followDocument({ record: host.id, identity: { identityKey: ID_A.identityKey, sequence: 2 }, listed: { routes: [MOVED, RELAY], tlsSpki: [NEW] } });
    expect(records.writes).toBe(written); // Nothing new: nothing written
  });

  it("refuses another identity's, an older one, and this computer's Host", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found(OLD, ID_A, { pin: OWN, routes: [OLD], keys: [OWN], sequence: 3 }), name: "Mac" });
    const listed = { routes: [MOVED], tlsSpki: [NEW] };
    expect((await failure(hosts.followDocument({ record: host.id, identity: { identityKey: ID_B.identityKey, sequence: 9 }, listed }))).kind).toBe("identity_changed");
    expect((await failure(hosts.followDocument({ record: host.id, identity: { identityKey: ID_A.identityKey, sequence: 2 }, listed }))).kind).toBe("replayed");
    expect((await loaded()).snapshot().hosts[0]!.routes.map((route) => route.address)).toEqual([OLD]);

    const local = await hosts.saveLocal({ name: "This Mac", identity: { hostId: ID_B.hostId, identityKey: ID_B.identityKey, fingerprint: ID_B.fingerprint, sequence: 1 } });
    expect((await failure(hosts.followDocument({ record: local.id, identity: { identityKey: ID_B.identityKey, sequence: 2 }, listed }))).kind).toBe("invalid");
  });
});

describe("connecting through the Host's relay (KD-63)", () => {
  it("is never allowed until this device allows it; then kept, and withdrawn here, for that Host only", async () => {
    const hosts = await loaded();
    const a = await paired(hosts, "https://a.example", ID_A, CRED_A);
    const b = await paired(hosts, "https://b.example", ID_B, CRED_B, "request-0000000000002");
    expect([a.relayAllowed, b.relayAllowed, a.relayChangedAt, b.relayChangedAt]).toEqual([false, false, null, null]);

    // When the choice was saved here: its own time, not another fact's (the record's updatedAt
    // moves with any change).
    expect(await hosts.allowRelay(a.id, true)).toMatchObject({ relayAllowed: true, relayChangedAt: "2026-11-30T12:00:00.000Z" });
    const again = await loaded();
    expect(again.snapshot().hosts.map((host) => [host.id, host.relayAllowed, host.relayChangedAt])).toEqual([
      [a.id, true, "2026-11-30T12:00:00.000Z"],
      [b.id, false, null],
    ]);
    expect(await reveal(again, a.id)).toBe(CRED_A); // Its credential as it was

    const written = records.writes;
    await again.allowRelay(a.id, true); // Already: nothing written, its time as it was
    expect(records.writes).toBe(written);
    await again.rename(a.id, "Renamed"); // Another change: the choice's time stays
    expect(again.snapshot().hosts.find((host) => host.id === a.id)!.relayChangedAt).toBe("2026-11-30T12:00:00.000Z");
    expect(await again.allowRelay(a.id, false)).toMatchObject({ relayAllowed: false, relayChangedAt: "2026-11-30T12:00:00.000Z" });
    expect((await loaded()).snapshot().hosts.every((host) => !host.relayAllowed)).toBe(true);
  });

  it("reads a record saved before it as not allowed, and refuses it for this computer's Host", async () => {
    const hosts = await loaded();
    const saved = await paired(hosts, "https://a.example", ID_A, CRED_A);
    const stored = JSON.parse(records.values.get("alphaavatar.hosts")!) as { hosts: Record<string, unknown>[] };
    delete stored.hosts[0]!.relayAllowed; // As the build before it wrote it
    delete stored.hosts[0]!.relayChangedAt;
    records.values.set("alphaavatar.hosts", JSON.stringify(stored));
    const earlier = await loaded();
    expect(earlier.snapshot()).toMatchObject({ state: "ready", hosts: [{ id: saved.id, relayAllowed: false, relayChangedAt: null }] });
    expect(await reveal(earlier, saved.id)).toBe(CRED_A);

    const local = await earlier.saveLocal({ name: "This Mac", identity: { hostId: ID_B.hostId, identityKey: ID_B.identityKey, fingerprint: ID_B.fingerprint, sequence: 1 } });
    expect((await failure(earlier.allowRelay(local.id, true))).kind).toBe("invalid");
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
  it("pins keys only for a pinned server, and trusts plain HTTP on loopback only", async () => {
    const hosts = await loaded();
    const remote = found("https://host.example", ID_A);

    for (const trust of [
      { kind: "pinned" as const, pins: [] },
      { kind: "system" as const, pins: ["abc"] },
      { kind: "loopback" as const, pins: [] },
    ]) {
      expect((await failure(hosts.confirmIdentity({ ...remote, trust }))).kind).toBe("invalid");
    }
    // Plain HTTP: trusted only on loopback, and only as loopback; never a name like one.
    expect((await failure(hosts.confirmIdentity(found("http://127.attacker.example:8091", ID_A)))).kind).toBe("invalid");
    const plain = found("http://127.0.0.1:8091", ID_A);
    expect((await failure(hosts.confirmIdentity({ ...plain, trust: { kind: "system", pins: [] } }))).kind).toBe("invalid");
    expect((await failure(hosts.confirmIdentity(found("http://192.0.2.10:8091", ID_A)))).kind).toBe("invalid");
    expect(hosts.snapshot().hosts).toEqual([]);

    const pinned = await hosts.confirmIdentity({ ...remote, trust: { kind: "pinned", pins: ["c3BraS1kaWdlc3Q", "b3RoZXI"] } });
    expect(pinned.routes[0]?.trust?.pins).toEqual(["c3BraS1kaWdlc3Q", "b3RoZXI"]);
  });

  it("records a newer document's sequence, and refuses an older one as replayed", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found("http://127.0.0.1:8091", ID_A, { sequence: 4 }), name: "Mac" });
    expect(host.identity.sequence).toBe(4);
    expect((await hosts.confirmIdentity(found(host.address!, ID_A, { sequence: 6, record: host.id }))).identity.sequence).toBe(6);

    const error = await failure(hosts.confirmIdentity(found(host.address!, ID_A, { sequence: 5, record: host.id })));
    expect(error.kind).toBe("replayed");
    expect((await loaded()).snapshot().hosts[0]?.identity.sequence).toBe(6);
  });

  it("writes nothing when nothing changed", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" });
    const written = records.writes;
    await hosts.confirmIdentity(found(host.address!, ID_A, { record: host.id }));
    expect(records.writes).toBe(written);
  });

  it("made for a saved record, goes on it only while storage holds it with that route", async () => {
    const hosts = await loaded();
    const kept = await hosts.add({ name: "Mac", address: "https://192.168.1.20:8091" });
    const forgotten = await hosts.add({ name: "Old", address: "https://192.168.1.21:8091" });
    await hosts.forget(forgotten.id);
    const written = records.writes;

    expect((await failure(hosts.confirmIdentity(found(forgotten.address!, ID_A, { record: forgotten.id })))).kind).toBe("forgotten");
    expect((await failure(hosts.confirmIdentity(found("https://192.168.1.22:8091", ID_A, { record: "never-saved" })))).kind).toBe("not_found");
    await hosts.addRoute(kept.id, "https://192.168.1.30:8091");
    await hosts.removeRoute(kept.id, "https://192.168.1.20:8091");
    expect((await failure(hosts.confirmIdentity(found("https://192.168.1.20:8091", ID_A, { record: kept.id })))).kind).toBe("target_changed");

    // Nothing written but the route changes; no record made for any of them.
    expect(records.writes).toBe(written + 2);
    expect(hosts.snapshot().hosts.map((host) => host.address)).toEqual(["https://192.168.1.30:8091"]);

    const confirmed = await hosts.confirmIdentity(found("https://192.168.1.30:8091", ID_A, { record: kept.id, manual: false }));
    expect(confirmed).toMatchObject({ id: kept.id, identity: { state: "confirmed", hostId: HOST_A } });
  });

  it("is recorded on the record at the address checked, as storage holds it now, in one write", async () => {
    const hosts = await loaded();
    const saved = await hosts.add({ name: "Mac", address: "https://192.168.1.20:8091" });
    const otherTab = await loaded();
    // Another tab points the record elsewhere after this tab's check of the first address.
    await otherTab.addRoute(saved.id, "https://192.168.1.30:8091");
    await otherTab.removeRoute(saved.id, "https://192.168.1.20:8091");
    const written = records.writes;

    const entry = await hosts.confirmIdentity({ ...found("https://192.168.1.20:8091", ID_A, { pin: "k".repeat(43) }), name: "Checked" });
    expect(records.writes).toBe(written + 1);
    expect(entry.id).not.toBe(saved.id); // A record of its own for the address checked.
    expect(entry).toMatchObject({ address: "https://192.168.1.20:8091", name: "Checked", identity: { hostId: HOST_A } });
    const moved = hosts.snapshot().hosts.find((host) => host.id === saved.id);
    expect(moved).toMatchObject({ address: "https://192.168.1.30:8091", identity: { state: "unconfirmed" } });
    expect(moved?.routes).toEqual([{ address: "https://192.168.1.30:8091", source: "manual", trust: null }]);
  });
});

describe("forgetting a Host", () => {
  it("removes its record, credential, identity and trust, and the choice of it", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    await hosts.select(host.id);
    // An earlier credential's secret a failure left behind is the Host's too.
    await secrets.set(`alphaavatar.credential.${host.id}.left-behind`, "{}", "remembered");

    await hosts.forget(host.id);

    expect(hosts.snapshot()).toMatchObject({ hosts: [], selectedId: null });
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
    expect((await failure(hosts.forget(host.id))).kind).toBe("forgotten");
  });

  it("refuses a pairing or its progress arriving after it, so nothing comes back", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    await hosts.forget(host.id);

    expect((await failure(hosts.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_B)))).kind).toBe("forgotten");
    expect((await failure(hosts.advance(host.id, "request-0000000000001", { stage: "confirmed" }))).kind).toBe("forgotten");
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("runs after a credential write already under way, which therefore does not outlive it", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" });

    const release = secrets.faults.hold("set");
    const storing = hosts.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_A));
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
    // Forgetting is local: leaving (revoking this device on the Host) is pairing's, through the
    // management API.
    expect(Object.keys(hosts)).not.toContain("transport");
    expect(HostRegistry.prototype).not.toHaveProperty("revoke");
    expect(HostRegistry.prototype).not.toHaveProperty("stopAvatar");
  });
});

describe("two registries over the same storage (two tabs)", () => {
  it("sharing the lock: a pairing kept late, from an old view, never brings a forgotten Host back", async () => {
    const tabA = await loaded();
    const host = await paired(tabA, "http://127.0.0.1:8091", ID_A, CRED_A);
    const tabB = await loaded();
    expect(tabB.snapshot().hosts[0]?.credential.state).toBe("held");

    await tabA.forget(host.id);
    // Tab B still shows the Host; what it asks for next starts from storage.
    expect(tabB.snapshot().hosts).toHaveLength(1);
    expect((await failure(tabB.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_B)))).kind).toBe("forgotten");
    expect((await failure(tabB.rename(host.id, "Back"))).kind).toBe("forgotten");
    expect(await failure(tabB.credential(host.id))).toMatchObject({ kind: "forgotten" });

    expect(tabB.snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("sharing the lock: a pairing begun in one tab and a forget in the other run one after the other", async () => {
    const tabA = await loaded();
    const host = await tabA.confirmIdentity({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" });
    await tabA.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_A));
    const tabB = await loaded();

    const release = secrets.faults.hold("delete");
    const forgetting = tabA.forget(host.id); // Waits on its secret's removal...
    const storing = tabB.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_B, "request-0000000000002")); // ...and this on the lock.
    release();
    await forgetting;

    expect((await failure(storing)).kind).toBe("forgotten");
    expect(secrets.values.size).toBe(0);
    expect((await loaded()).snapshot().hosts).toEqual([]);
  });

  it("sharing the lock: a rename held at its very write finishes before a forget begins, never after it", async () => {
    const tabA = await loaded();
    const host = await paired(tabA, "http://127.0.0.1:8091", ID_A, CRED_A);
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
    const host = await paired(tabA, "http://127.0.0.1:8091", ID_A, CRED_A);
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

  it("review of 3acfe649, item 3: a disconnect or a forget whose saving cannot be told is said unsettled for that Host, until storage is read again; reading never writes", async () => {
    const hosts = await loaded();
    const saved = await hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 }); // Reading back after the write fails too
    expect((await failure(hosts.setConnected(saved.id, false))).outcome).toBe("unknown");
    expect(hosts.snapshot().hosts[0]?.unsettled).toBe("disconnect");

    // Still unreadable: still unsettled.
    records.faults.fail("get");
    await failure(hosts.reread());
    expect(hosts.snapshot().hosts[0]?.unsettled).toBe("disconnect");

    // Read: what storage holds says what is so, and nothing was written by reading.
    const writes = records.writes;
    await hosts.reread();
    expect(hosts.snapshot().hosts[0]).toMatchObject({ unsettled: null, disconnected: true });
    expect(records.writes).toBe(writes);

    // A forget whose record's removal cannot be told: the record kept here, said unsettled.
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    expect(await failure(hosts.forget(saved.id))).toMatchObject({ outcome: "unknown", stage: "record" });
    expect(hosts.snapshot().hosts[0]?.unsettled).toBe("forget");
    await hosts.reread();
    expect(hosts.snapshot().hosts).toEqual([]); // It was removed
  });

  it("never reports a pairing kept when the secret store fails, and keeps it nowhere else", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" });
    secrets.faults.fail("set");

    const error = await failure(hosts.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_A)));
    expect(error).toMatchObject({ kind: "storage", outcome: "unchanged" });
    expect(hosts.snapshot().hosts[0]?.credential.state).toBe("none");
    expect(everythingPrinted(hosts)).not.toContain(CRED_A);
    expect(secrets.values.size).toBe(0);
  });

  it("keeps the pairing it had when the new one's record cannot be written, and takes the new secret back", async () => {
    const hosts = await loaded();
    const target = { ...found("http://127.0.0.1:8091", ID_A), name: "Mac" };
    const host = await hosts.beginPairing(target, pairing(CRED_A));
    records.faults.fail("set");

    const error = await failure(hosts.beginPairing(target, pairing(CRED_B, "request-0000000000002")));
    expect(error.outcome).toBe("unchanged");
    expect(await reveal(hosts, host.id)).toBe(CRED_A);
    expect(credentialSecret(host.id)).toContain(CRED_A);
    const after = await reloaded(host.id);
    expect([after.credential, after.host?.credential.requestId]).toEqual([CRED_A, "request-0000000000001"]);
  });

  it("never mixes a new credential with the old request when taking the new one back fails too", async () => {
    const hosts = await loaded();
    const target = { ...found("http://127.0.0.1:8091", ID_A), name: "Mac" };
    const host = await hosts.beginPairing(target, pairing(CRED_A));
    records.faults.fail("set");
    secrets.faults.fail("delete");

    const error = await failure(hosts.beginPairing(target, pairing(CRED_B, "request-0000000000002")));
    expect(error.outcome).toBe("unchanged");
    expect(credentialNames(host.id)).toHaveLength(2); // The new one is left, named by nothing.

    const after = await reloaded(host.id);
    expect([after.credential, after.host?.credential.requestId]).toEqual([CRED_A, "request-0000000000001"]);
    expect(credentialSecret(host.id)).toContain(CRED_A); // The load removed the unused one.
  });

  it("says unknown, and sends nothing, when the new pairing's record may or may not be written", async () => {
    const hosts = await loaded();
    const host = await hosts.confirmIdentity({ ...found("http://127.0.0.1:8091", ID_A), name: "Mac" });
    records.faults.fail("set", 1, { done: false, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 }); // Nor can it be read back.

    const error = await failure(hosts.beginPairing(found(host.address!, ID_A, { record: host.id }), pairing(CRED_A)));
    expect(error).toMatchObject({ kind: "storage", outcome: "unknown" });
    expect(error.message).toMatch(/nothing was sent/);
    // Loaded again, it is known: not written, and the unused secret removed.
    const after = await reloaded(host.id);
    expect([after.credential, after.host?.credential.state]).toEqual([null, "none"]);
    expect(secrets.values.size).toBe(0);
  });

  it("keeps the new pairing when its record was written after all", async () => {
    const hosts = await loaded();
    const target = { ...found("http://127.0.0.1:8091", ID_A), name: "Mac" };
    const host = await hosts.beginPairing(target, pairing(CRED_A));
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });

    const kept = await hosts.beginPairing(target, pairing(CRED_B, "request-0000000000002"));
    expect(kept.credential.requestId).toBe("request-0000000000002");
    const after = await reloaded(host.id);
    expect([after.credential, after.host?.credential.requestId]).toEqual([CRED_B, "request-0000000000002"]);
    expect(credentialSecret(host.id)).toContain(CRED_B);
  });

  it("keeps a Host it could not forget, to be forgotten again", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    secrets.faults.fail("delete");

    const error = await failure(hosts.forget(host.id));
    expect(error).toMatchObject({ kind: "storage", outcome: "unchanged", stage: "credential" });
    expect(hosts.snapshot().hosts[0]?.credential.state).toBe("held");
    expect((await loaded()).snapshot().hosts).toHaveLength(1);

    await hosts.forget(host.id);
    expect(secrets.values.size).toBe(0);
  });

  it("goes on forgetting when a removal that reported failure did remove the secret", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    secrets.faults.fail("delete", 1, { done: true, outcome: "unknown" });

    await hosts.forget(host.id);
    expect(hosts.snapshot().hosts).toEqual([]);
    expect(secrets.values.size).toBe(0);
  });

  it("shows a credential whose removal cannot be told as unknown, never as held", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    secrets.faults.fail("delete", 1, { done: true, outcome: "unknown" });
    // The refresh's check passes; reading back after the removal fails.
    secrets.faults.fail("persistenceOf", 1, { skip: 1 });

    const error = await failure(hosts.forget(host.id));
    expect([error.outcome, error.stage]).toEqual(["unknown", "credential"]);
    expect(hosts.snapshot().hosts[0]?.credential.state).toBe("unknown");

    // Reloaded, it is known again: gone.
    const after = await reloaded(host.id);
    expect(after.host?.credential.state).toBe("none");
  });

  it("says a forget is partial when the credential went but the record stayed", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    records.faults.fail("set");

    expect(await failure(hosts.forget(host.id))).toMatchObject({ kind: "storage", outcome: "partial", stage: "record" });
    expect(secrets.values.size).toBe(0);
    expect(hosts.snapshot().hosts[0]?.credential.state).toBe("none");

    const again = await loaded();
    expect(again.snapshot().hosts[0]?.credential.state).toBe("none");
    await again.forget(host.id);
    expect(again.snapshot().hosts).toEqual([]);
  });

  it("says where a forget stopped: the record, its credential removed but whether it went unknown; or, holding none, the record alone", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    expect(await failure(hosts.forget(host.id))).toMatchObject({ kind: "storage", outcome: "unknown", stage: "record" });
    expect(secrets.values.size).toBe(0);

    const plain = await hosts.add({ name: "Lab", address: "http://127.0.0.1:8092" }); // No credential
    records.faults.fail("set");
    expect(await failure(hosts.forget(plain.id))).toMatchObject({ kind: "storage", outcome: "unchanged", stage: "record" });
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    expect(await failure(hosts.forget(plain.id))).toMatchObject({ outcome: "unknown", stage: "record" });
    // Read again, it is gone: what was not known was written.
    await hosts.reread();
    expect(hosts.snapshot().hosts.map((entry) => entry.id)).not.toContain(plain.id);
  });

  it("clears only the credential of the request given, never one kept since", async () => {
    const hosts = await loaded();
    const target = { ...found("http://127.0.0.1:8091", ID_A), name: "Mac" };
    const host = await hosts.beginPairing(target, pairing(CRED_A));
    await hosts.beginPairing(target, pairing(CRED_B, "request-0000000000002"));

    const kept = await hosts.clearCredential(host.id, "request-0000000000001");
    expect(kept.credential.state).toBe("pairing");
    expect(await reveal(hosts, host.id)).toBe(CRED_B);
    expect((await hosts.clearCredential(host.id, "request-0000000000002")).credential.state).toBe("none");
    expect(secrets.values.size).toBe(0);
    // The identity stays: a Host this device knows, not paired.
    expect(hosts.snapshot().hosts[0]?.identity.state).toBe("confirmed");
  });

  it("says a cleared credential is gone even when its record could not follow", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    records.faults.fail("set");

    expect((await failure(hosts.clearCredential(host.id))).outcome).toBe("partial");
    expect(hosts.snapshot().hosts[0]?.credential.state).toBe("none");
    expect((await reloaded(host.id)).host?.credential.state).toBe("none");
  });

  it("fails loading as it fails, and refuses changes until a load succeeds", async () => {
    records.faults.fail("get");
    const hosts = registry();
    expect((await failure(hosts.load())).storage).toBe("read_failed");
    expect(hosts.snapshot()).toMatchObject({ state: "failed", failure: "read_failed" });
    expect((await failure(hosts.add({ name: "Mac", address: "http://127.0.0.1:8091" }))).kind).toBe("not_ready");

    records.values.set("alphaavatar.hosts", "{not json");
    expect((await failure(registry().load())).storage).toBe("corrupt");
    records.values.set("alphaavatar.hosts", JSON.stringify({ version: 4, hosts: [] }));
    expect((await failure(registry().load())).storage).toBe("corrupt");
  });
});

describe("loading", () => {
  it("removes secrets no saved Host refers to, and keeps those it does", async () => {
    const hosts = await loaded();
    const kept = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    // Left by a crash, or by an app removed and installed again.
    await secrets.set("alphaavatar.credential.id-gone.1", "{}", "remembered");
    await secrets.set(`alphaavatar.credential.${kept.id}.old`, "{}", "remembered"); // Not the one in use.
    await secrets.set("someone.elses", "kept", "remembered");

    await loaded();
    expect([...secrets.values.keys()].sort()).toEqual([...credentialNames(kept.id), "someone.elses"]);
    expect(credentialSecret(kept.id)).toContain(CRED_A);
  });

  it("reads an earlier build's list (tokens a Host gave) as none, and removes its secrets", async () => {
    records.values.set(
      "alphaavatar.hosts",
      JSON.stringify({ version: 1, revision: "r", hosts: [{ id: "id-old", name: "Old", address: "http://127.0.0.1:8091" }], selected: "id-old", forgotten: [] }),
    );
    await secrets.set("alphaavatar.token.id-old.1", "{\"token\":\"synthetic-old-token\"}", "remembered");
    await secrets.set("alphaavatar.pairing.id-old.1", "{}", "remembered");
    await secrets.set("someone.elses", "kept", "remembered");

    const hosts = await loaded();
    expect(hosts.snapshot()).toMatchObject({ state: "ready", hosts: [], selectedId: null });
    expect([...secrets.values.keys()]).toEqual(["someone.elses"]);
    await hosts.add({ name: "New", address: "http://127.0.0.1:8092" }); // The next write replaces it.
    expect(JSON.parse(records.values.get("alphaavatar.hosts")!).version).toBe(3);
  });

  it("reads the list before routes (one address per Host) as that address, a route given here, its pairing kept", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "https://192.168.1.20:8091", ID_A, CRED_A);
    await hosts.select(host.id);
    // As the build before routes wrote it: `address` and `transport` in place of the routes.
    const stored = JSON.parse(records.values.get("alphaavatar.hosts")!);
    const { routes, preferred, ...rest } = stored.hosts[0];
    expect(preferred).toEqual({});
    stored.version = 2;
    stored.hosts[0] = { ...rest, address: routes[0].address, transport: routes[0].trust };
    records.values.set("alphaavatar.hosts", JSON.stringify(stored));

    const again = await loaded();
    expect(again.snapshot()).toMatchObject({ selectedId: host.id, hosts: [{ id: host.id, identity: { hostId: HOST_A }, credential: { state: "held" } }] });
    expect(again.snapshot().hosts[0]?.routes).toEqual([{ address: "https://192.168.1.20:8091", source: "manual", trust: routes[0].trust }]);
    expect(await reveal(again, host.id)).toBe(CRED_A);
  });

  it("shows a credential it could not check as unknown, and still loads", async () => {
    const hosts = await loaded();
    const host = await paired(hosts, "http://127.0.0.1:8091", ID_A, CRED_A);
    secrets.faults.fail("persistenceOf");

    const next = await loaded();
    expect(next.snapshot().hosts[0]?.credential).toMatchObject({ state: "unknown", persistence: null });
    expect(await reveal(next, host.id)).toBe(CRED_A);
  });
});
