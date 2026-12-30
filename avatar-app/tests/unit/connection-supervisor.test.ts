/**
 * Supervision of the chosen Host's connection, on a clock and a network the tests control:
 * the order of every check (nothing secret before the Host is known), one check at a time,
 * the cadence and backoff, cancellation when the Host, the App's activity or the record
 * changes, what each refusal does, and the Host's identity: its signed document, and a fresh
 * challenge bound to the connection before every credential sent. Every Host, credential and
 * identity key here is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { runtimeLock } from "../../src/platform/storage/lock";
import { PROTOCOL, RELEASE_VERSION } from "../../src/protocol";
import { ConnectionSupervisor, type SupervisorTiming } from "../../src/services/hosts/host/connection/connection-supervisor";
import { configurationOf, type ConnectionView } from "../../src/services/hosts/host/connection/connection-view";
import { markReconnect, reconnectStep } from "../../src/services/hosts/host/connection/reconnect";
import { recordedConfigs } from "../support/screens";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import type { BorrowedNearby, NearbyHost, NearbyState } from "../../src/services/hosts/add/nearby/nearby";
import { useConnection } from "../../src/services/react";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeIdentity, FakeNetwork, counterKey, savePaired, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const A = "http://127.0.0.1:8091";
const B = "http://127.0.0.1:8092";
const ID_A = new FakeIdentity();
const ID_B = new FakeIdentity();
const HOST_A = ID_A.hostId;
const HOST_B = ID_B.hostId;
const CRED_A = "synthetic-credential-for-host-a-0123456789";
const CRED_B = "synthetic-credential-for-host-b-0123456789";

let clock: FakeClock;
let network: FakeNetwork;
let secrets: MemorySecrets;
let records: MemoryRecords;
let registry: HostRegistry;
let activity: FakeActivity;
let supervisor: ConnectionSupervisor;
let lock = 0;

/** A Host on the network, saved in the registry with its identity and a confirmed credential,
 * as pairing leaves it. */
async function pairedHost(url: string, identity: FakeIdentity, credential: string, setup: (host: FakeHost) => void = () => undefined): Promise<{ host: FakeHost; entry: HostEntry }> {
  const host = new FakeHost(identity);
  setup(host);
  network.hosts.set(url, host);
  const entry = await savePaired(registry, host, url, credential);
  return { host, entry };
}

function supervise(random = () => 1, transport: FakeNetwork | null = network): ConnectionSupervisor {
  supervisor = new ConnectionSupervisor({ registry, transport, crypto: testCrypto, newKey: counterKey(), clock, activity, random });
  return supervisor;
}

const held = async (id: string) => (await registry.credential(id))?.credential.reveal() ?? null;
const paths = () => network.received.map((request) => request.path);

const view = (): ConnectionView => supervisor.snapshot();
const delay = () => (view().link.nextCheckAt ?? Number.NaN) - clock.now();
const value = <T,>(observed: { freshness: string; value?: T }) => observed.value as T;

beforeEach(async () => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  secrets = new MemorySecrets();
  lock += 1;
  let ids = 0;
  registry = new HostRegistry({
    records: (records = new MemoryRecords()),
    secrets,
    newId: () => `id-${(ids += 1)}`,
    now: () => new Date(clock.now()),
    lock: runtimeLock(`supervisor-${lock}`),
  });
  await registry.load();
  activity = new FakeActivity();
});

describe("a check", () => {
  it("asks who answers without a credential, has it prove itself, then reads status and configurations at once", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    const statusHeld = network.hold("/api/host/status");
    const configsHeld = network.hold("/api/configs");
    supervise().start();
    await settle();

    expect(network.received.map((request) => [request.path, request.credential])).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
      ["/api/host/challenge", null],
      ["/api/host/status", CRED_A],
      ["/api/configs", CRED_A],
    ]);
    expect(network.inFlight).toBe(2); // Both reads at once: neither depends on the other.
    statusHeld();
    configsHeld();
    await settle();

    const seen = view();
    expect(seen).toMatchObject({ supervision: "active", entryId: entry.id, checking: false });
    expect(seen.link).toMatchObject({ state: "reachable", failures: 0 });
    expect(value(seen.transport)).toEqual({ state: "plain_loopback", key: null, listed: null });
    expect(value(seen.identity)).toMatchObject({ state: "verified", recordedHostId: HOST_A, observedHostId: HOST_A, fingerprint: ID_A.fingerprint });
    expect(value(seen.compatibility)).toMatchObject({ state: "compatible", reason: null, host: { version: RELEASE_VERSION, protocol: PROTOCOL } });
    expect(value(seen.authorization)).toMatchObject({ state: "authorized", scopes: ["manage"] });
    expect(seen.avatar).toMatchObject({ freshness: "current", value: { state: "stopped" } });
    expect(seen.configs.freshness).toBe("current");
    expect(JSON.stringify(seen)).not.toContain(CRED_A);
  });

  it("runs one at a time: asked again during one, it runs one more after it, not one per ask", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    const release = network.hold("/api/host/status");
    supervise().start();
    await settle();
    supervisor.refresh();
    supervisor.refresh();
    supervisor.refresh();
    await settle();
    expect(network.count("/api/host/identity")).toBe(1);

    release();
    await settle();
    expect(network.count("/api/host/identity")).toBe(2);
    expect(network.count("/api/host/status")).toBe(2);
    expect(network.inFlight).toBe(0);
  });

  it("review of 33f674ef: numbers its checks as they begin and end, so a reconnection counts only one begun after it was asked, once it ended", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    const first = network.hold("/api/host/status");
    supervise().start();
    await settle();
    // The first check has shown the Host's identity, its status not read yet.
    expect(view().checks).toEqual({ begun: 1, ended: null });
    expect(value(view().identity)).toMatchObject({ state: "verified" });
    const mark = markReconnect(view());
    supervisor.refresh();
    expect(reconnectStep(mark, view())).toBe("waiting");

    // It ends: not the reconnection's (begun before it was asked); the next one begins at once.
    const second = network.hold("/api/host/status");
    first();
    await settle();
    expect(view().checks.begun).toBe(2);
    expect(view().checks.ended?.number).toBe(1);
    expect(view().checking).toBe(true);
    expect(reconnectStep(mark, view())).toBe("waiting");

    // The next one has shown the identity again: still waiting until it ended.
    const identity = view().identity;
    expect(identity.freshness === "current" && identity.at >= (view().checks.ended?.from ?? 0)).toBe(true);
    expect(reconnectStep(mark, view())).toBe("waiting");
    second();
    await settle();
    expect(view().checks).toMatchObject({ begun: 2, ended: { number: 2 } });
    expect(view().checking).toBe(false);
    expect(reconnectStep(mark, view())).toBe("returned");
  });

  it("checks each second while the Avatar starts, then slows from 5 s to 30 s while nothing changes", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(delay()).toBe(5_000);

    const waits = [];
    for (let check = 0; check < 6; check += 1) {
      await clock.advance(delay());
      waits.push(delay());
    }
    expect(waits).toEqual([7_500, 11_250, 16_875, 25_313, 30_000, 30_000]);

    host.avatar = { ...host.avatar, state: "starting" };
    await clock.advance(delay());
    expect(delay()).toBe(1_000);
    host.avatar = { ...host.avatar, state: "running" };
    await clock.advance(delay());
    expect(delay()).toBe(5_000);
  });

  it("does nothing where the platform has no Host transport yet (iOS before step 5)", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise(() => 1, null).start();
    await settle();

    expect(view().link.state).toBe("unsupported");
    expect(clock.pending).toBe(0);
    expect(network.received).toEqual([]);
  });
});

describe("a Host that does not answer", () => {
  it("is retried after 1 s, doubling to 60 s with jitter, its facts kept as last seen", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const reachedAt = view().link.lastReachableAt;
    network.hosts.delete(A);

    const waits = [];
    await clock.advance(delay());
    for (let failure = 0; failure < 8; failure += 1) {
      waits.push(delay());
      await clock.advance(delay());
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(view().link).toMatchObject({ state: "unreachable", reason: "network", lastReachableAt: reachedAt });
    expect(view().avatar).toMatchObject({ freshness: "last_seen", value: { state: "stopped" } });
    expect(view().identity.freshness).toBe("last_seen");
    expect(view().authorization.freshness).toBe("last_seen");
  });

  it("backs off when its reads keep failing, though it answers who it is each time", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    network.fail("/api/host/status", { status: 500, code: "internal" }, 6);

    const waits = [];
    await clock.advance(delay());
    for (let failure = 0; failure < 5; failure += 1) {
      waits.push(delay());
      await clock.advance(delay());
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
    expect(view().link).toMatchObject({ state: "reachable", reason: "server", failures: 6 });

    await clock.advance(delay()); // Answered at last: the count starts again.
    expect(view().link.failures).toBe(0);
    expect(delay()).toBe(7_500); // The stable cadence again: it says what it said before.
  });

  it("spreads retries: a wait is between half and all of its ceiling", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    network.hosts.delete(A);
    supervise(() => 0).start();
    await settle();
    expect(delay()).toBe(500);
    await clock.advance(delay());
    expect(delay()).toBe(1_000);
  });

  it("gives a route of this device 1.5 s to prove the Host, ending its request, and is back as soon as it answers", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    const release = network.hold("/api/host/identity");
    supervise().start();
    await settle();
    await clock.advance(1_499);
    expect(view()).toMatchObject({ checking: true, link: { state: "unknown" } }); // Not given up yet.
    await clock.advance(1);

    expect(view().link).toMatchObject({ state: "unreachable", reason: "timeout", failures: 1 });
    expect(network.inFlight).toBe(0);
    release();
    await clock.advance(delay());
    expect(view().link).toMatchObject({ state: "reachable", failures: 0 });
    expect(view().avatar.freshness).toBe("current");
  });

  it("says when the address redirects, never following it, and waits for the user", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    network.fail("/hello", "redirected");
    supervise().start();
    await settle();

    expect(view().link.state).toBe("redirected");
    expect(delay()).toBe(60_000);
    expect(network.received.map((request) => request.origin)).toEqual([A]);
  });

  it("says when the Host answers that it is shutting down", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    network.fail("/api/host/identity", { status: 503, code: "host_stopping" });
    supervise().start();
    await settle();

    expect(view().link.state).toBe("stopping");
    expect(delay()).toBe(1_000);
  });
});

describe("what changes the Host supervised", () => {
  it("ends the requests of the Host it leaves, and never sends a Host another's credential", async () => {
    const a = await pairedHost(A, ID_A, CRED_A);
    const b = await pairedHost(B, ID_B, CRED_B);
    await registry.select(a.entry.id);
    const release = network.hold("/api/host/status");
    supervise().start();
    await settle();

    await registry.select(b.entry.id);
    await settle();
    expect(network.aborted).toBeGreaterThan(0); // Host A's read was ended when B was chosen.
    release();
    await settle();

    expect(view().entryId).toBe(b.entry.id);
    expect(network.authenticated(A).every((request) => request.credential === CRED_A)).toBe(true);
    expect(network.authenticated(B).every((request) => request.credential === CRED_B)).toBe(true);
    expect(network.authenticated(B).length).toBeGreaterThan(0);
  });

  it("drops an answer of the Host it left that arrives anyway, late", async () => {
    const a = await pairedHost(A, ID_A, CRED_A);
    const b = await pairedHost(B, ID_B, CRED_B);
    a.host.avatar = { ...a.host.avatar, state: "running" };
    network.honoursAborts = false;
    await registry.select(a.entry.id);
    const release = network.hold("/api/host/status");
    supervise().start();
    await settle();
    await registry.select(b.entry.id);
    await settle();
    expect(value<{ hostId: string }>(view().host).hostId).toBe(HOST_B);

    release(); // Host A's status arrives now, while Host B is supervised.
    await settle();

    expect(view().entryId).toBe(b.entry.id);
    expect(value<{ hostId: string }>(view().host).hostId).toBe(HOST_B);
    expect(view().avatar).toMatchObject({ value: { state: "stopped" } });
    expect(value(view().identity)).toMatchObject({ observedHostId: HOST_B });
  });

  it("pauses in the background, ending its requests and timer, and checks at once on return", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const release = network.hold("/api/host/identity");
    await clock.advance(delay());
    activity.set(false);
    await settle();

    expect(view().supervision).toBe("paused");
    expect(view().avatar.freshness).toBe("last_seen");
    expect(network.inFlight).toBe(0);
    expect(clock.pending).toBe(0);
    release();
    await clock.advance(10 * 60_000);
    const asked = network.received.length;
    expect(network.count("/api/host/identity")).toBe(2); // Nothing while in the background.

    activity.set(true);
    await settle();
    expect(network.received.length).toBeGreaterThan(asked);
    expect(view()).toMatchObject({ supervision: "active", avatar: { freshness: "current" } });
  });

  it("leaves no request or timer behind after rapid switching, pausing and stopping", async () => {
    const a = await pairedHost(A, ID_A, CRED_A);
    const b = await pairedHost(B, ID_B, CRED_B);
    await registry.select(a.entry.id);
    supervise().start();
    for (let round = 0; round < 10; round += 1) {
      activity.set(round % 2 === 0);
      await registry.select(round % 3 === 0 ? b.entry.id : a.entry.id);
      if (round % 4 === 0) {
        supervisor.stop();
        supervisor.start();
      }
    }
    activity.set(true);
    await settle();
    expect(network.inFlight).toBe(0);
    expect(clock.pending).toBe(1); // Only the next check's.

    supervisor.stop();
    await settle();
    expect(clock.pending).toBe(0);
    expect(network.inFlight).toBe(0);
    expect(activity.listeners).toBe(0);
    const asked = network.received.length;
    await clock.advance(10 * 60_000);
    expect(network.received.length).toBe(asked);
  });

  it("stops nothing on the Host, and never replays a change: every request is a read", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    network.hosts.delete(A);
    await clock.advance(10_000);
    network.hosts.set(A, host);
    await clock.advance(60_000);
    supervisor.stop();

    expect(network.received.length).toBeGreaterThan(4);
    // Reads, and the challenges the Host's identity signs: nothing that changes it.
    expect(network.received.every((request) => request.method === "GET" || request.path === "/api/host/challenge")).toBe(true);
  });
});

describe("the credential", () => {
  it("is withheld from another Host identity at the recorded address", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const sent = network.authenticated().length;
    host.identity = ID_B; // Another Host answers at the address: another identity key.
    await clock.advance(delay());

    expect(value(view().identity)).toMatchObject({ state: "changed", recordedHostId: HOST_A });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    expect(view().avatar.freshness).toBe("last_seen");
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("is sent nothing more once another Host answers the read that follows the identity check", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const release = network.hold("/api/host/status");
    await clock.advance(delay()); // Identity proved; the status read waits.
    host.identity = ID_B; // Another Host answers it.
    release();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "changed", observedHostId: HOST_B });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    expect(view().avatar.freshness).toBe("last_seen");
    const sent = network.authenticated().length;
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("follows the Host to a new address once its identity signs there; another Host there gets nothing", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    network.hosts.set(B, host); // The same Host, reached at another address.
    await registry.addRoute(entry.id, B);
    await registry.removeRoute(entry.id, A);
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "verified", observedHostId: HOST_A });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(network.authenticated(B).length).toBeGreaterThan(0);

    const other = new FakeHost(ID_B); // Another Host, even one claiming the same host_id.
    network.hosts.set(B, other);
    const sent = network.authenticated().length;
    await clock.advance(delay());
    expect(value(view().identity)).toMatchObject({ state: "changed" });
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("is not sent over plain HTTP to another machine, whose answer proves nothing", async () => {
    const { host, entry } = await pairedHost("http://127.0.0.1:8091", ID_A, CRED_A);
    const far = "http://192.0.2.10:8091";
    network.hosts.set(far, host);
    await registry.addRoute(entry.id, far);
    await registry.removeRoute(entry.id, "http://127.0.0.1:8091");
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().transport)).toMatchObject({ state: "untrusted" });
    expect(value(view().identity)).toMatchObject({ state: "unverified", recordedHostId: HOST_A, observedHostId: null });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "transport" });
    expect(network.authenticated()).toEqual([]);
  });

  it("over a certificate the system trusts, natively, is sent only once bound to the key the identity lists, then held to it", async () => {
    const { entry } = await pairedHost("https://host.example", ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().transport)).toEqual({ state: "pinned", key: "p".repeat(43), listed: true });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    const challenge = network.received.find((request) => request.path === "/api/host/challenge")!;
    expect(JSON.parse(challenge.body!)).toMatchObject({ tls_spki: "p".repeat(43) });
    // The challenge and every request with the credential went held to that key.
    expect(challenge.pin).toBe("p".repeat(43));
    expect(network.authenticated().every((request) => request.pin === "p".repeat(43))).toBe(true);
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ kind: "pinned", pins: ["p".repeat(43)] });
  });

  it("is never sent natively over a certificate the system trusts whose key the identity does not list (a mis-issued one)", async () => {
    const { host, entry } = await pairedHost("https://host.example", ID_A, CRED_A);
    host.certificate = { key: "m".repeat(43), trusted: true, own: false }; // Vouched for, not the Host's.
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "not_listed" });
    expect(network.authenticated()).toEqual([]);
    expect(network.paths()).not.toContain("/api/host/challenge");
    expect(JSON.stringify(registry.snapshot().hosts[0]?.routes[0]?.trust)).not.toContain("m".repeat(43)); // Never recorded
  });

  it("natively, holds the challenge and the credential to the bound key even when recording the key fails", async () => {
    const { entry } = await pairedHost("https://host.example", ID_A, CRED_A);
    await registry.select(entry.id);
    records.faults.fail("set", 100); // The key is not recorded: this check goes on as it is.
    supervise().start();
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(network.authenticated().length).toBeGreaterThan(0);
    expect(network.authenticated().every((request) => request.pin === "p".repeat(43))).toBe(true);
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ kind: "system" });
  });

  it("is never sent natively when the challenge is signed for another key than the connection's", async () => {
    const { host, entry } = await pairedHost("https://host.example", ID_A, CRED_A);
    host.signsKey = "x".repeat(43); // Signed, truly, but for another connection's key.
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "binding" });
    expect(network.paths()).toContain("/api/host/challenge");
    expect(network.authenticated()).toEqual([]);
  });

  it("in a browser, which sees no key, is sent over a certificate it trusts once the origin reached is signed", async () => {
    network.asBrowser();
    const { host, entry } = await pairedHost("https://host.example", ID_A, CRED_A);
    host.signsKey = "x".repeat(43); // No key is bound here: the origin is.
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().transport)).toEqual({ state: "system_trusted", key: null, listed: null });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    const challenge = network.received.find((request) => request.path === "/api/host/challenge")!;
    expect(JSON.parse(challenge.body!)).toEqual({ nonce: expect.any(String), origin: "https://host.example" });
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ kind: "system", pins: [] });
  });

  it("is sent to a pinned Host while its key stays, renewed or not, and follows a new key its identity signs for", async () => {
    const pinned = "https://192.168.1.20:8091";
    const key = "k".repeat(43);
    const { host, entry } = await pairedHost(pinned, ID_A, CRED_A, (made) => (made.certificate = { key, trusted: false, own: true }));
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(value(view().transport)).toEqual({ state: "pinned", key, listed: true });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    host.certificate = { key, trusted: false, own: true }; // Renewed: the same key.
    await clock.advance(delay());
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    // A new key, which the Host's signed document lists: observed (nothing sent but the
    // request), recorded, then pinned and used. No pairing again.
    const renewed = "n".repeat(43);
    host.certificate = { key: renewed, trusted: false, own: true };
    host.sequence = 2;
    await clock.advance(delay());
    await settle();
    expect(network.received.filter((request) => request.observed).map((request) => [request.path, request.credential])).toEqual([["/api/host/identity", null]]);
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ kind: "pinned", pins: [renewed] });
    expect(registry.snapshot().hosts[0]?.identity.sequence).toBe(2);
    expect(value(view().transport)).toEqual({ state: "pinned", key: renewed, listed: true });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(network.authenticated().every((request) => request.origin === pinned)).toBe(true);
  });

  it("is never sent over a key the Host's identity does not list (a TLS proxy in between)", async () => {
    const pinned = "https://192.168.1.20:8091";
    const key = "k".repeat(43);
    const { host, entry } = await pairedHost(pinned, ID_A, CRED_A, (made) => (made.certificate = { key, trusted: false, own: true }));
    await registry.select(entry.id);
    supervise().start();
    await settle();

    host.certificate = { key, trusted: true, own: true }; // The same key, now with an authority's certificate.
    await clock.advance(delay());
    expect(value(view().transport)).toMatchObject({ state: "pinned", key });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    // Another key, vouched for by an authority, but not the Host's: what it relays is signed,
    // and lists the Host's key, not this one.
    host.certificate = { key: "c".repeat(43), trusted: true, own: false };
    const sent = network.authenticated().length;
    await clock.advance(delay());
    expect(network.refused).toContain(pinned); // The pinned connection refused it in the handshake.
    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "not_listed" });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ kind: "pinned", pins: [key] });
  });

  it("in a browser, over a certificate it does not trust, cannot reach the Host: nothing sent", async () => {
    const pinned = "https://192.168.1.20:8091";
    const key = "k".repeat(43);
    const { host, entry } = await pairedHost(pinned, ID_A, CRED_A, (made) => (made.certificate = { key, trusted: false, own: true }));
    network.asBrowser(); // A browser: it neither pins nor observes, nor accepts a self-signed certificate.
    host.certificate = { key: "n".repeat(43), trusted: false, own: true };
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(view().link).toMatchObject({ state: "unreachable", reason: "network" });
    expect(network.received).toEqual([]);
  });

  it("is not sent after an older document than one seen, replayed", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.sequence = 5;
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(registry.snapshot().hosts[0]?.identity.sequence).toBe(5); // Recorded.

    host.sequence = 3; // An older document, replayed.
    const sent = network.authenticated().length;
    await clock.advance(delay());
    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "replayed" });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    expect(network.authenticated().length).toBe(sent);
  });

  it("is not sent after a document that has expired, or a challenge answered for another nonce", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.issuedAt = clock.now() - 25 * 3600_000;
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "expired" });
    expect(network.authenticated()).toEqual([]);

    // The challenge answered before, replayed: its nonce is not the one sent now.
    host.issuedAt = null;
    const old = host.challenge(A, "an-old-nonce-of-the-host-0001", A, null, clock.now());
    network.fail("/api/host/challenge", { status: 200, body: old });
    supervisor.refresh();
    await settle();
    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "nonce" });
    expect(network.authenticated()).toEqual([]);
  });

  it("is not sent where the Host does not sign this origin as one of its routes (a relay)", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.routes = ["http://127.0.0.1:9999"]; // Reached here, it is not where it says it is.
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "binding" });
    expect(network.paths()).toContain("/api/host/challenge");
    expect(network.authenticated()).toEqual([]);
  });

  it("is not sent to a Host of another release: only /hello is asked, and the credential is kept", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.version = "99.0.0";
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", reason: "app_older", host: { version: "99.0.0" }, where: "hello" });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });
    expect(network.authenticated()).toEqual([]);
    expect(network.received.map((request) => request.path)).toEqual(["/hello"]);
    expect(await held(entry.id)).toBe(CRED_A);
  });

  it("that cannot be read is a storage problem: not unpaired, and no other credential is sent", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    secrets.faults.fail("get", 100);
    supervise().start();
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "storage_failed", storage: "read_failed" });
    expect(network.authenticated()).toEqual([]);
  });

  it("refused (401) stops every authenticated read, and only the refused credential is removed", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    host.revokeAll(); // Revoked on the Host.
    await clock.advance(delay());
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "rejected", cleanup: "cleared" });
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    const sent = network.authenticated().length;
    await clock.advance(10 * 60_000);
    expect(network.authenticated().length).toBe(sent);
    expect(network.count("/api/host/identity")).toBeGreaterThan(3); // Still watched, without a credential.
    expect(value(view().authorization)).toMatchObject({ state: "rejected" });
  });

  it("refused (401) by one read is acted on even when the other read gets no answer", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.revokeAll(); // Revoked: the configuration read is refused...
    await registry.select(entry.id);
    network.hold("/api/host/status"); // ...while the status read gets no answer at all.
    supervise().start();
    await settle();
    await clock.advance(10_000);
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "rejected", cleanup: "cleared" });
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    const sent = network.authenticated().length;
    await clock.advance(10 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("refused, and not removable, is still never sent again", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    host.revokeAll();
    secrets.faults.fail("delete", 100);
    await clock.advance(delay());
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "rejected", cleanup: "unchanged" });
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("held");
    const sent = network.authenticated().length;
    supervisor.refresh(); // Even when the user asks again.
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("paired again while a refusal is on its way is kept, and used; the old one's late refusal is dropped", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    network.honoursAborts = false; // The old credential's answer arrives, however late.
    supervise().start();
    await settle();
    const shown: string[] = [];
    supervisor.subscribe(() => {
      const authorization = view().authorization;
      if (authorization.freshness !== "unknown") shown.push(authorization.value.state);
    });
    const release = network.hold("/api/host/status");
    await clock.advance(delay()); // A check with the old credential waits for its status.

    host.revokeAll(); // Revoked on the Host, and this device paired again meanwhile.
    await registry.clearCredential(entry.id);
    await savePaired(registry, host, A, CRED_B);
    await settle();
    release(); // The old credential's status read: refused, late.
    await settle();
    await clock.advance(120_000);

    expect(shown).not.toContain("rejected");
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(await held(entry.id)).toBe(CRED_B);
    expect(network.authenticated().slice(-1)[0]?.credential).toBe(CRED_B);
  });

  it("lacking the scope (403) is kept: insufficient, no new pairing, no retry until asked", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.devices.get(sha256Hex(CRED_A))!.limited = true;
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "insufficient", scopes: ["manage"] });
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("held");
    const sent = network.authenticated().length;
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
    supervisor.refresh();
    await settle();
    expect(network.authenticated().length).toBeGreaterThan(sent);
  });
});

describe("the Host's facts", () => {
  it("are read again when the same Host restarted, which is not an identity change", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const configsRead = network.count("/api/configs");
    host.startedAt = "2026-12-01T00:05:00Z";
    host.configs = { ...host.configs, default_bundle: "demo", bundles: [{ name: "demo", revision: "r1" }] };
    await clock.advance(delay());
    await settle();

    expect(view().restarts.count).toBe(1);
    expect(value(view().identity)).toMatchObject({ state: "verified" });
    expect(network.count("/api/configs")).toBeGreaterThan(configsRead);
    expect(view().configs).toMatchObject({ freshness: "current", value: { default_bundle: "demo" } });
  });

  it("that are no API v1 answer stop the reads, and stay incompatible until read again as v1's", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    network.fail("/api/host/status", { status: 200, body: { host_id: HOST_A } });
    supervise().start();
    await settle();

    expect(view().compatibility).toMatchObject({ freshness: "current", value: { state: "incompatible", where: "status" } });
    const sent = network.authenticated().length;
    await clock.advance(5 * 60_000); // Only the public identity is asked: it answers as this protocol's.
    expect(network.authenticated().length).toBe(sent);
    expect(view().compatibility).toMatchObject({ freshness: "last_seen", value: { state: "incompatible", where: "status" } });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });

    supervisor.refresh(); // Asked again: the status is read, and now answers as v1's.
    await settle();
    expect(view().compatibility).toMatchObject({ freshness: "current", value: { state: "compatible" } });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
  });
});

describe("useConnection", () => {
  it("renders the connection again as it changes, with the configuration as facts", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise();
    const { result } = await renderHook(() => useConnection(supervisor));
    expect(result.current).toMatchObject({ supervision: "stopped", configuration: { freshness: "unknown" } });

    await act(async () => {
      supervisor.start();
      await settle();
    });
    expect(result.current.authorization).toMatchObject({ value: { state: "authorized" } });
    expect(result.current.configuration).toMatchObject({ freshness: "current", bundleCount: 0 });
    await act(async () => supervisor.stop());
  });
});

describe("the configuration, as facts", () => {
  const run = {
    run: "run-1",
    id: "run-1",
    target: "/srv/avatar.yaml",
    override_keys: [],
    source: { bundle: null, file: "/srv/avatar.yaml", default: false },
    avatar_id: "demo",
    files: {},
    state: "running" as const,
    phase: "ready",
    stop_requested: false,
    failure: null,
    requested_at: "2026-12-01T00:00:00Z",
    ready_at: "2026-12-01T00:00:05Z",
    ended_at: null,
  };
  const avatar = (state: "running" | "stopped" | "failed", more = {}) => ({
    freshness: "current" as const,
    at: 0,
    value: { state, run: { ...run, state, ...more }, operation: null, status: null, restart_required: false, changed_files: [] },
  });
  const configs = (defaultBundle: string | null, bundles: string[]) => ({
    freshness: "current" as const,
    at: 0,
    value: { default_bundle: defaultBundle, settings_problem: null, bundles: bundles.map((name) => ({ name, revision: "r" })), profiles: [] },
  });

  it("show a run from a file without a default bundle as such, never as unconfigured", () => {
    const facts = configurationOf({ avatar: avatar("running"), configs: configs(null, []) });
    expect(facts).toMatchObject({
      avatarState: "running",
      source: { file: "/srv/avatar.yaml", bundle: null },
      bundleCount: 0,
      defaultBundle: { set: false, name: null },
    });
    expect(Object.keys(facts)).not.toContain("configured");
  });

  it("say a default the Host could not read as unknown, never as not set, the bundles counted all the same (review of a6a8c379)", () => {
    const facts = configurationOf({ avatar: avatar("running"), configs: { freshness: "current" as const, at: 0, value: recordedConfigs("configs-settings-problem") } });
    expect(facts).toMatchObject({ avatarState: "running", bundleCount: 1, defaultBundle: null, settingsProblem: expect.stringMatching(/^Settings are not valid YAML: /) });
  });

  it("show a stopped Avatar's default bundle as saved, not as valid", () => {
    const facts = configurationOf({ avatar: avatar("stopped"), configs: configs("demo", ["demo"]) });
    expect(facts).toMatchObject({ avatarState: "stopped", bundleCount: 1, defaultBundle: { set: true, name: "demo" } });
  });

  it("show the last failure and the restart a saved file needs", () => {
    const failure = { stage: "select application configuration", code: "configuration", message: "No such bundle" };
    const failed = configurationOf({ avatar: avatar("failed", { failure }), configs: configs(null, []) });
    expect(failed.lastFailure).toMatchObject(failure);
    const running = avatar("running");
    const restart = configurationOf({ avatar: { ...running, value: { ...running.value, restart_required: true } }, configs: configs(null, []) });
    expect(restart.restartRequired).toBe(true);
  });

  it("keep what was never read unknown, and what was read before as last seen", () => {
    expect(configurationOf({ avatar: { freshness: "unknown" }, configs: { freshness: "unknown" } })).toMatchObject({
      freshness: "unknown",
      bundleCount: null,
      defaultBundle: null,
      restartRequired: null,
    });
    const seen = configurationOf({ avatar: { ...avatar("running"), freshness: "last_seen" }, configs: configs(null, []) });
    expect(seen.freshness).toBe("last_seen");
  });
});

describe("the Host's version", () => {
  it("is checked first, with nothing secret: an older Host is named, and found again once upgraded", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.version = "0.0.1";
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().compatibility)).toMatchObject({
      state: "incompatible",
      reason: "host_older",
      host: { version: "0.0.1", protocol: PROTOCOL },
      app: { version: RELEASE_VERSION, protocol: PROTOCOL },
      where: "hello",
    });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });
    expect(paths()).toEqual(["/hello"]);
    expect(delay()).toBe(60_000);

    // Asked again, only /hello, while it is older; once upgraded, the reads resume by themselves.
    await clock.advance(delay());
    await settle();
    expect(paths()).toEqual(["/hello", "/hello"]);
    host.version = RELEASE_VERSION;
    await clock.advance(delay());
    await settle();
    expect(value(view().compatibility)).toMatchObject({ state: "compatible" });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(network.authenticated(A).length).toBeGreaterThan(0);
    supervisor.stop();
  });

  it("names builds of different sources and a Host whose version cannot be read, sending nothing else", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.protocol = "0".repeat(16);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", reason: "protocol_differs" });

    host.protocol = PROTOCOL;
    host.bootstrap = "none"; // A Host from before /hello: nothing older is tried instead.
    supervisor.refresh();
    await settle();
    expect(value(view().compatibility)).toMatchObject({ state: "unconfirmed", host: null });
    host.bootstrap = "unreadable";
    supervisor.refresh();
    await settle();
    expect(value(view().compatibility)).toMatchObject({ state: "unconfirmed" });

    expect(paths().every((path) => path === "/hello")).toBe(true);
    expect(network.authenticated()).toEqual([]);
    expect(await held(entry.id)).toBe(CRED_A);
    supervisor.stop();
  });

  it("refused (426) by a Host changed since its /hello: the credential is kept, never taken as refused", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    const details = { host: { version: "0.0.1", protocol: PROTOCOL }, client: { version: RELEASE_VERSION, protocol: PROTOCOL } };
    network.fail("/api/host/status", { status: 426, body: { error: { code: "version_mismatch", message: "Synthetic", details } } });
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", reason: "host_older" });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });
    expect(await held(entry.id)).toBe(CRED_A);

    // Its next answer is this App's again: authorized, with the same credential.
    await clock.advance(delay());
    await settle();
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    supervisor.stop();
  });

  it("drops a late /hello of a Host no longer chosen", async () => {
    const older = await pairedHost(A, ID_A, CRED_A);
    older.host.version = "0.0.1";
    const other = await pairedHost(B, ID_B, CRED_B);
    network.honoursAborts = false; // Its answer comes, however late.
    await registry.select(older.entry.id);
    const held = network.hold("/hello");
    supervise().start();
    await settle();

    await registry.select(other.entry.id);
    await settle();
    held();
    await settle();
    expect(view().entryId).toBe(other.entry.id);
    expect(value(view().compatibility)).toMatchObject({ state: "compatible" });
    supervisor.stop();
  });

  it("retries a server error at /hello with backoff, never taking it for a version, sending nothing secret", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    network.fail("/hello", { status: 500, code: "internal" });
    network.fail("/hello", { status: 502, body: "<html>Bad Gateway</html>" }); // A proxy while it restarts
    network.fail("/hello", { status: 503, body: "Service Unavailable" });
    network.fail("/hello", { status: 429, body: "Too Many Requests" }); // Not the Host's own answer
    await registry.select(entry.id);
    supervise().start(); // Jitter at its top: each delay is its ceiling.
    await settle();

    for (const wait of [1_000, 2_000, 4_000, 8_000]) {
      expect(view().link).toMatchObject({ state: "reachable", reason: "server" });
      expect(view().compatibility.freshness).toBe("unknown"); // No version read: never "unconfirmed"
      expect(view().authorization.freshness).toBe("unknown");
      expect(delay()).toBe(wait);
      expect(network.authenticated()).toEqual([]);
      expect(paths().every((path) => path === "/hello")).toBe(true);
      await clock.advance(delay());
      await settle();
    }

    // It answers again: compatible, the credential sent at last, the failures forgotten.
    expect(value(view().compatibility)).toMatchObject({ state: "compatible" });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().link).toMatchObject({ state: "reachable", failures: 0 });
    expect(network.authenticated(A).length).toBeGreaterThan(0);
    supervisor.stop();
  });

  it("says a Host stopping at /hello is stopping, and asks again with backoff", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    network.fail("/hello", { status: 503, code: "host_stopping" });
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(view().link).toMatchObject({ state: "stopping", failures: 1 });
    expect(view().compatibility.freshness).toBe("unknown");
    expect(delay()).toBe(1_000);
    expect(network.authenticated()).toEqual([]);
    await clock.advance(delay());
    await settle();
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    supervisor.stop();
  });
});

describe("routes", () => {
  const LAN = "https://192.168.1.20:8091";
  const REMOTE = "https://host.example";
  const OWN = "k".repeat(43);
  const PROXY = "p".repeat(43);
  let device: FakeDeviceNetwork;

  /** Host A on two routes: its own certificate on the LAN, a proxy's (an authority's) on the
   * remote route, both keys its identity's; paired over the LAN, as pairing leaves it. */
  async function twoRoutes(kind: ConstructorParameters<typeof FakeDeviceNetwork>[0] = "wifi") {
    device = new FakeDeviceNetwork(kind);
    const host = new FakeHost(ID_A);
    host.certificate = { key: OWN, trusted: false, own: true };
    host.routes = [LAN, REMOTE];
    host.vouches = [OWN, PROXY];
    network.hosts.set(LAN, host);
    network.hosts.set(REMOTE, host);
    network.certificates.set(REMOTE, { key: PROXY, trusted: true, own: false });
    const entry = await savePaired(registry, host, LAN, CRED_A);
    await registry.select(entry.id);
    supervisor = new ConnectionSupervisor({ registry, transport: network, crypto: testCrypto, newKey: counterKey(), clock, activity, network: device, random: () => 1 });
    return { host, entry };
  }

  /** Requests that change something on a Host: none (a challenge only asks for a signature). */
  const changes = () => network.received.filter((request) => request.method !== "GET" && request.path !== "/api/host/challenge");
  const saved = () => registry.snapshot().hosts[0]!;

  it("takes the first route that proves the Host: an unreachable LAN holds the others up 250 ms, never its 1.5 s", async () => {
    await twoRoutes();
    network.silent.add(LAN); // Nothing answers there now.
    supervisor.start();
    await clock.advance(249);
    expect(view().authorization.freshness).toBe("unknown");
    await clock.advance(1);

    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().route).toEqual({ address: REMOTE, kind: "remote", network: "wifi" });
    expect(value(view().transport)).toEqual({ state: "pinned", key: PROXY, listed: true });
    // The credential went over the remote route only, held to the key it showed there.
    expect(network.authenticated().every((request) => request.origin === REMOTE && request.pin === PROXY)).toBe(true);
    expect(network.at(LAN).every((request) => request.credential === null)).toBe(true);
    expect(saved().preferred).toEqual({ wifi: REMOTE });
    expect(saved().routes.map((route) => [route.address, route.trust?.pins[0] ?? null])).toEqual([
      [LAN, OWN],
      [REMOTE, PROXY],
    ]);
    expect(changes()).toEqual([]);
    await supervisor.stop();
  });

  it("falls back fast once the LAN route stops answering: 1.5 s for it, then the remote route at once", async () => {
    await twoRoutes();
    supervisor.start();
    await settle();
    expect(view().route?.address).toBe(LAN);
    expect(saved().preferred).toEqual({ wifi: LAN });

    network.silent.add(LAN);
    await clock.advance(delay());
    await clock.advance(1_499);
    expect(view().route?.address).toBe(LAN); // Still the one taken: not given up yet.
    await clock.advance(1);
    expect(view().route?.address).toBe(REMOTE); // At once: the LAN failed on this network.
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(saved().preferred).toEqual({ wifi: REMOTE });
    expect(changes()).toEqual([]);
    await supervisor.stop();
  });

  it("on a network of a kind not told (a browser), tries the LAN route too, then the remote one", async () => {
    network.asBrowser(); // It refuses the LAN's own certificate, and sees no key.
    await twoRoutes("unknown");
    supervisor.start();
    await clock.advance(250);

    expect(network.refused).toContain(LAN); // Tried, not skipped as "no LAN".
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().route).toMatchObject({ address: REMOTE, network: "unknown" });
    const challenge = network.received.find((request) => request.path === "/api/host/challenge")!;
    expect(JSON.parse(challenge.body!)).toMatchObject({ origin: REMOTE }); // Bound to its origin.
    await supervisor.stop();
  });

  it("on a network change, ends the old network's reads and drops their late answers, probes again, and changes nothing", async () => {
    await twoRoutes("cellular");
    supervisor.start();
    await settle();
    expect(view().route).toMatchObject({ address: REMOTE, network: "cellular" });
    expect(network.at(LAN)).toEqual([]); // No local network: its route is never tried.

    network.honoursAborts = false; // The old read's answer comes, late, all the same.
    const late = network.hold("/api/host/status");
    await clock.advance(delay());
    expect(network.inFlight).toBe(1);
    device.change("wifi"); // Home: the generation ends, the routes are probed again.
    await settle();
    expect(view().route).toMatchObject({ address: LAN, network: "wifi" });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    late();
    await settle();
    expect(view().route).toMatchObject({ address: LAN, network: "wifi" }); // Not the late one's.
    expect(changes()).toEqual([]); // Nothing started, stopped or saved: the Avatar runs on.
    expect(saved().preferred).toEqual({ cellular: REMOTE, wifi: LAN });
    await supervisor.stop();
  });

  it("goes over another route when another identity answers at one: it gets nothing", async () => {
    await twoRoutes();
    network.hosts.set(LAN, new FakeHost(ID_B)); // The LAN address is another Host's now.
    supervisor.start();
    await settle();

    expect(view().route?.address).toBe(REMOTE); // At once: the LAN's answer failed.
    expect(value(view().identity)).toMatchObject({ state: "verified", observedHostId: HOST_A });
    expect(network.at(LAN).every((request) => request.credential === null && request.path !== "/api/host/challenge")).toBe(true);
    expect(saved().routes.map((route) => route.address)).toEqual([LAN, REMOTE]); // Given here: kept.
  });

  it("refuses a route whose key the Host's newer document no longer lists, at once and from then on", async () => {
    const { host } = await twoRoutes("cellular");
    supervisor.start();
    await settle();
    expect(view().route?.address).toBe(REMOTE);

    // The proxy's key withdrawn: the proxy still shows it, the identity no longer lists it.
    host.vouches = [OWN];
    host.sequence = 2;
    const sent = network.authenticated().length;
    await clock.advance(delay());
    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "not_listed" });
    expect(network.authenticated().length).toBe(sent);

    // Over the LAN the newer document is recorded: the remote route is held to no key now.
    device.change("wifi");
    await settle();
    expect(view().route?.address).toBe(LAN);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(saved().identity.sequence).toBe(2);
    expect(saved().routes.map((route) => [route.address, route.trust?.pins ?? null])).toEqual([
      [LAN, [OWN]],
      [REMOTE, null],
    ]);
    device.change("cellular");
    await settle();
    expect(value(view().identity)).toMatchObject({ state: "unverified", problem: "not_listed" });
    // Since the key was withdrawn, the credential went over the LAN route only.
    expect(network.authenticated().slice(sent).every((request) => request.origin === LAN)).toBe(true);
    await supervisor.stop();
  });

  it("keeps to the route taken until the App returns to the foreground, then probes every route again", async () => {
    await twoRoutes();
    network.silent.add(LAN);
    supervisor.start();
    await clock.advance(250);
    expect(view().route?.address).toBe(REMOTE);
    const asked = () => network.at(LAN).length;
    const before = asked();
    await clock.advance(60_000); // Checks go over the route taken: the LAN is not asked again.
    expect(asked()).toBe(before);

    activity.set(false);
    activity.set(true);
    await settle();
    expect(asked()).toBeGreaterThan(before);
    await supervisor.stop();
  });

  it("tries another route soon when the one taken proves the identity but not its challenge", async () => {
    await twoRoutes();
    // Over the LAN the challenge comes back signed by no one: the identity is not proved there.
    network.fail(`${LAN}/api/host/challenge`, { status: 200, body: { challenge: "e30", signature: "AAAA" } }, 100);
    supervisor.start();
    await settle();
    expect(value(view().identity)).toMatchObject({ state: "unverified" });
    expect(network.authenticated()).toEqual([]);
    expect(delay()).toBe(1_000); // The backoff, not the wait for the user: another route is there.

    await clock.advance(delay());
    expect(view().route?.address).toBe(REMOTE);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(network.authenticated().every((request) => request.origin === REMOTE)).toBe(true);
    await clock.advance(60_000);
    expect(view().route?.address).toBe(REMOTE); // The LAN is not taken again on this network.
    await supervisor.stop();
  });

  it("tries another route when the one taken keeps answering its reads with an error", async () => {
    await twoRoutes();
    network.fail(`${LAN}/api/host/status`, { status: 502, body: "Bad Gateway" }, 100);
    supervisor.start();
    await settle();
    expect(view().link).toMatchObject({ state: "reachable", reason: "server" });

    await clock.advance(delay());
    expect(view().route?.address).toBe(REMOTE);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().avatar.freshness).toBe("current");
    await supervisor.stop();
  });

  it("gives each failing route its turn, so one that recovers is taken though a faster one keeps failing", async () => {
    await twoRoutes();
    network.fail(`${LAN}/api/host/status`, { status: 502, body: "Bad Gateway" }, 100);
    network.fail(`${REMOTE}/api/host/status`, { status: 502, body: "Bad Gateway" }, 1); // Once
    const statuses = (origin: string) => network.at(origin).filter((request) => request.path === "/api/host/status").length;
    supervisor.start();
    await settle();
    for (let check = 0; check < 6 && view().authorization.freshness !== "current"; check += 1) {
      await clock.advance(delay());
    }

    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().route?.address).toBe(REMOTE);
    expect(statuses(LAN)).toBe(2); // Its own turns only, not every check
    expect(statuses(REMOTE)).toBe(2);
    await clock.advance(5 * 60_000);
    expect(view().route?.address).toBe(REMOTE);
    await supervisor.stop();
  });

  it("keeps reading over a healthy route when another answered its reads as this protocol never does", async () => {
    await twoRoutes("cellular");
    supervisor.start();
    await settle();
    expect(view().route?.address).toBe(REMOTE); // Known and trusted already: nothing new to record

    network.fail(`${LAN}/api/host/status`, { status: 200, body: { not: "a Host's status" } }, 100);
    device.change("wifi");
    await settle();
    expect(view().route?.address).toBe(LAN);
    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", where: "status" });

    await clock.advance(delay()); // No refresh asked: the remote route reads on its own.
    expect(view().route?.address).toBe(REMOTE);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(value(view().compatibility)).toMatchObject({ state: "compatible" });
    await supervisor.stop();
  });

  it("gives up a route whose reads it withholds when it is taken again, so a recovered one reads", async () => {
    await twoRoutes("cellular");
    supervisor.start();
    await settle();
    expect(view().route?.address).toBe(REMOTE); // Known and trusted already

    // The LAN answers reads as no Host of this protocol does; the remote route fails once.
    network.fail(`${LAN}/api/host/status`, { status: 200, body: { not: "a Host's status" } }, 100);
    network.fail(`${REMOTE}/api/host/status`, { status: 502, body: "Bad Gateway" }, 1);
    const statuses = (origin: string) => network.at(origin).filter((request) => request.path === "/api/host/status").length;
    const before = statuses(REMOTE);
    device.change("wifi");
    await settle();
    const authorized = () => value<{ state: string } | undefined>(view().authorization)?.state === "authorized";
    for (let check = 0; check < 6 && !authorized(); check += 1) await clock.advance(delay());

    // The LAN taken again, alone in its turn: given up at once, never read over again.
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().route?.address).toBe(REMOTE);
    expect(statuses(LAN)).toBe(1);
    expect(statuses(REMOTE) - before).toBe(2);
    await clock.advance(10 * 60_000);
    expect(view().route?.address).toBe(REMOTE);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    await supervisor.stop();
  });

  it("says so when the Host's latest document withdrew every route it has here", async () => {
    const { host, entry } = await twoRoutes("cellular");
    await registry.removeRoute(entry.id, LAN); // Only the Host's own remote route is left.
    supervisor.start();
    await settle();
    expect(view().route?.address).toBe(REMOTE);

    host.routes = [];
    host.sequence = 2;
    await clock.advance(delay());
    await settle();
    expect(saved().routes).toEqual([]);
    expect(saved().address).toBeNull();
    expect(view().link).toMatchObject({ state: "unreachable", reason: "no_route" });
    await supervisor.stop();
  });

  it("offline with no route of this device, tries nothing until the network comes back", async () => {
    await twoRoutes("none");
    supervisor.start();
    await settle();
    expect(view().link).toMatchObject({ state: "unreachable", reason: "offline" });
    expect(network.received).toEqual([]);

    device.change("wifi");
    await settle();
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    await supervisor.stop();
  });

  it("a check of one route made while the network went to Wi-Fi and back to cellular says the network changed (review of 074984cd, R09)", async () => {
    await twoRoutes("cellular");
    supervisor.start();
    await settle();

    expect(await supervisor.reachOver(REMOTE)).toEqual({ network: "cellular", changed: false, reached: true, problem: null });
    const release = network.hold(`${REMOTE}/hello`);
    const checking = supervisor.reachOver(REMOTE);
    await settle();
    device.change("wifi");
    device.change("cellular"); // Back to the same kind: another network all the same
    release();
    expect(await checking).toMatchObject({ network: "cellular", changed: true });
    await supervisor.stop();
  });
});

describe("an operation on the Host (Devices & access)", () => {
  it("proves the Host's identity right before its credential goes, then runs on that connection", async () => {
    const { entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const before = network.received.length;
    const status = await supervisor.operate((client) => client.status());
    expect(status).toBeTruthy();
    const sent = paths().slice(before);
    expect(sent.lastIndexOf("/api/host/challenge")).toBeGreaterThanOrEqual(0);
    expect(sent.lastIndexOf("/api/host/challenge")).toBeLessThan(sent.lastIndexOf("/api/host/status"));
  });

  it("another Host answering at the address: refused, its credential never sent, the work never run", async () => {
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    host.identity = ID_B;
    const sent = network.authenticated().length;
    let ran = false;
    await expect(
      supervisor.operate((client) => {
        ran = true;
        return client.status();
      }),
    ).rejects.toBeTruthy();
    expect(ran).toBe(false);
    expect(network.authenticated().length).toBe(sent);
  });

  it("a saved Host still on the previous protocol revision (not updated, or not restarted, with this App): a remote access change never goes, nothing asked but /hello, its credential kept", async () => {
    // Review of 83f1425d, P2: semantic revision 6's status said a setting's revision before it was
    // applied; this App takes revision 7's word only, and a Host of 6 is another protocol.
    const { host, entry } = await pairedHost(A, ID_A, CRED_A);
    host.protocol = "1138137c22b97428";
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", reason: "protocol_differs", host: { version: RELEASE_VERSION, protocol: "1138137c22b97428" } });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });

    let ran = false;
    await expect(
      supervisor.operate((client) => {
        ran = true;
        return client.changeRemote({ access: { nearby: false, outside: true, relay: false }, baseRevision: 1, requestId: "cmVxdWVzdC0wMDAwMDAw01" });
      }),
    ).rejects.toMatchObject({ kind: "version_mismatch" });
    expect(ran).toBe(false);
    expect(network.authenticated()).toEqual([]);
    expect(paths().every((path) => path === "/hello")).toBe(true);
    expect(await held(entry.id)).toBe(CRED_A);
  });

  it("a Host this device holds no access to: refused before anything is sent", async () => {
    const host = new FakeHost(ID_A);
    network.hosts.set(A, host);
    const entry = await registry.add({ name: "Studio", address: A });
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const before = network.received.length;
    await expect(supervisor.operate((client) => client.status())).rejects.toMatchObject({ detail: { code: "not_paired" } });
    expect(network.authenticated()).toHaveLength(0);
    expect(network.received.length).toBe(before);
  });
});

/** Hosts announced on this network, as the test says: who watches, and what is found. */
class FakeNearby implements BorrowedNearby {
  #state: NearbyState = { step: "idle" };
  readonly #listeners = new Set<() => void>();
  watching = 0;
  watches = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  snapshot = (): NearbyState => this.#state;

  watch = (): (() => void) => {
    this.watching += 1;
    this.watches += 1;
    if (this.#state.step === "idle") this.#state = { step: "browsing", found: [] };
    let watched = true;
    return () => {
      if (!watched) return;
      watched = false;
      this.watching -= 1;
    };
  };

  retry = (): void => undefined;

  found(found: readonly NearbyHost[]): void {
    this.#state = { step: "browsing", found };
    this.#listeners.forEach((listener) => listener());
  }
}

describe("routes that move, and the relay (KD-63)", () => {
  const LAN = "https://192.168.1.20:8092";
  const MOVED = "https://192.168.1.31:8092";
  const OTHER = "https://192.168.1.40:8092";
  const RELAY_ORIGIN = "https://relay.example.org";
  const RELAY = `${RELAY_ORIGIN}/v1/hosts/${HOST_A}`;
  const TUNNEL = `https://${HOST_A}.relay.invalid`;
  const announced = (address: string, resolution: NearbyHost["resolution"] = "resolved"): NearbyHost => ({ name: "Studio", hostId: HOST_A, address: resolution === "resolved" ? address : null, resolution, saved: null });

  function superviseWith({ nearby = null, timing = {} }: { nearby?: FakeNearby | null; timing?: Partial<SupervisorTiming> } = {}): ConnectionSupervisor {
    supervisor = new ConnectionSupervisor({ registry, transport: network, crypto: testCrypto, newKey: counterKey(), clock, activity, random: () => 1, nearby, timing });
    return supervisor;
  }

  /** The Host at `LAN`, listing `routes`, saved paired there; its relay's tunnel reachable
   * (`tunnel`). */
  async function saved(routes: string[], { tunnel = true }: { tunnel?: boolean } = {}) {
    const host = new FakeHost(ID_A);
    host.routes = routes;
    network.hosts.set(LAN, host);
    if (tunnel) network.hosts.set(TUNNEL, host);
    const entry = await savePaired(registry, host, LAN, CRED_A);
    await registry.select(entry.id);
    return { host, entry };
  }

  const savedRoutes = (id: string) => registry.snapshot().hosts.find((host) => host.id === id)!.routes.map((route) => route.address);
  // Nothing but reads, the identity's checks and the challenge: nothing that changes the Host.
  const readsOnly = () => network.received.every((request) => request.method === "GET" || request.path === "/api/host/challenge");

  it("never connects through a relay this device has not allowed; allowed, it does; withdrawn, it stops, the Host's own setting untouched", async () => {
    const { entry } = await saved([LAN, RELAY]);
    network.hosts.delete(LAN); // Its direct route fails from here
    superviseWith().start();
    await settle();
    await clock.advance(30_000);
    await settle();
    expect(network.at(TUNNEL)).toEqual([]);
    expect(view().link.state).toBe("unreachable");

    await registry.allowRelay(entry.id, true);
    await settle();
    await clock.advance(2_000);
    await settle();
    expect(view().route).toMatchObject({ address: RELAY, kind: "relay" });
    // Its identity proved over the tunnel (its first reach recorded, then checked again over it),
    // the credential sent only after a challenge there.
    const through = network.at(TUNNEL).map((request) => [request.path, request.credential]);
    expect(through.slice(0, 2)).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
    ]);
    expect(through.slice(-3)).toEqual([
      ["/api/host/challenge", null],
      ["/api/host/status", CRED_A],
      ["/api/configs", CRED_A],
    ]);
    expect(through.filter(([, credential]) => credential !== null)).toHaveLength(2);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    await registry.allowRelay(entry.id, false);
    await settle();
    const sent = network.at(TUNNEL).length;
    await clock.advance(120_000);
    await settle();
    expect(network.at(TUNNEL)).toHaveLength(sent); // Nothing more through it
    expect(view().link.state).toBe("unreachable");
    expect(readsOnly()).toBe(true); // Nothing sent to change the Host's relay
  });

  it("finds a paired Host that moved on this network: its identity proved where it is announced, its routes then followed, never paired again", async () => {
    const { host, entry } = await saved([LAN]);
    network.hosts.delete(LAN);
    host.routes = [MOVED];
    host.sequence = 2;
    network.hosts.set(MOVED, host);
    const impostor = new FakeHost(ID_B);
    network.hosts.set(OTHER, impostor);
    const nearby = new FakeNearby();
    superviseWith({ nearby }).start();
    await settle();
    expect(nearby.watching).toBe(1); // Every route failed: this network watched
    expect(network.at(MOVED)).toEqual([]);

    // Announced, its host_id claimed at another address by another identity, and at its own
    // address not resolved yet: nothing taken, nothing secret sent.
    nearby.found([announced(OTHER), announced(MOVED, "resolving")]);
    await settle();
    expect(network.at(OTHER).map((request) => [request.path, request.credential])).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
    ]);
    expect(network.at(MOVED)).toEqual([]);
    expect(savedRoutes(entry.id)).toEqual([LAN]);

    nearby.found([announced(OTHER), announced(MOVED)]);
    await settle();
    const there = network.at(MOVED).map((request) => [request.path, request.credential]);
    // Proved there first (its document, a fresh challenge), then checked as any route.
    expect(there.slice(0, 3)).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
      ["/api/host/challenge", null],
    ]);
    expect(there.findIndex(([, credential]) => credential !== null)).toBeGreaterThan(5);
    expect(savedRoutes(entry.id)).toEqual([LAN, MOVED]); // Given here kept; the Host's followed
    expect(view().route?.address).toBe(MOVED);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(registry.snapshot().hosts[0]!.credential).toMatchObject({ state: "held", requestId: entry.credential.requestId });
    expect(network.at(OTHER)).toHaveLength(2); // The impostor was not asked again
    expect(nearby.watching).toBe(0); // Reached: watched no more
    expect(readsOnly()).toBe(true);
  });

  it("watches this network for a while after each failure only, and not once stopped", async () => {
    await saved([LAN]);
    network.hosts.delete(LAN);
    const nearby = new FakeNearby();
    superviseWith({ nearby, timing: { nearbyFor: 10_000, backoffBase: 60_000, backoffMax: 60_000 } }).start();
    await settle();
    expect(nearby.watching).toBe(1);
    await clock.advance(9_000);
    await settle();
    expect(nearby.watching).toBe(1);
    await clock.advance(2_000);
    await settle();
    expect(nearby.watching).toBe(0); // 10 s after the failure: no longer watched
    await clock.advance(50_000);
    await settle();
    expect([nearby.watching, nearby.watches]).toEqual([1, 2]); // The next failure watches again
    await supervisor.stop();
    expect(nearby.watching).toBe(0);
  });

  it("reads where the Host is from its relay service's copy of its document, only where this device allows the relay", async () => {
    const { host, entry } = await saved([LAN, RELAY], { tunnel: false }); // No tunnel can be made here
    network.certificates.set(RELAY_ORIGIN, { key: "r".repeat(43), trusted: true, own: false });
    network.hosts.delete(LAN);
    host.routes = [MOVED, RELAY];
    host.sequence = 2;
    network.hosts.set(MOVED, host);
    network.relays.set(RELAY_ORIGIN, new Map([[HOST_A, { host, origin: MOVED }]]));

    superviseWith().start();
    await settle();
    await clock.advance(60_000);
    await settle();
    expect(network.at(RELAY_ORIGIN)).toEqual([]); // Not allowed: the relay is not asked at all
    expect(savedRoutes(entry.id)).toEqual([LAN, RELAY]);

    await registry.allowRelay(entry.id, true);
    await settle();
    await clock.advance(3_000);
    await settle();
    expect(network.at(RELAY_ORIGIN).map((request) => [request.method, request.path, request.credential, request.pin])).toEqual([["GET", `/v1/hosts/${HOST_A}/document`, null, null]]);
    expect(savedRoutes(entry.id)).toEqual([LAN, RELAY, MOVED]);
    expect(view().route?.address).toBe(MOVED);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(readsOnly()).toBe(true);
  });

  it("takes nothing from a relay's copy the saved identity did not sign, or older than one seen", async () => {
    const { host, entry } = await saved([LAN, RELAY], { tunnel: false });
    await registry.allowRelay(entry.id, true);
    network.certificates.set(RELAY_ORIGIN, { key: "r".repeat(43), trusted: true, own: false });
    network.hosts.delete(LAN);
    const forger = new FakeHost(ID_B);
    forger.routes = [OTHER];
    forger.sequence = 9;
    network.relays.set(RELAY_ORIGIN, new Map([[HOST_A, { host: forger, origin: OTHER }]]));
    superviseWith({ timing: { documentEvery: 10_000 } }).start();
    await settle();
    expect(network.at(RELAY_ORIGIN)).toHaveLength(1);
    expect(savedRoutes(entry.id)).toEqual([LAN, RELAY]);

    // The Host's own, but older than the one seen.
    host.sequence = 0;
    host.routes = [OTHER];
    network.relays.set(RELAY_ORIGIN, new Map([[HOST_A, { host, origin: OTHER }]]));
    await clock.advance(60_000);
    await settle();
    expect(network.at(RELAY_ORIGIN).length).toBeGreaterThan(1);
    expect(savedRoutes(entry.id)).toEqual([LAN, RELAY]);
    expect(network.authenticated()).toEqual([]);
  });

  it("over the relay, takes a direct route back only once it proved the identity, after its wait, and waits longer after one that came and went", async () => {
    const { entry } = await saved([LAN, RELAY]);
    await registry.allowRelay(entry.id, true);
    const host = network.hosts.get(LAN)!;
    network.hosts.delete(LAN);
    superviseWith({ timing: { stable: 5_000, stableMax: 5_000, directFirst: 30_000, directMax: 600_000, directHold: 120_000 } }).start();
    await settle();
    await clock.advance(2_000);
    await settle();
    expect(view().route?.kind).toBe("relay");
    const start = clock.now();

    // Its direct route answers again: not asked before the wait.
    network.hosts.set(LAN, host);
    const asked = network.at(LAN).length;
    await clock.advance(25_000);
    await settle();
    expect(network.at(LAN)).toHaveLength(asked);
    expect(view().route?.kind).toBe("relay");

    // Due: probed (nothing secret), proved, and the next requests go over it.
    await clock.advance(10_000);
    await settle();
    expect(view().route).toMatchObject({ address: LAN, kind: "lan" });
    const back = network.at(LAN).map((request) => [request.path, request.credential]);
    expect(back.slice(asked, asked + 2)).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
    ]);
    const first = back.findIndex(([, credential]) => credential !== null);
    expect(back[first - 1]).toEqual(["/api/host/challenge", null]); // Proved right before
    expect(clock.now() - start).toBeGreaterThanOrEqual(30_000);

    // Gone again within the hold: the relay again, and the direct route waited for twice as long.
    network.hosts.delete(LAN);
    await clock.advance(6_000);
    await settle();
    await clock.advance(2_000);
    await settle();
    expect(view().route?.kind).toBe("relay");
    network.hosts.set(LAN, host);
    const then = network.at(LAN).length;
    await clock.advance(45_000);
    await settle();
    expect(network.at(LAN)).toHaveLength(then); // 30 s would have been due: 60 s is not yet
    await clock.advance(20_000);
    await settle();
    expect(view().route?.address).toBe(LAN);
    expect(readsOnly()).toBe(true);
  });

  it("over the relay, an operation under way when a direct route is taken back finishes over the relay, sent once", async () => {
    const { entry } = await saved([LAN, RELAY]);
    await registry.allowRelay(entry.id, true);
    const host = network.hosts.get(LAN)!;
    network.hosts.delete(LAN);
    superviseWith({ timing: { stable: 2_000, stableMax: 2_000, directFirst: 3_000 } }).start();
    await settle();
    await clock.advance(2_000);
    await settle();
    expect(view().route?.kind).toBe("relay");

    const configsThrough = () => network.at(TUNNEL).filter((request) => request.path === "/api/configs" && request.credential !== null).length;
    const before = configsThrough();
    const release = network.hold(`${TUNNEL}/api/configs`);
    const operation = supervisor.operate((client, signal) => client.configs({ signal }));
    await settle();
    network.hosts.set(LAN, host);
    await clock.advance(6_000); // Within the operation's own time (10 s)
    await settle();
    expect(view().route?.address).toBe(LAN);
    release();
    await expect(operation).resolves.toBeDefined();
    // The operation's read went once, over the relay it began on: never sent again over the
    // direct route taken meanwhile.
    expect(configsThrough() - before).toBe(1);
  });
});

describe("relay-only routes, candidates tried again, and the relay withdrawn under way (KD-63 review)", () => {
  const LAN = "https://192.168.1.20:8092";
  const MOVED = "https://192.168.1.31:8092";
  const OTHER = "https://192.168.1.40:8092";
  const RELAY = `https://relay.example.org/v1/hosts/${HOST_A}`;
  const TUNNEL = `https://${HOST_A}.relay.invalid`;
  const announced = (address: string): NearbyHost => ({ name: "Studio", hostId: HOST_A, address, resolution: "resolved", saved: null });

  function superviseOn(options: { nearby?: FakeNearby; device?: FakeDeviceNetwork; timing?: Partial<SupervisorTiming>; transport?: FakeNetwork } = {}): ConnectionSupervisor {
    supervisor = new ConnectionSupervisor({ registry, transport: options.transport ?? network, crypto: testCrypto, newKey: counterKey(), clock, activity, random: () => 1, nearby: options.nearby ?? null, network: options.device, timing: options.timing });
    return supervisor;
  }

  /** The Host saved paired at `LAN`, listing `routes`; its relay's tunnel reaching it. */
  async function saved(routes: string[]) {
    const host = new FakeHost(ID_A);
    host.routes = routes;
    network.hosts.set(LAN, host);
    network.hosts.set(TUNNEL, host);
    const entry = await savePaired(registry, host, LAN, CRED_A);
    await registry.select(entry.id);
    return { host, entry };
  }

  /** The Host as saved now listing its relay's route only (its own address withdrawn). */
  async function relayOnly() {
    const { host, entry } = await saved([RELAY]);
    network.hosts.delete(LAN);
    await registry.followDocument({ record: entry.id, identity: { identityKey: ID_A.identityKey, sequence: 2 }, listed: { routes: [RELAY], tlsSpki: host.proxyKeys } });
    await registry.removeRoute(entry.id, LAN); // Given here: removed here
    host.sequence = 2;
    expect(registry.snapshot().hosts[0]!.routes.map((route) => route.address)).toEqual([RELAY]);
    return { host, entry };
  }

  it("a Host reached only through its relay, not allowed here, waits for the person: never said offline; allowed, it connects", async () => {
    const { entry } = await relayOnly();
    superviseOn().start();
    await settle();
    expect(view().link).toMatchObject({ state: "unreachable", reason: "relay_only" });
    expect(network.at(TUNNEL)).toEqual([]);

    await registry.allowRelay(entry.id, true);
    await settle();
    await clock.advance(1_000);
    await settle();
    expect(view().route).toMatchObject({ address: RELAY, kind: "relay" });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
  });

  it("is said offline only with no network, and unsupported where the platform has no relay", async () => {
    await relayOnly();
    superviseOn({ device: new FakeDeviceNetwork("none") }).start();
    await settle();
    expect(view().link).toMatchObject({ state: "unreachable", reason: "offline" });
    await supervisor.stop();

    network.asBrowser();
    superviseOn().start();
    await settle();
    expect(view().link).toMatchObject({ state: "unreachable", reason: "relay_unsupported" });
  });

  it("an address announced and not reached once is tried again after its backoff, and found", async () => {
    const { host, entry } = await saved([LAN]);
    network.hosts.delete(LAN);
    host.routes = [MOVED];
    host.sequence = 2;
    network.hosts.set(MOVED, host);
    network.fail(`${MOVED}/api/host/identity`, "network"); // Once: its document not read
    const nearby = new FakeNearby();
    superviseOn({ nearby, timing: { candidateRetry: 5_000, candidateMax: 60_000 } }).start();
    await settle();
    nearby.found([announced(MOVED)]);
    await settle();
    expect(view().link.state).toBe("unreachable");
    expect(network.at(MOVED).filter((request) => request.path === "/api/host/identity")).toHaveLength(1);

    await clock.advance(5_000); // Its backoff, with nothing newly announced
    await settle();
    expect(view().route?.address).toBe(MOVED);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(registry.snapshot().hosts.find((one) => one.id === entry.id)!.routes.map((route) => route.address)).toContain(MOVED);
  });

  it("another identity at an announced address is final on this network, until the person asks to check again", async () => {
    await saved([LAN]);
    network.hosts.delete(LAN);
    network.hosts.set(OTHER, new FakeHost(ID_B));
    const nearby = new FakeNearby();
    superviseOn({ nearby, timing: { candidateRetry: 1_000 } }).start();
    await settle();
    nearby.found([announced(OTHER)]);
    await settle();
    const asked = network.at(OTHER).length;
    expect(asked).toBeGreaterThan(0);
    await clock.advance(30_000);
    await settle();
    nearby.found([announced(OTHER)]); // Announced again
    await settle();
    expect(network.at(OTHER)).toHaveLength(asked); // Not asked again: another identity there

    supervisor.refresh(); // The person checks again: verified again
    await settle();
    expect(network.at(OTHER).length).toBeGreaterThan(asked);
    expect(network.authenticated(OTHER)).toEqual([]);
  });

  it("an operation through the relay, withdrawn while its challenge is under way, is refused before it is sent; allowed, it goes once", async () => {
    const { entry } = await saved([LAN, RELAY]);
    await registry.allowRelay(entry.id, true);
    network.hosts.delete(LAN);
    superviseOn().start();
    await settle();
    await clock.advance(2_000);
    await settle();
    expect(view().route?.kind).toBe("relay");

    // Allowed throughout: sent once.
    await expect(supervisor.operate((client, signal) => client.revokeSelf({ signal }))).resolves.toBeDefined();
    expect(network.at(TUNNEL).filter((request) => request.method === "DELETE")).toHaveLength(1);

    // Re-authorized, then the challenge held while the relay is withdrawn here.
    network.hosts.get(TUNNEL)!.authorize(CRED_A, { scopes: ["manage"] });
    const release = network.hold(`${TUNNEL}/api/host/challenge`);
    const operation = supervisor.operate((client, signal) => client.revokeSelf({ signal }));
    await settle();
    await registry.allowRelay(entry.id, false);
    release();
    await expect(operation).rejects.toMatchObject({ detail: { code: "relay_not_allowed" } });
    expect(network.at(TUNNEL).filter((request) => request.method === "DELETE")).toHaveLength(1); // None more
  });
});

describe("the relay's permission read as each request goes, and a candidate's own retry (KD-63 review 2)", () => {
  const LAN = "https://192.168.1.20:8092";
  const MOVED = "https://192.168.1.31:8092";
  const RELAY = `https://relay.example.org/v1/hosts/${HOST_A}`;
  const TUNNEL = `https://${HOST_A}.relay.invalid`;

  function superviseOn(nearby: FakeNearby | null = null): ConnectionSupervisor {
    supervisor = new ConnectionSupervisor({ registry, transport: network, crypto: testCrypto, newKey: counterKey(), clock, activity, random: () => 1, nearby });
    return supervisor;
  }

  /** The Host saved paired at `LAN` listing its relay too, the relay allowed here, its direct
   * route taking every request and answering none; supervision paused (no check runs). */
  async function relayedAndSilent() {
    const host = new FakeHost(ID_A);
    host.routes = [LAN, RELAY];
    network.hosts.set(LAN, host);
    network.hosts.set(TUNNEL, host);
    const entry = await savePaired(registry, host, LAN, CRED_A);
    await registry.select(entry.id);
    await registry.allowRelay(entry.id, true);
    network.silent.add(LAN);
    activity.set(false);
    superviseOn().start();
    await settle();
    return { host, entry };
  }

  it("withdrawn while the direct route is still awaited, no request of the relay's starts, its probe's included", async () => {
    const { entry } = await relayedAndSilent();
    const operation = supervisor.operate((client, signal) => client.revokeSelf({ signal }));
    operation.catch(() => undefined);
    await clock.advance(500); // The direct route awaited, the relay's waiting for it
    await registry.allowRelay(entry.id, false);
    const before = network.at(TUNNEL).length;
    await clock.advance(3_000); // The direct route's time spent: the relay's would start now
    await expect(operation).rejects.toBeDefined();
    expect(network.at(TUNNEL)).toHaveLength(before); // No new request through the relay
    expect(before).toBe(0);
    expect(network.at(LAN).length).toBeGreaterThan(0); // The direct route was tried as ever
  });

  it("allowed throughout, the same operation goes through the relay once", async () => {
    await relayedAndSilent();
    const operation = supervisor.operate((client, signal) => client.revokeSelf({ signal }));
    await clock.advance(3_500);
    await expect(operation).resolves.toBeDefined();
    expect(network.at(TUNNEL).map((request) => [request.method, request.path])).toContainEqual(["DELETE", "/api/devices/self"]);
    expect(network.at(TUNNEL).filter((request) => request.method === "DELETE")).toHaveLength(1);
  });

  it("an address announced once the ordinary check backed off to a minute is tried again on its own backoff, not the check's", async () => {
    const host = new FakeHost(ID_A);
    host.routes = [LAN];
    network.hosts.set(LAN, host);
    const entry = await savePaired(registry, host, LAN, CRED_A);
    await registry.select(entry.id);
    network.hosts.delete(LAN);
    const nearby = new FakeNearby();
    superviseOn(nearby).start(); // The defaults: checks backing off to 60 s, candidates from 5 s
    await settle();
    for (let second = 0; second < 64; second += 1) await clock.advance(1_000); // Failures at 0, 1, 3, …, 63 s
    expect(delay()).toBeGreaterThanOrEqual(55_000); // The next ordinary check ~a minute away
    const ordinary = view().link.nextCheckAt!;

    host.routes = [MOVED];
    host.sequence = 2;
    network.hosts.set(MOVED, host);
    network.fail(`${MOVED}/api/host/identity`, "network"); // Its first try fails, once
    nearby.found([{ name: "Studio", hostId: HOST_A, address: MOVED, resolution: "resolved", saved: null }]);
    await settle();
    expect(network.at(MOVED).filter((request) => request.path === "/api/host/identity")).toHaveLength(1);
    expect(view().link.state).toBe("unreachable");

    await clock.advance(5_000); // Its own backoff: no new announcement, no ordinary check
    expect(clock.now()).toBeLessThan(ordinary); // Well before the ordinary check was due
    expect(view().route?.address).toBe(MOVED);
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
  });
});
