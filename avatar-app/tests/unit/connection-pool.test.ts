/**
 * Every saved Host connected at once (the connection pool), on a clock and a network the tests
 * control: this computer's Host and a remote one both connected, the chosen one only what the
 * managing pages show; one going away and coming back while the other stays; a late answer of
 * the Host left never shown as the chosen one's. Every Host, credential and key is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { ConnectionPool } from "../../src/services/hosts/host/connection/connection-pool";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeHost, FakeIdentity, FakeNetwork, counterKey, savePaired, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HERE = "http://127.0.0.1:8091";
const AWAY = "http://127.0.0.1:8092";

let clock: FakeClock;
let network: FakeNetwork;
let registry: HostRegistry;
let lock = 0;
let local: HostEntry;
let remote: HostEntry;

async function paired(url: string, credential: string): Promise<HostEntry> {
  const host = new FakeHost(new FakeIdentity());
  network.hosts.set(url, host);
  return savePaired(registry, host, url, credential);
}

function pool(): ConnectionPool {
  return new ConnectionPool({ registry, transport: network, crypto: testCrypto, newKey: counterKey(), clock, activity: new FakeActivity(), random: () => 1 });
}

async function run(ms: number): Promise<void> {
  await clock.advance(ms);
  await settle();
}

const state = (connections: ConnectionPool, entry: HostEntry) => connections.of(entry.id).snapshot().link.state;
const reads = (origin: string) => network.authenticated(origin).length;

beforeEach(async () => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  lock += 1;
  let ids = 0;
  registry = new HostRegistry({ records: new MemoryRecords(), secrets: new MemorySecrets(), newId: () => `id-${(ids += 1)}`, now: () => new Date(clock.now()), lock: runtimeLock(`pool-${lock}`) });
  await registry.load();
  local = await paired(HERE, "synthetic-credential-for-this-computer-0123");
  remote = await paired(AWAY, "synthetic-credential-for-the-remote-host-012");
  await registry.select(local.id);
});

describe("every saved Host connected at once", () => {
  it("this computer's Host and a remote one both connected; choosing shows one, disconnects neither", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    expect(state(connections, local)).toBe("reachable");
    expect(state(connections, remote)).toBe("reachable");
    expect(connections.chosen.snapshot().entryId).toBe(local.id);
    expect(reads(HERE)).toBeGreaterThan(0);
    expect(reads(AWAY)).toBeGreaterThan(0);

    await registry.select(remote.id);
    await settle();
    expect(connections.chosen.snapshot().entryId).toBe(remote.id);
    const before = reads(HERE);
    await run(31_000);
    expect(reads(HERE)).toBeGreaterThan(before); // The Host not chosen is still supervised
    expect(state(connections, local)).toBe("reachable");

    await registry.select(local.id); // Back and forth
    await settle();
    expect(connections.chosen.snapshot().entryId).toBe(local.id);
    await connections.stop();
  });

  it("one going away and coming back leaves the other as it is", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    network.silent.add(AWAY);
    await run(120_000);
    expect(state(connections, remote)).toBe("unreachable");
    expect(state(connections, local)).toBe("reachable");
    expect(connections.chosen.snapshot().link.state).toBe("reachable"); // The chosen one, here

    network.silent.delete(AWAY);
    await run(120_000);
    expect(state(connections, remote)).toBe("reachable");
    expect(state(connections, local)).toBe("reachable");
    await connections.stop();
  });

  it("a late answer of the Host left is that Host's own, never shown as the chosen one's", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    const release = network.hold(`${HERE}/api/host/status`);
    await run(31_000); // This computer's next check waits on its answer
    await registry.select(remote.id);
    await settle();
    const shown = connections.chosen.snapshot();
    expect(shown.entryId).toBe(remote.id);
    release();
    await settle();
    expect(connections.chosen.snapshot().entryId).toBe(remote.id);
    expect(connections.of(local.id).snapshot().entryId).toBe(local.id);
    await connections.stop();
  });

  it("a Host forgotten is no longer supervised; one saved is, at once", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    expect([...connections.supervised()].sort()).toEqual([local.id, remote.id].sort());
    await registry.forget(remote.id);
    await settle();
    expect(connections.supervised()).toEqual([local.id]);
    expect(connections.of(remote.id).snapshot().supervision).toBe("idle");
    await connections.stop();
    expect(connections.chosen.snapshot().supervision).toBe("stopped");
  });
});
