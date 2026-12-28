/**
 * Disconnect, Forget and Revoke, each its own effect (Figma C40, C41): disconnecting closes only
 * this device's connection to one Host, and nothing reconnects it on its own (foreground, a new
 * network, a restart) until the person connects it again; its record, credential and the Host's
 * grant stay, and the other Hosts are left as they are. Forgetting removes this device's record
 * and credential, and sends nothing. Neither stops an Avatar.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError } from "../../src/protocol";
import { ConnectionPool } from "../../src/services/hosts/host/connection/connection-pool";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeIdentity, FakeNetwork, counterKey, savePaired, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HERE = "http://127.0.0.1:8091";
const AWAY = "http://127.0.0.1:8092";

let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let secrets: MemorySecrets;
let device: FakeDeviceNetwork;
let activity: FakeActivity;
let lock = 0;
let lockName: string;
let registry: HostRegistry;
let first: HostEntry;
let second: HostEntry;

async function loaded(): Promise<HostRegistry> {
  let ids = 100;
  const made = new HostRegistry({ records, secrets, newId: () => `id-${(ids += 1)}`, now: () => new Date(clock.now()), lock: runtimeLock(lockName) });
  await made.load();
  return made;
}

function pool(over = registry): ConnectionPool {
  return new ConnectionPool({ registry: over, transport: network, crypto: testCrypto, newKey: counterKey(), clock, activity, network: device, random: () => 1 });
}

async function run(ms: number): Promise<void> {
  await clock.advance(ms);
  await settle();
}

/** Everything sent to `origin`, a credential or not. */
const sent = (origin: string) => network.received.filter((request) => request.origin === origin).length;

beforeEach(async () => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  device = new FakeDeviceNetwork();
  activity = new FakeActivity();
  lock += 1;
  lockName = `disconnect-${lock}`;
  registry = await loaded();
  for (const url of [HERE, AWAY]) network.hosts.set(url, new FakeHost(new FakeIdentity()));
  first = await savePaired(registry, network.hosts.get(HERE)!, HERE, "synthetic-credential-of-the-first-host-0123");
  second = await savePaired(registry, network.hosts.get(AWAY)!, AWAY, "synthetic-credential-of-the-second-host-012");
  await registry.select(first.id);
});

describe("Disconnect", () => {
  it("closes this device's connection to that Host only; nothing reconnects it on its own; Connect does", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    expect(connections.of(second.id).snapshot().link.state).toBe("reachable");

    await registry.setConnected(second.id, false);
    await settle();
    const view = connections.of(second.id).snapshot();
    expect(view.supervision).toBe("disconnected");
    // What was seen stays, said as last seen; the Avatar's state is not taken as stopped.
    expect([view.identity.freshness, view.avatar.freshness]).toEqual(["last_seen", "last_seen"]);
    const before = sent(AWAY);
    const other = network.authenticated(HERE).length;

    await run(120_000);
    activity.set(false);
    await run(1_000);
    activity.set(true); // Back in the foreground
    device.change("cellular"); // Another network
    await run(120_000);
    expect(sent(AWAY)).toBe(before);
    expect(connections.of(second.id).snapshot().supervision).toBe("disconnected");
    connections.of(second.id).refresh(); // Check now does nothing either
    await run(0);
    expect(sent(AWAY)).toBe(before);
    // The other Host is supervised as before.
    expect(network.authenticated(HERE).length).toBeGreaterThan(other);
    expect(connections.of(first.id).snapshot().supervision).toBe("active");

    // Its record, credential and identity stay.
    const kept = registry.snapshot().hosts.find((host) => host.id === second.id)!;
    expect([kept.disconnected, kept.credential.state, kept.identity.state]).toEqual([true, "held", "confirmed"]);

    await registry.setConnected(second.id, true);
    await run(0);
    expect(connections.of(second.id).snapshot().supervision).toBe("active");
    expect(connections.of(second.id).snapshot().link.state).toBe("reachable");
    expect(network.authenticated(AWAY).length).toBeGreaterThan(0);
    await connections.stop();
  });

  it("kept across a restart: the next start leaves it disconnected", async () => {
    await registry.setConnected(second.id, false);
    const next = await loaded();
    const connections = pool(next);
    connections.start();
    await run(60_000);
    expect(connections.of(second.id).snapshot().supervision).toBe("disconnected");
    expect(network.authenticated(AWAY)).toHaveLength(0);
    expect(connections.of(first.id).snapshot().link.state).toBe("reachable");
    await connections.stop();
  });

  it("an answer arriving after it is dropped; an operation is not sent, and says why", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    const release = network.hold(`${AWAY}/api/host/status`); // That origin's only
    await run(31_000); // Its next check waits on that answer
    await registry.setConnected(second.id, false);
    await settle();
    release();
    await settle();
    expect(connections.of(second.id).snapshot().supervision).toBe("disconnected");
    expect(connections.of(second.id).snapshot().checking).toBe(false);

    const asked = network.authenticated(AWAY).length;
    const refused = await connections
      .of(second.id)
      .operate(async () => "sent")
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HostError);
    expect((refused as HostError).detail.code).toBe("disconnected");
    expect(network.authenticated(AWAY).length).toBe(asked);
    await connections.stop();
  });

  it.each([
    ["its identity read", "/api/host/identity"],
    ["its challenge", "/api/host/challenge"],
  ])("disconnected while an operation waits on %s: the change is never sent; it says why (review of 79730374, P1)", async (_what, path) => {
    const connections = pool();
    connections.start();
    await run(0);
    const release = network.hold(`${AWAY}${path}`);
    let sentChange = false;
    const operating = connections
      .of(second.id)
      .operate(async () => {
        sentChange = true; // Where an invitation or a revocation would go
        return "sent";
      })
      .catch((error: unknown) => error);
    await settle();
    await registry.setConnected(second.id, false);
    release();
    const outcome = await operating;
    expect(sentChange).toBe(false);
    expect(outcome).toBeInstanceOf(HostError);
    expect((outcome as HostError).detail.code).toBe("disconnected");
    await connections.stop();
  });

  it("pairing it again (its credential gone) connects it again", async () => {
    await registry.clearCredential(second.id);
    await registry.setConnected(second.id, false);
    const again = await savePaired(registry, network.hosts.get(AWAY)!, AWAY, "synthetic-credential-of-the-second-host-345");
    expect(again.disconnected).toBe(false);
  });
});

describe("Forget", () => {
  it("removes this device's record and credential only: nothing is sent, the Host still lists the device", async () => {
    const connections = pool();
    connections.start();
    await run(0);
    const host = network.hosts.get(AWAY)!;
    const listed = host.devices.size;
    const asked = sent(AWAY);

    await registry.forget(second.id);
    await run(60_000);
    expect(registry.snapshot().hosts.map((saved) => saved.id)).toEqual([first.id]);
    expect([...secrets.values.keys()].some((name) => name.includes(second.id))).toBe(false);
    expect(host.devices.size).toBe(listed); // Still authorized there until revoked on the Host
    expect(sent(AWAY)).toBe(asked); // Nothing sent to it
    expect(connections.supervised()).toEqual([first.id]);
    expect(sent(HERE)).toBeGreaterThan(0);
    await connections.stop();
  });
});
