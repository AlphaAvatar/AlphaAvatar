/**
 * Pairing v2, on a clock and a network the tests control: the Host's version and identity
 * checked before anything is sent, a credential this device makes and keeps before any request
 * carries it, a challenge the identity signs before every request with it, the wait (stopped,
 * resumed, after a restart too), the Host's decision, withdrawing against an approval, the
 * device confirming itself, and the Host handed to supervision. Every Host, code, identity key
 * and credential here is synthetic.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import type { LocalNetwork, LocalNetworkAccess } from "../../src/platform/network";
import { runtimeLock } from "../../src/platform/storage/lock";
import { APP_VERSIONS, DeviceCredential, PROTOCOL, parseInvitation } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/connection/connection-supervisor";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import { PairingService, type PairingServiceOptions, type PairingStep, type PairingTarget } from "../../src/services/pairing/pairing";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeIdentity, FakeNetwork, counterKey, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HTTPS = "https://192.168.1.20:8091";
const CODE = "ABCD-EFGH";
const GENERATION = "0123456789abcdef";
const OWN_KEY = "k".repeat(43);
const EXPIRES = "2026-12-01T00:10:00Z";
const REQUESTS = "/api/pairing/requests/*";
const APP_VERSION = APP_VERSIONS.version;

let clock: FakeClock;
let network: FakeNetwork;
let secrets: MemorySecrets;
let records: MemoryRecords;
let registry: HostRegistry;
let activity: FakeActivity;
let host: FakeHost;
let keys: (bytes: number) => string;
let lock = 0;

/** A pairing service, as the App's runtime makes one: each run of the App a new one, over the
 * same storage. Random keys come from one counter across them, as from one random source. Its
 * pairing page is shown (`attach`), as when the user pairs; `shown: false` for none. */
function pairing(more: Partial<PairingServiceOptions> = {}, shown = true): PairingService {
  const service = new PairingService({
    registry,
    transport: network,
    crypto: testCrypto,
    newKey: keys,
    sha256: async (text) => sha256Hex(text),
    clock,
    activity,
    ...more,
  });
  if (shown) service.attach();
  return service;
}

/** An invitation as the Host makes it, for the fake Host `of` at `url`. */
function invited(url = HTTPS, more: Partial<PairingTarget> = {}, of: FakeHost = host): PairingTarget {
  const link =
    `alphaavatar://pair?v=2&ik=${of.identity.identityKey}&code=${CODE}&g=${GENERATION}` +
    `&expires=${encodeURIComponent(EXPIRES)}&r=${encodeURIComponent(url)}&spki=${OWN_KEY}`;
  const invitation = parseInvitation(link);
  return {
    kind: "invitation",
    address: invitation.url,
    routes: invitation.routes,
    code: invitation.code,
    generation: invitation.generation,
    expected: { identityKey: invitation.identityKey, spki: invitation.spki, expiresAt: invitation.expiresAt },
    deviceName: "Test phone",
    persistence: "remembered",
    ...more,
  };
}

function step(service: PairingService): PairingStep {
  return service.snapshot();
}

const puts = () => network.received.filter((request) => request.method === "PUT");
const credentialed = () => network.received.filter((request) => request.credential !== null);
const entryId = () => registry.snapshot().hosts[0]!.id;
const kept = () => registry.credential(entryId());
const pollPath = () => `/api/pairing/requests/${host.lastRequest}`;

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
  keys = counterKey();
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
  host = new FakeHost();
  host.certificate = { key: OWN_KEY, trusted: false, own: true }; // Its own, self-signed.
  host.code = CODE;
  network.hosts.set(HTTPS, host);
});

describe("checking the address", () => {
  it("pins the invitation's key, verifies the document its identity key signed, and sends nothing secret", async () => {
    const service = pairing();
    await service.begin(invited());

    expect(step(service)).toMatchObject({
      step: "confirm",
      host: { hostId: host.hostId, fingerprint: host.identity.fingerprint },
      transport: { state: "pinned", key: OWN_KEY, listed: true },
      scopes: ["manage"],
      compare: false,
    });
    expect(network.received.map((request) => [request.method, request.path, request.credential])).toEqual([
      ["GET", "/hello", null],
      ["GET", "/api/host/identity", null],
    ]);
  });

  it("follows another certificate key only when the invitation's identity signs a document listing it", async () => {
    host.certificate = { key: "x".repeat(43), trusted: false, own: true }; // Its key changed since.
    const service = pairing();
    await service.begin(invited());

    expect(network.refused).toContain(HTTPS); // The invitation's pin refused it in the handshake...
    expect(network.received.filter((request) => request.observed).map((request) => request.path)).toEqual(["/api/host/identity"]);
    expect(step(service)).toMatchObject({ step: "confirm", transport: { state: "pinned", key: "x".repeat(43) } });

    // A certificate the Host's identity does not list (a TLS proxy in between): never trusted.
    host.certificate = { key: "y".repeat(43), trusted: false, own: false };
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unverified", problem: "not_listed" });
    expect(puts()).toEqual([]);
  });

  it("in a browser, which sees no key, cannot reach a Host by its own certificate: nothing sent", async () => {
    network.asBrowser();
    const service = pairing();
    await service.begin(invited());

    expect(step(service)).toMatchObject({ step: "unreachable", reason: "network" });
    expect(network.received).toEqual([]);
  });

  it("over a certificate the system trusts, natively, pins the key the identity lists; in a browser, binds the origin", async () => {
    const PROXIED = "https://host.example";
    const proxied = new FakeHost(); // Behind a proxy whose certificate an authority issued.
    proxied.code = CODE;
    network.hosts.set(PROXIED, proxied);
    const target = { ...invited(PROXIED, {}, proxied), expected: { ...invited(PROXIED, {}, proxied).expected!, spki: null } };
    const native = pairing();
    await native.begin(target);
    expect(step(native)).toMatchObject({ step: "confirm", transport: { state: "pinned", key: "p".repeat(43), listed: true } });
    await native.request();
    await settle();
    const put = puts()[0]!;
    expect(put.pin).toBe("p".repeat(43)); // Held to the key from here on.
    expect(JSON.parse(network.received.find((request) => request.path === "/api/host/challenge")!.body!)).toMatchObject({ tls_spki: "p".repeat(43) });
    native.cancel();
    await registry.forget(entryId());

    network.asBrowser();
    proxied.code = CODE;
    const browser = pairing();
    await browser.begin(target);
    expect(step(browser)).toMatchObject({ step: "confirm", transport: { state: "system_trusted", key: null } });
    await browser.request();
    await settle();
    expect(step(browser).step).toBe("waiting");
    expect(puts().at(-1)?.pin).toBeNull();
  });

  it("for an address entered by hand, shows the identity's fingerprint to compare with the Host's screen", async () => {
    const service = pairing();
    await service.begin({ address: HTTPS, routes: [HTTPS], code: CODE, expected: null, deviceName: "Test phone", persistence: "session" });

    expect(step(service)).toMatchObject({
      step: "confirm",
      compare: true,
      host: { hostId: host.hostId, fingerprint: host.identity.fingerprint },
      transport: { state: "pinned", key: OWN_KEY },
    });
  });

  it("tells an unreachable address, another Host and an expired invitation apart, sending nothing", async () => {
    const service = pairing();
    await service.begin(invited("https://192.168.1.99:8091"));
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "network" });

    const named = invited();
    host.identity = new FakeIdentity(); // Another Host at the address, its own key served.
    await service.begin(named);
    expect(step(service)).toMatchObject({ step: "not_this_host" });

    await clock.advance(11 * 60_000);
    await service.begin(named);
    expect(step(service).step).toBe("invitation_expired");
    expect(puts()).toEqual([]);
  });

  it("shows a document that expired, or older than one seen, as not the Host's", async () => {
    host.issuedAt = clock.now() - 25 * 3600_000;
    const service = pairing();
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unverified", problem: "expired" });

    // Paired before at sequence 5: a document of sequence 3 is a replay.
    host.issuedAt = null;
    host.sequence = 5;
    const { hostId, identityKey, fingerprint } = host.identity;
    await registry.confirmIdentity({
      address: HTTPS,
      manual: true,
      record: null,
      name: "Mac",
      identity: { hostId, identityKey, fingerprint, sequence: 5 },
      trust: { kind: "pinned", pins: [OWN_KEY] },
      listed: { routes: [HTTPS], tlsSpki: [OWN_KEY] },
    });
    host.sequence = 3;
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unverified", problem: "replayed" });
    expect(puts()).toEqual([]);
  });

  it("refuses an address over plain HTTP to another machine as untrusted", async () => {
    network.hosts.set("http://192.168.1.20:8091", host);
    const service = pairing();
    await service.begin({ address: "http://192.168.1.20:8091", routes: [], code: CODE, expected: null, deviceName: "Phone", persistence: "session" });

    expect(step(service)).toMatchObject({ step: "untrusted", shown: null });
  });

  it("never takes a name beginning like a loopback address for this device: plain HTTP to it gets nothing", async () => {
    const named = "http://127.attacker.example:8091";
    network.hosts.set(named, host);
    const service = pairing();
    await service.begin({ address: named, routes: [], code: CODE, expected: null, deviceName: "Phone", persistence: "session" });
    expect(step(service)).toMatchObject({ step: "untrusted", shown: null });
    await service.request(); // Nothing to request from.
    await settle();

    expect(puts()).toEqual([]);
    expect(credentialed()).toEqual([]);
    expect(registry.snapshot().hosts).toEqual([]);
  });

  it("says a server error is one (reachable, answering with an error), sends nothing, and checks again when asked", async () => {
    network.fail("/hello", { status: 502, body: "<html>Bad Gateway</html>" });
    const service = pairing();
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "server" });

    network.fail("/api/host/identity", { status: 500, code: "internal" });
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "server" });
    expect(credentialed()).toEqual([]);
    expect(puts()).toEqual([]);

    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "confirm" });
  });
});

describe("requesting", () => {
  it("keeps its own credential before anything carries it, proves the Host, then sends only its hash", async () => {
    const service = pairing();
    await service.begin(invited());
    const release = network.hold(REQUESTS);
    const requesting = service.request();
    await settle();

    // Held at the Host's door: already kept here, with the identity it is for.
    const before = await kept();
    expect(before).toMatchObject({ stage: "unsent", hostId: host.hostId, identityKey: host.identity.identityKey, code: CODE });
    expect(host.requests.size).toBe(0);
    release();
    await requesting;
    await settle();

    const credential = (await kept())!.credential.reveal();
    const [put] = puts();
    expect(network.received.slice(2, 5).map((request) => [request.method, request.path])).toEqual([
      ["GET", "/api/host/identity"], // The Host as it is now, right before the step
      ["POST", "/api/host/challenge"],
      ["PUT", `/api/pairing/requests/${before!.requestId}`],
    ]);
    // The code with its generation (from the invitation): sent again once it ended, it is told so.
    expect(JSON.parse(put!.body!)).toEqual({ code: CODE, generation: GENERATION, device_name: "Test phone", scopes: ["manage"], credential_sha256: sha256Hex(credential) });
    expect(network.received.some((request) => (request.body ?? "").includes(credential))).toBe(false);

    const shown = step(service);
    const made = host.requests.get(before!.requestId)!;
    // The request code the Host chose, as it shows it to whoever decides.
    expect(shown).toMatchObject({ step: "waiting", interrupted: false, request: { kind: "invitation", scopes: ["manage"], comparisonCode: made.comparison } });
    expect(registry.snapshot().hosts[0]).toMatchObject({
      address: HTTPS,
      identity: { state: "confirmed", hostId: host.hostId, identityKey: host.identity.identityKey, sequence: 1 },
      routes: [{ address: HTTPS, source: "manual", trust: { kind: "pinned", pins: [OWN_KEY] } }],
      credential: { state: "pairing", stage: "sent" },
    });
    expect(JSON.stringify(registry.snapshot())).not.toContain(credential);
  });

  it("says why a request was not made, keeping nothing: a wrong code, no code, a conflicting ID", async () => {
    const service = pairing();
    await service.begin(invited(HTTPS, { code: "WRONG-CODE" }));
    await service.request();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "wrong_code" });
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");

    host.code = null;
    await service.begin(invited());
    await service.request();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "no_code" });

    host.code = CODE;
    network.fail(REQUESTS, { status: 409, code: "request_conflict" });
    await service.begin(invited());
    await service.request();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "conflict" });
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    expect(secrets.values.size).toBe(0);
  });

  it("sends nothing when the credential cannot be kept: what storage said, what it left and the save mode asked for come with it", async () => {
    const service = pairing();
    await service.begin(invited(HTTPS, { persistence: "session" }));
    secrets.faults.fail("set");
    await service.request();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "storage", entryId: null, storage: "write_failed", outcome: "unchanged", persistence: "session" });
    expect(network.received.map((request) => request.path)).toEqual(["/hello", "/api/host/identity"]);
  });

  it("says it saves the request here until it is kept, and only then that it sends it (two real steps, not a timer)", async () => {
    const service = pairing();
    await service.begin(invited());
    const kept = secrets.faults.hold("set"); // The credential's write, under way
    const requesting = service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "requesting", phase: "saving" });
    expect(puts()).toEqual([]);

    const sent = network.hold(REQUESTS);
    kept();
    await settle();
    expect(step(service)).toMatchObject({ step: "requesting", phase: "sending" });
    sent();
    await requesting;
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting" });
  });

  it("an answer that never came: kept, sent again as it was, the Host finding the same request", async () => {
    const service = pairing();
    await service.begin(invited());
    network.delay(REQUESTS); // The Host takes it; its answer never arrives.
    const requesting = service.request();
    await settle();
    await clock.advance(15_000);
    await requesting;

    const shown = step(service);
    expect(shown).toMatchObject({ step: "not_requested", reason: "unknown", entryId: entryId() });
    expect((await kept())?.stage).toBe("unsent");
    expect(host.requests.size).toBe(1);

    // Sent again (after a restart, say): the same ID and content find the same request.
    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting" });
    expect(host.requests.size).toBe(1);
    expect(new Set(puts().map((request) => request.path)).size).toBe(1);
    expect(new Set(puts().map((request) => request.body)).size).toBe(1);

    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(restarted).step).toBe("saved");
  });
});

describe("waiting", () => {
  it("approved: confirms itself with its credential, chooses the Host, and hands it to supervision", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "saved", scopes: ["manage"], persistence: "remembered" });
    expect(network.received.slice(-2).map((request) => [request.method, request.path])).toEqual([
      ["POST", "/api/host/challenge"],
      ["POST", "/api/devices/self/confirm"],
    ]);
    expect(host.requests.get(host.lastRequest)?.state).toBe("completed");
    expect([...host.devices.values()][0]?.confirmed).toBe(true);
    const saved = registry.snapshot();
    expect(saved.selectedId).toBe(saved.hosts[0]?.id);
    expect(saved.hosts[0]?.credential).toMatchObject({ state: "held", stage: "confirmed", deviceId: "device-1" });

    const supervisor = new ConnectionSupervisor({ registry, transport: network, crypto: testCrypto, newKey: keys, clock, activity });
    supervisor.start();
    await settle();
    expect(supervisor.snapshot().authorization).toMatchObject({ value: { state: "authorized" } });
    expect(supervisor.snapshot().transport).toMatchObject({ value: { state: "pinned", listed: true } });
    await supervisor.stop();
  });

  it.each([
    ["its approval", 0],
    ["its confirmation", 1],
  ] as const)("approved, %s not saved here: interrupted, never asked for again; going on confirms and saves it (O24)", async (_what, skip) => {
    const service = pairing();
    await waitingFor(service);
    const requests = () => network.received.filter((request) => request.method === "POST" && request.path === "/api/pairing/requests").length;
    const asked = requests();
    records.faults.fail("set", 1, { skip });
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "interrupted", storage: "write_failed" });
    // Its confirmation answered, only saving it failed: said so whatever stage the record holds (P5).
    expect((step(service) as { confirmed?: boolean }).confirmed === true).toBe(skip === 1);
    expect(registry.snapshot().hosts[0]?.credential.state).not.toBe("none"); // Its credential kept

    await service.resume(registry.snapshot().hosts[0]!.id);
    await settle();
    expect(step(service)).toMatchObject({ step: "saved", scopes: ["manage"] });
    expect(requests()).toBe(asked); // Never a second request
    expect(host.requests.get(host.lastRequest)?.state).toBe("completed");
    expect(host.devices.size).toBe(1);
  });

  it("its Host disconnected while it waits (the page closed): nothing sent, no confirmation; connected again, the same request goes on (review of 79730374, P2)", async () => {
    const service = pairing();
    await waitingFor(service);
    const entryId = registry.snapshot().hosts[0]!.id;
    service.detach(); // The page closed: waiting goes on, as it should
    const requests = () => network.received.filter((request) => request.method === "POST" && request.path === "/api/pairing/requests").length;
    const asked = requests();

    await registry.setConnected(entryId, false);
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting", disconnected: true });
    const sent = network.received.length;
    host.approve(host.lastRequest);
    await clock.advance(60_000);
    await settle();
    expect(network.received.length).toBe(sent); // No poll, no confirmation
    expect(host.requests.get(host.lastRequest)?.state).toBe("approved");

    await registry.setConnected(entryId, true);
    await clock.advance(0);
    await settle();
    // Confirmed; choosing it here is the page's, done once a page shows it again.
    expect(step(service)).toMatchObject({ step: "confirming" });
    expect(registry.snapshot().hosts[0]?.credential).toMatchObject({ state: "held", stage: "confirmed" });
    service.attach();
    await settle();
    expect(step(service)).toMatchObject({ step: "saved" });
    expect(requests()).toBe(asked); // The same request: never withdrawn, never asked again
    expect(network.received.some((request) => request.path.endsWith("/withdraw"))).toBe(false);
    expect(host.requests.get(host.lastRequest)?.state).toBe("completed");
  });

  it("proves the Host's identity before every poll, with a fresh nonce each time", async () => {
    const service = pairing();
    await waitingFor(service);
    await clock.advance(2_000);
    await clock.advance(2_000);

    const asked = network.received;
    const polls = asked.map((request, index) => [request, index] as const).filter(([request]) => request.method === "GET" && request.path === pollPath());
    expect(polls.length).toBeGreaterThanOrEqual(3);
    for (const [, index] of polls) expect(asked[index - 1]?.path).toBe("/api/host/challenge");
    const nonces = asked.filter((request) => request.path === "/api/host/challenge").map((request) => JSON.parse(request.body!).nonce);
    expect(new Set(nonces).size).toBe(nonces.length);
  });

  it("stops waiting here only: the request stays on the Host, and waiting resumes, after a restart too", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    const polls = network.count(pollPath());
    await clock.advance(60_000);

    expect(step(service).step).toBe("stopped");
    expect(network.count(pollPath())).toBe(polls);
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");

    // The App starts again: a new service, the same registry.
    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted).step).toBe("waiting");
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(restarted).step).toBe("saved");
  });

  it("review of 88eb5076, P2: paused, the Host approving or declining meanwhile is not known here until checked again; resuming reads that same request, never a new one", async () => {
    // Declined first: it drops what was kept, so the same Host is asked again for the approval.
    for (const decision of ["rejected", "approved"] as const) {
      host.code = CODE;
      const service = pairing();
      await waitingFor(service);
      const sent = puts().length;
      // Paused with no check under way (an answer already on its way is still acted on: "confirms
      // an approval a poll under way brings, though waiting was stopped meanwhile").
      service.stopWaiting();
      const paused = step(service);
      expect(paused.step).toBe("stopped");
      const polls = network.count(pollPath());

      // Decided on the Host while this device is not checking: nothing here changes, nothing is read.
      if (decision === "approved") host.approve(host.lastRequest);
      else host.decide(host.lastRequest, "rejected");
      await clock.advance(60_000);
      await settle();
      expect(step(service)).toEqual(paused); // Still only "paused here": neither the old wait nor the decision
      expect(network.count(pollPath())).toBe(polls);
      expect(network.count("/api/devices/self/confirm")).toBe(0); // An approval not gone on with

      // Resumed: that same request read, its decision found, nothing submitted again.
      await service.resume();
      await clock.advance(2_000);
      await settle();
      expect(step(service).step).toBe(decision === "approved" ? "saved" : "rejected");
      expect(puts()).toHaveLength(sent);
      service.cancel();
    }
  });

  it("ends as the Host decides, dropping what was kept: rejected, expired", async () => {
    for (const decision of ["rejected", "expired"] as const) {
      host.code = CODE;
      const service = pairing();
      await waitingFor(service);
      host.decide(host.lastRequest, decision);
      await clock.advance(2_000);
      await settle();
      expect(step(service).step).toBe(decision);
      expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
      service.cancel();
    }
    expect(secrets.values.size).toBe(0);
  });

  it("across a Host restart: confirmed by its credential if approved, else ended", async () => {
    const approved = pairing();
    await waitingFor(approved);
    host.approve(host.lastRequest);
    host.restart("2026-12-01T00:05:00Z"); // It knows no request any more, only the device.
    await clock.advance(2_000);
    await settle();
    expect(step(approved).step).toBe("saved");

    await registry.forget(entryId());
    host.code = CODE;
    const pending = pairing();
    await waitingFor(pending);
    host.restart("2026-12-01T00:06:00Z"); // Not approved: its credential is no device's.
    await clock.advance(2_000);
    await settle();
    expect(step(pending).step).toBe("invalidated");
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
  });

  it("approved before its expiry and gone on with after it: confirmed, never taken as expired by this clock", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.approve(host.lastRequest); // Approved in time...
    await clock.advance(11 * 60_000); // ...and this device comes back after the request's end.

    const restarted = pairing();
    await restarted.resume(entryId());
    await clock.advance(2_000);
    await settle();
    expect(step(restarted).step).toBe("saved");
    expect((await kept())?.stage).toBe("confirmed");
    expect([...host.devices.values()][0]?.confirmed).toBe(true);
  });

  // Eleven minutes of polls each 2 s, each let settle: longer than Jest's 5 s on a busy machine.
  it("ends a request the Host says expired, as it says it", async () => {
    const service = pairing();
    await waitingFor(service);
    await clock.advance(11 * 60_000);
    await settle();
    expect(step(service).step).toBe("expired");
  }, 60_000);

  it("keeps waiting through a network interruption, less often, then carries on", async () => {
    const service = pairing();
    await waitingFor(service);
    network.hosts.delete(HTTPS);
    await clock.advance(2_000);
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: true });

    network.hosts.set(HTTPS, host);
    host.approve(host.lastRequest);
    await clock.advance(8_000);
    await settle();
    expect(step(service).step).toBe("saved");
  });

  it("polls only while the App is in use, and at once when it is again", async () => {
    const service = pairing();
    await waitingFor(service);
    activity.set(false);
    const polls = network.count(pollPath());
    await clock.advance(60_000);
    expect(network.count(pollPath())).toBe(polls);

    activity.set(true);
    await settle();
    expect(network.count(pollPath())).toBe(polls + 1);
  });

  it("leaving the screen stops polling and keeps the pairing, to go on with later", async () => {
    const service = pairing();
    await waitingFor(service);
    service.cancel();
    const asked = network.received.length;
    await clock.advance(60_000);

    expect(step(service).step).toBe("idle");
    expect(network.received.length).toBe(asked);
    expect((await kept())?.stage).toBe("sent");
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");
  });

  it("drops an answer that arrives after it was left, which a later run finds again", async () => {
    const service = pairing();
    await waitingFor(service);
    network.honoursAborts = false; // The answer comes, however late.
    const release = network.hold(pollPath());
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    service.cancel();
    release(); // Approved, it says: to nobody.
    await settle();

    expect(step(service).step).toBe("idle");
    expect((await kept())?.stage).toBe("sent");
    await service.resume(entryId());
    await clock.advance(2_000);
    await settle();
    expect(step(service).step).toBe("saved");
  });

  it("stops polling a pairing forgotten meanwhile, in this tab or another: its credential is sent no more", async () => {
    const service = pairing();
    await waitingFor(service);
    await registry.forget(entryId());
    const sent = credentialed().length;
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    await clock.advance(60_000);
    expect(credentialed().length).toBe(sent);
  });

  it("stops polling a pairing replaced or dropped meanwhile (another tab): its credential is sent no more", async () => {
    for (const change of ["replaced", "dropped"] as const) {
      host.code = CODE;
      const service = pairing();
      await waitingFor(service);
      const id = entryId();
      const old = (await kept())!.credential.reveal();
      if (change === "dropped") {
        await registry.clearCredential(id);
      } else {
        const { hostId, identityKey, fingerprint } = host.identity;
        await registry.beginPairing(
          {
            address: HTTPS,
            manual: true,
            record: id,
            identity: { hostId, identityKey, fingerprint, sequence: 1 },
            trust: { kind: "pinned", pins: [OWN_KEY] },
            listed: { routes: [HTTPS], tlsSpki: [OWN_KEY] },
          },
          { requestId: "another-request-000001", credential: new DeviceCredential("another-synthetic-credential-0123456789"), kind: "invitation", code: CODE, deviceName: "Other tab", scopes: ["manage"], persistence: "session", expiresAt: null },
        );
      }
      const sent = credentialed().filter((request) => request.credential === old).length;
      await clock.advance(2_000);
      await settle();

      expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
      await clock.advance(60_000);
      expect(credentialed().filter((request) => request.credential === old).length).toBe(sent);
      service.cancel();
      await registry.forget(id);
    }
  });

  it("follows a TLS key the Host changed while it waited, once its identity signs it: approved, then confirmed, never paired again", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.approve(host.lastRequest); // Approved while this device is away...
    host.certificate = { key: "n".repeat(43), trusted: false, own: true }; // ...and its key renewed.
    host.sequence = 2;

    const restarted = pairing();
    await restarted.resume(entryId());
    await clock.advance(2_000);
    await settle();

    expect(step(restarted).step).toBe("saved");
    expect(network.received.some((request) => request.observed && request.path === "/api/host/identity")).toBe(true);
    expect(registry.snapshot().hosts[0]).toMatchObject({ routes: [{ trust: { kind: "pinned", pins: ["n".repeat(43)] } }], identity: { sequence: 2 } });
    const afterChange = network.received.slice(network.received.findIndex((request) => request.observed));
    expect(afterChange.filter((request) => request.credential !== null).every((request) => request.pin === "n".repeat(43))).toBe(true);
    expect(afterChange.some((request) => request.path === "/api/devices/self/confirm")).toBe(true);
  });

  it("confirms through a TLS key the Host changed after approving, once its identity signs it", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    network.fail("/api/devices/self/confirm", "network"); // Approved and kept so; confirming fails.
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "interrupted" });
    expect((await kept())?.stage).toBe("approved");

    host.certificate = { key: "n".repeat(43), trusted: false, own: true }; // Then its key renewed.
    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted).step).toBe("saved");
    expect([...host.devices.values()][0]?.confirmed).toBe(true);
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ pins: ["n".repeat(43)] });
  });

  it("keeps an approved pairing whose identity request is refused (a 401) before confirming: only confirming's own 401 drops it", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    network.fail("/api/devices/self/confirm", "network");
    await clock.advance(2_000);
    await settle();
    expect((await kept())?.stage).toBe("approved");

    network.fail("/api/host/identity", { status: 401, code: "unauthorized" }); // Not confirming's.
    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "interrupted" });
    expect((await kept())?.stage).toBe("approved");

    await restarted.resume(entryId());
    await settle();
    expect(step(restarted).step).toBe("saved");
  });

  it("keeps an unsent pairing whose identity request is refused (a 400): only submitting's own refusal drops it", async () => {
    const service = pairing();
    await service.begin(invited());
    network.delay(REQUESTS); // Its answer never comes: kept, unsent.
    const requesting = service.request();
    await settle();
    await clock.advance(15_000);
    await requesting;
    expect((await kept())?.stage).toBe("unsent");

    network.fail("/api/host/identity", { status: 400, code: "invalid_request" });
    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    // Checking the original request (its credential first) did not get through: all kept.
    expect(step(restarted)).toMatchObject({ step: "interrupted", entryId: entryId() });
    expect((await kept())?.stage).toBe("unsent");

    await restarted.resume(entryId());
    await settle();
    expect(step(restarted).step).toBe("waiting");
    expect(host.requests.size).toBe(1);
  });

  it("keeps a pairing whose challenge is refused (a 401) before revoking itself: only revoking's own 401 drops it", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.approve(host.lastRequest);
    network.fail("/api/host/challenge", { status: 401, code: "unauthorized" }, 1, 1); // The second: before revoking.
    await service.withdraw(entryId());
    await settle();

    expect(step(service)).toMatchObject({ step: "leaving", interrupted: true });
    expect((await kept())?.stage).toBe("leaving");
    expect(host.devices.size).toBe(1); // Still authorized there: not "left".

    await service.withdraw(entryId());
    await settle();
    expect(step(service).step).toBe("left");
    expect(host.devices.size).toBe(0);
  });

  it("withdraws through a TLS key the Host changed, once its identity signs it", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.certificate = { key: "n".repeat(43), trusted: false, own: true };
    await service.withdraw(entryId());
    await settle();

    expect(step(service).step).toBe("withdrawn");
    expect(host.requests.get(host.lastRequest)?.state).toBe("withdrawn");
  });

  it("takes only the poll's own 404 as the Host no longer having the request, not another request's", async () => {
    const service = pairing();
    await waitingFor(service);
    network.fail("/api/host/identity", { status: 404, code: "not_found" }); // A proxy's, say.
    await clock.advance(2_000);
    await settle();

    expect(step(service)).toMatchObject({ step: "waiting", interrupted: true });
    expect(network.paths()).not.toContain("/api/devices/self/confirm");
    expect((await kept())?.stage).toBe("sent");
  });

  it("keeps a pairing, sending nothing, over a key the Host's identity does not list (a TLS proxy in between)", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.approve(host.lastRequest);
    host.certificate = { key: "y".repeat(43), trusted: false, own: false };
    const sent = credentialed().length;

    const restarted = pairing();
    await restarted.resume(entryId());
    await clock.advance(30_000);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", interrupted: true });
    expect(credentialed().length).toBe(sent);
    expect((await kept())?.stage).toBe("sent");
    expect(registry.snapshot().hosts[0]?.routes[0]?.trust).toMatchObject({ pins: [OWN_KEY] });
  });

  it("never sends its credential to another identity that answers at the address", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    const impostor = new FakeHost();
    impostor.certificate = host.certificate;
    network.hosts.set(HTTPS, impostor);
    const sent = credentialed().length;

    const restarted = pairing();
    await restarted.resume(entryId());
    await clock.advance(30_000);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", interrupted: true });
    expect(credentialed().length).toBe(sent);
    expect((await kept())?.stage).toBe("sent"); // Kept for its own Host.
  });

  it("keeps the user's choice to be remembered, and its expiry, across a restart", async () => {
    const service = pairing();
    await waitingFor(service, invited(HTTPS, { persistence: "remembered" }));
    service.stopWaiting();

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved", persistence: "remembered" });
    expect([...secrets.values.values()][0]?.persistence).toBe("remembered");

    await registry.forget(entryId());
    host.code = CODE;
    const later = pairing();
    await waitingFor(later);
    later.stopWaiting();
    await clock.advance(11 * 60_000);
    const again = pairing();
    await again.resume(entryId());
    await settle();
    expect(step(again).step).toBe("expired");
  });
});

describe("withdrawing", () => {
  it("withdraws a pending request: the Host lists it withdrawn, and nothing is kept here", async () => {
    const service = pairing();
    await waitingFor(service);
    await service.withdraw();
    await settle();

    expect(step(service).step).toBe("withdrawn");
    expect(host.requests.get(host.lastRequest)?.state).toBe("withdrawn");
    expect(network.received.slice(-2).map((request) => [request.method, request.path])).toEqual([
      ["POST", "/api/host/challenge"],
      ["DELETE", pollPath()],
    ]);
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    expect(secrets.values.size).toBe(0);
  });

  it("review of 3acfe649, item 2: a withdrawal asked about another request than the one kept withdraws nothing; asked about this one, it is withdrawn", async () => {
    const service = pairing();
    await waitingFor(service);
    const kept = registry.snapshot().hosts[0]!.credential.requestId!;
    const sent = network.received.length;
    await service.withdraw(entryId(), "an-earlier-request");
    await settle();
    expect(network.received.length).toBe(sent); // Nothing asked of the Host
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("pairing"); // Kept as it was
    expect(step(service).step).toBe("waiting");

    await service.withdraw(entryId(), kept);
    await settle();
    expect(step(service).step).toBe("withdrawn");
    expect(host.requests.get(host.lastRequest)?.state).toBe("withdrawn");
  });

  it("review of effebfc3, item 1: two tabs over the same storage: R1's credential gone, its tab's withdrawal of no request, or of R1, never withdraws R2 made for the same Host in the other tab", async () => {
    // Tab A: R1, rejected by the Host: its credential dropped here.
    const tabA = pairing();
    await waitingFor(tabA);
    const r1 = host.lastRequest;
    host.decide(r1, "rejected");
    await clock.advance(5_000);
    await settle();
    expect(step(tabA).step).toBe("rejected");
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");

    // Tab B, over the same storage (its own registry): R2 for the same Host.
    let ids = 100;
    const other = new HostRegistry({ records, secrets, newId: () => `id-${(ids += 1)}`, now: () => new Date(clock.now()), lock: runtimeLock(`pairing-${lock}`) });
    await other.load();
    const tabB = pairing({ registry: other });
    await waitingFor(tabB);
    const r2 = host.lastRequest;
    expect(r2).not.toBe(r1);
    const sent = network.received.length;

    // Tab A, its page asked before R2 existed: of no request, or of R1. Neither touches R2.
    await tabA.withdraw(entryId(), null);
    await tabA.withdraw(entryId(), r1);
    await settle();
    expect(network.received.slice(sent).filter((request) => request.method === "DELETE")).toEqual([]);
    expect(host.requests.get(r2)?.state).toBe("pending");
    expect((await other.credential(entryId()))?.requestId).toBe(r2);

    // Tab B's own withdrawal of R2 is R2's.
    await tabB.withdraw(entryId(), r2);
    await settle();
    expect(host.requests.get(r2)?.state).toBe("withdrawn");
  });

  it("review of effebfc3, item 1: a withdrawal of R1 already waiting on storage while the other tab saves R2 for the same Host withdraws nothing", async () => {
    const tabA = pairing();
    await waitingFor(tabA);
    const r1 = host.lastRequest;
    host.decide(r1, "rejected");
    await clock.advance(5_000);
    await settle();
    expect(step(tabA).step).toBe("rejected");

    let ids = 100;
    const other = new HostRegistry({ records, secrets, newId: () => `id-${(ids += 1)}`, now: () => new Date(clock.now()), lock: runtimeLock(`pairing-${lock}`) });
    await other.load();
    const tabB = pairing({ registry: other });
    await tabB.begin(invited());
    await settle();
    // Tab B's request being saved (its record write held), tab A's withdrawal of R1 waits on the
    // same storage, and reads what is kept once B's write is done.
    const release = records.faults.hold("set");
    const requesting = tabB.request();
    await settle();
    const withdrawing = tabA.withdraw(entryId(), r1);
    await settle();
    release();
    await requesting;
    await withdrawing;
    await settle();
    const r2 = host.lastRequest;
    expect(r2).not.toBe(r1);
    expect(host.requests.get(r2)?.state).toBe("pending");
    expect(network.received.filter((request) => request.method === "DELETE" && request.path.endsWith(r2))).toEqual([]);
  });

  it("approved first: the approval stands, and the device revokes itself", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest); // Approved before the withdrawal arrives.
    await service.withdraw();
    await settle();

    expect(step(service).step).toBe("left");
    expect(network.received.slice(-3).map((request) => [request.method, request.path])).toEqual([
      ["DELETE", pollPath()],
      ["POST", "/api/host/challenge"],
      ["DELETE", "/api/devices/self"],
    ]);
    expect(host.devices.size).toBe(0);
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
  });

  it("approved first, disconnected while the withdrawal is answered: the revocation is not sent, leaving kept; connected again, the same leaving goes on (review of fec75feb, P1)", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    const entry = registry.snapshot().hosts[0]!.id;
    const answered = network.delay(pollPath()); // The Host answers the withdrawal; it reaches the App later
    const leaving = service.withdraw();
    await settle();
    await registry.setConnected(entry, false);
    answered();
    await leaving;
    await settle();

    expect(network.received.some((request) => request.method === "DELETE" && request.path === "/api/devices/self")).toBe(false);
    expect(host.devices.size).toBe(1); // Still authorized there
    expect(step(service)).toMatchObject({ step: "leaving", interrupted: true });
    expect((await kept())?.stage).toBe("leaving");
    expect(registry.snapshot().hosts[0]?.credential.state).not.toBe("none"); // Its credential kept

    await registry.setConnected(entry, true);
    await service.resume(entry);
    await settle();
    expect(step(service).step).toBe("left");
    expect(host.devices.size).toBe(0);
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
  });

  it.each([
    ["its identity read", "/api/host/identity", "hold"],
    ["the withdrawal's answer (approved)", "withdraw", "delay"],
  ] as const)("disconnected while leaving waits on %s: nothing more is sent, not even a challenge; leaving kept (review of 33cd792d)", async (_what, at, how) => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    const entry = registry.snapshot().hosts[0]!.id;
    const release = at === "withdraw" ? network.delay(pollPath()) : how === "hold" ? network.hold(at) : network.delay(at);
    const leaving = service.withdraw();
    await settle();
    await registry.setConnected(entry, false);
    const sent = network.received.length;
    release();
    await leaving;
    await clock.advance(60_000);
    await settle();

    expect(network.received.slice(sent).map((request) => `${request.method} ${request.path}`)).toEqual([]);
    expect(step(service)).toMatchObject({ step: "leaving", interrupted: true });
    expect((await kept())?.stage).toBe("leaving");
    expect(host.devices.size).toBe(1);
  });

  it("without an answer, keeps what it needs as leaving, and finishes on the next run", async () => {
    const service = pairing();
    await waitingFor(service);
    network.fail(REQUESTS, "network");
    await service.withdraw();
    await settle();

    expect(step(service)).toMatchObject({ step: "leaving", interrupted: true });
    expect((await kept())?.stage).toBe("leaving");
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted).step).toBe("withdrawn");
    expect(host.requests.get(host.lastRequest)?.state).toBe("withdrawn");
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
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

  it("ends, sending nothing, when the saved Host it was made for no longer has the route checked", async () => {
    const saved = await registry.add({ name: "Mac", address: HTTPS });
    const service = pairing();
    await service.begin(invited());
    expect(step(service).step).toBe("confirm");

    // After the check, another tab points the saved record elsewhere.
    const tab = await otherTab();
    await tab.addRoute(saved.id, OTHER);
    await tab.removeRoute(saved.id, HTTPS);
    await service.request();
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    expect(puts()).toEqual([]);
    expect(network.received.some((request) => request.path === "/api/host/challenge")).toBe(false);
    expect(registry.snapshot().hosts).toEqual([
      expect.objectContaining({ id: saved.id, address: OTHER, identity: expect.objectContaining({ state: "unconfirmed" }), routes: [{ address: OTHER, source: "manual", trust: null }] }),
    ]);

    // Checking again is the user's choice: made for no saved record, it saves the Host anew.
    await service.begin(invited());
    await service.request();
    await settle();
    expect(puts().map((request) => request.origin)).toEqual([HTTPS]);
    expect(registry.snapshot().hosts.map((saved) => saved.address)).toEqual([OTHER, HTTPS]);
  });

  it("is made for the Host saved as storage holds it, not as this tab last read it", async () => {
    expect(registry.snapshot().hosts).toEqual([]);
    const tab = await otherTab();
    const saved = await tab.add({ name: "Mac", address: HTTPS });
    expect(registry.snapshot().hosts).toEqual([]); // This tab's copy is still empty.

    const service = pairing();
    await service.begin(invited()); // Made for it, read from storage.
    expect(step(service).step).toBe("confirm");
    await tab.forget(saved.id); // The other tab forgets it.
    await service.request();
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    expect(puts()).toEqual([]);
    expect((await otherTab()).snapshot().hosts).toEqual([]);
  });

  it("checks nothing when what is saved cannot be read: a failed read is not none", async () => {
    const service = pairing();
    records.faults.fail("get");
    await service.begin(invited());
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "storage" });
    expect(network.received).toEqual([]);
  });

  it("checks nothing once left while what is saved is being read", async () => {
    const service = pairing();
    const release = records.faults.hold("get");
    const checking = service.begin(invited());
    await settle();
    service.cancel();
    release();
    await checking;
    await settle();

    expect(step(service)).toEqual({ step: "idle" });
    expect(network.received).toEqual([]);
  });

  it("never brings back a saved Host forgotten in another tab before its pairing is kept", async () => {
    const saved = await registry.add({ name: "Mac", address: HTTPS });
    const service = pairing();
    await service.begin(invited());
    const tab = await otherTab();

    // The other tab takes the lock first: its forget holds it, on a leftover secret's removal.
    await secrets.set(`alphaavatar.credential.${saved.id}.left`, "{}", "session");
    const release = secrets.faults.hold("delete");
    const forgetting = tab.forget(saved.id);
    await settle();
    const requesting = service.request(); // Its one write waits for the lock.
    await settle();
    release();
    await Promise.all([forgetting, requesting]);
    await settle();

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "saved_changed" });
    expect(puts()).toEqual([]);
    expect((await otherTab()).snapshot().hosts).toEqual([]);
  });

  it("finds a Host already paired here, and sends it nothing new", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(service).step).toBe("saved");

    host.code = CODE;
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "already_paired", entryId: entryId() });
    expect(host.requests.size).toBe(1);
  });
});

describe("polling", () => {
  it("never overlaps: back in the foreground during a poll whose answer is late, no second one is sent", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    const release = network.delay(pollPath()); // The answer is produced now; it arrives late.
    await clock.advance(2_000);
    const polls = network.count(pollPath());

    activity.set(false);
    activity.set(true);
    await settle();
    expect(network.count(pollPath())).toBe(polls);

    release();
    await settle();
    expect(step(service).step).toBe("saved");
  });

  it("confirms an approval a poll under way brings, though waiting was stopped meanwhile", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    const release = network.delay(pollPath());
    await clock.advance(2_000);
    service.stopWaiting();
    expect(step(service).step).toBe("stopped");

    release();
    await settle();
    expect(step(service).step).toBe("saved");
  });
});

describe("an address this page may not connect to", () => {
  const ALIAS = "http://127.0.0.2:8091";
  beforeEach(() => {
    network.asBrowser();
    network.reaches = (origin) => origin.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost):/.test(origin);
  });

  it("is said to be out of this page's reach, not a network failure: nothing sent, no other address put in its place", async () => {
    network.hosts.set(ALIAS, host);
    const service = pairing();
    const sent = network.received.length;
    await service.begin(invited(ALIAS));
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "blocked", target: { address: ALIAS } });
    expect(network.received.length).toBe(sent);
  });

  it("among a Host's routes, only those the page may reach are tried", async () => {
    const LOOPBACK = "http://127.0.0.1:8091";
    network.hosts.set(ALIAS, host);
    network.hosts.set(LOOPBACK, host);
    const service = pairing();
    await service.begin({ ...invited(ALIAS), routes: [ALIAS, LOOPBACK] });
    await settle();
    expect(network.received.some((request) => request.origin === ALIAS)).toBe(false);
    expect(network.received.some((request) => request.origin === LOOPBACK)).toBe(true);
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: LOOPBACK } });
  });
});

describe("a new invitation", () => {
  const NEXT = "https://192.168.1.40:8091";

  function nextHost(): PairingTarget {
    const other = new FakeHost();
    other.certificate = { key: OWN_KEY, trusted: false, own: true };
    other.code = CODE;
    network.hosts.set(NEXT, other);
    return invited(NEXT, { persistence: "session" }, other);
  }

  it("waits for a poll whose answer is on its way, then begins", async () => {
    const service = pairing();
    await waitingFor(service);
    host.approve(host.lastRequest);
    const release = network.delay(pollPath());
    await clock.advance(2_000);
    service.stopWaiting();
    await service.begin(nextHost());

    expect(step(service).step).toBe("stopped");
    expect(service.queued()?.address).toBe(NEXT);
    expect(network.received.some((request) => request.origin === NEXT)).toBe(false);

    release();
    await settle();
    expect(registry.snapshot().hosts[0]?.credential.stage).toBe("confirmed");
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: NEXT } });
    expect(service.queued()).toBeNull();
  });

  it("begins at once when the pairing under way holds nothing out: the stopped one stays kept", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    await service.begin(nextHost());

    expect(step(service)).toMatchObject({ step: "confirm", target: { address: NEXT } });
    expect(registry.snapshot().hosts[0]?.credential).toMatchObject({ state: "pairing", stage: "sent" });
  });
});

describe("a platform that cannot pair", () => {
  it("without a Host transport, or without cryptography, says so and sends nothing", async () => {
    for (const lacking of [{ transport: null }, { crypto: null }]) {
      const service = pairing(lacking);
      await service.begin(invited());
      expect(step(service)).toMatchObject({ step: "unreachable", reason: "unsupported" });
    }
    expect(network.received).toEqual([]);
  });
});

describe("the Host's version", () => {
  it("is checked before anything: an older Host gets no code and no credential, and is named", async () => {
    host.version = "0.0.1";
    const service = pairing();
    await service.begin(invited());
    await settle();

    expect(step(service)).toMatchObject({ step: "incompatible", compatibility: { state: "incompatible", reason: "host_older" } });
    expect(network.received.map((request) => [request.method, request.path])).toEqual([["GET", "/hello"]]);
  });

  it("cannot confirm a Host without /hello, and tries nothing older", async () => {
    host.bootstrap = "none";
    const service = pairing();
    await service.begin(invited());
    await settle();

    expect(step(service)).toMatchObject({ step: "incompatible", compatibility: { state: "unconfirmed" } });
    expect(network.received.map((request) => request.path)).toEqual(["/hello"]);
  });

  it("pauses a wait when the Host's protocol changes: its credential is not sent until they match again", async () => {
    const service = pairing();
    await waitingFor(service);
    expect(step(service)).toMatchObject({ step: "waiting", compatibility: null });

    host.protocol = "0".repeat(16); // Rebuilt from other sources while the request waits.
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: true, compatibility: { reason: "protocol_differs" } });
    const sent = credentialed().length;
    await clock.advance(30_000);
    await settle();
    expect(credentialed().length).toBe(sent); // Only /hello meanwhile.
    expect(network.received.at(-1)?.path).toBe("/hello");

    host.protocol = PROTOCOL;
    host.approve(host.lastRequest);
    await clock.advance(30_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "saved" });
  });

  it("resumed after a restart, checks the Host's version before its credential is sent", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.version = "0.0.1";

    const restarted = pairing();
    const sent = credentialed().length;
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", compatibility: { reason: "host_older" } });
    expect(credentialed().length).toBe(sent);
    expect((await kept())?.stage).toBe("sent"); // Kept, to wait for again.
  });

  it("gone on with unsent while the Host is another version: kept, the version said, then sent again as it was", async () => {
    const service = pairing();
    await service.begin(invited());
    records.faults.fail("set", 1, { skip: 1 }); // Kept, sent; its stage "sent" not written.
    await service.request();
    await settle();
    expect((await kept())?.stage).toBe("unsent");
    service.stopWaiting();
    host.approve(host.lastRequest); // The Host has it, and approves it.
    host.version = "0.0.1"; // Then runs another release.

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "incompatible", entryId: entryId(), target: null, compatibility: { reason: "host_older" } });
    expect((await kept())?.stage).toBe("unsent"); // Kept: never taken as refused.
    expect(host.devices.size).toBe(1);

    host.version = APP_VERSION; // Upgraded.
    await restarted.resume(entryId());
    await clock.advance(2_000);
    await settle();
    expect(step(restarted).step).toBe("saved");
    expect(host.requests.size).toBe(1); // The same request, found again.
  });

  it("resumed while the Host fails at /hello, waits, sending no credential until it answers", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    network.fail("/hello", { status: 503, body: "Service Unavailable" });

    const restarted = pairing();
    const sent = credentialed().length;
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", interrupted: true, compatibility: null });
    expect(credentialed().length).toBe(sent);

    host.approve(host.lastRequest);
    await clock.advance(30_000);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved" });
  });
});

describe("routes", () => {
  const REMOTE = "https://host.example";
  const PROXY = "p".repeat(43);
  let device: FakeDeviceNetwork;

  /** The Host on two routes: its own certificate on the LAN (`HTTPS`), a proxy's (an
   * authority's) on the remote route, both keys its identity's; an invitation naming both. */
  function twoRoutes(kind: ConstructorParameters<typeof FakeDeviceNetwork>[0] = "wifi"): PairingTarget {
    device = new FakeDeviceNetwork(kind);
    host.routes = [HTTPS, REMOTE];
    host.vouches = [OWN_KEY, PROXY];
    network.hosts.set(REMOTE, host);
    network.certificates.set(REMOTE, { key: PROXY, trusted: true, own: false });
    const link =
      `alphaavatar://pair?v=2&ik=${host.identity.identityKey}&code=${CODE}&g=${GENERATION}&expires=${encodeURIComponent(EXPIRES)}` +
      `&r=${encodeURIComponent(HTTPS)}&r=${encodeURIComponent(REMOTE)}&spki=${OWN_KEY}`;
    const read = parseInvitation(link);
    return { ...invited(), address: read.url, routes: read.routes };
  }

  it("checks over every route the invitation names, an unreachable LAN holding nothing up, and saves the Host with them", async () => {
    const target = twoRoutes();
    network.silent.add(HTTPS);
    const service = pairing({ network: device });
    void service.begin(target);
    await settle(); // Its saved Hosts read: the probe begins.
    await clock.advance(249);
    expect(step(service).step).toBe("checking");
    await clock.advance(1);
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: REMOTE }, transport: { state: "pinned", key: PROXY } });

    await service.request();
    await settle();
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(service).step).toBe("saved");
    expect(network.at(HTTPS).every((request) => request.credential === null)).toBe(true);
    expect(registry.snapshot().hosts[0]).toMatchObject({
      routes: [
        { address: REMOTE, source: "manual", trust: { kind: "pinned", pins: [PROXY, OWN_KEY] } },
        { address: HTTPS, source: "host", trust: null },
      ],
      preferred: { wifi: REMOTE },
      credential: { state: "held" },
    });
  });

  it("never sends a change whose answer was lost again over another route by itself: the same request found when the user goes on", async () => {
    const target = twoRoutes();
    const service = pairing({ network: device });
    await service.begin(target);
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: HTTPS } });
    network.delay(`${HTTPS}${REQUESTS}`); // The Host takes it over the LAN; its answer never arrives.
    const requesting = service.request();
    await settle();
    await clock.advance(15_000);
    await requesting;

    expect(step(service)).toMatchObject({ step: "not_requested", reason: "unknown", entryId: entryId() });
    expect(puts().map((request) => request.origin)).toEqual([HTTPS]); // Once, over one route.
    expect(host.requests.size).toBe(1);
    await clock.advance(60_000);
    expect(puts()).toHaveLength(1); // Nothing sends it again by itself.

    // The user goes on, the LAN gone: the same request ID over the remote route, which the
    // Host finds as the same request; never a second one.
    network.silent.add(HTTPS);
    const resuming = service.resume(entryId());
    await settle();
    await clock.advance(250);
    await resuming;
    expect(step(service)).toMatchObject({ step: "waiting" });
    expect(puts().map((request) => request.origin)).toEqual([HTTPS, REMOTE]);
    expect(new Set(puts().map((request) => `${request.path} ${request.body}`)).size).toBe(1);
    expect(host.requests.size).toBe(1);
  });

  it("checks again over the new network when it changes during a check", async () => {
    const target = twoRoutes("cellular");
    network.silent.add(REMOTE); // Away, the only route tried does not answer.
    const service = pairing({ network: device });
    void service.begin(target);
    await settle();
    await clock.advance(1_000);
    expect(step(service).step).toBe("checking");
    expect(network.at(HTTPS)).toEqual([]);

    device.change("wifi");
    await settle();
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: HTTPS } });
  });

  it("polls over another route once the one taken keeps failing its poll", async () => {
    const target = twoRoutes();
    const service = pairing({ network: device });
    await service.begin(target);
    await service.request();
    await settle();
    expect(step(service).step).toBe("waiting");
    const polls = () => network.received.filter((request) => request.method === "GET" && request.path.startsWith("/api/pairing/requests/"));

    network.fail(`${HTTPS}${REQUESTS}`, { status: 502, body: "Bad Gateway" }, 100);
    await clock.advance(2_000);
    expect(polls().at(-1)?.origin).toBe(HTTPS);
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: true });
    await clock.advance(30_000);
    expect(polls().at(-1)?.origin).toBe(REMOTE);
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: false });
    expect(puts()).toHaveLength(1);
  });

  it("lets a change answered late, after the network changed, demote nothing on the new network", async () => {
    const target = twoRoutes();
    network.silent.add(REMOTE); // Only the LAN answers.
    const service = pairing({ network: device });
    void service.begin(target);
    await settle();
    await clock.advance(10);
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: HTTPS } });

    // The request goes over the LAN; the network changes; then its answer comes: a 502.
    const late = network.hold(`${HTTPS}${REQUESTS}`);
    network.fail(`${HTTPS}${REQUESTS}`, { status: 502, body: "Bad Gateway" });
    const requesting = service.request();
    await settle();
    device.change("wifi");
    late();
    await requesting;
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "unknown" });

    // Going on, on the new network: the LAN still first, not after the remote route's 10 s.
    void service.resume(entryId());
    await settle();
    await clock.advance(10);
    expect(step(service).step).toBe("waiting");
    expect(puts().map((request) => request.origin)).toEqual([HTTPS, HTTPS]);
    expect(host.requests.size).toBe(1);
  });

  it("ends a poll under way when the network changes and polls again at once over the new one, sending no change again", async () => {
    const target = twoRoutes("cellular");
    const service = pairing({ network: device });
    await service.begin(target);
    await service.request();
    await settle();
    expect(step(service).step).toBe("waiting");
    const polls = () => network.received.filter((request) => request.method === "GET" && request.path.startsWith("/api/pairing/requests/"));
    const before = polls().length;

    network.hold(`${REMOTE}${REQUESTS}`); // The next poll, over the remote route, gets no answer.
    await clock.advance(2_000);
    expect(polls()).toHaveLength(before + 1);
    device.change("wifi");
    await settle();
    expect(polls()).toHaveLength(before + 2); // At once, not after its backoff.
    expect(polls().at(-1)?.origin).toBe(HTTPS);
    expect(step(service)).toMatchObject({ step: "waiting", interrupted: false });
    expect(puts()).toHaveLength(1);

    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(service).step).toBe("saved");
  });
});

describe("a first device on the Host's own computer", () => {
  /** The Host's local entry: this computer's browser's, plain HTTP on loopback. */
  const HERE = "http://127.0.0.1:8091";

  beforeEach(() => {
    network.asBrowser();
    network.hosts.set(HERE, host);
  });

  function local(service: PairingService): Promise<void> {
    return service.beginLocal({ address: HERE, deviceName: "AlphaAvatar in a browser", persistence: "session" });
  }

  const localPuts = () => puts().filter((request) => request.path.startsWith("/api/pairing/local/"));

  /** The kept local request, as the Host received it although its answer was lost. */
  async function arrived(): Promise<string> {
    const held = (await kept())!;
    const made = host.submitLocal(held.requestId, { device_name: held.deviceName, scopes: [...held.scopes], credential_sha256: sha256Hex(held.credential.reveal()) }, clock.now());
    expect(made.status).toBe(200);
    return held.requestId;
  }

  it("asks without a code for manage and pair, shows the Host's request code, and is saved once approved", async () => {
    const service = pairing();
    await local(service);
    expect(step(service)).toMatchObject({ step: "confirm", target: { kind: "local", address: HERE }, scopes: ["manage", "pair"], compare: false });
    await service.request();
    await settle();

    const [put] = localPuts();
    expect(put!.path).toBe(`/api/pairing/local/${host.lastRequest}`);
    expect(JSON.parse(put!.body!)).toEqual({ device_name: "AlphaAvatar in a browser", scopes: ["manage", "pair"], credential_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const made = host.requests.get(host.lastRequest)!;
    expect(step(service)).toMatchObject({ step: "waiting", request: { kind: "local", comparisonCode: made.comparison } });

    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "saved", scopes: ["manage", "pair"] });
    expect(host.firstOpen).toBe(false);
  });

  it("says when the Host takes no first device, closed or another request waiting, and sends nothing", async () => {
    host.firstOpen = false;
    const service = pairing();
    await local(service);
    expect(step(service)).toMatchObject({ step: "local_unavailable", reason: "closed" });

    host.firstOpen = true;
    host.submitLocal("someone-else-request01", { device_name: "Other", scopes: ["manage", "pair"], credential_sha256: "b".repeat(64) }, clock.now());
    await local(service);
    expect(step(service)).toMatchObject({ step: "local_unavailable", reason: "waiting" });
    expect(localPuts()).toEqual([]);
    expect(registry.snapshot().hosts).toEqual([]);
  });

  it("approved and stored, its answer lost, the Host restarted: sent again, refused as closed, the credential confirms the same device", async () => {
    const service = pairing();
    await local(service);
    network.fail("/api/pairing/local/*", "network"); // No answer came.
    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "unknown" });
    expect((await kept())!.stage).toBe("unsent");

    // It had reached the Host, which approved it (closing the first authorization), then restarted.
    host.approve(await arrived());
    host.restart("2026-12-01T00:05:00Z");
    const devices = host.devices.size;

    await service.resume(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "saved", scopes: ["manage", "pair"] });
    expect(host.devices.size).toBe(devices); // The same device: none other made
    expect(host.requests.size).toBe(0); // Nor a second request
    expect((await kept())!.stage).toBe("confirmed");
  });

  it("refused as closed and never approved: only the Host refusing the credential ends it; no answer keeps everything", async () => {
    const service = pairing();
    await local(service);
    network.fail("/api/pairing/local/*", "network");
    await service.request();
    await settle();
    host.firstOpen = false; // Another device was granted pair meanwhile.

    // Confirming gets no answer: kept, credential and request alike, to go on with.
    network.fail("/api/devices/self/confirm", "network");
    await service.resume(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "interrupted" });
    expect((await kept())!.stage).toBe("unsent");

    // The Host refuses the credential when asked: it ends as closed, and nothing stays here.
    await service.resume(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "closed" });
    expect(await kept()).toBeNull();
  });

  it("refused because another request waits: confirmed first, then said busy", async () => {
    const service = pairing();
    await local(service);
    network.fail("/api/pairing/local/*", "network");
    await service.request();
    await settle();
    host.submitLocal("someone-else-request01", { device_name: "Other", scopes: ["manage", "pair"], credential_sha256: "b".repeat(64) }, clock.now());

    await service.resume(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "busy" });
    expect(network.received.some((request) => request.path === "/api/devices/self/confirm")).toBe(true);
    expect(await kept()).toBeNull();
  });

  it("goes on with the local request it keeps for this Host, never a second one beside it", async () => {
    const first = pairing();
    await local(first);
    await first.request();
    await settle();
    const requestId = host.lastRequest;
    await first.close();

    const again = pairing(); // The page opened again, the App started again.
    await local(again);
    await settle();
    // Its request code, as the Host says it again when asked (none kept here).
    expect(step(again)).toMatchObject({ step: "waiting", request: { kind: "local", requestId, comparisonCode: host.requests.get(requestId)!.comparison } });
    expect(localPuts()).toHaveLength(1);
    expect(host.requests.size).toBe(1);
  });

  it("waiting, says whether the Host application's window is shown, as that application told the Host", async () => {
    const service = pairing();
    await local(service);
    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting", hostWindow: null }); // No application said
    host.hostWindow = "closed";
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting", hostWindow: "closed" });
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending"); // Closing decided nothing
  });

  it("approved first, then canceled: its access removed (it revokes itself), saying which Host and name, to review that Host again", async () => {
    const service = pairing();
    await local(service);
    await service.request();
    await settle();
    const release = network.delay(`/api/pairing/requests/${host.lastRequest}`); // The poll answered late
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await service.withdraw();
    await settle();
    release();
    await settle();
    expect(step(service)).toMatchObject({ step: "left", ended: "revoked", approved: true, of: { kind: "local", address: HERE, deviceName: "AlphaAvatar in a browser" } });
    expect(host.devices.size).toBe(0);
  });

  it("rejected or withdrawn, says which Host and name it was, to review that Host's access again: nothing asked", async () => {
    const service = pairing();
    await local(service);
    await service.request();
    await settle();
    host.decide(host.lastRequest, "rejected");
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "rejected", of: { kind: "local", address: HERE, deviceName: "AlphaAvatar in a browser" } });
    const sent = localPuts().length;

    await service.begin({ kind: "local", address: HERE, routes: [HERE], code: "", generation: null, expected: null, deviceName: "AlphaAvatar in a browser", persistence: "session" });
    await settle();
    expect(step(service)).toMatchObject({ step: "confirm", target: { kind: "local", address: HERE } });
    expect(localPuts().length).toBe(sent); // Reviewing asks nothing
  });

  it("sends nothing when it cannot keep its credential first", async () => {
    const service = pairing();
    await local(service);
    secrets.faults.fail("set");
    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "storage" });
    expect(localPuts()).toEqual([]);
  });

  it("finds the Host serving this page only at its local entry's own origin, answering /hello", async () => {
    expect(await pairing({ pageOrigin: HERE }).localEntry()).toBe(HERE);
    for (const origin of ["http://localhost:8091", "https://127.0.0.1:8091", "https://app.example", null]) {
      network.hosts.set(origin ?? "none", host);
      expect(await pairing({ pageOrigin: origin }).localEntry()).toBeNull();
    }
    host.bootstrap = "unreadable"; // Something else answers there.
    expect(await pairing({ pageOrigin: HERE }).localEntry()).toBeNull();
    network.hosts.delete(HERE); // Nothing listens.
    expect(await pairing({ pageOrigin: HERE }).localEntry()).toBeNull();
    expect(network.received.every((request) => request.path === "/hello")).toBe(true);
  });
});

describe("a request whose answer was lost, possibly sent", () => {
  const confirms = () => network.received.filter((request) => request.path === "/api/devices/self/confirm").length;

  /** A request kept unsent: its answer never came. With `arrived`, the Host had it all the same. */
  async function lost(service: PairingService, target = invited()): Promise<void> {
    await service.begin(target);
    await settle();
    network.delay(REQUESTS);
    const requesting = service.request();
    await settle();
    await clock.advance(15_000);
    await requesting;
    expect((await kept())?.stage).toBe("unsent");
  }

  /** What the Host received of the kept request, its answer lost. */
  async function arrived(): Promise<string> {
    const held = (await kept())!;
    const made = host.submit(held.requestId, { code: held.code, generation: held.generation ?? undefined, device_name: held.deviceName, scopes: [...held.scopes], credential_sha256: sha256Hex(held.credential.reveal()) }, clock.now());
    expect(made.status).toBe(200);
    return held.requestId;
  }

  it("is sent at once the first time: nothing confirmed before a request never made", async () => {
    const service = pairing();
    await waitingFor(service);
    expect(confirms()).toBe(0);
    expect(step(service).step).toBe("waiting");
  });

  it("approved, then the Host restarted with a new code: its credential confirms the same device; nothing sent again, nothing counted", async () => {
    const service = pairing();
    await lost(service);
    host.approve(await arrived());
    host.restart("2026-12-01T00:05:00Z");
    host.code = "NEW0-CODE";
    host.generation = "fedcba9876543210";
    const devices = host.devices.size;
    const putsBefore = puts().length;

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved" });
    expect(host.devices.size).toBe(devices);
    expect(puts().length).toBe(putsBefore); // Never sent again
    expect(host.wrongCodes).toBe(0);
    expect((await kept())?.stage).toBe("confirmed");
  });

  it("never approved, the Host restarted with a new code: the request sent again names its code's generation, is told it ended, and nothing is counted", async () => {
    const service = pairing();
    await lost(service);
    await arrived(); // Reached the Host, which restarted before deciding it.
    host.restart("2026-12-01T00:05:00Z");
    host.code = "NEW0-CODE";
    host.generation = "fedcba9876543210";

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(confirms()).toBeGreaterThanOrEqual(1); // Its credential asked first: no device's
    const sent = puts().at(-1)!;
    expect(JSON.parse(sent.body!)).toMatchObject({ generation: GENERATION });
    expect(step(restarted)).toMatchObject({ step: "not_requested", reason: "no_code" });
    expect(host.wrongCodes).toBe(0);
    expect(host.requests.size).toBe(0);
    expect(await kept()).toBeNull(); // No device holds it, and no request: nothing to keep
  });

  it("still waiting on a Host that never restarted: confirmed to be no device's, sent again, found as the same request, then approved", async () => {
    const service = pairing();
    await lost(service);
    const requestId = await arrived();

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "waiting", request: { requestId } });
    expect(host.requests.size).toBe(1);
    host.approve(requestId);
    await clock.advance(2_000);
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved" });
  });

  it("approved between its confirmation (refused) and its sending again: the Host says the credential is a device's, and it confirms", async () => {
    const service = pairing();
    await lost(service);
    host.approve(await arrived());
    host.restart("2026-12-01T00:05:00Z");
    // The confirmation ran before the approval was written: refused once, as a credential unknown.
    network.fail("/api/devices/self/confirm", { status: 401, code: "unauthorized" });
    const devices = host.devices.size;

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved" });
    expect(host.devices.size).toBe(devices);
    expect(host.requests.size).toBe(0);
  });

  describe("a new invitation that comes while it is checked", () => {
    const NEXT = "https://192.168.1.41:8091";
    const CONFIRM = "/api/devices/self/confirm";

    function nextHost(expired = false): PairingTarget {
      const other = new FakeHost();
      other.certificate = { key: OWN_KEY, trusted: false, own: true };
      other.code = CODE;
      network.hosts.set(NEXT, other);
      const target = invited(NEXT, { persistence: "session" }, other);
      return expired ? { ...target, expected: { ...target.expected!, expiresAt: clock.now() - 1 } } : target;
    }

    /** A request kept unsent and resumed: its confirmation's answer held until released. */
    async function checking(): Promise<{ readonly restarted: PairingService; readonly release: () => void; readonly requestId: string }> {
      const service = pairing();
      await lost(service);
      const requestId = await arrived();
      return { restarted: pairing(), release: network.delay(CONFIRM), requestId };
    }

    it("waits while its credential is confirmed; confirmed, it is saved, then the new one begins", async () => {
      const { restarted, release, requestId } = await checking();
      host.approve(requestId);
      host.restart("2026-12-01T00:05:00Z");
      const resuming = restarted.resume(entryId());
      await settle();
      expect(step(restarted).step).toBe("recovering");

      await restarted.begin(nextHost());
      expect(step(restarted).step).toBe("recovering"); // Not replaced
      expect(restarted.queued()?.address).toBe(NEXT);
      expect(network.received.some((request) => request.origin === NEXT)).toBe(false);

      release();
      await resuming;
      await settle();
      expect(registry.snapshot().hosts.find((saved) => saved.address === HTTPS)?.credential.stage).toBe("confirmed");
      expect(step(restarted)).toMatchObject({ step: "confirm", target: { address: NEXT } });
      expect(restarted.queued()).toBeNull();
    });

    it("an expired one waits too; refused as unknown, the request is sent again and waited for, the new one still queued", async () => {
      const { restarted, release } = await checking(); // Never approved: confirming is refused
      const resuming = restarted.resume(entryId());
      await settle();
      await restarted.begin(nextHost(true));
      expect(step(restarted).step).toBe("recovering");

      release();
      await resuming;
      await settle();
      expect(step(restarted)).toMatchObject({ step: "waiting" });
      expect(restarted.queued()?.address).toBe(NEXT);
      expect(host.requests.size).toBe(1);
    });

    it("no answer to the confirmation: the request stays kept, unknown; then the new one is checked", async () => {
      const { restarted } = await checking();
      const resuming = restarted.resume(entryId());
      await settle();
      await restarted.begin(nextHost(true));
      expect(restarted.queued()?.address).toBe(NEXT);

      await clock.advance(30_000); // The held confirmation times out
      await resuming;
      await settle();
      expect((await kept())?.stage).toBe("unsent");
      expect(step(restarted)).toMatchObject({ step: "invitation_expired" });
      expect(restarted.queued()).toBeNull();
    });
  });

  it("no answer to the confirmation: everything kept, the outcome unknown, nothing sent again", async () => {
    const service = pairing();
    await lost(service);
    const putsBefore = puts().length;
    network.fail("/api/devices/self/confirm", "network");
    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "interrupted" });
    expect(puts().length).toBe(putsBefore);
    expect((await kept())?.stage).toBe("unsent");
  });
});

describe("a local request whose answer was lost, approved, the Host restarted and its window open again", () => {
  const HERE = "http://127.0.0.1:8091";

  it("confirms the same device by its credential: never a second request, never waiting on one no approval can decide", async () => {
    network.asBrowser();
    network.hosts.set(HERE, host);
    const service = pairing();
    await service.beginLocal({ address: HERE, deviceName: "AlphaAvatar in a browser", persistence: "session" });
    network.fail("/api/pairing/local/*", "network");
    await service.request();
    await settle();
    const held = (await kept())!;
    const made = host.submitLocal(held.requestId, { device_name: held.deviceName, scopes: [...held.scopes], credential_sha256: sha256Hex(held.credential.reveal()) }, clock.now());
    expect(made.status).toBe(200);
    host.approve(held.requestId);
    host.restart("2026-12-01T00:05:00Z");
    host.firstOpen = true; // The Host's own user opened a window again: a request would be taken.

    const restarted = pairing();
    await restarted.resume(entryId());
    await settle();
    expect(step(restarted)).toMatchObject({ step: "saved", scopes: ["manage", "pair"] });
    expect(host.requests.size).toBe(0);
    expect(host.devices.size).toBe(1);
  });
});

describe("a pairing the Host confirmed, its Host not chosen here", () => {
  const confirms = () => network.received.filter((request) => request.path === "/api/devices/self/confirm").length;

  /** Waiting, approved by the Host; then (approved and confirmed stages written) choosing fails as given. */
  async function confirmedThen(fault: { readonly done?: boolean; readonly outcome?: "unchanged" | "unknown" }, readBack = false): Promise<PairingService> {
    const service = pairing();
    await waitingFor(service);
    records.faults.fail("set", 1, { skip: 2, ...fault });
    if (readBack) records.faults.fail("get", 1, { skip: 4 }); // Reading that write back fails too: its outcome stays unknown
    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    return service;
  }

  it("choosing failed: only that is left; trying again finishes it, nothing asked of the Host again", async () => {
    const service = await confirmedThen({});
    expect(step(service)).toMatchObject({ step: "interrupted", storage: "write_failed" });
    expect((await kept())?.stage).toBe("confirmed");
    expect(registry.snapshot().selectedId).toBeNull();
    const asked = network.received.length;
    const confirmed = confirms();

    await service.resume(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "saved", scopes: ["manage"] });
    expect(registry.snapshot().selectedId).toBe(entryId());
    expect(confirms()).toBe(confirmed);
    expect(network.received.slice(asked).filter((request) => request.method !== "GET")).toEqual([]); // No request, no confirmation
  });

  it("choosing written but said unknown (reading it back failing too): trying again reads it back and writes nothing more", async () => {
    const service = await confirmedThen({ done: true, outcome: "unknown" }, true);
    expect(step(service)).toMatchObject({ step: "interrupted", outcome: "unknown" });
    const writes = records.writes;

    await service.resume(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "saved" });
    expect(registry.snapshot().selectedId).toBe(entryId());
    expect(records.writes).toBe(writes);
  });

  it("never chosen by another resume than this page's (the App starting, another Host's page)", async () => {
    await confirmedThen({});
    const other = pairing(); // Another start of the App: nothing of this flow's
    await other.resume(entryId());
    await settle();
    expect(registry.snapshot().selectedId).toBeNull();
    expect(step(other).step).toBe("idle");
  });

  it("left while choosing: the late choice is never written, so it never displaces what is chosen since", async () => {
    const service = await confirmedThen({});
    const release = records.faults.hold("get", 1); // Choosing's own read of storage, held
    const resuming = service.resume(entryId());
    await settle();
    expect(step(service).step).toBe("confirming");
    service.cancel(); // The page left while its choice waited on storage
    const writes = records.writes;
    release();
    await resuming;
    await settle();
    // Never written at all: whatever the user chooses since is not displaced by it.
    expect(registry.snapshot().selectedId).toBeNull();
    expect(records.writes).toBe(writes);
    expect(step(service).step).toBe("idle");
  });
});

describe("a Host not reached on this device's local network: the platform's Local Network setting said as it says, and watched", () => {
  const LAN = "https://192.168.1.99:8091";
  const REMOTE = "https://host.example:8092";

  /** The platform's setting: what `check` says, and each watch (its address, whether stopped,
   * and its `allowed`, kept however late it comes). */
  function setting(said: LocalNetworkAccess | (() => Promise<LocalNetworkAccess>)) {
    const asked: string[] = [];
    const watches: { address: string; stopped: boolean; allowed: () => void }[] = [];
    const local: LocalNetwork = {
      check: async (address) => (asked.push(address), typeof said === "function" ? said() : said),
      watch: (address, allowed) => {
        const watch = { address, stopped: false, allowed };
        watches.push(watch);
        return () => void (watch.stopped = true);
      },
    };
    return { local, asked, watches };
  }

  it.each(["blocked", "unknown"] as const)("the platform saying %s: the step says so; nothing sent; the platform watched for that route", async (said) => {
    const { local, asked, watches } = setting(said);
    const service = pairing({ localNetwork: local });
    await service.begin(invited(LAN));
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "network", localNetwork: said, target: { address: LAN } });
    expect(asked).toEqual([LAN]);
    expect(watches).toMatchObject([{ address: LAN, stopped: false }]);
    expect(network.received.filter((request) => request.method !== "GET")).toEqual([]);
  });

  it("first use (TN3179): iOS blocks the check while its alert is still unanswered; the person allows it; the same check goes on by itself, nothing requested", async () => {
    const { local, watches } = setting("blocked");
    const service = pairing({ localNetwork: local });
    const target = invited(LAN);
    await service.begin(target); // The alert up: the connection denied before it is answered
    expect(step(service)).toMatchObject({ step: "unreachable", localNetwork: "blocked" });

    network.hosts.set(LAN, host); // Allow tapped: the Host there is reached
    watches[0]!.allowed();
    await settle();
    expect(step(service).step).toBe("confirm");
    expect(step(service)).toMatchObject({ target: { address: LAN } });
    expect(watches).toHaveLength(1); // Its watch ended by itself (allowed); none other begun
    expect(credentialed()).toEqual([]); // Nothing but the read-only check
  });

  it("another invitation, a cancel, or the service closing ends the watch; its allowed, coming late, does nothing", async () => {
    const { local, watches } = setting("blocked");
    const service = pairing({ localNetwork: local });
    await service.begin(invited(LAN));
    await service.begin(invited()); // Another invitation: checked, reached
    expect(watches[0]!.stopped).toBe(true);
    const shown = step(service);
    watches[0]!.allowed();
    await settle();
    expect(step(service)).toBe(shown);

    await service.begin(invited(LAN));
    service.cancel();
    expect(watches[1]!.stopped).toBe(true);
    watches[1]!.allowed();
    await settle();
    expect(step(service).step).toBe("idle");

    await service.begin(invited(LAN));
    await service.close();
    expect(watches[2]!.stopped).toBe(true);
  });

  it("review of f34a8c1b: the last pairing page leaving stops the watch; its allowed, coming late, checks nothing; the step stays as shown; a page back to it watches again", async () => {
    const { local, watches } = setting("blocked");
    const service = pairing({ localNetwork: local });
    await service.begin(invited(LAN));
    const shown = step(service);
    const asked = network.received.length;

    service.detach(); // Close, or another page
    expect(watches[0]!.stopped).toBe(true);
    network.hosts.set(LAN, host);
    watches[0]!.allowed(); // Late, from the platform
    await settle();
    expect(step(service)).toBe(shown); // Nothing withdrawn, nothing checked
    expect(network.received).toHaveLength(asked);

    service.attach(); // The page back
    expect(watches).toHaveLength(2);
    expect(watches[1]).toMatchObject({ address: LAN, stopped: false });
    watches[1]!.allowed();
    await settle();
    expect(step(service).step).toBe("confirm");
    expect(credentialed()).toEqual([]);
  });

  it("review of f34a8c1b: two pages shown, one leaving: still watched; never shown: never watched, until a page shows it", async () => {
    const { local, watches } = setting("blocked");
    const service = pairing({ localNetwork: local });
    service.attach();
    await service.begin(invited(LAN));
    service.detach();
    expect(watches[0]!.stopped).toBe(false);
    service.detach();
    expect(watches[0]!.stopped).toBe(true);

    const hidden = setting("blocked");
    const unseen = pairing({ localNetwork: hidden.local }, false);
    await unseen.begin(invited(LAN));
    expect(step(unseen)).toMatchObject({ step: "unreachable", localNetwork: "blocked" });
    expect(hidden.watches).toEqual([]);
    unseen.attach();
    expect(hidden.watches).toMatchObject([{ address: LAN, stopped: false }]);
  });

  it("the platform letting it through: not reached, nothing said of the setting, nothing watched", async () => {
    const { local, watches } = setting("allowed");
    const service = pairing({ localNetwork: local });
    await service.begin(invited(LAN));
    const shown = step(service);
    expect(shown).toMatchObject({ step: "unreachable", reason: "network" });
    expect("localNetwork" in shown).toBe(false);
    expect(watches).toEqual([]);
  });

  it("the platform failing to say: unknown, never blocked", async () => {
    const { local } = setting(() => Promise.reject(new Error("no module")));
    const service = pairing({ localNetwork: local });
    await service.begin(invited(LAN));
    expect(step(service)).toMatchObject({ step: "unreachable", localNetwork: "unknown" });
  });

  it("no route on this network, an answer with an error, or no such setting (a browser): the setting never asked about", async () => {
    const { local, asked, watches } = setting("blocked");
    const service = pairing({ localNetwork: local });
    await service.begin(invited(REMOTE));
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "network" });
    expect("localNetwork" in step(service)).toBe(false);

    network.fail("/hello", { status: 502, body: "<html>Bad Gateway</html>" });
    await service.begin(invited());
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "server" });
    expect(asked).toEqual([]);
    expect(watches).toEqual([]);

    const none = pairing({ localNetwork: null });
    await none.begin(invited(LAN));
    expect("localNetwork" in step(none)).toBe(false);
  });

  it("another check begun while the setting was being asked about: what it says of the first is never shown, nothing watched for it", async () => {
    let answer: (said: LocalNetworkAccess) => void = () => undefined;
    const { local, watches } = setting(() => new Promise((done) => (answer = done)));
    const service = pairing({ localNetwork: local });
    const first = service.begin(invited(LAN));
    await settle();
    await service.begin(invited());
    answer("blocked");
    await first;
    expect(step(service).step).not.toBe("unreachable");
    expect(watches).toEqual([]);
  });
});

describe("through the Host's relay (KD-63)", () => {
  const relayOf = () => `https://relay.example.org/v1/hosts/${host.hostId}`;
  const tunnelOf = () => `https://${host.hostId}.relay.invalid`;

  /** The Host listing a relay's route beside its own address, which answers nothing from here;
   * its relay's tunnel reaching it. */
  function onlyRelayed(): PairingTarget {
    host.routes = [HTTPS, relayOf()];
    network.hosts.delete(HTTPS);
    network.hosts.set(tunnelOf(), host);
    return invited(HTTPS, { routes: [HTTPS, relayOf()] });
  }

  it("is offered when no direct route answers, and nothing goes through it until the person chooses it", async () => {
    const service = pairing();
    await service.begin(onlyRelayed());
    await clock.advance(3_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "network", relay: "offered" });
    expect(network.at(tunnelOf())).toEqual([]);
    expect(registry.snapshot().hosts).toEqual([]);

    // Trying again is the same attempt: still not through the relay.
    await service.begin((step(service) as Extract<PairingStep, { step: "unreachable" }>).target);
    await clock.advance(3_000);
    await settle();
    expect(network.at(tunnelOf())).toEqual([]);
  });

  it("chosen: the Host checked through it, nothing secret before its identity; asked through it, the saved Host keeps the choice", async () => {
    const service = pairing();
    await service.begin(onlyRelayed());
    await settle();
    await service.connectThroughRelay();
    await settle();
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: relayOf(), relay: true } });
    expect(network.at(tunnelOf()).map((request) => [request.path, request.credential])).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
    ]);
    expect(registry.snapshot().hosts).toEqual([]); // Nothing kept before the request

    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting" });
    expect(registry.snapshot().hosts[0]).toMatchObject({ relayAllowed: true, relayChangedAt: new Date(clock.now()).toISOString() });
    const through = network.at(tunnelOf()).map((request) => [request.method, request.path]);
    // Its identity again over the relay, a fresh challenge there, and only then the request.
    expect(through.slice(2, 5)).toEqual([
      ["GET", "/api/host/identity"],
      ["POST", "/api/host/challenge"],
      ["PUT", `/api/pairing/requests/${host.lastRequest}`],
    ]);

    host.approve(host.lastRequest);
    await clock.advance(2_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "saved" });
    const reread = new HostRegistry({ records, secrets, newId: () => "unused", now: () => new Date(clock.now()), lock: runtimeLock(`pairing-again-${lock}`) });
    await reread.load();
    expect(reread.snapshot().hosts[0]).toMatchObject({ relayAllowed: true, credential: { state: "held" } }); // Kept, as stored
  });

  it("chosen and then left before asking: nothing kept", async () => {
    const service = pairing();
    await service.begin(onlyRelayed());
    await settle();
    await service.connectThroughRelay();
    await settle();
    expect(step(service).step).toBe("confirm");
    service.cancel();
    await settle();
    expect(registry.snapshot().hosts).toEqual([]);
  });

  it("is said unavailable in a browser, never offered there, and choosing it does nothing", async () => {
    network.asBrowser();
    const service = pairing();
    await service.begin(onlyRelayed());
    await clock.advance(3_000);
    await settle();
    expect(step(service)).toMatchObject({ step: "unreachable", relay: "unsupported" });
    await service.connectThroughRelay();
    await settle();
    expect(network.at(tunnelOf())).toEqual([]);
  });

  it("re-pairing a saved Host uses its own choice", async () => {
    const service = pairing();
    await service.begin(onlyRelayed());
    await settle();
    await service.connectThroughRelay();
    await settle();
    await service.request();
    await settle();
    const saved = registry.snapshot().hosts[0]!;
    await service.withdraw(saved.id);
    await settle();

    // Asked again for the same Host: its record allows the relay, so it is taken at once.
    const again = pairing();
    await again.begin(invited(HTTPS, { routes: [HTTPS, relayOf()] }));
    await clock.advance(3_000);
    await settle();
    expect(step(again)).toMatchObject({ step: "confirm", target: { address: relayOf() } });
  });
});

describe("an invitation through the relay only, and the relay withdrawn under way (KD-63 review)", () => {
  const relayOf = () => `https://relay.example.org/v1/hosts/${host.hostId}`;
  const tunnelOf = () => `https://${host.hostId}.relay.invalid`;

  /** An invitation listing the Host's relay's route only. */
  function relayOnly(): PairingTarget {
    host.routes = [relayOf()];
    network.hosts.set(tunnelOf(), host);
    return { ...invited(), address: relayOf(), routes: [relayOf()] };
  }

  it("online, waits for the person's choice (never said offline), sends nothing, and once chosen goes on to the identity check", async () => {
    const service = pairing();
    await service.begin(relayOnly());
    await settle();
    expect(step(service)).toMatchObject({ step: "unreachable", reason: "relay_only", relay: "offered" });
    expect(network.received).toEqual([]);

    await service.connectThroughRelay();
    await settle();
    expect(step(service)).toMatchObject({ step: "confirm", target: { address: relayOf(), relay: true } });
    expect(network.at(tunnelOf()).map((request) => [request.path, request.credential])).toEqual([
      ["/hello", null],
      ["/api/host/identity", null],
    ]);
  });

  it("is offline only with no network, and unavailable where the platform has no relay", async () => {
    const offline = pairing({ network: new FakeDeviceNetwork("none") });
    await offline.begin(relayOnly());
    await settle();
    expect(step(offline)).toMatchObject({ step: "unreachable", reason: "offline" });
    expect(step(offline)).not.toHaveProperty("relay");

    network.asBrowser();
    const browser = pairing();
    await browser.begin(relayOnly());
    await settle();
    expect(step(browser)).toMatchObject({ step: "unreachable", reason: "relay_only", relay: "unsupported" });
    expect(network.received).toEqual([]);
  });

  it("a request through the relay withdrawn here while its challenge is under way is never sent; allowed, it is", async () => {
    const service = pairing();
    await service.begin(relayOnly());
    await settle();
    await service.connectThroughRelay();
    await settle();
    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting" });
    const id = entryId();
    const deletes = () => network.at(tunnelOf()).filter((request) => request.method === "DELETE");

    const release = network.hold(`${tunnelOf()}/api/host/challenge`);
    const leaving = service.withdraw(id);
    await settle();
    await registry.allowRelay(id, false);
    release();
    await leaving;
    await settle();
    expect(deletes()).toEqual([]); // Refused before it went: nothing sent through the relay
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");

    // Allowed again: withdrawn through it, once.
    await registry.allowRelay(id, true);
    await service.withdraw(id);
    await settle();
    expect(deletes()).toHaveLength(1);
  });
});

describe("a request the relay's withdrawal kept from going (KD-63 review)", () => {
  const relayOf = () => `https://relay.example.org/v1/hosts/${host.hostId}`;
  const tunnelOf = () => `https://${host.hostId}.relay.invalid`;

  it("is said not sent, never unknown, and kept as it is; allowed again, the same request goes once", async () => {
    host.routes = [relayOf()];
    network.hosts.set(tunnelOf(), host);
    const service = pairing();
    await service.begin({ ...invited(), address: relayOf(), routes: [relayOf()] });
    await settle();
    await service.connectThroughRelay();
    await settle();
    expect(step(service).step).toBe("confirm");

    // The relay withdrawn here while the challenge before the request is under way.
    const release = network.hold(`${tunnelOf()}/api/host/challenge`);
    const asking = service.request();
    await settle();
    const id = entryId();
    const kept = await registry.credential(id);
    await registry.allowRelay(id, false);
    release();
    await asking;
    await settle();
    const puts = () => network.at(tunnelOf()).filter((request) => request.method === "PUT");
    expect(step(service)).toMatchObject({ step: "not_requested", reason: "relay_off", entryId: id });
    expect(puts()).toEqual([]);
    expect(host.requests.size).toBe(0);
    expect(await registry.credential(id)).toMatchObject({ requestId: kept!.requestId, stage: "unsent" }); // Kept as it was

    await registry.allowRelay(id, true);
    await service.resume(id);
    await settle();
    expect(puts().map((request) => request.path)).toEqual([`/api/pairing/requests/${kept!.requestId}`]); // This same request, once
    expect(step(service)).toMatchObject({ step: "waiting" });
  });
});

describe("the relay's permission read by the route each request takes (KD-63 review 2)", () => {
  const relayOf = () => `https://relay.example.org/v1/hosts/${host.hostId}`;
  const tunnelOf = () => `https://${host.hostId}.relay.invalid`;

  /** Paired through the Host's relay (its direct address answering nothing then), the request
   * waiting there. */
  async function waitingThroughRelay(service: PairingService): Promise<string> {
    host.routes = [HTTPS, relayOf()];
    network.hosts.delete(HTTPS);
    network.hosts.set(tunnelOf(), host);
    await service.begin(invited(HTTPS, { routes: [HTTPS, relayOf()] }));
    await settle();
    await service.connectThroughRelay();
    await settle();
    await service.request();
    await settle();
    expect(step(service)).toMatchObject({ step: "waiting" });
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending");
    return entryId();
  }

  it("the same service, its relay turned off once its direct route answers again, withdraws the request over that direct route", async () => {
    const service = pairing();
    const id = await waitingThroughRelay(service);
    network.hosts.set(HTTPS, host); // Its direct route answers again
    await registry.allowRelay(id, false);
    const through = network.at(tunnelOf()).length;

    await service.withdraw(id);
    await settle();
    expect(host.requests.get(host.lastRequest)?.state).toBe("withdrawn");
    expect(network.at(HTTPS).map((request) => [request.method, request.path])).toContainEqual(["DELETE", `/api/pairing/requests/${host.lastRequest}`]);
    expect(network.at(tunnelOf())).toHaveLength(through); // Nothing more through the relay
    expect(step(service)).toMatchObject({ step: "withdrawn" });
    expect(await registry.credential(id)).toBeNull(); // Its request's own credential, let go as ever
  });

  it("withdrawn while its direct route is still awaited, no request of the relay's starts, its probe's included", async () => {
    const service = pairing();
    const id = await waitingThroughRelay(service);
    network.hosts.set(HTTPS, host);
    network.silent.add(HTTPS); // Taking requests, answering none
    const leaving = service.withdraw(id);
    await clock.advance(500); // The direct route awaited, the relay's waiting for it
    await registry.allowRelay(id, false);
    const through = network.at(tunnelOf()).length;
    await clock.advance(3_000); // The direct route's time spent: the relay's would start now
    await leaving;
    await settle();
    expect(network.at(tunnelOf())).toHaveLength(through); // No new request through the relay
    expect(host.requests.get(host.lastRequest)?.state).toBe("pending"); // Kept, never sent
    expect(await registry.credential(id)).toMatchObject({ stage: "leaving" });
  });

  it("allowed throughout, the same withdrawal goes through the relay, once", async () => {
    const service = pairing();
    const id = await waitingThroughRelay(service);
    await service.withdraw(id);
    await settle();
    expect(network.at(tunnelOf()).filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(host.requests.get(host.lastRequest)?.state).toBe("withdrawn");
  });
});

describe("leaving told as the Host's answers show it, nothing more (review of 0b011ffa, P3)", () => {
  it("a request waiting, withdrawn: withdrawn, never said approved or revoked", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    await service.withdraw(entryId());
    await settle();
    expect(step(service).step).toBe("withdrawn");
  });

  it("approved first, then left: revoked here, the approval known (the withdrawal answered so, the revocation proves it)", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    host.approve(host.lastRequest);
    await service.withdraw(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "left", ended: "revoked", approved: true });
    expect(host.devices.size).toBe(0);
  });

  it("never approved, the Host restarted: the withdrawal finds no request (404), revoking finds no device (401): left as the credential no longer accepted, its history not known; nothing new asked", async () => {
    const service = pairing();
    await waitingFor(service);
    service.stopWaiting();
    const requests = host.requests.size;
    host.restart("2026-12-19T00:00:00Z"); // The request gone; it was never approved
    await service.withdraw(entryId());
    await settle();
    expect(step(service)).toMatchObject({ step: "left", ended: "not_accepted", approved: null });
    // Nothing paired again, no new request made, after it or by showing it.
    await clock.advance(10_000);
    await settle();
    expect(host.requests.size).toBe(0);
    expect(requests).toBe(1);
    expect(host.devices.size).toBe(0);
    expect(step(service).step).toBe("left");
  });
});
