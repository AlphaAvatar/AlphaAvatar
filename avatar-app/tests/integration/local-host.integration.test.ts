/**
 * This computer's Host as the desktop application connects it, against real Hosts (`alphaavatar
 * host start` in temporary homes, no Avatar configuration, no model, no paid service): the link
 * is the Host's real local socket (as the application's native side reaches it; its list of
 * what may pass is the native side's, tested there), and the App's real services find the Host,
 * check its identity's real signature, save it and read it with no credential. A second Host,
 * paired as a phone pairs, is connected at the same time: each stops and starts again while the
 * other stays connected. Credentials are synthetic, made by the App's own pairing.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport, type HttpTransport } from "../../src/platform/http";
import type { LocalHostLink, LocalService } from "../../src/platform/desktop";
import { runtimeLock } from "../../src/platform/storage/lock";
import { parseInvitation } from "../../src/protocol";
import { ConnectionPool } from "../../src/services/hosts/host/connection/connection-pool";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { LocalHostService } from "../../src/services/hosts/add/this-computer/local-host";
import { PairingService } from "../../src/services/hosts/add/pairing/pairing";
import { webTestCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

const newKey = (bytes: number) => randomBytes(bytes).toString("base64url");
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

let mine: RunningHost;
let away: RunningHost;
let ids = 0;
const registry = new HostRegistry({ records: new MemoryRecords(), secrets: new MemorySecrets(), newId: () => `id-${(ids += 1)}`, lock: runtimeLock("local-host-integration") });

/** What went over the link, and over the network. */
const overLink: string[] = [];
const overNetwork: { origin: string; credential: boolean }[] = [];

/** The application's link to `mine`, its management service as the test says. */
class SocketLink implements LocalHostLink {
  readonly computerName = "Integration Mac";
  state: LocalService = { state: "running", owned: true, problem: null };
  readonly #listeners = new Set<() => void>();
  readonly transport: HttpTransport = {
    seesKeys: false,
    send: async (request) => {
      const url = new URL(request.url);
      overLink.push(`${request.method} ${url.pathname}`);
      const answer = await mine.local(request.method, `${url.pathname}${url.search}`, request.body === undefined ? undefined : JSON.parse(request.body));
      return { status: answer.status, text: JSON.stringify(answer.json), tls: null, spki: null };
    },
  };
  async service() {
    return this.state;
  }
  async start() {
    return this.state;
  }
  async devicesAndAccess() {}
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  change(state: LocalService) {
    this.state = state;
    this.#listeners.forEach((listener) => listener());
  }
}

const link = new SocketLink();
const network: HttpTransport = {
  seesKeys: false,
  send(request) {
    overNetwork.push({ origin: new URL(request.url).origin, credential: request.headers.Authorization !== undefined });
    return fetchTransport().send(request);
  },
};
const timing = { transitional: 100, stable: 200, stableMax: 400, backoffBase: 100, backoffMax: 400, waiting: 300, configsEvery: 1_000 };
const pool = new ConnectionPool({ registry, transport: network, crypto: webTestCrypto, newKey, timing, localHost: link.transport });
const local = new LocalHostService({ registry, link, crypto: webTestCrypto });

async function until(what: string, holds: () => boolean, ms = 20_000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (holds()) return;
    await delay(50);
  }
  throw new Error(`Not ${what} within ${ms} ms`);
}

const access = (entry: HostEntry) => {
  const seen = pool.of(entry.id).snapshot().authorization;
  return seen.freshness === "current" ? seen.value.state : null;
};
const linkState = (entry: HostEntry) => pool.of(entry.id).snapshot().link.state;

async function pairAway(): Promise<HostEntry> {
  const pairing = new PairingService({ registry, transport: fetchTransport(), crypto: webTestCrypto, newKey, sha256: async (text) => createHash("sha256").update(text).digest("hex") });
  pairing.attach();
  const made = await away.local("POST", "/api/pairing/codes");
  const { url, routes, code, identityKey, spki, expiresAt } = parseInvitation((made.json as { invitation: string }).invitation);
  await pairing.begin({ address: url, routes, code, expected: { identityKey, spki, expiresAt }, deviceName: "integration", persistence: "session" });
  await pairing.request();
  const listed = (await away.local("GET", "/api/pairing")).json as { requests: { id: string }[] };
  expect((await away.approve(listed.requests.at(-1)!.id)).status).toBe(200);
  await until("saved", () => pairing.snapshot().step === "saved");
  await pairing.close();
  return registry.snapshot().hosts.find((saved) => saved.address === away.url)!;
}

describe("this computer's Host over the real socket, beside a real remote Host", () => {
  let here: HostEntry;
  let remote: HostEntry;

  beforeAll(async () => {
    await registry.load();
    [mine, away] = await Promise.all([startHost(), startHost()]);
    remote = await pairAway();
    await registry.select(remote.id); // The user manages the remote Host
    pool.start();
    local.start();
    await until("saved", () => local.snapshot().step === "saved");
    here = registry.snapshot().hosts.find((host) => host.local)!;
  }, 120_000);

  afterAll(async () => {
    local.stop();
    await pool.stop();
    await Promise.all([mine?.stop(), away?.stop()]);
  }, 60_000);

  it("is found and saved by its real signed identity, read with no credential, and never chosen over the user's Host", async () => {
    const status = (await mine.local("GET", "/api/host/status")).json as { host_id: string };
    expect(here.identity.hostId).toBe(status.host_id);
    expect(registry.snapshot().selectedId).toBe(remote.id);
    await until("both connected", () => access(here) === "owner" && access(remote) === "authorized");
    expect(pool.of(here.id).snapshot().transport).toMatchObject({ value: { state: "this_computer" } });
    expect(pool.of(here.id).snapshot().host).toMatchObject({ value: { hostId: status.host_id } });
    expect(overLink.every((sent) => sent.startsWith("GET "))).toBe(true); // Reads only, no challenge, no pairing
    expect(overLink).toEqual(expect.arrayContaining(["GET /hello", "GET /api/host/identity", "GET /api/host/status"]));
    expect(overNetwork.every((sent) => sent.origin === new URL(away.url).origin)).toBe(true); // Never this computer's over a network
  });

  it("this computer's Host restarted: found again by itself, the remote one connected throughout", async () => {
    await mine.halt();
    link.change({ state: "stopped", owned: false, problem: null });
    await until("this computer's Host unreachable", () => linkState(here) === "unreachable");
    expect(access(remote)).toBe("authorized");
    expect(linkState(remote)).toBe("reachable");

    await mine.resume();
    link.change({ state: "running", owned: true, problem: null });
    await until("this computer's Host connected again", () => linkState(here) === "reachable" && access(here) === "owner");
    expect(registry.snapshot().hosts.filter((host) => host.local)).toHaveLength(1);
    expect(pool.of(here.id).snapshot().restarts.count).toBeGreaterThan(0);
  }, 60_000);

  it("the remote Host restarted: this computer's stays connected", async () => {
    await away.halt();
    await until("the remote Host unreachable", () => linkState(remote) === "unreachable");
    expect(linkState(here)).toBe("reachable");
    await away.resume();
    await until("the remote Host connected again", () => linkState(remote) === "reachable" && access(remote) === "authorized");
    expect(access(here)).toBe("owner");
    expect(registry.snapshot().selectedId).toBe(remote.id);
  }, 60_000);
});
