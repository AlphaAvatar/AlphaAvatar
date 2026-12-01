/**
 * Pairing against real Hosts (`alphaavatar host start` in temporary homes, no Avatar
 * configuration, no model, no paid service), over real HTTP and the real clock. The test is
 * the Host's own user too, through its local socket: it makes the pairing code (and its
 * invitation) and approves. Device keys come from the App's own pairing; nothing is real.
 */
import { X509Certificate, createHash } from "node:crypto";
import { connect } from "node:tls";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { parseInvitation } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/connection/connection-supervisor";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import { PairingService, type PairingStep, type PairingTarget } from "../../src/services/pairing/pairing";
import { pinOf } from "../support/spki";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

let ids = 0;
const registry = new HostRegistry({
  records: new MemoryRecords(),
  secrets: new MemorySecrets(),
  newId: () => `id-${(ids += 1)}`,
  lock: runtimeLock("pairing-integration"),
});
const pairing = new PairingService({
  registry,
  transport: fetchTransport(),
  newKey: () => createHash("sha256").update(`synthetic-device-${Date.now()}-${Math.random()}`).digest("base64url"),
  sha256: async (text) => createHash("sha256").update(text).digest("hex"),
});

async function until(what: string, holds: (step: PairingStep) => boolean, ms = 20_000): Promise<PairingStep> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (holds(pairing.snapshot())) return pairing.snapshot();
    await delay(50);
  }
  throw new Error(`Not ${what} within ${ms} ms: ${JSON.stringify(pairing.snapshot())}`);
}

/** A pairing code and its invitation, as `alphaavatar host pair` makes them. */
async function invitation(host: RunningHost): Promise<PairingTarget> {
  const made = await host.local("POST", "/api/pairing/codes");
  expect(made.status).toBe(201);
  const read = parseInvitation((made.json as { invitation: string }).invitation);
  const { url, code, ...expected } = read;
  return { address: url, code, expected, deviceName: "Integration test", persistence: "remembered" };
}

async function pending(host: RunningHost): Promise<{ id: string; state: string }[]> {
  return ((await host.local("GET", "/api/pairing")).json as { requests: { id: string; state: string }[] }).requests;
}

describe("pairing with a real Host on this machine", () => {
  let host: RunningHost;

  beforeAll(async () => {
    await registry.load();
    host = await startHost();
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("goes from its invitation to a token kept and a Host supervised as authorized", async () => {
    const target = await invitation(host);
    expect(target.address).toBe(host.url);
    await pairing.begin(target);
    expect(pairing.snapshot()).toMatchObject({ step: "confirm", transport: { state: "plain_loopback" } });

    await pairing.request();
    const waiting = await until("waiting", (step) => step.step === "waiting");
    const [request] = await pending(host);
    expect(request?.state).toBe("pending");
    const shown = (await host.local("GET", "/api/pairing")).json as { requests: { fingerprint: string }[] };
    expect(waiting.step === "waiting" && waiting.request.fingerprint).toBe(shown.requests[0]?.fingerprint);

    expect((await host.local("POST", `/api/pairing/requests/${request!.id}/approve`)).status).toBe(200);
    expect(await until("saved", (step) => step.step === "saved")).toMatchObject({ scopes: ["manage"] });

    const supervisor = new ConnectionSupervisor({ registry, transport: fetchTransport() });
    supervisor.start();
    for (let waited = 0; waited < 10_000 && supervisor.snapshot().authorization.freshness !== "current"; waited += 50) {
      await delay(50);
    }
    supervisor.stop();
    expect(supervisor.snapshot().authorization).toMatchObject({ value: { state: "authorized", scopes: ["manage"] } });
    await pairing.cancel();
  });

  it("says a code the Host does not know is wrong, having made no request", async () => {
    const target = await invitation(host);
    await pairing.begin({ ...target, code: "WRON-GCOD" });
    await pairing.request();

    expect(pairing.snapshot()).toMatchObject({ step: "not_requested", reason: "wrong_code" });
    expect(await pending(host)).toEqual([]);
    await pairing.cancel();
  });

  it("stops waiting here only: the request stays pending on the Host, and waiting again completes it", async () => {
    await pairing.begin(await invitation(host));
    await pairing.request();
    await until("waiting", (step) => step.step === "waiting");
    pairing.stopWaiting();
    await delay(2_500);

    const [request] = await pending(host);
    expect(request?.state).toBe("pending");
    expect(pairing.snapshot().step).toBe("stopped");

    await pairing.resume();
    await host.local("POST", `/api/pairing/requests/${request!.id}/approve`);
    await until("saved", (step) => step.step === "saved");
    await pairing.cancel();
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

  it("names in its invitation the key of the certificate it really serves", async () => {
    const made = await host.local("POST", "/api/pairing/codes", { url: host.url.replace("http://", "https://") });
    const read = parseInvitation((made.json as { invitation: string }).invitation);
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
  });

  it("is unreachable to a transport that cannot pin, as in a browser: nothing is sent", async () => {
    const made = await host.local("POST", "/api/pairing/codes", { url: host.url.replace("http://", "https://") });
    const read = parseInvitation((made.json as { invitation: string }).invitation);
    const { url, code, ...expected } = read;
    await pairing.begin({ address: url, code, expected, deviceName: "Browser", persistence: "session" });

    expect(pairing.snapshot()).toMatchObject({ step: "unreachable" });
    expect(await pending(host)).toEqual([]);
    await pairing.cancel();
  });
});
