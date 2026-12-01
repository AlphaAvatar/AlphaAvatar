/**
 * Supervision against real Hosts (`alphaavatar host start` in temporary homes, no Avatar
 * configuration, no model, no paid service), over real HTTP and the real clock with short
 * intervals. The test is also each Host's own user, through its local socket: it approves the
 * pairing, starts an Avatar that fails, stops and starts the Host, revokes the device. The App
 * side only reads. Device keys are synthetic.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport, type HttpTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceKey } from "../../src/protocol";
import { ConnectionSupervisor } from "../../src/services/connection/connection-supervisor";
import { configurationOf, type ConnectionView } from "../../src/services/connection/connection-view";
import { HostClient } from "../../src/services/hosts/host-client";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

interface Sent {
  readonly method: string;
  readonly origin: string;
  readonly path: string;
  readonly token: string | null;
}

const sent: Sent[] = [];
const transport: HttpTransport = {
  send(request) {
    const url = new URL(request.url);
    const token = request.headers.Authorization?.replace(/^Bearer /, "") ?? null;
    sent.push({ method: request.method, origin: url.origin, path: url.pathname, token });
    return fetchTransport().send(request);
  },
};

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

/** Pair this device with `host` as its user approves it, and save it in the registry. */
async function pair(host: RunningHost, name: string): Promise<{ entry: HostEntry; deviceId: string; hostId: string; token: string }> {
  const client = new HostClient({ baseUrl: host.url, transport: fetchTransport() });
  const { identity } = await client.probe();
  const code = await host.local("POST", "/api/pairing/codes");
  const deviceKey = new DeviceKey(`synthetic-device-key-${name}-0123456789`);
  const requested = await client.requestPairing({
    code: (code.json as { code: string }).code,
    deviceName: name,
    deviceKey,
    scopes: ["manage"],
  });
  expect((await host.local("POST", `/api/pairing/requests/${requested.id}/approve`)).status).toBe(200);
  const given = await client.pollPairing(requested.id, deviceKey);

  const entry = await registry.confirmTarget({
    address: host.url,
    record: null,
    name,
    hostId: identity.host_id,
    fingerprint: identity.fingerprint,
    trust: { kind: "loopback", spki: null },
  });
  await registry.storeToken(entry.id, {
    token: given.token!,
    deviceId: given.deviceId!,
    scopes: ["manage"],
    hostId: identity.host_id,
    address: host.url,
    pin: null,
    persistence: "session",
  });
  return { entry, deviceId: given.deviceId!, hostId: identity.host_id, token: given.token!.reveal() };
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
    expect(stateOf(seen.identity)).toBe("matches");
    expect(seen.transport).toMatchObject({ value: { state: "plain_loopback", key: null } });
    expect(stateOf(seen.avatar)).toBe("stopped");
    expect(configurationOf(seen)).toMatchObject({
      avatarState: "stopped",
      source: null,
      bundleCount: 0,
      defaultBundle: { set: false, name: null },
      lastFailure: null,
    });
    expect(sent.filter((request) => request.path === "/api/host")[0]?.token).toBeNull();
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
    expect(stateOf(back.identity)).toBe("matches"); // Restarted, the same Host: not a new identity.
    expect(stateOf(back.authorization)).toBe("authorized");
  });

  it("keeps two Hosts' states and tokens apart when switching between them", async () => {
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
    const tokensTo = (origin: string) => new Set(sent.filter((request) => request.origin === origin && request.token !== null).map((request) => request.token));
    expect([...tokensTo(firstOrigin)]).toEqual([a.token]);
    expect([...tokensTo(secondOrigin)]).toEqual([b.token]);
  });

  it("stops authenticated reads once the device is revoked, and only watches the Host", async () => {
    expect((await first.local("DELETE", `/api/devices/${a.deviceId}`)).status).toBe(200);
    const refused = await until(
      "rejected",
      (current) => current.authorization.freshness === "current" && current.authorization.value.state === "rejected" && current.authorization.value.cleanup !== null,
    );
    expect(refused.authorization).toMatchObject({ value: { cleanup: "cleared" } });
    expect(registry.snapshot().hosts.find((host) => host.id === a.entry.id)?.token.state).toBe("none");

    const authenticated = sent.filter((request) => request.token !== null).length;
    const probes = sent.filter((request) => request.path === "/api/host").length;
    await delay(2_000);
    expect(sent.filter((request) => request.token !== null).length).toBe(authenticated);
    expect(sent.filter((request) => request.path === "/api/host").length).toBeGreaterThan(probes);
  });

  it("only ever read: every request the App sent was a GET", () => {
    expect(sent.length).toBeGreaterThan(20);
    expect(sent.every((request) => request.method === "GET")).toBe(true);
  });
});
