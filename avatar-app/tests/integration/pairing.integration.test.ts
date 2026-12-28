/**
 * Pairing v2 against real Hosts (`alphaavatar host start` in temporary homes, no Avatar
 * configuration, no model, no paid service), over real HTTP and the real clock. The test is
 * the Host's own user too, through its local socket: it makes the pairing code (and its
 * invitation), approves, and restarts the Host. Credentials come from the App's own pairing;
 * nothing is real.
 */
import { X509Certificate, createHash, randomBytes } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { connect } from "node:tls";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { parseInvitation } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/hosts/host/connection/connection-supervisor";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import { PairingService, type PairingStep, type PairingTarget } from "../../src/services/hosts/add/pairing/pairing";
import { webTestCrypto } from "../support/fake-hosts";
import { pinOf } from "../support/spki";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));
const newKey = (bytes: number) => randomBytes(bytes).toString("base64url");
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

let ids = 0;
const registry = new HostRegistry({
  records: new MemoryRecords(),
  secrets: new MemorySecrets(),
  newId: () => `id-${(ids += 1)}`,
  lock: runtimeLock("pairing-integration"),
});
const transport = fetchTransport();
/** A pairing service with its pairing page shown, as when the user pairs. */
const made = () => {
  const service = new PairingService({ registry, transport, crypto: webTestCrypto, newKey, sha256 });
  service.attach();
  return service;
};
let pairing = made();

async function until(what: string, holds: (step: PairingStep) => boolean, ms = 20_000): Promise<PairingStep> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (holds(pairing.snapshot())) return pairing.snapshot();
    await delay(50);
  }
  throw new Error(`Not ${what} within ${ms} ms: ${JSON.stringify(pairing.snapshot())}`);
}

/** A pairing code and its invitation, as `alphaavatar host pair` makes them. */
async function invitation(host: RunningHost): Promise<PairingTarget> {
  const answer = await host.local("POST", "/api/pairing/codes");
  expect(answer.status).toBe(201);
  const { url, routes, code, generation, identityKey, spki, expiresAt } = parseInvitation((answer.json as { invitation: string }).invitation);
  return { kind: "invitation", address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName: "Integration test", persistence: "remembered" };
}

async function requests(host: RunningHost): Promise<{ id: string; state: string; comparison_code: string }[]> {
  return ((await host.local("GET", "/api/pairing")).json as { requests: { id: string; state: string; comparison_code: string }[] }).requests;
}

async function devices(host: RunningHost): Promise<{ id: string; confirmed_at: string | null }[]> {
  return ((await host.local("GET", "/api/devices")).json as { devices: { id: string; confirmed_at: string | null }[] }).devices;
}

/** Leave the Host saved here, as a new pairing of it begins from nothing. */
async function forgetAll(): Promise<void> {
  pairing.cancel();
  for (const saved of registry.snapshot().hosts) await registry.forget(saved.id);
}

/** A route nothing listens at: a port on this machine just closed. */
async function deadRoute(): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return `http://127.0.0.1:${port}`;
}

/** Supervise the saved Host until its authorization is read, then stop: what it found. */
async function supervised() {
  const supervisor = new ConnectionSupervisor({ registry, transport, crypto: webTestCrypto, newKey });
  supervisor.start();
  for (let waited = 0; waited < 10_000 && supervisor.snapshot().authorization.freshness !== "current"; waited += 50) {
    await delay(50);
  }
  await supervisor.stop();
  return supervisor.snapshot();
}

describe("pairing with a real Host on this machine", () => {
  let host: RunningHost;

  beforeAll(async () => {
    await registry.load();
    host = await startHost();
  });

  afterAll(async () => {
    await pairing.close();
    await host?.stop();
  });

  it("goes from its invitation to a confirmed device and a Host supervised as authorized", async () => {
    const target = await invitation(host);
    expect(target.address).toBe(host.url);
    await pairing.begin(target);
    expect(pairing.snapshot()).toMatchObject({ step: "confirm", transport: { state: "plain_loopback" }, compare: false });

    await pairing.request();
    const waiting = await until("waiting", (step) => step.step === "waiting");
    const [request] = await requests(host);
    expect(request?.state).toBe("pending");
    expect(waiting.step === "waiting" && waiting.request.comparisonCode).toBe(request?.comparison_code);

    expect((await host.approve(request!.id)).status).toBe(200);
    expect(await until("saved", (step) => step.step === "saved")).toMatchObject({ scopes: ["manage"] });
    expect((await requests(host))[0]?.state).toBe("completed");
    expect((await devices(host))[0]?.confirmed_at).not.toBeNull();

    const supervisor = new ConnectionSupervisor({ registry, transport, crypto: webTestCrypto, newKey });
    supervisor.start();
    for (let waited = 0; waited < 10_000 && supervisor.snapshot().authorization.freshness !== "current"; waited += 50) {
      await delay(50);
    }
    await supervisor.stop();
    expect(supervisor.snapshot().authorization).toMatchObject({ value: { state: "authorized", scopes: ["manage"] } });
    expect(supervisor.snapshot().identity).toMatchObject({ value: { state: "verified" } });

    await pairing.begin(await invitation(host));
    expect(pairing.snapshot()).toMatchObject({ step: "already_paired" });
    await forgetAll();
  });

  it("probes every route: a dead one holds nothing up, and one the Host does not list never carries the credential", async () => {
    const dead = await deadRoute();
    const target = await invitation(host);
    await pairing.begin({ ...target, routes: [dead, ...target.routes] });
    expect(pairing.snapshot()).toMatchObject({ step: "confirm", target: { address: host.url } });
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    const [request] = await requests(host);
    expect((await host.approve(request!.id)).status).toBe(200);
    await until("saved", (step) => step.step === "saved");
    const id = registry.snapshot().hosts[0]!.id;

    // Three routes: the dead one, the Host's, and another name of this machine it does not list.
    const other = host.url.replace("127.0.0.1", "localhost");
    await registry.addRoute(id, dead);
    await registry.addRoute(id, other);
    const over = await supervised();
    expect(over.route?.address).toBe(host.url);
    expect(over.authorization).toMatchObject({ value: { state: "authorized" } });

    // Without the Host's own: the other name proves the document, but in a browser the challenge
    // is bound to the origin reached, which the Host signs only as one of its routes.
    await registry.removeRoute(id, host.url);
    const unlisted = await supervised();
    expect(unlisted.route?.address).toBe(other);
    expect(unlisted.identity).toMatchObject({ value: { state: "unverified", problem: "binding" } });
    expect(unlisted.authorization).toMatchObject({ value: { state: "withheld", because: "identity" } });
    await forgetAll();
  });

  it("says a code the Host does not know is wrong, having made no request and kept nothing", async () => {
    const target = await invitation(host);
    const before = (await requests(host)).length; // Those of its code: a new one starts afresh
    await pairing.begin({ ...target, code: "WRON-GCOD" });
    await pairing.request();

    expect(pairing.snapshot()).toMatchObject({ step: "not_requested", reason: "wrong_code" });
    expect(await requests(host)).toHaveLength(before);
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    await forgetAll();
  });

  it("stops waiting here only: the request stays pending on the Host, and waiting again completes it", async () => {
    await pairing.begin(await invitation(host));
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    pairing.stopWaiting();
    await delay(2_500);

    const request = (await requests(host)).at(-1);
    expect(request?.state).toBe("pending");
    expect(pairing.snapshot().step).toBe("stopped");

    await pairing.resume();
    await host.approve(request!.id);
    await until("saved", (step) => step.step === "saved");
    await forgetAll();
  });

  it("withdraws a waiting request; approved first, the device revokes itself instead", async () => {
    await pairing.begin(await invitation(host));
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    await pairing.withdraw();
    await until("withdrawn", (step) => step.step === "withdrawn");
    expect((await requests(host)).at(-1)?.state).toBe("withdrawn");
    await forgetAll();

    const known = (await devices(host)).length;
    await pairing.begin(await invitation(host));
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    pairing.stopWaiting();
    const request = (await requests(host)).at(-1)!;
    await host.approve(request.id); // Approved first.
    expect(await devices(host)).toHaveLength(known + 1);
    await pairing.withdraw(registry.snapshot().hosts[0]!.id);
    await until("left", (step) => step.step === "left");
    expect(await devices(host)).toHaveLength(known); // It revoked itself.
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    await forgetAll();
  });

  it("across a Host restart: a request approved before it is confirmed after it, by its credential", async () => {
    await pairing.begin(await invitation(host));
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    pairing.stopWaiting();
    const request = (await requests(host)).at(-1)!;
    await host.approve(request.id);
    await host.halt();
    await host.resume(); // Its requests are gone; its devices kept.
    expect(await requests(host)).toEqual([]);

    // The App starts again too: a new pairing service, the same storage.
    await pairing.close();
    pairing = made();
    await pairing.resume(registry.snapshot().hosts[0]!.id);
    await until("saved", (step) => step.step === "saved");
    expect((await devices(host)).every((device) => device.confirmed_at !== null)).toBe(true);
    await forgetAll();
  });

  it("across a Host restart: a request not approved ends, and nothing is kept", async () => {
    await pairing.begin(await invitation(host));
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    pairing.stopWaiting();
    await host.halt();
    await host.resume();

    await pairing.resume(registry.snapshot().hosts[0]!.id);
    await until("invalidated", (step) => step.step === "invalidated");
    expect(registry.snapshot().hosts[0]?.credential.state).toBe("none");
    await forgetAll();
  });
});

describe("a real Host off loopback", () => {
  let host: RunningHost;

  beforeAll(async () => {
    host = await startHost({ bind: "0.0.0.0" });
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("names in its invitation the key of the certificate it really serves, and its document lists it", async () => {
    const answer = await host.local("POST", "/api/pairing/codes", { url: host.url.replace("http://", "https://") });
    const read = parseInvitation((answer.json as { invitation: string }).invitation);
    expect(read.url.startsWith("https://")).toBe(true);
    expect(read.spki).not.toBeNull();

    const { port } = new URL(read.url);
    const served = await new Promise<Buffer>((done, fail) => {
      const socket = connect({ host: "127.0.0.1", port: Number(port), rejectUnauthorized: false }, () => {
        done(socket.getPeerCertificate(true).raw);
        socket.end();
      });
      socket.on("error", fail);
    });
    const spki = new X509Certificate(served).publicKey.export({ type: "spki", format: "der" });
    expect(createHash("sha256").update(spki).digest("base64url")).toBe(read.spki);
    expect(pinOf(new Uint8Array(served))).toBe(read.spki); // As the iOS transport computes it.

    const status = await host.local("GET", "/api/host/status");
    expect((status.json as { tls_spki: string }).tls_spki).toBe(read.spki);
  });

  it("is unreachable to a transport that can neither pin nor observe, as in a browser: nothing is sent", async () => {
    const answer = await host.local("POST", "/api/pairing/codes", { url: host.url.replace("http://", "https://") });
    const { url, routes, code, generation, identityKey, spki, expiresAt } = parseInvitation((answer.json as { invitation: string }).invitation);
    const browser = made();
    await browser.begin({ address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName: "Browser", persistence: "session" });

    expect(browser.snapshot()).toMatchObject({ step: "unreachable" });
    expect(await requests(host)).toEqual([]);
    await browser.close();
  });
});
