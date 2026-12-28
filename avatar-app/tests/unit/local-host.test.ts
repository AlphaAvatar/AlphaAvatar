/**
 * This computer's Host in the desktop application (log §68.10), on a clock and a network the
 * tests control: found over the application's link and saved with no address, pairing or prompt;
 * found again after the service restarts and when the App opens again; connected beside a
 * remote Host, neither replacing the other; never taking another Host found on this computer for
 * the one saved; never changing the Host the user chose. Every Host, credential and key here is
 * synthetic.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { ConnectionPool } from "../../src/services/hosts/host/connection/connection-pool";
import { HostRegistry, HostRegistryError, type HostEntry, type LocalIdentity } from "../../src/services/hosts/host-registry";
import { LocalHostService } from "../../src/services/hosts/add/this-computer/local-host";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeHost, FakeIdentity, FakeNetwork, counterKey, savePaired, testCrypto } from "../support/fake-hosts";
import { FakeLocalLink, SOCKET } from "../support/local-host";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const AWAY = "http://127.0.0.1:8092";

let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let secrets: MemorySecrets;
let registry: HostRegistry;
let link: FakeLocalLink;
let here: FakeHost;
let lock = 0;
let ids = 0;

async function openRegistry(): Promise<HostRegistry> {
  lock += 1;
  const opened = new HostRegistry({ records, secrets, newId: () => `id-${(ids += 1)}`, now: () => new Date(clock.now()), lock: runtimeLock(`local-${lock}`) });
  await opened.load();
  return opened;
}

/** The App as it opens: its saved Hosts, every connection, and this computer's Host found. */
function open(on: HostRegistry = registry): { pool: ConnectionPool; local: LocalHostService } {
  const pool = new ConnectionPool({ registry: on, transport: network, crypto: testCrypto, newKey: counterKey(), clock, activity: new FakeActivity(), random: () => 1, localHost: link.transport });
  const local = new LocalHostService({ registry: on, link, crypto: testCrypto, clock });
  pool.start();
  local.start();
  return { pool, local };
}

async function run(ms = 0): Promise<void> {
  await clock.advance(ms);
  await settle();
}

const localEntry = (on: HostRegistry = registry): HostEntry | undefined => on.snapshot().hosts.find((host) => host.local);

/** The Host the page shows for review, as the user reviewed it. */
function candidate(local: LocalHostService): LocalIdentity {
  const step = local.snapshot();
  if (step.step !== "changed") throw new Error(`no Host to review: ${step.step}`);
  return step.candidate;
}

/** Another Host answers this computer's socket now; `told`: the application says so. */
function replaced(told = true): FakeHost {
  const other = new FakeHost(new FakeIdentity());
  network.hosts.set(SOCKET, other);
  if (told) link.change(link.state);
  return other;
}

beforeEach(async () => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  registry = await openRegistry();
  link = new FakeLocalLink(network);
  here = new FakeHost(new FakeIdentity());
  network.hosts.set(SOCKET, here);
});

describe("this computer's Host, found by the desktop application", () => {
  it("is saved and chosen with nothing asked of the user, and connected with no credential sent", async () => {
    const { pool, local } = open();
    await run();
    const entry = localEntry()!;
    expect(local.snapshot()).toEqual({ step: "saved", entryId: entry.id });
    expect(entry).toMatchObject({ local: true, name: "Test Mac", address: null, routes: [], identity: { state: "confirmed", hostId: here.identity.hostId } });
    expect(entry.credential.state).toBe("none");
    expect(registry.snapshot().selectedId).toBe(entry.id);

    const view = pool.chosen.snapshot();
    expect(view.link.state).toBe("reachable");
    expect(view.transport).toMatchObject({ value: { state: "this_computer" } });
    expect(view.identity).toMatchObject({ value: { state: "verified" } });
    expect(view.authorization).toMatchObject({ value: { state: "owner" } });
    expect(view.host).toMatchObject({ value: { hostId: here.identity.hostId } });
    expect(network.authenticated()).toEqual([]); // No credential, anywhere
    expect(link.sent()).not.toContain("POST /api/host/challenge"); // No challenge: nothing secret goes
    expect(link.sent().every((sent) => !sent.includes("/pairing"))).toBe(true);
    local.stop();
    await pool.stop();
  });

  it("opened again: the same Host, connected again, nothing saved twice", async () => {
    const first = open();
    await run();
    const saved = localEntry()!;
    first.local.stop();
    await first.pool.stop();
    const writes = records.writes;

    const reopened = await openRegistry();
    const again = open(reopened);
    await run();
    expect(reopened.snapshot().hosts.filter((host) => host.local)).toHaveLength(1);
    expect(localEntry(reopened)!.id).toBe(saved.id);
    expect(records.writes).toBe(writes); // Nothing changed: nothing written
    expect(again.pool.chosen.snapshot().authorization).toMatchObject({ value: { state: "owner" } });
    again.local.stop();
    await again.pool.stop();
  });

  it("the service stopped, started again and restarted: shown, then found again by itself", async () => {
    link.state = { state: "stopped", owned: false, problem: null };
    const { pool, local } = open();
    await run();
    expect(local.snapshot()).toEqual({ step: "service", service: link.state });
    expect(localEntry()).toBeUndefined();

    await local.startService();
    await run();
    expect(link.starts).toBe(1);
    expect(local.snapshot().step).toBe("saved");

    // Restarted (an upgrade, say): the same identity, found again; the connection follows.
    here.startedAt = "2026-12-07T09:00:00Z";
    link.change({ state: "running", owned: true, problem: null });
    await run(31_000);
    expect(local.snapshot().step).toBe("saved");
    expect(registry.snapshot().hosts.filter((host) => host.local)).toHaveLength(1);
    expect(pool.chosen.snapshot().restarts.count).toBeGreaterThan(0);
    local.stop();
    await pool.stop();
  });

  it("another Host on this computer than the one saved is not taken for it, nor connected to", async () => {
    const first = open();
    await run();
    const saved = localEntry()!;
    first.local.stop();
    await first.pool.stop();

    const other = new FakeHost(new FakeIdentity()); // A home made afresh, say
    network.hosts.set(SOCKET, other);
    const reads = () => network.at(SOCKET).filter((request) => request.path === "/api/host/status").length;
    const before = reads();
    const again = open();
    await run(31_000);
    expect(again.local.snapshot()).toMatchObject({ step: "changed", hostId: saved.identity.hostId, candidate: { identityKey: other.identity.identityKey, hostId: other.identity.hostId } });
    expect(localEntry()!.identity.identityKey).toBe(saved.identity.identityKey); // Kept as it was
    expect(again.pool.chosen.snapshot().identity).toMatchObject({ value: { state: "changed" } });
    expect(reads()).toBe(before); // Nothing read from it
    again.local.stop();
    await again.pool.stop();
  });

  it("another Host found here, used only once the user chooses it: the one saved before forgotten here, the new one connected", async () => {
    const first = open();
    await run();
    const saved = localEntry()!;
    first.local.stop();
    await first.pool.stop();
    const other = new FakeHost(new FakeIdentity());
    network.hosts.set(SOCKET, other);

    const again = open();
    await run();
    expect(again.local.snapshot().step).toBe("changed");
    await again.local.useRunning(candidate(again.local));
    await run(31_000);
    const now = localEntry()!;
    expect(now.id).not.toBe(saved.id);
    expect(now.identity.identityKey).toBe(other.identity.identityKey);
    expect(registry.snapshot().hosts).toHaveLength(1);
    expect(registry.snapshot().selectedId).toBe(now.id); // In the place of the one replaced, chosen
    expect(again.local.snapshot()).toEqual({ step: "saved", entryId: now.id });
    expect(again.pool.of(now.id).snapshot().authorization).toMatchObject({ value: { state: "owner" } });
    again.local.stop();
    await again.pool.stop();
  });

  it("replaced in place, its service running throughout: found again as another Host, not connected, the remote choice kept", async () => {
    const away = new FakeHost(new FakeIdentity());
    network.hosts.set(AWAY, away);
    const remote = await savePaired(registry, away, AWAY, "synthetic-credential-for-the-remote-host-012");
    await registry.select(remote.id);
    const { pool, local } = open();
    await run();
    const saved = localEntry()!;
    expect(local.snapshot()).toEqual({ step: "saved", entryId: saved.id });

    const other = new FakeHost(new FakeIdentity());
    network.hosts.set(SOCKET, other); // Another Host answers the same socket; never seen stopped
    link.change(link.state); // The application says the Host running changed (its instance)
    await run();
    expect(local.snapshot()).toMatchObject({ step: "changed", hostId: saved.identity.hostId, candidate: { identityKey: other.identity.identityKey } });
    expect(localEntry()!.identity.identityKey).toBe(saved.identity.identityKey);
    expect(registry.snapshot().selectedId).toBe(remote.id);
    await run(31_000);
    expect(pool.of(saved.id).snapshot().identity).toMatchObject({ value: { state: "changed" } });
    expect(pool.of(remote.id).snapshot().authorization).toMatchObject({ value: { state: "authorized" } });

    await local.useRunning(candidate(local)); // Only now, as the user chose
    await run();
    expect(localEntry()!.identity.identityKey).toBe(other.identity.identityKey);
    expect(registry.snapshot().selectedId).toBe(remote.id); // Still the user's choice
    local.stop();
    await pool.stop();
  });

  it("not changed, nothing is forgotten by using the Host running now", async () => {
    const { pool, local } = open();
    await run();
    const saved = localEntry()!;
    await local.useRunning({ hostId: "another", identityKey: "another-key", fingerprint: "", sequence: 1 });
    expect(localEntry()!.id).toBe(saved.id);
    local.stop();
    await pool.stop();
  });

  it("beside a remote Host the user chose: both connected, the choice kept, one gone leaving the other", async () => {
    const away = new FakeHost(new FakeIdentity());
    network.hosts.set(AWAY, away);
    const remote = await savePaired(registry, away, AWAY, "synthetic-credential-for-the-remote-host-012");
    await registry.select(remote.id);

    const { pool, local } = open();
    await run();
    const mine = localEntry()!;
    expect(registry.snapshot().selectedId).toBe(remote.id); // Found, never chosen over the user's
    expect(pool.of(mine.id).snapshot().authorization).toMatchObject({ value: { state: "owner" } });
    expect(pool.of(remote.id).snapshot().authorization).toMatchObject({ value: { state: "authorized" } });

    network.silent.add(SOCKET); // This computer's Host gone
    await run(120_000);
    expect(pool.of(mine.id).snapshot().link.state).toBe("unreachable");
    expect(pool.of(remote.id).snapshot().link.state).toBe("reachable");
    network.silent.delete(SOCKET);
    network.silent.add(AWAY); // And the other way round
    await run(120_000);
    expect(pool.of(mine.id).snapshot().link.state).toBe("reachable");
    expect(pool.of(remote.id).snapshot().link.state).toBe("unreachable");
    expect(network.authenticated(SOCKET)).toEqual([]);
    local.stop();
    await pool.stop();
  });
});

describe("the registry's record of this computer's Host", () => {
  const identity = (host: FakeHost, sequence = host.sequence) => ({ ...host.identity, sequence });

  it("saved once; a newer document raises its sequence; another identity is refused", async () => {
    const entry = await registry.saveLocal({ name: "Test Mac", identity: identity(here) });
    const writes = records.writes;
    expect((await registry.saveLocal({ name: "Renamed", identity: identity(here) })).id).toBe(entry.id);
    expect(records.writes).toBe(writes);
    const raised = await registry.saveLocal({ name: "Test Mac", identity: identity(here, here.sequence + 3) });
    expect(raised.identity.sequence).toBe(here.sequence + 3);
    await expect(registry.saveLocal({ name: "Test Mac", identity: identity(here, here.sequence) })).rejects.toMatchObject({ kind: "replayed" });
    const other = new FakeHost(new FakeIdentity());
    await expect(registry.saveLocal({ name: "Test Mac", identity: identity(other) })).rejects.toBeInstanceOf(HostRegistryError);
    expect(registry.snapshot().hosts).toHaveLength(1);
  });

  it("a Host paired before is this computer's once found here: one record, its credential kept", async () => {
    network.hosts.set(AWAY, here);
    const paired = await savePaired(registry, here, AWAY, "synthetic-credential-for-this-host-0123456");
    const entry = await registry.saveLocal({ name: "Test Mac", identity: identity(here) });
    expect(entry.id).toBe(paired.id);
    expect(entry.local).toBe(true);
    expect(entry.credential.state).toBe("held");
    expect(registry.snapshot().hosts).toHaveLength(1);
  });

  it("no route and no pairing go on it", async () => {
    await registry.saveLocal({ name: "Test Mac", identity: identity(here) });
    network.hosts.set(AWAY, here);
    await expect(savePaired(registry, here, AWAY, "synthetic-credential-for-this-host-0123456")).rejects.toMatchObject({ kind: "exists" });
    expect(localEntry()!.routes).toEqual([]);
    expect(localEntry()!.credential.state).toBe("none");
  });
});

describe("another Host found here: only the identity the user reviewed is used, the one saved kept until then", () => {
  /** This computer's Host saved (A), beside a remote Host the user chose; then another (B) found. */
  async function reviewing() {
    const away = new FakeHost(new FakeIdentity());
    network.hosts.set(AWAY, away);
    const remote = await savePaired(registry, away, AWAY, "synthetic-credential-for-the-remote-host-012");
    await registry.select(remote.id);
    const opened = open();
    await run();
    const saved = localEntry()!;
    const b = replaced();
    await run();
    const reviewed = candidate(opened.local);
    expect(reviewed.identityKey).toBe(b.identity.identityKey);
    return { ...opened, remote, saved, b, reviewed };
  }

  /** The one saved still A, the user's choice and the remote Host as they were. */
  function keptAsItWas(saved: HostEntry, remote: HostEntry): void {
    expect(localEntry()!).toMatchObject({ id: saved.id, identity: { identityKey: saved.identity.identityKey } });
    expect(registry.snapshot().selectedId).toBe(remote.id);
    expect(registry.snapshot().hosts.map((host) => host.id).sort()).toEqual([remote.id, saved.id].sort());
  }

  it("a third Host found while B is under review: confirming B does nothing; C is the one to review", async () => {
    const { pool, local, remote, saved, reviewed } = await reviewing();
    const c = replaced();
    await run();
    expect(candidate(local).identityKey).toBe(c.identity.identityKey);
    const writes = records.writes;
    await local.useRunning(reviewed); // The page's B, reviewed before C was found
    await run();
    expect(records.writes).toBe(writes);
    keptAsItWas(saved, remote);
    expect(candidate(local).identityKey).toBe(c.identity.identityKey);
    local.stop();
    await pool.stop();
  });

  it("the Host running read again on confirming: another than the one reviewed (no word from the application) is reviewed instead", async () => {
    const { pool, local, remote, saved, reviewed } = await reviewing();
    const c = replaced(false);
    const writes = records.writes;
    await local.useRunning(reviewed);
    expect(records.writes).toBe(writes);
    keptAsItWas(saved, remote);
    expect(candidate(local).identityKey).toBe(c.identity.identityKey);
    local.stop();
    await pool.stop();
  });

  it("C found while the replacement waits for storage: nothing written, A kept, C to review", async () => {
    const { pool, local, remote, saved, b, reviewed } = await reviewing();
    const release = records.faults.hold("get"); // The replacement's read of storage, held
    const using = local.useRunning(reviewed);
    await settle();
    const c = replaced(); // The application says the Host running changed again
    await settle();
    release();
    await using;
    await run();
    keptAsItWas(saved, remote);
    expect(registry.snapshot().hosts.some((host) => host.identity.identityKey === b.identity.identityKey)).toBe(false);
    expect(candidate(local).identityKey).toBe(c.identity.identityKey);
    local.stop();
    await pool.stop();
  });

  it("C found while the replacement is being written: B, as reviewed, saved; C never taken, to review", async () => {
    const { pool, local, remote, saved, b, reviewed } = await reviewing();
    const release = records.faults.hold("set"); // The replacement's write, under way
    const using = local.useRunning(reviewed);
    await settle();
    const c = replaced();
    await settle();
    release();
    await using;
    await run();
    const now = localEntry()!;
    expect(now.identity).toMatchObject({ hostId: b.identity.hostId, identityKey: b.identity.identityKey }); // The one reviewed, not merely another than A
    expect(now.id).not.toBe(saved.id);
    expect(registry.snapshot().hosts.some((host) => host.identity.identityKey === c.identity.identityKey)).toBe(false);
    expect(candidate(local).identityKey).toBe(c.identity.identityKey);
    expect(registry.snapshot().selectedId).toBe(remote.id); // The user's choice kept
    local.stop();
    await pool.stop();
  });

  it("the replacement failing to be written: A kept as it was, the remote Host still connected and chosen", async () => {
    const { pool, local, remote, saved, reviewed } = await reviewing();
    records.faults.fail("set");
    await local.useRunning(reviewed);
    await run(31_000);
    keptAsItWas(saved, remote);
    expect(local.snapshot()).toMatchObject({ step: "unreadable" });
    expect(pool.of(remote.id).snapshot().authorization).toMatchObject({ value: { state: "authorized" } });
    // Asked again, it is found as it runs, B to review: nothing was lost.
    await local.find();
    await run();
    expect(candidate(local).identityKey).toBe(reviewed.identityKey);
    local.stop();
    await pool.stop();
  });

  it("confirmed: B, as reviewed, replaces A in one write; the remote Host stays connected and chosen", async () => {
    const { pool, local, remote, saved, b, reviewed } = await reviewing();
    const writes = records.writes;
    await local.useRunning(reviewed);
    await run(31_000);
    const now = localEntry()!;
    expect(records.writes).toBe(writes + 1); // A replaced and B saved together
    expect(now.identity).toMatchObject({ hostId: b.identity.hostId, identityKey: b.identity.identityKey, fingerprint: reviewed.fingerprint });
    expect(registry.snapshot().hosts.map((host) => host.id).sort()).toEqual([remote.id, now.id].sort());
    expect(registry.snapshot().hosts.some((host) => host.id === saved.id)).toBe(false);
    expect(registry.snapshot().selectedId).toBe(remote.id);
    expect(local.snapshot()).toEqual({ step: "saved", entryId: now.id });
    expect(pool.of(remote.id).snapshot().authorization).toMatchObject({ value: { state: "authorized" } });
    expect(pool.of(now.id).snapshot().authorization).toMatchObject({ value: { state: "owner" } });
    local.stop();
    await pool.stop();
  });
});

describe("confirming another Host: one choice, one write, its outcome said as it is (review of 5b476a87, item 3)", () => {
  async function reviewing() {
    const opened = open();
    await run();
    const saved = localEntry()!;
    const b = replaced();
    await run();
    return { ...opened, saved, b, reviewed: candidate(opened.local) };
  }

  it("Use this Host tapped twice: one replacement, B saved, said so; never \"failed, A kept\"", async () => {
    const { pool, local, b, reviewed } = await reviewing();
    const replacing = jest.spyOn(registry, "replaceLocal");
    const release = records.faults.hold("set"); // The first tap's write, under way
    const first = local.useRunning(reviewed);
    expect(local.snapshot()).toMatchObject({ step: "replacing", candidate: { identityKey: b.identity.identityKey } });
    let secondDone = false;
    const second = local.useRunning(reviewed).then(() => (secondDone = true)); // The second tap: the same choice
    await settle();
    expect(secondDone).toBe(false); // It is the first one's, under way: it ends with it
    release();
    await Promise.all([first, second]);
    await run();
    expect(replacing).toHaveBeenCalledTimes(1);
    const now = localEntry()!;
    expect(now.identity.identityKey).toBe(b.identity.identityKey);
    expect(local.snapshot()).toEqual({ step: "saved", entryId: now.id });
    await local.useRunning(reviewed); // Once more, after: nothing to replace
    expect(replacing).toHaveBeenCalledTimes(1);
    local.stop();
    await pool.stop();
  });

  it("B written, but neither the write nor its reading back answered: not known, never \"A kept\"; read again, B saved; nothing replaced twice", async () => {
    const { pool, local, saved, b, reviewed } = await reviewing();
    const replacing = jest.spyOn(registry, "replaceLocal");
    records.faults.fail("set", 1, { done: true, outcome: "unknown" }); // Written, the answer lost
    records.faults.fail("get", 1, { skip: 1 }); // The replacement's own read passes; reading back fails
    await local.useRunning(reviewed);
    expect(local.snapshot()).toMatchObject({ step: "replace_unknown", candidate: { identityKey: b.identity.identityKey }, replacing: saved.identity.identityKey });
    await local.checkReplacement();
    const now = localEntry()!;
    expect(now.identity.identityKey).toBe(b.identity.identityKey);
    expect(local.snapshot()).toEqual({ step: "saved", entryId: now.id });
    expect(replacing).toHaveBeenCalledTimes(1);
    local.stop();
    await pool.stop();
  });

  it("not written, the answer lost and not read back: not known; read again, A still saved, B to review (the user chooses anew)", async () => {
    const { pool, local, saved, b, reviewed } = await reviewing();
    records.faults.fail("set", 1, { done: false, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    await local.useRunning(reviewed);
    expect(local.snapshot()).toMatchObject({ step: "replace_unknown" });
    records.faults.fail("get", 1); // Reading back fails again: still not known
    await local.checkReplacement();
    expect(local.snapshot()).toMatchObject({ step: "replace_unknown" });
    await local.checkReplacement();
    expect(localEntry()!.identity.identityKey).toBe(saved.identity.identityKey);
    expect(local.snapshot()).toMatchObject({ step: "changed", candidate: { identityKey: b.identity.identityKey } });
    local.stop();
    await pool.stop();
  });
});

describe("this computer's Host disconnected here (review of 79730374, P3)", () => {
  it("is not probed on its own after a restart or a service change; connected again, it is found at once", async () => {
    const first = open();
    await run();
    const entry = localEntry()!;
    await registry.setConnected(entry.id, false);
    first.local.stop();
    await first.pool.stop();

    const asked = () => network.received.filter((request) => request.origin === SOCKET).length;
    const before = asked();
    const next = await openRegistry(); // The App started again
    const again = open(next);
    await run();
    link.change(link.state); // The application says the service changed
    await run(60_000);
    expect(asked()).toBe(before);
    expect(again.local.snapshot()).toEqual({ step: "saved", entryId: entry.id });
    expect(again.pool.of(entry.id).snapshot().supervision).toBe("disconnected");

    await next.setConnected(entry.id, true);
    await run();
    expect(asked()).toBeGreaterThan(before);
    expect(again.pool.of(entry.id).snapshot().supervision).toBe("active");
    again.local.stop();
    await again.pool.stop();
  });

  it("a finding under way when it is disconnected: nothing more is asked, the late answer saves nothing (review of fec75feb, P2)", async () => {
    const first = open();
    await run();
    const entry = localEntry()!;
    const release = network.hold(`${SOCKET}/hello`);
    link.change(link.state); // The application says the service changed: finding again
    await settle();
    const asked = () => network.received.filter((request) => request.origin === SOCKET).length;
    await registry.setConnected(entry.id, false);
    const before = asked();
    const updated = localEntry()!.updatedAt;
    release();
    await run(60_000);
    expect(asked()).toBe(before); // No identity read after the hello
    expect(localEntry()!.updatedAt).toBe(updated); // Nothing saved by the late answer
    expect(first.local.snapshot()).toEqual({ step: "saved", entryId: entry.id });
    first.local.stop();
    await first.pool.stop();
  });
});
