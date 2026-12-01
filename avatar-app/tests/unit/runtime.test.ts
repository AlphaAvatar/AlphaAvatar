/**
 * The App's runtime: the one owner of its services and of the platform resources they borrow.
 * It starts them in order and closes them in reverse; a failed or interrupted start ends what
 * began; closing twice is one close; a poll that may bring the one-time token is let end; and
 * nothing it does, starting or closing, changes anything on a Host.
 */
import { createHash, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceToken, parseInvitation } from "../../src/protocol";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import type { PairingTarget } from "../../src/services/pairing/pairing";
import { AppRuntime, RuntimeCloseError, type AppPlatform } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeHost, FakeNetwork } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HTTPS = "https://192.168.1.20:8091";
const HOST_ID = "a".repeat(32);
const OWN_KEY = "k".repeat(43);
const CODE = "ABCD-EFGH";
const TOKEN = "synthetic-runtime-token-0123456789abcdef";

let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let secrets: MemorySecrets;
let host: FakeHost;
let locks = 0;
let lockName: string;

function platform(): AppPlatform {
  let ids = 0;
  return {
    records,
    secrets,
    lock: runtimeLock(lockName),
    transport: network,
    activity: new FakeActivity(),
    newId: () => `id-${(ids += 1)}`,
    newKey: () => randomBytes(32).toString("base64url"),
    sha256: async (text) => createHash("sha256").update(text).digest("hex"),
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
  const entry = await seed.confirmTarget({
    address: HTTPS,
    record: null,
    hostId: HOST_ID,
    fingerprint: "F",
    trust: { kind: "pinned", spki: OWN_KEY },
  });
  await seed.storeToken(entry.id, {
    token: new DeviceToken(TOKEN),
    deviceId: "device-1",
    scopes: ["manage"],
    hostId: HOST_ID,
    address: HTTPS,
    pin: OWN_KEY,
    persistence: "remembered",
  });
  await seed.select(entry.id);
  host.accepted.add(TOKEN);
}

function invited(): PairingTarget {
  const invitation = parseInvitation(
    `alphaavatar://pair?v=1&url=${encodeURIComponent(HTTPS)}&code=${CODE}` +
      `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&host=${HOST_ID}&fp=FP&spki=${OWN_KEY}`,
  );
  const { url, code, ...expected } = invitation;
  return { address: url, code, expected, deviceName: "Test phone", persistence: "remembered" };
}

const changes = () => network.received.filter((request) => request.method !== "GET");

beforeEach(() => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  locks += 1;
  lockName = `runtime-${locks}`;
  host = new FakeHost(HOST_ID);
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
    records.faults.fail("get");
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
    const release = records.faults.hold("get"); // The saved Hosts' load, held.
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
    const release = network.hold("/v1/host/status"); // The next check's read, held.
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

  it("lets a poll whose answer is the one-time token end, and keeps the token, before the transport closes", async () => {
    const runtime = new AppRuntime(platform());
    await runtime.start();
    const { pairing } = runtime.services;
    await pairing.begin(invited());
    await settle();
    await pairing.request();
    await settle();
    host.approve(host.lastRequest, TOKEN);
    const release = network.delay(`/v1/pairing/requests/${host.lastRequest}`);
    await clock.advance(2_000); // The poll goes; its answer (the token) is on its way.

    let closed = false;
    const closing = runtime.close().then(() => (closed = true));
    await settle();
    expect(closed).toBe(false);
    expect(network.closes).toBe(0);
    release();
    await closing;

    const kept = await storage();
    expect((await kept.token(kept.snapshot().hosts[0]!.id))?.reveal()).toBe(TOKEN);
    expect(network.closes).toBe(1);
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
