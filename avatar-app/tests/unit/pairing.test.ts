/**
 * Pairing, on a clock and a network the tests control: the address checked before anything is
 * sent, the target confirmed, one request, the wait (stopped, resumed, after a restart too), the
 * Host's decision, the token kept once, and the Host handed to supervision. Every Host, code,
 * key and token here is synthetic.
 */
import { createHash, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceToken, PROTOCOL, parseInvitation } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/connection/connection-supervisor";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import { PairingService, TokenNotKeptError, type PairingStep, type PairingTarget } from "../../src/services/pairing/pairing";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeHost, FakeNetwork } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HTTPS = "https://192.168.1.20:8091";
const HOST_ID = "a".repeat(32);
const CODE = "ABCD-EFGH";
const OWN_KEY = "k".repeat(43);
const TOKEN = "synthetic-token-given-once-0123456789";

let clock: FakeClock;
let network: FakeNetwork;
let secrets: MemorySecrets;
let records: MemoryRecords;
let registry: HostRegistry;
let activity: FakeActivity;
let host: FakeHost;
let lock = 0;

function pairing(): PairingService {
  return new PairingService({
    registry,
    transport: network,
    clock,
    activity,
    newKey: () => randomBytes(32).toString("base64url"),
    sha256: async (text) => createHash("sha256").update(text).digest("hex"),
  });
}

/** An invitation as the Host makes it, for the fake Host at `url`. */
function invited(url = HTTPS, more: Partial<PairingTarget> = {}): PairingTarget {
  const link =
    `alphaavatar://pair?v=1&url=${encodeURIComponent(url)}&code=${CODE}` +
    `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&host=${HOST_ID}&fp=FP&spki=${OWN_KEY}`;
  const invitation = parseInvitation(link);
  return {
    address: invitation.url,
    code: invitation.code,
    expected: { hostId: invitation.hostId, fingerprint: invitation.fingerprint, spki: invitation.spki, expiresAt: invitation.expiresAt },
    deviceName: "Test phone",
    persistence: "remembered",
    ...more,
  };
}

function step(service: PairingService): PairingStep {
  return service.snapshot();
}

const posts = () => network.received.filter((request) => request.method === "POST");

async function waitingFor(service: PairingService, target = invited()): Promise<void> {
  await service.begin(target);
  await settle();
  await service.request();
  await settle();
}

beforeEach(async () => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  secrets = new MemorySecrets();
  records = new MemoryRecords();
  lock += 1;
  let ids = 0;
  registry = new HostRegistry({
    records,
    secrets,
    newId: () => `id-${(ids += 1)}`,
    now: () => new Date(clock.now()),
    lock: runtimeLock(`pairing-${lock}`),
  });
  await registry.load();
  activity = new FakeActivity();
  host = new FakeHost(HOST_ID);
  host.certificate = { key: OWN_KEY, trusted: false, own: true }; // Its own, self-signed.
  host.code = CODE;
  network.hosts.set(HTTPS, host);
});

describe("checking the address", () => {
  it("trusts the Host's own certificate by the invitation's key, and finds the Host it names", async () => {
    const service = pairing();
    await service.begin(invited());

    expect(step(service)).toMatchObject({
      step: "confirm",
      host: { hostId: HOST_ID },
      transport: { state: "pinned", key: OWN_KEY, hostCertificate: true },
      scopes: ["manage"],
    });
    expect(network.received.map((request) => [request.method, request.path, request.token])).toEqual([
      ["GET", "/hello", null],
      ["GET", "/api/host", null],
    ]);
  });

  it("trusts no other certificate than the invitation's: nothing is sent, and it cannot be overridden", async () => {
    host.certificate = { key: "x".repeat(43), trusted: false, own: true }; // Another key.
    const service = pairing();
    await service.begin(invited());

    expect(step(service)).toMatchObject({ step: "untrusted", shown: "x".repeat(43), expected: OWN_KEY });
    await service.trustKey("x".repeat(43));
    expect(step(service).step).toBe("untrusted");
    expect(posts()).toEqual([]);
  });

  it("asks the user to compare a self-signed key for an address entered by hand, then pins it", async () => {
    const service = pairing();
    await service.begin({ address: HTTPS, code: CODE, expected: null, deviceName: "Test phone", persistence: "session" });
    expect(step(service)).toMatchObject({ step: "untrusted", shown: OWN_KEY, expected: null });

    await service.trustKey(OWN_KEY);
    expect(step(service)).toMatchObject({ step: "confirm", transport: { state: "pinned", key: OWN_KEY } });
  });

  it("tells an unreachable address, another Host and an expired invitation apart, sending nothing", async () => {
    const service = pairing();
    await service.begin(invited("https://192.168.1.99:8091"));
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "network" });

    host.hostId = "b".repeat(32);
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "not_this_host", expected: HOST_ID, found: "b".repeat(32) });

    await clock.advance(11 * 60_000);
    await service.begin(invited());
    expect(step(service).step).toBe("invitation_expired");
    expect(posts()).toEqual([]);
  });

  it("refuses an address over plain HTTP to another machine as untrusted", async () => {
    network.hosts.set("http://192.168.1.20:8091", host);
    const service = pairing();
    await service.begin({ address: "http://192.168.1.20:8091", code: CODE, expected: null, deviceName: "Phone", persistence: "session" });

    expect(step(service)).toMatchObject({ step: "untrusted", shown: null });
  });
});

describe("requesting", () => {
  it("asks once, saves the Host's identity and pinned key, and waits with this device's fingerprint", async () => {
    const service = pairing();
    await waitingFor(service);

    const shown = step(service);
    expect(shown).toMatchObject({ step: "waiting", interrupted: false, request: { scopes: ["manage"], resumable: true } });
    const key = host.requests.get(host.lastRequest)!.key;
    const expected = createHash("sha256").update(key).digest("hex").slice(0, 16).toUpperCase();
    expect(shown.step === "waiting" && shown.request.fingerprint).toBe((expected.match(/.{4}/g) ?? []).join("-"));
    expect(posts()).toHaveLength(1);
    expect(registry.snapshot().hosts[0]).toMatchObject({
      address: HTTPS,
      identity: { state: "confirmed", hostId: HOST_ID },
      transport: { kind: "pinned", spki: OWN_KEY },
      token: { state: "none" },
      pairing: "kept",
    });
  });

  it("says why a request was not made: a wrong code, no code, or an answer that never came", async () => {
    const service = pairing();
    await service.begin(invited(HTTPS, { code: "WRONG-CODE" }));
    await service.request();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "wrong_code" });

    host.code = null;
    await service.begin(invited());
    await service.request();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "no_code" });

    host.code = CODE;
    network.fail("/api/pairing/requests", "network");
    await service.begin(invited());
    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "unknown" });
    await clock.advance(5 * 60_000);
    expect(posts()).toHaveLength(3); // One per request asked for: none sent again on its own.
  });
});

describe("waiting", () => {
  it("keeps the token once approved, chooses the Host, and hands it to supervision", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "saved", scopes: ["manage"], persistence: "remembered" });
    const saved = registry.snapshot();
    expect(saved.selectedId).toBe(saved.hosts[0]?.id);
    expect(saved.hosts[0]).toMatchObject({ token: { state: "held" }, pairing: "none" });
    expect((await registry.token(saved.hosts[0]!.id))?.reveal()).toBe(TOKEN);
    expect(JSON.stringify(step(service))).not.toContain(TOKEN);

    const supervisor = new ConnectionSupervisor({ registry, transport: network, clock, activity });
    supervisor.start();
    await settle();
    expect(supervisor.snapshot().authorization).toMatchObject({ value: { state: "authorized" } });
    expect(supervisor.snapshot().transport).toMatchObject({ value: { state: "pinned", hostCertificate: true } });
    supervisor.stop();
  });

  it("stops waiting here only: the request stays on the Host, and waiting resumes, after a restart too", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    const polls = network.count(`/api/pairing/requests/${host.lastRequest}`);
    await clock.advance(60_000);

    expect(step(service).step).toBe("stopped");
    expect(network.count(`/api/pairing/requests/${host.lastRequest}`)).toBe(polls);
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");

    // The App starts again: a new service, the same registry.
    const restarted = pairing();
    await restarted.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    expect(step(restarted).step).toBe("waiting");
    host.approve(host.lastRequest, TOKEN);
    await clock.advance(2_000);
    await settle();
    expect(step(restarted).step).toBe("saved");
  });

  it("ends as the Host decides: rejected, expired, or gone with a restart", async () => {
    for (const [decision, shown] of [
      ["rejected", "rejected"],
      ["expired", "expired"],
    ] as const) {
      host.code = CODE;
      const service = pairing();
      await waitingFor(service);
      host.decide(host.lastRequest, decision);
      await clock.advance(2_000);
      await settle();
      expect(step(service).step).toBe(shown);
      expect(registry.snapshot().hosts[0]?.pairing).toBe("none");
      await service.cancel();
    }

    host.code = CODE;
    const service = pairing();
    await waitingFor(service);
    host.requests.clear(); // The Host restarted: it knows no request.
    await clock.advance(2_000);
    await settle();
    expect(step(service).step).toBe("invalidated");
  });

  it("ends a request whose code expired without waiting on", async () => {
    const service = pairing();
    await waitingFor(service);
    await clock.advance(11 * 60_000);
    await settle();
    expect(step(service).step).toBe("expired");
  });

  it("keeps waiting through a network interruption, less often, then carries on", async () => {
    const service = pairing();
    await waitingFor(service);
    network.hosts.delete(HTTPS);
    await clock.advance(2_000);
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: true });

    network.hosts.set(HTTPS, host);
    host.approve(host.lastRequest, TOKEN);
    await clock.advance(8_000);
    await settle();
    expect(step(service).step).toBe("saved");
  });

  it("polls only while the App is in use, and at once when it is again", async () => {
    const service = pairing();
    await waitingFor(service);
    activity.set(false);
    const polls = network.count(`/api/pairing/requests/${host.lastRequest}`);
    await clock.advance(60_000);
    expect(network.count(`/api/pairing/requests/${host.lastRequest}`)).toBe(polls);

    activity.set(true);
    await settle();
    expect(network.count(`/api/pairing/requests/${host.lastRequest}`)).toBe(polls + 1);
  });

  it("leaving it ends the polling and forgets the request here; the Host keeps it until it ends", async () => {
    const service = pairing();
    await waitingFor(service);
    await service.cancel();
    const asked = network.received.length;
    await clock.advance(60_000);

    expect(step(service).step).toBe("idle");
    expect(network.received.length).toBe(asked);
    expect(registry.snapshot().hosts[0]?.pairing).toBe("none");
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");
  });
});

describe("the Host checked", () => {
  const OTHER = "https://192.168.1.30:8091";

  /** Another tab: a registry of its own over the same storage and lock. */
  async function otherTab(): Promise<HostRegistry> {
    const tab = new HostRegistry({
      records,
      secrets,
      newId: () => `tab-${Math.random()}`,
      now: () => new Date(clock.now()),
      lock: runtimeLock(`pairing-${lock}`),
    });
    await tab.load();
    return tab;
  }

  /** B: at another address, its own certificate trusted, reporting A's public ID. */
  function hostB(): FakeHost {
    const other = new FakeHost(HOST_ID);
    other.certificate = { key: OWN_KEY, trusted: false, own: true };
    other.code = CODE;
    network.hosts.set(OTHER, other);
    return other;
  }

  const toOther = () => network.received.filter((request) => request.origin === OTHER && request.path !== "/api/host");

  it("ends, sending nothing, when the saved Host it was made for is pointed elsewhere after it", async () => {
    hostB();
    const saved = await registry.add({ name: "Mac", address: HTTPS });
    const service = pairing();
    await service.begin(invited());
    expect(step(service).step).toBe("confirm");

    // After the check of A, another tab points the saved record at B.
    await (await otherTab()).changeAddress(saved.id, OTHER);
    await service.request();
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    expect(posts()).toEqual([]);
    expect(toOther()).toEqual([]);
    // Nothing the check found went anywhere: not on the record now at B, not on a new one at A.
    expect(registry.snapshot().hosts).toEqual([
      expect.objectContaining({ id: saved.id, address: OTHER, identity: expect.objectContaining({ state: "unconfirmed" }), transport: null }),
    ]);

    // Checking A again is the user's choice: made for no saved record, it saves A anew.
    await service.begin(invited());
    await service.request();
    await settle();
    expect(posts().map((request) => request.origin)).toEqual([HTTPS]);
    expect(registry.snapshot().hosts.map((host) => host.address)).toEqual([OTHER, HTTPS]);
  });

  it("is made for the Host saved as storage holds it, not as this tab last read it", async () => {
    // This tab loaded an empty list; another tab then saves H.
    expect(registry.snapshot().hosts).toEqual([]);
    const tab = await otherTab();
    const saved = await tab.add({ name: "Mac", address: HTTPS });
    expect(registry.snapshot().hosts).toEqual([]); // This tab's copy is still empty.

    const service = pairing();
    await service.begin(invited()); // Made for H, read from storage.
    expect(step(service).step).toBe("confirm");
    await tab.forget(saved.id); // The other tab forgets H.
    await service.request();
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    expect(posts()).toEqual([]);
    expect(registry.snapshot().hosts).toEqual([]);
    expect((await otherTab()).snapshot().hosts).toEqual([]);
  });

  it("checks nothing when what is saved at the address cannot be read: a failed read is not none", async () => {
    const service = pairing();
    records.faults.fail("get");
    await service.begin(invited());
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "storage" });
    expect(network.received).toEqual([]);
  });

  it("checks nothing once left while what is saved at the address is being read", async () => {
    const service = pairing();
    const release = records.faults.hold("get");
    const checking = service.begin(invited());
    await settle();
    await service.cancel();
    release();
    await checking;
    await settle();

    expect(step(service)).toEqual({ step: "idle" });
    expect(network.received).toEqual([]);
  });

  it("never brings back a saved Host forgotten in another tab before its check is recorded", async () => {
    const saved = await registry.add({ name: "Mac", address: HTTPS });
    const service = pairing();
    await service.begin(invited());
    const tab = await otherTab();

    // The other tab takes the lock first: its forget holds it, on its first secret removal.
    await secrets.set(`alphaavatar.token.${saved.id}.held`, "{}", "session");
    const release = secrets.faults.hold("delete");
    const forgetting = tab.forget(saved.id);
    await settle();
    const requesting = service.request(); // Its check's one write waits for the lock.
    await settle();
    release();
    await Promise.all([forgetting, requesting]);
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    expect(posts()).toEqual([]);
    expect((await otherTab()).snapshot().hosts).toEqual([]);
  });

  it("is what the request goes to even when the record is pointed elsewhere while it is recorded", async () => {
    hostB();
    const saved = await registry.add({ name: "Mac", address: HTTPS });
    const service = pairing();
    await service.begin(invited());
    const tab = await otherTab();

    const release = records.faults.hold("set"); // The one write of what the check found, held.
    const requesting = service.request();
    await settle();
    const moving = tab.changeAddress(saved.id, OTHER); // Waits for the lock.
    release();
    await Promise.all([requesting, moving]);
    await settle();

    expect(posts().map((request) => request.origin)).toEqual([HTTPS]);
    expect(toOther()).toEqual([]);
    const record = registry.snapshot().hosts.find((host) => host.id === saved.id);
    // Recorded at A, then moved: what was confirmed stays A's, B is not confirmed.
    expect(record).toMatchObject({ address: OTHER, identity: { state: "confirmed_elsewhere" }, transport: null });
  });
});

describe("what a request was made to", () => {
  it("binds its token: the record changed to another Host meanwhile never gets it, nor is it sent there", async () => {
    const OTHER = "https://192.168.1.30:8091";
    const other = new FakeHost("b".repeat(32));
    other.certificate = { key: "o".repeat(43), trusted: false, own: true };
    network.hosts.set(OTHER, other);
    const service = pairing();
    await waitingFor(service);
    const entryId = registry.snapshot().hosts[0]!.id;

    // While it waits, the same saved Host is pointed at B, B's key trusted and B confirmed.
    await registry.changeAddress(entryId, OTHER);
    await registry.confirmTarget({ address: OTHER, record: entryId, hostId: "b".repeat(32), fingerprint: "FB", trust: { kind: "pinned", spki: "o".repeat(43) } });
    host.approve(host.lastRequest, TOKEN); // A approves.
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "target_changed", entryId });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("none");
    const supervisor = new ConnectionSupervisor({ registry, transport: network, clock, activity });
    await registry.select(entryId);
    supervisor.start();
    await clock.advance(60_000);
    supervisor.stop();
    expect(network.authenticated(OTHER)).toEqual([]);
    expect(network.received.filter((request) => request.token === TOKEN)).toEqual([]);
  });

  it("keeps no request answered after its record was pointed elsewhere; a restart sends its key nowhere", async () => {
    const OTHER = "https://192.168.1.30:8091";
    const other = new FakeHost("b".repeat(32));
    other.certificate = { key: "o".repeat(43), trusted: false, own: true };
    network.hosts.set(OTHER, other);
    const service = pairing();
    await service.begin(invited());
    const release = network.hold("/api/pairing/requests"); // A's answer, held.
    const requesting = service.request();
    await settle();

    const entryId = registry.snapshot().hosts[0]!.id;
    await registry.changeAddress(entryId, OTHER);
    await registry.confirmTarget({ address: OTHER, record: entryId, hostId: "b".repeat(32), fingerprint: "FB", trust: { kind: "pinned", spki: "o".repeat(43) } });
    release(); // A answers now.
    await requesting;
    await settle();

    expect(step(service)).toMatchObject({ step: "target_changed", entryId });
    expect(registry.snapshot().hosts[0]?.pairing).toBe("none");
    const restarted = pairing();
    await restarted.resume(entryId);
    await clock.advance(60_000);
    expect(network.received.filter((request) => request.origin === OTHER && request.deviceKey !== null)).toEqual([]);
  });

  it("never waits at the record's new target with a request kept for its old one", async () => {
    const OTHER = "https://192.168.1.30:8091";
    network.hosts.set(OTHER, new FakeHost("b".repeat(32)));
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    const entryId = registry.snapshot().hosts[0]!.id;
    await registry.changeAddress(entryId, OTHER);
    await registry.confirmTarget({ address: OTHER, record: entryId, hostId: "b".repeat(32), fingerprint: "FB", trust: { kind: "system", spki: null } });

    const restarted = pairing();
    await restarted.resume(entryId);
    await clock.advance(60_000);
    expect(step(restarted)).toMatchObject({ step: "target_changed", entryId });
    expect(network.received.filter((request) => request.origin === OTHER && request.deviceKey !== null)).toEqual([]);
    expect(registry.snapshot().hosts[0]?.pairing).toBe("none");
  });

  it("binds its token to the Host identity too: another one confirmed at the address never gets it", async () => {
    const service = pairing();
    await waitingFor(service);
    const entry = registry.snapshot().hosts[0]!;
    // Another identity confirmed at the same address, over the same pinned key.
    await registry.confirmTarget({ address: entry.address, record: entry.id, hostId: "b".repeat(32), fingerprint: "FB", trust: entry.transport! });
    host.approve(host.lastRequest, TOKEN);
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "target_changed" });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("none");
  });

  it("keeps the user's choice to be remembered across a restart", async () => {
    const service = pairing();
    await waitingFor(service, invited(HTTPS, { persistence: "remembered" }));
    service.stopWaiting();

    const restarted = pairing();
    await restarted.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    host.approve(host.lastRequest, TOKEN);
    await clock.advance(2_000);
    await settle();

    expect(step(restarted)).toMatchObject({ step: "saved", persistence: "remembered" });
    expect([...secrets.values.values()].find((kept) => kept.value.includes(TOKEN))?.persistence).toBe("remembered");
  });

  it("keeps its expiry across a restart, and ends there when it passes", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    await clock.advance(11 * 60_000);

    const restarted = pairing();
    await restarted.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    expect(step(restarted).step).toBe("expired");
  });
});

describe("polling", () => {
  it("never overlaps: back in the foreground during a poll whose answer is late, no second one is sent", async () => {
    const service = pairing();
    await waitingFor(service);
    const path = `/api/pairing/requests/${host.lastRequest}`;
    host.approve(host.lastRequest, TOKEN);
    const release = network.delay(path); // The Host gives the token now; it arrives late.
    await clock.advance(2_000);
    const polls = network.count(path);

    activity.set(false);
    activity.set(true);
    await settle();
    expect(network.count(path)).toBe(polls);

    release();
    await settle();
    expect(step(service).step).toBe("saved");
    expect((await registry.token(registry.snapshot().hosts[0]!.id))?.reveal()).toBe(TOKEN);
  });

  it("keeps a token a poll under way brings, though waiting was stopped meanwhile", async () => {
    const service = pairing();
    await waitingFor(service);
    const path = `/api/pairing/requests/${host.lastRequest}`;
    host.approve(host.lastRequest, TOKEN);
    const release = network.delay(path);
    await clock.advance(2_000);
    service.stopWaiting();
    expect(step(service).step).toBe("stopped");

    release();
    await settle();
    expect(step(service).step).toBe("saved");
  });
});

describe("closing with a token not kept", () => {
  /** The Host approved: its answer, the one-time token, is held on its way. */
  async function approvedOnItsWay(service: PairingService): Promise<() => void> {
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    const release = network.delay(`/api/pairing/requests/${host.lastRequest}`);
    await clock.advance(2_000);
    return release;
  }

  const kept = async () => (await registry.token(registry.snapshot().hosts[0]!.id))?.reveal() ?? null;

  it("while open, a save that fails keeps the token in memory, for a retry that keeps it", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    secrets.faults.fail("set");
    release();
    await settle();
    expect(step(service).step).toBe("save_failed");

    await service.retrySave();
    expect(await kept()).toBe(TOKEN);
    expect(step(service).step).toBe("saved");
  });

  it("closing gives a token not kept yet one more try: kept then, the close is clean", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    secrets.faults.fail("set");
    release();
    await settle();
    expect(step(service).step).toBe("save_failed");

    await service.close();
    expect(await kept()).toBe(TOKEN);
  });

  it("closing reports a token it could not keep, as the answer came while it closed; no retry is offered", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    secrets.faults.fail("set", 2); // The save, and its one more try.
    release();

    const error = await closing;
    expect(error).toBeInstanceOf(TokenNotKeptError);
    expect(step(service)).toMatchObject({ step: "token_lost" });
    expect(await kept()).toBeNull();
    const writes = records.writes;
    await service.retrySave(); // Nothing to retry: no write is tried.
    expect(records.writes).toBe(writes);
    // The request stays kept: the next run asks the Host, and learns the token was given.
    expect(registry.snapshot().hosts[0]?.pairing).toBe("kept");
    const next = pairing();
    await next.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    expect(step(next)).toMatchObject({ step: "token_lost" });
  });
});

describe("leaving while the saved Host is being chosen", () => {
  it("never writes the choice that waited for the lock once the pairing was left", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    const id = registry.snapshot().hosts[0]!.id;
    const tab = new HostRegistry({ records, secrets, newId: () => `tab-${Math.random()}`, now: () => new Date(clock.now()), lock: runtimeLock(`pairing-${lock}`) });
    await tab.load();

    const clearing = records.faults.hold("set", 1); // The token's save goes on; the request's clearing is held.
    await clock.advance(2_000); // The poll brings the token; it is saved; the clearing holds the lock.
    await settle();
    const release = records.faults.hold("get");
    const renaming = tab.rename(id, "Renamed in another tab"); // Holds the lock next.
    clearing();
    await settle(); // The choice queues behind the other tab.
    await service.cancel();
    release();
    await renaming;
    await settle();

    expect(step(service)).toEqual({ step: "idle" });
    expect(registry.snapshot().selectedId).toBeNull();
    expect((await registry.token(id))?.reveal()).toBe(TOKEN);
  });
});

describe("closing after a save whose outcome is unknown", () => {
  async function approvedOnItsWay(service: PairingService): Promise<() => void> {
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    const release = network.delay(`/api/pairing/requests/${host.lastRequest}`);
    await clock.advance(2_000);
    return release;
  }

  /**
   * The save, and closing's one more try, each write the record (`written`) or not, and say the
   * outcome is unknown, their reading back failing; then closing reads this device's storage
   * (`readable`) or cannot.
   */
  function saveOutcomeUnknown({ written, readable }: { written: boolean; readable: boolean }): void {
    records.faults.fail("set", 2, { done: written, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 }); // The save: its first read passes, its reading back fails.
    records.faults.fail("get", 1, { skip: 1 }); // Closing's one more try: the same.
    if (!readable) records.faults.fail("get"); // Closing's check of this device.
  }

  const entryId = () => registry.snapshot().hosts[0]!.id;
  const kept = async () => (await registry.token(entryId()))?.reveal() ?? null;

  it("finds a token actually kept when this device can be read: the close is clean", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close();
    await settle();
    saveOutcomeUnknown({ written: true, readable: true });
    release();

    await expect(closing).resolves.toBeUndefined();
    expect(step(service).step).toBe("saved");
    expect(await kept()).toBe(TOKEN);
    expect(registry.snapshot().hosts[0]?.pairing).toBe("none");
  });

  it("reports it unknown, not lost, when this device cannot be read; the next run finds it kept", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    saveOutcomeUnknown({ written: true, readable: false });
    release();

    expect(await closing).toMatchObject({ name: "TokenNotKeptError", outcome: "unknown" });
    expect(step(service)).toMatchObject({ step: "save_unknown" });

    // The next run: the Host says the token was given; this device holds that device's token.
    const next = pairing();
    await next.resume(entryId());
    await settle();
    expect(step(next).step).toBe("saved");
    expect(await kept()).toBe(TOKEN);
    expect(registry.snapshot().hosts[0]?.pairing).toBe("none");
  });

  it("reports it unknown when this device cannot be read; the next run, finding it not kept, says it is lost", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    saveOutcomeUnknown({ written: false, readable: false });
    release();

    expect(await closing).toMatchObject({ name: "TokenNotKeptError", outcome: "unknown" });
    const next = pairing();
    await next.resume(entryId());
    await settle();
    expect(step(next)).toMatchObject({ step: "token_lost" });
    expect(await kept()).toBeNull();
  });

  it("does not take a token this device holds for another of its devices on the Host as this request's", async () => {
    // Paired before, as another device: its token is held. The Host is paired with again.
    const before = await registry.confirmTarget({ address: HTTPS, record: null, hostId: HOST_ID, fingerprint: "F", trust: { kind: "pinned", spki: OWN_KEY } });
    await registry.storeToken(before.id, {
      token: new DeviceToken("synthetic-token-of-another-device-0123"),
      deviceId: "device-before",
      scopes: ["manage"],
      hostId: HOST_ID,
      address: HTTPS,
      pin: OWN_KEY,
      persistence: "remembered",
    });
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    saveOutcomeUnknown({ written: false, readable: false });
    release();
    expect(await closing).toMatchObject({ outcome: "unknown" });

    const next = pairing();
    await next.resume(entryId());
    await settle();
    expect(step(next)).toMatchObject({ step: "token_lost" });
  });

  /** The save writes the record and says its outcome is unknown (its reading back fails); closing's
   * one more try fails reading, changing nothing; then closing reads this device or cannot. */
  function unknownThenUnchanged({ readable }: { readable: boolean }): void {
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 }); // The save: its first read passes, its reading back fails.
    records.faults.fail("get"); // Closing's one more try: its first read fails, nothing is written.
    if (!readable) records.faults.fail("get"); // Closing's check of this device.
  }

  it("keeps an earlier save's unknown outcome when a later try changed nothing: kept, found so", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close();
    await settle();
    unknownThenUnchanged({ readable: true });
    release();

    await expect(closing).resolves.toBeUndefined();
    expect(step(service).step).toBe("saved");
    expect(await kept()).toBe(TOKEN);
  });

  it("keeps an earlier save's unknown outcome when a later try changed nothing: unreadable, reported unknown", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    unknownThenUnchanged({ readable: false });
    release();

    expect(await closing).toMatchObject({ name: "TokenNotKeptError", outcome: "unknown" });
    expect(step(service)).toMatchObject({ step: "save_unknown" });
    const next = pairing();
    await next.resume(entryId());
    await settle();
    expect(step(next).step).toBe("saved");
  });

  it("finishing a token found kept, after the pairing was left, chooses nothing and says nothing", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    saveOutcomeUnknown({ written: true, readable: false });
    release();
    await closing;
    expect(registry.snapshot().selectedId).toBeNull();

    const next = pairing();
    const clearing = records.faults.hold("set"); // The finish's first write: the request cleared.
    const resuming = next.resume(entryId());
    await settle();
    await next.cancel(); // The user leaves meanwhile.
    expect(step(next)).toEqual({ step: "idle" });
    clearing();
    await resuming;
    await settle();

    expect(step(next)).toEqual({ step: "idle" });
    expect(registry.snapshot().selectedId).toBeNull();
    expect(await kept()).toBe(TOKEN); // Kept all the same: only its finish was left.
  });

  /** Another tab, over the same storage and lock. */
  async function otherTab(): Promise<HostRegistry> {
    const tab = new HostRegistry({ records, secrets, newId: () => `tab-${Math.random()}`, now: () => new Date(clock.now()), lock: runtimeLock(`pairing-${lock}`) });
    await tab.load();
    return tab;
  }

  it("never lets a choice of the Host still waiting for the lock when the pairing is left be written", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    saveOutcomeUnknown({ written: true, readable: false });
    release();
    await closing;
    const supervisor = new ConnectionSupervisor({ registry, transport: network, clock, activity });
    supervisor.start();

    const tab = await otherTab();
    const next = pairing();
    const clearing = records.faults.hold("set"); // The finish's clearing write, held: it holds the lock.
    const resuming = next.resume(entryId());
    await settle();
    const holding = records.faults.hold("get"); // The other tab's next operation, once it has the lock.
    const renaming = tab.rename(entryId(), "Renamed in another tab"); // Queued behind the clearing.
    clearing();
    await settle(); // The clearing done; the other tab holds the lock; the choice queued behind it.
    await next.cancel();
    expect(step(next)).toEqual({ step: "idle" });
    holding();
    await Promise.all([resuming, renaming]);
    await settle();
    await clock.advance(10_000);

    expect(registry.snapshot().selectedId).toBeNull();
    expect(network.authenticated()).toEqual([]);
    expect(await kept()).toBe(TOKEN); // Kept all the same.
    await supervisor.stop();
  });

  it("does not conclude, on resuming, while this device cannot be read: it asks again later", async () => {
    const service = pairing();
    const release = await approvedOnItsWay(service);
    const closing = service.close().catch((error: unknown) => error);
    await settle();
    saveOutcomeUnknown({ written: true, readable: false });
    release();
    await closing;

    const next = pairing();
    const resuming = next.resume(entryId());
    records.faults.fail("get", 1, { skip: 1 }); // The resume reads the request; the check of this device fails.
    await resuming;
    await settle();
    expect(step(next)).toMatchObject({ step: "waiting", interrupted: true });
    await clock.advance(30_000); // Asked again: this time it is read.
    expect(step(next).step).toBe("saved");
  });
});

describe("a new invitation", () => {
  const NEXT = "https://192.168.1.40:8091";

  function nextHost(): PairingTarget {
    const other = new FakeHost("c".repeat(32));
    other.certificate = { key: "n".repeat(43), trusted: false, own: true };
    other.code = "NEXT-CODE";
    network.hosts.set(NEXT, other);
    return {
      address: NEXT,
      code: "NEXT-CODE",
      expected: { hostId: "c".repeat(32), fingerprint: "F", spki: "n".repeat(43), expiresAt: Date.parse("2026-12-01T00:10:00Z") },
      deviceName: "Phone",
      persistence: "session",
    };
  }

  it("waits for a poll whose answer is on its way: its token is kept, then the new one begins", async () => {
    const service = pairing();
    await waitingFor(service);
    const path = `/api/pairing/requests/${host.lastRequest}`;
    host.approve(host.lastRequest, TOKEN); // The approval's answer is produced...
    const release = network.delay(path); // ...and arrives late.
    await clock.advance(2_000);
    service.stopWaiting();
    await service.begin(nextHost());

    expect(step(service).step).toBe("stopped");
    expect(service.queued()?.address).toBe(NEXT);
    expect(network.received.some((request) => request.origin === NEXT)).toBe(false);

    release(); // The old answer comes back.
    await settle();
    expect((await registry.token(registry.snapshot().hosts[0]!.id))?.reveal()).toBe(TOKEN);
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: NEXT } });
    expect(service.queued()).toBeNull();
  });

  it("begins at once when the pairing under way holds nothing: waiting stopped, no poll out", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    await service.begin(nextHost());

    expect(step(service)).toMatchObject({ step: "confirm", target: { address: NEXT } });
    expect(registry.snapshot().hosts[0]?.pairing).toBe("kept"); // The stopped one stays kept.
  });

  it("waits for a token not yet kept, until it is kept or left", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    secrets.faults.fail("set");
    await clock.advance(2_000);
    await settle();
    expect(step(service).step).toBe("save_failed");
    await service.begin(nextHost());
    expect(step(service).step).toBe("save_failed");

    await service.retrySave();
    await settle();
    expect((await registry.token(registry.snapshot().hosts[0]!.id))?.reveal()).toBe(TOKEN);
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: NEXT } });
  });
});

describe("a build without a Host transport", () => {
  it("says so, and sends nothing", async () => {
    const service = new PairingService({
      registry,
      transport: null,
      clock,
      activity,
      newKey: () => "k".repeat(43),
      sha256: async () => "0".repeat(64),
    });
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "unsupported" });
    expect(network.received).toEqual([]);
  });
});

describe("the token, given once", () => {
  it("not kept by the secret store is held in memory, and kept on the next try without asking again", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    secrets.faults.fail("set");
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "save_failed", storage: "write_failed", outcome: "unchanged" });
    expect(registry.snapshot().hosts[0]?.token.state).toBe("none");
    const polls = network.count(`/api/pairing/requests/${host.lastRequest}`);

    await service.retrySave();
    await settle();
    expect(step(service).step).toBe("saved");
    expect(network.count(`/api/pairing/requests/${host.lastRequest}`)).toBe(polls);
    expect((await registry.token(registry.snapshot().hosts[0]!.id))?.reveal()).toBe(TOKEN);
  });

  it("already given to another run of the App means pairing again", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest, TOKEN);
    host.poll(host.lastRequest, host.requests.get(host.lastRequest)!.key); // Taken, and lost.
    await clock.advance(2_000);
    await settle();

    expect(step(service).step).toBe("token_lost");
    expect(registry.snapshot().hosts[0]?.token.state).toBe("none");
  });
});

describe("the Host's version", () => {
  const keysSent = () => network.received.filter((request) => request.deviceKey !== null).length;

  it("is checked before anything: an older Host gets no code and no key, and is named", async () => {
    host.version = "0.0.1";
    const service = pairing();
    await service.begin(invited());
    await settle();

    expect(step(service)).toMatchObject({ step: "incompatible", compatibility: { state: "incompatible", reason: "host_older" } });
    expect(network.received.map((request) => [request.method, request.path])).toEqual([["GET", "/hello"]]);
    expect(posts()).toEqual([]);
  });

  it("cannot confirm a Host without /hello, and tries nothing older", async () => {
    host.bootstrap = "none";
    const service = pairing();
    await service.begin(invited());
    await settle();

    expect(step(service)).toMatchObject({ step: "incompatible", compatibility: { state: "unconfirmed" } });
    expect(network.received.map((request) => request.path)).toEqual(["/hello"]);
  });

  it("pauses a wait when the Host's protocol changes: its key is not sent until they match again", async () => {
    const service = pairing();
    await waitingFor(service);
    expect(step(service)).toMatchObject({ step: "waiting", compatibility: null });

    host.protocol = "0".repeat(16); // Rebuilt from other sources while the request waits.
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: true, compatibility: { reason: "protocol_differs" } });
    const sent = keysSent();
    await clock.advance(30_000);
    await settle();
    expect(keysSent()).toBe(sent); // Only /hello meanwhile.
    expect(network.received.at(-1)?.path).toBe("/hello");
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");

    host.protocol = PROTOCOL;
    host.approve(host.lastRequest, TOKEN);
    await clock.advance(30_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "saved" });
  });

  it("resumed after a restart, checks the Host's version before its key is sent", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.version = "0.0.1";

    const restarted = pairing();
    const sent = keysSent();
    await restarted.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", compatibility: { reason: "host_older" } });
    expect(keysSent()).toBe(sent);
    expect(registry.snapshot().hosts).toHaveLength(1); // Kept, to wait for again.
  });

  it("says a server error while checking is one, sends nothing, and checks again when asked", async () => {
    network.fail("/hello", { status: 502, body: "<html>Bad Gateway</html>" });
    const service = pairing();
    await service.begin(invited());
    await settle();
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "server" });

    network.fail("/api/host", { status: 500, code: "internal" });
    await service.begin(invited());
    await settle();
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "server" });
    expect(posts()).toEqual([]);
    expect(network.received.every((request) => request.deviceKey === null && request.token === null)).toBe(true);

    await service.begin(invited());
    await settle();
    expect(step(service)).toMatchObject({ step: "confirm" });
  });

  it("resumed while the Host fails at /hello, waits, sending no key until it answers", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    network.fail("/hello", { status: 503, body: "Service Unavailable" });

    const restarted = pairing();
    const sent = keysSent();
    await restarted.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", interrupted: true, compatibility: null });
    expect(keysSent()).toBe(sent);

    host.approve(host.lastRequest, TOKEN);
    await clock.advance(30_000);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved" });
  });
});
