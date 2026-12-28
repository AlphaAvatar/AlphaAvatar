/**
 * The App's runtime: the one owner of its services and of the platform resources they borrow.
 * It starts them in order and closes them in reverse; a failed or interrupted start ends what
 * began; closing twice is one close; what pairing runs is abandoned at close, as everything a
 * later run needs was kept before it was sent; and nothing it does, starting or closing, changes
 * anything on a Host.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { parseInvitation } from "../../src/protocol";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import type { PairingTarget } from "../../src/services/hosts/add/pairing/pairing";
import { AppRuntime, RuntimeCloseError, type AppPlatform } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeNetwork, counterKey, savePaired, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HTTPS = "https://192.168.1.20:8091";
const OWN_KEY = "k".repeat(43);
const CODE = "ABCD-EFGH";
const GENERATION = "0123456789abcdef";
const CREDENTIAL = "synthetic-runtime-credential-0123456789abcdef";

let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let secrets: MemorySecrets;
let host: FakeHost;
let keys: (bytes: number) => string;
let locks = 0;
let lockName: string;

/** This platform, over the shared storage; `transport` is the runtime's own (each runtime has
 * one: a runtime's close closes its transport only). */
function platform(transport: FakeNetwork = network): AppPlatform {
  let ids = 0;
  return {
    records,
    secrets,
    lock: runtimeLock(lockName),
    transport,
    activity: new FakeActivity(),
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: keys,
    sha256: async (text) => sha256Hex(text),
    crypto: testCrypto,
    clock,
  };
}

/** Another holder of the same storage (another tab, or the test looking in). */
async function storage(): Promise<HostRegistry> {
  let ids = 0;
  const registry = new HostRegistry({ records, secrets, newId: () => `seed-${(ids += 1)}`, lock: runtimeLock(lockName) });
  await registry.load();
  return registry;
}

/** The Host saved, paired and chosen, as an earlier run left it. */
async function paired(): Promise<void> {
  const seed = await storage();
  const entry = await savePaired(seed, host, HTTPS, CREDENTIAL, { persistence: "remembered" });
  await seed.select(entry.id);
}

function invited(): PairingTarget {
  const invitation = parseInvitation(
    `alphaavatar://pair?v=2&ik=${host.identity.identityKey}&code=${CODE}&g=${GENERATION}` +
      `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent(HTTPS)}&spki=${OWN_KEY}`,
  );
  const { url, routes, code, generation, identityKey, spki, expiresAt } = invitation;
  return { kind: "invitation", address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName: "Test phone", persistence: "remembered" };
}

/** Requests that change something on a Host: none are reads, or a challenge its identity signs. */
const changes = () => network.received.filter((request) => request.method !== "GET" && request.path !== "/api/host/challenge");

/** Another runtime's own transport, to the same Hosts. */
function anotherTransport(): FakeNetwork {
  const other = new FakeNetwork(clock);
  network.hosts.forEach((reached, origin) => other.hosts.set(origin, reached));
  return other;
}

beforeEach(() => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  locks += 1;
  lockName = `runtime-${locks}`;
  keys = counterKey();
  host = new FakeHost();
  host.certificate = { key: OWN_KEY, trusted: false, own: true };
  host.code = CODE;
  network.hosts.set(HTTPS, host);
});

describe("starting", () => {
  it("opens the transport, loads the saved Hosts, then supervises the chosen one", async () => {
    await paired();
    const runtime = new AppRuntime(platform());
    await runtime.start();
    await settle();

    expect(network.opened).toBe(1);
    expect(runtime.services.registry.snapshot().state).toBe("ready");
    expect(runtime.services.supervisor.snapshot().supervision).toBe("active");
    expect(network.authenticated(HTTPS).length).toBeGreaterThan(0);
  });

  it("is one start however often it is asked, and its services are the same ones throughout", async () => {
    const runtime = new AppRuntime(platform());
    const services = runtime.services;
    const starting = runtime.start();
    expect(runtime.start()).toBe(starting);
    await starting;

    expect(runtime.services).toBe(services);
    expect(network.opened).toBe(1);
  });

  it("waits again for a pairing request kept from an earlier run", async () => {
    const first = new AppRuntime(platform());
    await first.start();
    await first.services.pairing.begin(invited());
    await settle();
    await first.services.pairing.request();
    await settle();
    await first.close();

    const next = new AppRuntime(platform());
    await next.start();
    await settle();
    expect(next.services.pairing.snapshot().step).toBe("waiting");
  });

  it("that fails ends what it began, once: no supervision, the transport and the secret store closed", async () => {
    records.faults.fail("get", 1, { skip: 1 }); // The saved Hosts' load (the App's preferences are read first).
    const runtime = new AppRuntime(platform());

    await expect(runtime.start()).rejects.toThrow();
    // Ended by the failed start itself.
    expect(runtime.services.registry.snapshot().state).not.toBe("ready");
    expect(runtime.services.supervisor.snapshot().supervision).toBe("stopped");
    expect([network.closes, secrets.closed]).toEqual([1, 1]);
    expect(network.received).toEqual([]);
    await runtime.close(); // The same close: nothing closed twice.
    expect([network.closes, secrets.closed]).toEqual([1, 1]);
  });

  it("closed while it runs stops at its next step, and nothing begun after the close runs", async () => {
    await paired();
    const runtime = new AppRuntime(platform());
    const release = records.faults.hold("get", 1); // The saved Hosts' load, held (after the App's preferences).
    const starting = runtime.start();
    await settle();
    const closing = runtime.close();
    release();

    await expect(starting).rejects.toThrow(/closed while starting/);
    await closing;
    expect(runtime.services.supervisor.snapshot().supervision).toBe("stopped");
    expect(network.received).toEqual([]);
    expect([network.closes, secrets.closed]).toEqual([1, 1]);
  });
});

describe("closing", () => {
  it("closes each part once, the services before what they borrow; closing again waits for the same close", async () => {
    await paired();
    const runtime = new AppRuntime(platform());
    await runtime.start();
    await settle();

    const closing = runtime.close();
    expect(runtime.close()).toBe(closing);
    await closing;
    expect(runtime.services.supervisor.snapshot().supervision).toBe("stopped");
    expect([network.closes, secrets.closed]).toEqual([1, 1]);
    await expect(runtime.services.registry.select(null)).rejects.toMatchObject({ kind: "closed" });
    await expect(runtime.start()).resolves.toBeUndefined(); // Its start was the one before.
  });

  it("does not start a closed runtime", async () => {
    const runtime = new AppRuntime(platform());
    await runtime.close();
    await expect(runtime.start()).rejects.toThrow(/closed/);
    expect(network.opened).toBe(0);
  });

  it("ends a check under way, and drops its answer", async () => {
    await paired();
    const runtime = new AppRuntime(platform());
    await runtime.start();
    await settle();
    const release = network.hold("/api/host/status"); // The next check's read, held.
    await clock.advance(6_000); // The next check begins (its read's deadline is 10 s away).
    await settle();
    expect(network.inFlight).toBe(1);
    const aborted = network.aborted;

    await runtime.close(); // Does not wait for the held answer: the check is aborted.
    expect(network.aborted).toBe(aborted + 1);
    release();
    await settle();
    expect(runtime.services.supervisor.snapshot().supervision).toBe("stopped");
  });

  it("abandons a poll under way, without waiting for it: the next run finds the pairing kept, and confirms it", async () => {
    const runtime = new AppRuntime(platform());
    await runtime.start();
    const { pairing } = runtime.services;
    await pairing.begin(invited());
    await settle();
    await pairing.request();
    await settle();
    host.approve(host.lastRequest);
    network.delay(`/api/pairing/requests/${host.lastRequest}`); // Its answer never comes.
    await clock.advance(2_000);

    await runtime.close();
    expect(network.closes).toBe(1);
    const left = await storage();
    expect(left.snapshot().hosts[0]?.credential.stage).toBe("sent");

    const next = new AppRuntime(platform(anotherTransport()));
    await next.start();
    await clock.advance(2_000);
    await settle();
    // Confirmed with the Host; with no pairing page shown, its Host is not chosen behind it.
    expect(next.services.registry.snapshot().hosts[0]?.credential).toMatchObject({ state: "held", stage: "confirmed" });
    expect(next.services.pairing.snapshot().step).toBe("confirming");
    expect(next.services.registry.snapshot().selectedId).toBeNull();
    next.services.pairing.attach(); // The pairing page shown: chosen now, nothing asked again
    await settle();
    expect(next.services.pairing.snapshot().step).toBe("saved");
    expect(host.devices.size).toBe(1);
    await next.close();
  });

  it("closes the other parts when one fails to, and says which", async () => {
    const runtime = new AppRuntime(platform());
    await runtime.start();
    secrets.close = async () => {
      throw new Error("synthetic close failure");
    };

    const error = await runtime.close().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RuntimeCloseError);
    expect((error as RuntimeCloseError).failures).toEqual([expect.objectContaining({ message: "synthetic close failure" })]);
    expect(network.closes).toBe(1);
  });
});

describe("a pairing under way while closing", () => {
  /** A runtime waiting for approval; the Host approved, and its answer is held. */
  async function approvedOnItsWay(): Promise<{ runtime: AppRuntime; release: () => void; poll: string }> {
    const runtime = new AppRuntime(platform());
    await runtime.start();
    await runtime.services.pairing.begin(invited());
    await settle();
    await runtime.services.pairing.request();
    await settle();
    host.approve(host.lastRequest);
    const poll = `/api/pairing/requests/${host.lastRequest}`;
    const release = network.delay(poll);
    await clock.advance(2_000);
    return { runtime, release, poll };
  }

  it("a runtime replacing it starts once it has closed, and goes on with the pairing once: confirmed", async () => {
    const { runtime: replaced, release } = await approvedOnItsWay();
    const closing = replaced.close();
    const own = anotherTransport();
    const next = new AppRuntime(platform(own), { after: closing });
    const starting = next.start();
    release();
    await closing;
    await starting;
    await clock.advance(2_000);
    await settle();
    next.services.pairing.attach(); // Its pairing page shown
    await settle();

    expect(next.services.pairing.snapshot().step).toBe("saved");
    const [entry] = next.services.registry.snapshot().hosts;
    expect(entry?.credential).toMatchObject({ state: "held", stage: "confirmed" });
    expect(own.received.filter((request) => request.path === "/api/devices/self/confirm")).toHaveLength(1);
    expect(network.received.filter((request) => request.path === "/api/devices/self/confirm")).toHaveLength(0);
    await next.close();
  });

  it("a runtime replacing one whose close failed starts all the same", async () => {
    const { runtime: replaced, release } = await approvedOnItsWay();
    secrets.close = async () => {
      throw new Error("synthetic close failure");
    };
    const closing = replaced.close();
    release();
    await expect(closing).rejects.toBeInstanceOf(RuntimeCloseError);

    const next = new AppRuntime(platform(anotherTransport()), { after: closing });
    await next.start();
    await clock.advance(2_000);
    await settle();
    next.services.pairing.attach(); // Its pairing page shown
    await settle();
    expect(next.services.registry.snapshot().state).toBe("ready");
    expect(next.services.pairing.snapshot().step).toBe("saved");
  });
});

describe("a Host", () => {
  it("is only read, never changed, whether the runtime starts, runs or closes: its Avatar keeps running", async () => {
    await paired();
    host.avatar = { ...host.avatar, state: "running" };
    const runtime = new AppRuntime(platform());
    await runtime.start();
    await clock.advance(120_000);
    await runtime.close();

    expect(network.received.length).toBeGreaterThan(0);
    expect(changes()).toEqual([]);
    expect(host.avatar.state).toBe("running");
  });
});
