/**
 * Supervision against real Hosts (`alphaavatar host start` in temporary homes, no Avatar
 * configuration, no model, no paid service), over real HTTP and the real clock with short
 * intervals. The test is also each Host's own user, through its local socket: it approves the
 * pairing, starts an Avatar that fails, stops and starts the Host, revokes the device. The App
 * side only reads, and asks the Host's identity to sign its challenges. Credentials are
 * synthetic, made by the App's own pairing.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport, type HttpTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { parseInvitation } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/hosts/host/connection/connection-supervisor";
import { configurationOf, type ConnectionView } from "../../src/services/hosts/host/connection/connection-view";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { PairingService } from "../../src/services/hosts/add/pairing/pairing";
import { webTestCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

interface Sent {
  readonly method: string;
  readonly origin: string;
  readonly path: string;
  readonly credential: string | null;
}

const sent: Sent[] = [];
const transport: HttpTransport = {
  seesKeys: false,
  send(request) {
    const url = new URL(request.url);
    const credential = request.headers.Authorization?.replace(/^Bearer /, "") ?? null;
    sent.push({ method: request.method, origin: url.origin, path: url.pathname, credential });
    return fetchTransport().send(request);
  },
};
const newKey = (bytes: number) => randomBytes(bytes).toString("base64url");

let ids = 0;
const registry = new HostRegistry({
  records: new MemoryRecords(),
  secrets: new MemorySecrets(),
  newId: () => `id-${(ids += 1)}`,
  lock: runtimeLock("supervisor-integration"),
});
const supervisor = new ConnectionSupervisor({
  registry,
  transport,
  crypto: webTestCrypto,
  newKey,
  timing: {
    transitional: 100,
    stable: 200,
    stableMax: 400,
    backoffBase: 100,
    backoffMax: 400,
    waiting: 300,
    configsEvery: 1_000,
  },
});

const view = (): ConnectionView => supervisor.snapshot();
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until(what: string, holds: (seen: ConnectionView) => boolean, ms = 20_000): Promise<ConnectionView> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (holds(view())) return view();
    await delay(50);
  }
  throw new Error(`Not ${what} within ${ms} ms: ${JSON.stringify(view())}`);
}

const stateOf = (observed: { freshness: string; value?: { state?: string } }) =>
  observed.freshness === "current" ? observed.value?.state : undefined;

/** Pair this device with `host` as the App does, its user approving it. */
async function pair(host: RunningHost, name: string): Promise<{ entry: HostEntry; deviceId: string; hostId: string; credential: string }> {
  const pairing = new PairingService({
    registry,
    transport: fetchTransport(),
    crypto: webTestCrypto,
    newKey,
    sha256: async (text) => createHash("sha256").update(text).digest("hex"),
  });
  pairing.attach(); // Its page shown, as when the user pairs
  const made = await host.local("POST", "/api/pairing/codes");
  const { url, routes, code, identityKey, spki, expiresAt } = parseInvitation((made.json as { invitation: string }).invitation);
  await pairing.begin({ address: url, routes, code, expected: { identityKey, spki, expiresAt }, deviceName: name, persistence: "session" });
  await pairing.request();
  const listed = (await host.local("GET", "/api/pairing")).json as { requests: { id: string }[] };
  expect((await host.approve(listed.requests.at(-1)!.id)).status).toBe(200);
  for (let waited = 0; waited < 20_000 && pairing.snapshot().step !== "saved"; waited += 50) await delay(50);
  expect(pairing.snapshot().step).toBe("saved");
  await pairing.close();

  const entry = registry.snapshot().hosts.find((saved) => saved.address === host.url)!;
  const held = (await registry.credential(entry.id))!;
  return { entry, deviceId: held.deviceId!, hostId: held.hostId, credential: held.credential.reveal() };
}

describe("supervising real Hosts", () => {
  let first: RunningHost;
  let second: RunningHost | undefined;
  let a: Awaited<ReturnType<typeof pair>>;

  beforeAll(async () => {
    await registry.load();
    first = await startHost();
    a = await pair(first, "first");
    await registry.select(a.entry.id);
    supervisor.start();
  });

  afterAll(async () => {
    supervisor.stop();
    await first?.stop();
    await second?.stop();
  });

  it("reads the management state of a Host with no configuration: no bundle, no default, not 'unconfigured'", async () => {
    const seen = await until("authorized", (current) => stateOf(current.authorization) === "authorized" && current.configs.freshness === "current");

    expect(seen.link.state).toBe("reachable");
    expect(stateOf(seen.identity)).toBe("verified");
    expect(seen.transport).toMatchObject({ value: { state: "plain_loopback", key: null } });
    expect(stateOf(seen.avatar)).toBe("stopped");
    expect(configurationOf(seen)).toMatchObject({
      avatarState: "stopped",
      source: null,
      bundleCount: 0,
      defaultBundle: { set: false, name: null },
      lastFailure: null,
    });
    expect(sent.filter((request) => request.path === "/api/host/identity")[0]?.credential).toBeNull();
    // Every read with the credential came right after a challenge the identity signed.
    sent.forEach((request, index) => {
      if (request.credential !== null && sent[index - 1]?.credential === null) {
        expect(sent[index - 1]?.path).toBe("/api/host/challenge");
      }
    });
  });

  it("reads a start that failed, with its stage, while the Host stays reachable", async () => {
    expect((await first.local("POST", "/api/avatar/start", { target: "missing" })).status).toBe(202);
    const seen = await until("failed", (current) => stateOf(current.avatar) === "failed");

    expect(seen.link.state).toBe("reachable");
    expect(configurationOf(seen).lastFailure).toMatchObject({
      stage: "select application configuration",
      code: "configuration",
    });
  });

  it("shows a stopped Host as unreachable, its facts last seen; then sees it restarted, and reads it again", async () => {
    await first.halt();
    const down = await until("unreachable", (current) => current.link.state === "unreachable");
    expect(down.avatar.freshness).toBe("last_seen");
    expect(down.authorization.freshness).toBe("last_seen");

    await first.resume();
    const back = await until(
      "restarted",
      (current) => current.restarts.count === 1 && current.configs.freshness === "current" && stateOf(current.avatar) === "stopped",
    );
    expect(stateOf(back.identity)).toBe("verified"); // Restarted, the same Host: the same identity.
    expect(stateOf(back.authorization)).toBe("authorized");
  });

  it("keeps two Hosts' states and credentials apart when switching between them", async () => {
    second = await startHost();
    const b = await pair(second, "second");
    expect(b.hostId).not.toBe(a.hostId);

    await registry.select(b.entry.id);
    const onB = await until("on the second Host", (current) => current.host.freshness === "current" && (current.host.value.hostId === b.hostId));
    expect(onB.entryId).toBe(b.entry.id);
    expect(onB.restarts.count).toBe(0);

    await registry.select(a.entry.id);
    await until("on the first Host", (current) => current.host.freshness === "current" && current.host.value.hostId === a.hostId);

    const firstOrigin = new URL(first.url).origin;
    const secondOrigin = new URL(second.url).origin;
    const credentialsTo = (origin: string) => new Set(sent.filter((request) => request.origin === origin && request.credential !== null).map((request) => request.credential));
    expect([...credentialsTo(firstOrigin)]).toEqual([a.credential]);
    expect([...credentialsTo(secondOrigin)]).toEqual([b.credential]);
  });

  it("stops authenticated reads once the device is revoked, and only watches the Host", async () => {
    expect((await first.local("DELETE", `/api/devices/${a.deviceId}`)).status).toBe(200);
    const refused = await until(
      "rejected",
      (current) => current.authorization.freshness === "current" && current.authorization.value.state === "rejected" && current.authorization.value.cleanup !== null,
    );
    expect(refused.authorization).toMatchObject({ value: { cleanup: "cleared" } });
    expect(registry.snapshot().hosts.find((host) => host.id === a.entry.id)?.credential.state).toBe("none");

    const authenticated = sent.filter((request) => request.credential !== null).length;
    const probes = sent.filter((request) => request.path === "/api/host/identity").length;
    await delay(2_000);
    expect(sent.filter((request) => request.credential !== null).length).toBe(authenticated);
    expect(sent.filter((request) => request.path === "/api/host/identity").length).toBeGreaterThan(probes);
  });

  it("only ever read: every request supervision sent was a GET, or a challenge for the identity to sign", () => {
    expect(sent.length).toBeGreaterThan(20);
    expect(sent.every((request) => request.method === "GET" || request.path === "/api/host/challenge")).toBe(true);
  });
});
