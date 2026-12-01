/**
 * Supervision of the chosen Host's connection, on a clock and a network the tests control:
 * the order of every check (nothing secret before the Host is known), one check at a time,
 * the cadence and backoff, cancellation when the Host, the App's activity or the record
 * changes, and what each refusal does. Every Host, token and identity here is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceToken, PROTOCOL, RELEASE_VERSION } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/connection/connection-supervisor";
import { configurationOf, type ConnectionView } from "../../src/services/connection/connection-view";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { useConnection } from "../../src/services/react";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeHost, FakeNetwork } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const A = "http://127.0.0.1:8091";
const B = "http://127.0.0.1:8092";
const HOST_A = "a".repeat(32);
const HOST_B = "b".repeat(32);
const TOKEN_A = "synthetic-token-for-host-a-0123456789";
const TOKEN_B = "synthetic-token-for-host-b-0123456789";

let clock: FakeClock;
let network: FakeNetwork;
let secrets: MemorySecrets;
let registry: HostRegistry;
let activity: FakeActivity;
let supervisor: ConnectionSupervisor;
let lock = 0;

/** A Host on the network, saved in the registry with its identity and token, as pairing will
 * leave it. */
async function pairedHost(url: string, hostId: string, token: string): Promise<{ host: FakeHost; entry: HostEntry }> {
  const host = new FakeHost(hostId);
  host.accepted.add(token);
  network.hosts.set(url, host);
  const trust = url.startsWith("http://") ? ("loopback" as const) : ("system" as const);
  const entry = await registry.confirmTarget({ address: url, record: null, name: `Host at ${url}`, hostId, fingerprint: "F", trust: { kind: trust, spki: null } });
  await registry.storeToken(entry.id, {
    token: new DeviceToken(token),
    deviceId: `device-of-${hostId.slice(0, 4)}`,
    scopes: ["manage"],
    hostId,
    address: url,
    pin: null,
    persistence: "session",
  });
  return { host, entry };
}

function supervise(random = () => 1, transport: FakeNetwork | null = network): ConnectionSupervisor {
  supervisor = new ConnectionSupervisor({ registry, transport, clock, activity, random });
  return supervisor;
}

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
    records: new MemoryRecords(),
    secrets,
    newId: () => `id-${(ids += 1)}`,
    now: () => new Date(clock.now()),
    lock: runtimeLock(`supervisor-${lock}`),
  });
  await registry.load();
  activity = new FakeActivity();
});

describe("a check", () => {
  it("asks who answers without a token, then reads status and configurations with it, at once", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    const statusHeld = network.hold("/api/host/status");
    const configsHeld = network.hold("/api/configs");
    supervise().start();
    await settle();

    expect(network.received.map((request) => [request.path, request.token])).toEqual([
      ["/hello", null],
      ["/api/host", null],
      ["/api/host/status", TOKEN_A],
      ["/api/configs", TOKEN_A],
    ]);
    expect(network.inFlight).toBe(2); // Both reads at once: neither depends on the other.
    statusHeld();
    configsHeld();
    await settle();

    const seen = view();
    expect(seen).toMatchObject({ supervision: "active", entryId: entry.id, checking: false });
    expect(seen.link).toMatchObject({ state: "reachable", failures: 0 });
    expect(value(seen.transport)).toEqual({ state: "plain_loopback", key: null, hostCertificate: null });
    expect(value(seen.identity)).toMatchObject({ state: "matches", recordedHostId: HOST_A, observedHostId: HOST_A });
    expect(value(seen.compatibility)).toMatchObject({ state: "compatible", reason: null, host: { version: RELEASE_VERSION, protocol: PROTOCOL } });
    expect(value(seen.authorization)).toMatchObject({ state: "authorized", scopes: ["manage"] });
    expect(seen.avatar).toMatchObject({ freshness: "current", value: { state: "stopped" } });
    expect(seen.configs.freshness).toBe("current");
    expect(JSON.stringify(seen)).not.toContain(TOKEN_A);
  });

  it("runs one at a time: asked again during one, it runs one more after it, not one per ask", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    const release = network.hold("/api/host/status");
    supervise().start();
    await settle();
    supervisor.refresh();
    supervisor.refresh();
    supervisor.refresh();
    await settle();
    expect(network.count("/api/host")).toBe(1);

    release();
    await settle();
    expect(network.count("/api/host")).toBe(2);
    expect(network.count("/api/host/status")).toBe(2);
    expect(network.inFlight).toBe(0);
  });

  it("checks each second while the Avatar starts, then slows from 5 s to 30 s while nothing changes", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    network.hosts.delete(A);
    supervise(() => 0).start();
    await settle();
    expect(delay()).toBe(500);
    await clock.advance(delay());
    expect(delay()).toBe(1_000);
  });

  it("times out after 5 s, ending the request, and is back as soon as it answers", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    const release = network.hold("/api/host");
    supervise().start();
    await settle();
    await clock.advance(5_000);

    expect(view().link).toMatchObject({ state: "unreachable", reason: "timeout", failures: 1 });
    expect(network.inFlight).toBe(0);
    release();
    await clock.advance(delay());
    expect(view().link).toMatchObject({ state: "reachable", failures: 0 });
    expect(view().avatar.freshness).toBe("current");
  });

  it("says when the address redirects, never following it, and waits for the user", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    network.fail("/hello", "redirected");
    supervise().start();
    await settle();

    expect(view().link.state).toBe("redirected");
    expect(delay()).toBe(60_000);
    expect(network.received.map((request) => request.origin)).toEqual([A]);
  });

  it("says when the Host answers that it is shutting down", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    network.fail("/api/host", { status: 503, code: "host_stopping" });
    supervise().start();
    await settle();

    expect(view().link.state).toBe("stopping");
    expect(delay()).toBe(1_000);
  });
});

describe("what changes the Host supervised", () => {
  it("ends the requests of the Host it leaves, and never sends a Host another's token", async () => {
    const a = await pairedHost(A, HOST_A, TOKEN_A);
    const b = await pairedHost(B, HOST_B, TOKEN_B);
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
    expect(network.authenticated(A).every((request) => request.token === TOKEN_A)).toBe(true);
    expect(network.authenticated(B).every((request) => request.token === TOKEN_B)).toBe(true);
    expect(network.authenticated(B).length).toBeGreaterThan(0);
  });

  it("drops an answer of the Host it left that arrives anyway, late", async () => {
    const a = await pairedHost(A, HOST_A, TOKEN_A);
    const b = await pairedHost(B, HOST_B, TOKEN_B);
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const release = network.hold("/api/host");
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
    expect(network.count("/api/host")).toBe(2); // Nothing while in the background.

    activity.set(true);
    await settle();
    expect(network.received.length).toBeGreaterThan(asked);
    expect(view()).toMatchObject({ supervision: "active", avatar: { freshness: "current" } });
  });

  it("leaves no request or timer behind after rapid switching, pausing and stopping", async () => {
    const a = await pairedHost(A, HOST_A, TOKEN_A);
    const b = await pairedHost(B, HOST_B, TOKEN_B);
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
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    network.hosts.delete(A);
    await clock.advance(10_000);
    network.hosts.set(A, host);
    await clock.advance(60_000);
    supervisor.stop();

    expect(network.received.length).toBeGreaterThan(4);
    expect(network.received.every((request) => request.method === "GET")).toBe(true);
  });
});

describe("the token", () => {
  it("is withheld from another Host identity at the recorded address", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const sent = network.authenticated().length;
    host.hostId = HOST_B;
    await clock.advance(delay());

    expect(value(view().identity)).toMatchObject({ state: "changed", recordedHostId: HOST_A, observedHostId: HOST_B });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    expect(view().avatar.freshness).toBe("last_seen");
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("is sent nothing more once another Host answers the read that follows the identity check", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const release = network.hold("/api/host/status");
    await clock.advance(delay()); // Identity checked; the status read waits.
    host.hostId = HOST_B; // Another Host answers it.
    release();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "changed", observedHostId: HOST_B });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    expect(view().avatar.freshness).toBe("last_seen");
    const sent = network.authenticated().length;
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("is not sent to a new address until the user confirms the Host there, whatever it claims", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    network.hosts.set(B, host); // The same Host, or one claiming its public host_id.
    await registry.changeAddress(entry.id, B);
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().identity)).toMatchObject({ state: "moved", observedHostId: HOST_A });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "identity" });
    expect(network.authenticated()).toEqual([]);
  });

  it("is not sent over plain HTTP to another machine, whose answer proves nothing", async () => {
    const { host, entry } = await pairedHost("http://127.0.0.1:8091", HOST_A, TOKEN_A);
    const far = "http://192.0.2.10:8091";
    network.hosts.set(far, host);
    await registry.changeAddress(entry.id, far);
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().transport)).toMatchObject({ state: "untrusted" });
    expect(value(view().identity)).toMatchObject({ state: "unverified", recordedHostId: HOST_A, observedHostId: null });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "transport" });
    expect(network.authenticated()).toEqual([]);
  });

  it("is sent over a certificate the system trusts", async () => {
    const { entry } = await pairedHost("https://host.example", HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().transport)).toEqual({ state: "system_trusted", key: "p".repeat(43), hostCertificate: false });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
  });

  it("is sent to a pinned Host while its key stays, renewed or not; a new key holds it back until confirmed", async () => {
    const pinned = "https://192.168.1.20:8091";
    const key = "k".repeat(43);
    const { host, entry } = await pairedHost(pinned, HOST_A, TOKEN_A);
    host.certificate = { key, trusted: false, own: true };
    await registry.confirmTarget({ address: pinned, record: entry.id, hostId: HOST_A, fingerprint: "F", trust: { kind: "pinned", spki: key } });
    await registry.select(entry.id);
    supervise().start();
    await settle();
    expect(value(view().transport)).toEqual({ state: "pinned", key, hostCertificate: true });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    host.certificate = { key, trusted: false, own: true }; // Renewed: the same key.
    await clock.advance(delay());
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    host.certificate = { key: "n".repeat(43), trusted: false, own: true }; // A new key.
    const sent = network.authenticated().length;
    await clock.advance(delay());
    expect(value(view().transport)).toEqual({ state: "untrusted", key: "n".repeat(43), hostCertificate: null });
    expect(value(view().identity)).toMatchObject({ state: "unverified", recordedHostId: HOST_A });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "transport" });
    expect(delay()).toBe(60_000); // Waiting for the user, not backing off.
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);

    await registry.confirmTarget({ address: pinned, record: entry.id, hostId: HOST_A, fingerprint: "F", trust: { kind: "pinned", spki: "n".repeat(43) } }); // Confirmed.
    await settle();
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
  });

  it("is sent to a pinned Host only over its key: the same key vouched for by an authority passes, another key never", async () => {
    const pinned = "https://192.168.1.20:8091";
    const key = "k".repeat(43);
    const { host, entry } = await pairedHost(pinned, HOST_A, TOKEN_A);
    host.certificate = { key, trusted: false, own: true };
    await registry.confirmTarget({ address: pinned, record: entry.id, hostId: HOST_A, fingerprint: "F", trust: { kind: "pinned", spki: key } });
    await registry.select(entry.id);
    supervise().start();
    await settle();

    host.certificate = { key, trusted: true, own: true }; // The same key, now with an authority's certificate.
    await clock.advance(delay());
    expect(value(view().transport)).toMatchObject({ state: "pinned", key });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });

    host.certificate = { key: "c".repeat(43), trusted: true, own: true }; // Another key, an authority's too.
    const reached = network.received.length;
    await clock.advance(delay());
    expect(value(view().transport)).toMatchObject({ state: "untrusted", key: "c".repeat(43) });
    expect(network.refused).toContain(pinned);
    await clock.advance(5 * 60_000);
    expect(network.received.length).toBe(reached); // Refused in the handshake: nothing reached it.
  });

  it("is not sent to a Host of another release: only /hello is asked, and the token is kept", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    host.version = "99.0.0";
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", reason: "app_older", host: { version: "99.0.0" }, where: "hello" });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });
    expect(network.authenticated()).toEqual([]);
    expect(network.received.map((request) => request.path)).toEqual(["/hello"]);
    expect((await registry.token(entry.id))?.reveal()).toBe(TOKEN_A);
  });

  it("that cannot be read is a storage problem: not unpaired, and no other token is sent", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    secrets.faults.fail("get", 100);
    supervise().start();
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "storage_failed", storage: "read_failed" });
    expect(network.authenticated()).toEqual([]);
  });

  it("refused (401) stops every authenticated read, and only the refused token is removed", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    host.accepted.clear(); // Revoked on the Host.
    await clock.advance(delay());
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "rejected", cleanup: "cleared" });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("none");
    const sent = network.authenticated().length;
    await clock.advance(10 * 60_000);
    expect(network.authenticated().length).toBe(sent);
    expect(network.count("/api/host")).toBeGreaterThan(3); // Still watched, without a token.
    expect(value(view().authorization)).toMatchObject({ state: "rejected" });
  });

  it("refused (401) by one read is acted on even when the other read gets no answer", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    host.accepted.clear(); // Revoked: the configuration read is refused...
    await registry.select(entry.id);
    network.hold("/api/host/status"); // ...while the status read gets no answer at all.
    supervise().start();
    await settle();
    await clock.advance(10_000);
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "rejected", cleanup: "cleared" });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("none");
    const sent = network.authenticated().length;
    await clock.advance(10 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("refused, and not removable, is still never sent again", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    host.accepted.clear();
    secrets.faults.fail("delete", 100);
    await clock.advance(delay());
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "rejected", cleanup: "unchanged" });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("held");
    const sent = network.authenticated().length;
    supervisor.refresh(); // Even when the user asks again.
    await clock.advance(5 * 60_000);
    expect(network.authenticated().length).toBe(sent);
  });

  it("stored while a refusal is on its way is kept, and used", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    const release = network.hold("/api/host/status");
    supervise().start();
    await settle();
    host.accepted.clear();
    host.accepted.add(TOKEN_B);
    await registry.storeToken(entry.id, {
      token: new DeviceToken(TOKEN_B),
      deviceId: "device-2",
      scopes: ["manage"],
      hostId: HOST_A,
      address: A,
      pin: null,
      persistence: "session",
    });
    release(); // The answer to the old token's read, late.
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect((await registry.token(entry.id))?.reveal()).toBe(TOKEN_B);
  });

  it("stored again under the same device ID is used at once; the old one's late refusal is dropped", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    network.honoursAborts = false; // The old token's answer arrives, however late.
    supervise().start();
    await settle();
    const shown: string[] = [];
    supervisor.subscribe(() => {
      const authorization = view().authorization;
      if (authorization.freshness !== "unknown") shown.push(authorization.value.state);
    });
    const release = network.hold("/api/host/status");
    await clock.advance(delay()); // A check with the old token waits for its status.

    host.accepted.clear();
    host.accepted.add(TOKEN_B);
    await registry.storeToken(entry.id, {
      token: new DeviceToken(TOKEN_B),
      deviceId: "device-of-aaaa", // The same device, a new token.
      scopes: ["manage"],
      hostId: HOST_A,
      address: A,
      pin: null,
      persistence: "session",
    });
    await settle();
    release(); // The old token's status read: refused, late.
    await settle();
    await clock.advance(120_000);

    expect(shown).not.toContain("rejected");
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect((await registry.token(entry.id))?.reveal()).toBe(TOKEN_B);
    expect(network.authenticated().slice(-1)[0]?.token).toBe(TOKEN_B);
  });

  it("lacking the scope (403) is kept: insufficient, no new pairing, no retry until asked", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    host.accepted.delete(TOKEN_A);
    host.limited.add(TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().authorization)).toMatchObject({ state: "insufficient", scopes: ["manage"] });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("held");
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
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    supervise().start();
    await settle();
    const configsRead = network.count("/api/configs");
    host.startedAt = "2026-12-01T00:05:00Z";
    host.configs = { ...host.configs, default_bundle: "demo", bundles: [{ name: "demo", revision: "r1" }] };
    await clock.advance(delay());
    await settle();

    expect(view().restarts.count).toBe(1);
    expect(value(view().identity)).toMatchObject({ state: "matches" });
    expect(network.count("/api/configs")).toBeGreaterThan(configsRead);
    expect(view().configs).toMatchObject({ freshness: "current", value: { default_bundle: "demo" } });
  });

  it("that are no API v1 answer stop the reads, and stay incompatible until read again as v1's", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    await registry.select(entry.id);
    network.fail("/api/host/status", { status: 200, body: { host_id: HOST_A } });
    supervise().start();
    await settle();

    expect(view().compatibility).toMatchObject({ freshness: "current", value: { state: "incompatible", where: "status" } });
    const sent = network.authenticated().length;
    await clock.advance(5 * 60_000); // Only the public identity is asked: it answers as v1's.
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
  const paths = () => network.received.map((request) => request.path);

  it("is checked first, with nothing secret: an older Host is named, and found again once upgraded", async () => {
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
    const { host, entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
    expect((await registry.token(entry.id))?.reveal()).toBe(TOKEN_A);
    supervisor.stop();
  });

  it("refused (426) by a Host changed since its /hello: the token is kept, never taken as refused", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
    const details = { host: { version: "0.0.1", protocol: PROTOCOL }, client: { version: RELEASE_VERSION, protocol: PROTOCOL } };
    network.fail("/api/host/status", { status: 426, body: { error: { code: "version_mismatch", message: "Synthetic", details } } });
    await registry.select(entry.id);
    supervise().start();
    await settle();

    expect(value(view().compatibility)).toMatchObject({ state: "incompatible", reason: "host_older" });
    expect(value(view().authorization)).toMatchObject({ state: "withheld", because: "compatibility" });
    expect((await registry.token(entry.id))?.reveal()).toBe(TOKEN_A);

    // Its next answer is this App's again: authorized, with the same token.
    await clock.advance(delay());
    await settle();
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    supervisor.stop();
  });

  it("drops a late /hello of a Host no longer chosen", async () => {
    const older = await pairedHost(A, HOST_A, TOKEN_A);
    older.host.version = "0.0.1";
    const other = await pairedHost(B, HOST_B, TOKEN_B);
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
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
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

    // It answers again: compatible, the token sent at last, the failures forgotten.
    expect(value(view().compatibility)).toMatchObject({ state: "compatible" });
    expect(value(view().authorization)).toMatchObject({ state: "authorized" });
    expect(view().link).toMatchObject({ state: "reachable", failures: 0 });
    expect(network.authenticated(A).length).toBeGreaterThan(0);
    supervisor.stop();
  });

  it("says a Host stopping at /hello is stopping, and asks again with backoff", async () => {
    const { entry } = await pairedHost(A, HOST_A, TOKEN_A);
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
