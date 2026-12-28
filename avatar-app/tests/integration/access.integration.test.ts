/**
 * Devices & access against real Hosts (`alphaavatar host start` in temporary homes, no Avatar
 * configuration, no model, no paid service), over real HTTP: a device holding `pair` invites
 * another (its invitation made by the Host), the other asks with the App's own pairing, is
 * approved from Devices & access, confirms and saves its access by itself, and is revoked; a
 * device with `manage` only is refused by the Host itself, whatever a page shows; two Hosts' lists
 * never mix; the owner's calls name their Host. Credentials are synthetic.
 */
import { createHash, randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport, type HttpTransport } from "../../src/platform/http";
import { DeviceCredential, HostError, parseInvitation, type CodeOperation, type DeviceView, type IssuedCode, type PairingView } from "../../src/protocol";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HeldChanges, type ScopedChanges } from "../../src/services/hosts/host/access/held-changes";
import { HostAccess } from "../../src/services/hosts/host/access/host-access";
import { devicePort, ownerPort, type AccessPort } from "../../src/services/hosts/host/access/ports";
import { ConnectionSupervisor, type BorrowedSupervisor } from "../../src/services/hosts/host/connection/connection-supervisor";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { HostRegistry, type HostEntry } from "../../src/services/hosts/host-registry";
import { PairingService, type PairingStep, type PairingTarget } from "../../src/services/hosts/add/pairing/pairing";
import { settle } from "../support/clock";
import { webTestCrypto } from "../support/fake-hosts";
import { HOST_INFO, nativeRest } from "../support/host-bridge";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const newKey = (bytes: number) => randomBytes(bytes).toString("base64url");
const credential = () => new DeviceCredential(randomBytes(32).toString("base64url"));
const still = { now: () => Date.now(), setTimeout: () => 0, clearTimeout: () => undefined };

/** A browser on `on`'s computer, at its local entry, as its page asks: its own origin. */
function browser(on: RunningHost): HostClient {
  const origin = new URL(on.localUrl).origin;
  const transport: HttpTransport = {
    seesKeys: false,
    send: (request) => fetchTransport().send({ ...request, headers: { ...request.headers, Origin: origin, "Sec-Fetch-Site": "same-origin" } }),
  };
  return new HostClient({ baseUrl: on.localUrl, transport });
}

/** A device of `on` holding `scopes`: asked on its computer (in a local window its own user
 * opens), approved by that user, confirmed; it calls the Host at its local entry. */
async function deviceOf(on: RunningHost, scopes: ("manage" | "pair")[]): Promise<{ readonly client: HostClient; readonly id: string }> {
  const held = credential();
  const requestId = randomBytes(16).toString("base64url");
  expect((await on.local("POST", "/api/pairing/local/open", { operation: randomBytes(16).toString("base64url") })).status).toBe(200);
  await browser(on).submitLocal(requestId, { deviceName: "Family browser", scopes, credentialSha256: sha256(held.reveal()) });
  const approved = await on.approve(requestId);
  expect(approved.status).toBe(200);
  const client = browser(on).withCredential(held);
  const confirmed = await client.confirmSelf();
  return { client, id: confirmed.id };
}

let locks = 0;
/** Changes held apart from pages, as an App keeps them (`records`: its storage, kept across a
 * restart when given again). */
function heldOf(records = new MemoryRecords(), scope = "entry-1"): ScopedChanges {
  locks += 1;
  return new HeldChanges({ records, lock: runtimeLock(`access-it-${locks}`) }).scope(scope);
}

/** Its saved entry and supervisor, as far as Devices & access reads them: its credential's scopes
 * and device, and each call made with its credential on the Host (`client`: another, one that
 * loses answers, say). */
function portOf(device: { readonly client: HostClient; readonly id: string }, scopes: ("manage" | "pair")[], held: ScopedChanges = heldOf(), client: HostClient = device.client): AccessPort {
  const entry = { credential: { deviceId: device.id, scopes } } as unknown as HostEntry;
  const supervisor = { operate: async <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>) => work(client, new AbortController().signal) } as unknown as BorrowedSupervisor;
  return devicePort(entry, supervisor, held);
}

/** `client`, its next invitation held back: answered at once as lost (no answer), and sent to
 * the Host only when `arrive` is called, as a request delayed on its way; its answer, or what
 * refused it. */
function delaying(client: HostClient): { readonly client: HostClient; arrive(): Promise<unknown> } {
  let held: (() => Promise<unknown>) | null = null;
  const delayed = new Proxy(client, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (name !== "newCode" || typeof value !== "function" || held !== null) return value;
      return (...given: unknown[]) => {
        held = () => (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        return Promise.reject(new HostError("unreachable", "The answer was lost"));
      };
    },
  });
  return { client: delayed, arrive: () => held!().then((made) => made, (error: unknown) => error) };
}

/** `client`, its next invitation made by the Host at once but its answer held back until
 * `answer` is called. */
function answeringLate(client: HostClient): { readonly client: HostClient; answer(): void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => (release = done));
  let used = false;
  const late = new Proxy(client, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (name !== "newCode" || typeof value !== "function" || used) return value;
      return async (...given: unknown[]) => {
        used = true;
        const made = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        await gate;
        return made;
      };
    },
  });
  return { client: late, answer: () => release() };
}

/** `client`, its answers to `lost` methods dropped once each after the Host did the work: the
 * call is made, its answer never arrives. */
function losing(client: HostClient, lost: readonly ("approve" | "newCode" | "revokeDevice")[]): HostClient {
  const left = new Set(lost);
  return new Proxy(client, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (typeof value !== "function") return value;
      return async (...given: unknown[]) => {
        const answer = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        if (left.delete(name as "approve")) throw new HostError("unreachable", "The answer was lost");
        return answer;
      };
    },
  });
}

async function until(service: PairingService, what: string, holds: (step: PairingStep) => boolean, ms = 20_000): Promise<PairingStep> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (holds(service.snapshot())) return service.snapshot();
    await delay(50);
  }
  throw new Error(`Not ${what} within ${ms} ms: ${JSON.stringify(service.snapshot())}`);
}

function target(issued: IssuedCode, deviceName: string): PairingTarget {
  const { url, routes, code, generation, identityKey, spki, expiresAt } = parseInvitation(issued.invitation!);
  return { kind: "invitation", address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName, persistence: "remembered" };
}

describe("Devices & access with a real Host", () => {
  let host: RunningHost;
  let admin: { readonly client: HostClient; readonly id: string };
  let registry: HostRegistry;

  beforeAll(async () => {
    host = await startHost();
    admin = await deviceOf(host, ["manage", "pair"]);
    let ids = 0;
    registry = new HostRegistry({ records: new MemoryRecords(), secrets: new MemorySecrets(), newId: () => `id-${(ids += 1)}`, lock: runtimeLock("access-integration") });
    await registry.load();
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  it("invite → the new device asks → approved here → it confirms and saves by itself → revoked here", async () => {
    const port = portOf(admin, ["manage", "pair"]);
    const access = new HostAccess(port, { clock: still });
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "ready", devices: [{ id: admin.id }] });

    // This Host serves on this computer's loopback only: its invitation is never offered.
    await access.invite();
    expect(access.snapshot().invite).toMatchObject({ step: "unreachable" });

    // The invitation the Host made, as a phone on its network would open it (the test is on the
    // same computer, so its loopback route works here): replacing the code as read now.
    await access.load();
    const made = await port.invite(access.snapshot().hostId!, randomBytes(16).toString("base64url"), access.snapshot().code?.generation ?? null, new AbortController().signal);
    expect(made.outcome).toBe("done");
    const issued = (made as { value: IssuedCode }).value;
    const phone = new PairingService({ registry, transport: fetchTransport(), crypto: webTestCrypto, newKey, sha256: async (text) => sha256(text) });
    phone.attach();
    try {
      await phone.begin(target(issued, "Studio iPhone"));
      await phone.request();
      await until(phone, "waiting", (step) => step.step === "waiting");

      await access.load();
      const [waiting] = access.snapshot().requests;
      expect(waiting).toMatchObject({ kind: "invitation", device_name: "Studio iPhone", state: "pending" });
      await Promise.all([access.approve(waiting!), access.approve(waiting!)]); // Twice pressed: once sent
      expect(access.snapshot().decisions[waiting!.id]).toMatchObject({ step: "approved", access: "current" });

      expect(await until(phone, "saved", (step) => step.step === "saved")).toMatchObject({ scopes: ["manage"] });
      const saved = registry.snapshot().hosts[0]!;
      expect(saved.credential).toMatchObject({ state: "held", stage: "confirmed", scopes: ["manage"] });

      // The phone with manage only: Devices & access says so (P08) — and the Host refuses it
      // itself, whatever a page shows.
      const supervisor = new ConnectionSupervisor({ registry, entryId: saved.id, transport: fetchTransport(), crypto: webTestCrypto, newKey });
      supervisor.start();
      for (let waited = 0; waited < 10_000 && supervisor.snapshot().authorization.freshness !== "current"; waited += 50) await delay(50);
      const phonePort = devicePort(saved, supervisor, heldOf());
      expect(phonePort.allowed).toBe(false);
      await expect(supervisor.operate((client) => client.newCode(randomBytes(16).toString("base64url"), null))).rejects.toMatchObject({ kind: "forbidden" });
      await expect(supervisor.operate((client) => client.revokeDevice(admin.id))).rejects.toMatchObject({ kind: "forbidden" });
      expect(await supervisor.operate((client) => client.pairing().then(() => "read", (error: HostError) => error.kind))).toBe("forbidden");

      // Revoked from Devices & access: listed no more, and its credential refused.
      await access.load();
      const phoneDevice = access.snapshot().devices.find((shown) => shown.name === "Studio iPhone")!;
      expect(phoneDevice.confirmed_at).not.toBeNull();
      await access.revoke(phoneDevice.id);
      expect(access.snapshot().revocations[phoneDevice.id]).toEqual({ step: "revoked" });
      await access.load();
      expect(access.snapshot().devices.map((shown) => shown.id)).not.toContain(phoneDevice.id);
      await expect(supervisor.operate((client) => client.status())).rejects.toMatchObject({ kind: "unauthorized" });
      await supervisor.stop();
    } finally {
      await phone.close();
      for (const saved of registry.snapshot().hosts) await registry.forget(saved.id);
    }
  }, 120_000);

  it("a decision refused by the Host is said so; the request read as the Host has it, never decided twice", async () => {
    const port = portOf(admin, ["manage", "pair"]);
    const pairing = (await port.pairing(new AbortController().signal)) as PairingView;
    const made = await port.invite(pairing.host_id, randomBytes(16).toString("base64url"), pairing.code?.generation ?? null, new AbortController().signal);
    const issued = (made as { value: IssuedCode }).value;
    const asking = credential();
    const requestId = randomBytes(16).toString("base64url");
    const plain = new HostClient({ baseUrl: host.url, transport: fetchTransport() });
    await plain.submitPairing(requestId, { code: issued.code, generation: issued.generation, deviceName: "Kitchen iPad", scopes: ["manage"], credentialSha256: sha256(asking.reveal()) });

    const access = new HostAccess(port, { clock: still });
    await access.load();
    const shown = access.snapshot().requests.find((request) => request.id === requestId)!;
    // Rejected meanwhile (another device holding pair): this page's approval refused, nothing approved.
    expect((await host.local("POST", `/api/pairing/requests/${requestId}/reject`, {})).status).toBe(200);
    await access.approve(shown);
    expect(access.snapshot().decisions[requestId]).toMatchObject({ step: "refused" });
    const decision = await admin.client.decision(requestId, sha256(asking.reveal()));
    expect(decision).toMatchObject({ request: { state: "rejected" }, device: null });
  }, 60_000);

  it("an expired or replaced invitation: its code ended, said so; the Host makes a new generation", async () => {
    const port = portOf(admin, ["manage", "pair"]);
    const access = new HostAccess(port, { clock: still });
    await access.load();
    const first = (await port.invite(access.snapshot().hostId!, randomBytes(16).toString("base64url"), access.snapshot().code?.generation ?? null, new AbortController().signal)) as { value: IssuedCode };
    const second = (await port.invite(access.snapshot().hostId!, randomBytes(16).toString("base64url"), first.value.generation, new AbortController().signal)) as { value: IssuedCode };
    expect(second.value.generation).not.toBe(first.value.generation);
    await access.load();
    expect(access.snapshot().code?.generation).toBe(second.value.generation);
    // The first code, used now, is told its code ended: never counted against the current one.
    const plain = new HostClient({ baseUrl: host.url, transport: fetchTransport() });
    await expect(
      plain.submitPairing(randomBytes(16).toString("base64url"), { code: first.value.code, generation: first.value.generation, deviceName: "Late phone", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) }),
    ).rejects.toBeInstanceOf(HostError);
  }, 60_000);
});

describe("what a paired device may decide, and one change refused (review of fc60d141)", () => {
  let host: RunningHost;

  beforeAll(async () => {
    host = await startHost();
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  /** A phone asking with a new invitation; and a request at the Host's own computer. */
  async function requests(admin: { readonly client: HostClient }): Promise<{ readonly phoneId: string; readonly localId: string }> {
    const issued = await admin.client.newCode(randomBytes(16).toString("base64url"), (await admin.client.pairing()).code?.generation ?? null);
    const phoneId = randomBytes(16).toString("base64url");
    await new HostClient({ baseUrl: host.url, transport: fetchTransport() }).submitPairing(phoneId, { code: issued.code, generation: issued.generation, deviceName: "Kitchen iPad", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });
    expect((await host.local("POST", "/api/pairing/local/open", { operation: randomBytes(16).toString("base64url") })).status).toBe(200);
    const localId = randomBytes(16).toString("base64url");
    await browser(host).submitLocal(localId, { deviceName: "This computer's browser", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });
    return { phoneId, localId };
  }

  it.each(["the phone's first", "the local one first"])("the local request shown, nothing sent for it from the device, the Host keeping it waiting; the phone's approved here and the local one by the Host's own user, %s (review of 1d5ba116: neither ends the other)", async (order) => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const { phoneId, localId } = await requests(admin);
    const access = new HostAccess(portOf(admin, ["manage", "pair"]), { clock: still });
    await access.load();
    const local = access.snapshot().requests.find((request) => request.id === localId)!;
    const phone = access.snapshot().requests.find((request) => request.id === phoneId)!;
    expect(access.mayDecide(local)).toBe(false);
    expect(access.mayDecide(phone)).toBe(true);
    await access.approve(local);
    await access.reject(local);
    await settle();
    expect(access.snapshot()).toMatchObject({ load: "ready", decisions: {} });
    expect((await admin.client.pairing()).requests.find((request) => request.id === localId)?.state).toBe("pending");

    if (order === "the local one first") expect((await host.approve(localId)).status).toBe(200); // Its own user, on its computer
    await access.approve(phone);
    expect(access.snapshot().decisions[phoneId]).toMatchObject({ step: "approved" });
    if (order === "the phone's first") expect((await host.approve(localId)).status).toBe(200); // Still waiting in its window
    const after = (await admin.client.pairing()).requests;
    expect([phoneId, localId].map((id) => after.find((request) => request.id === id)?.state ?? "listed no more")).not.toContain("invalidated");
  }, 120_000);

  it("one decision refused by the Host as not this device's: said of it, the page read again and kept; once the Host refuses the reading too, P08", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const managing = await deviceOf(host, ["manage"]); // Holds no `pair`
    const { phoneId, localId } = await requests(admin);
    expect((await host.approve(localId)).status).toBe(200);
    let reading = admin.client;
    const mixed = new Proxy(admin.client, {
      get(_target, name) {
        const by = name === "approve" || name === "reject" ? managing.client : reading; // Decided with a credential the Host refuses for it
        const value = Reflect.get(by, name, by) as unknown;
        return typeof value === "function" ? (...given: unknown[]) => (value as (...args: unknown[]) => unknown).apply(by, given) : value;
      },
    });
    const access = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), mixed), { clock: still });
    await access.load();
    const phone = access.snapshot().requests.find((request) => request.id === phoneId)!;
    await access.approve(phone);
    for (let waited = 0; waited < 5_000 && access.snapshot().decisions[phoneId]?.step === "deciding"; waited += 50) await delay(50);
    await settle();
    expect(access.snapshot()).toMatchObject({ load: "ready", decisions: { [phoneId]: { step: "refused", code: "forbidden" } } });
    expect((await admin.client.pairing()).requests.find((request) => request.id === phoneId)?.state).toBe("pending"); // Not decided

    reading = managing.client; // Now this device holds no `pair` for anything
    await access.load();
    expect(access.snapshot().load).toBe("forbidden");
  }, 120_000);
});

describe("answers lost after the Host did the work (review of 69161a32, items 2 and 3)", () => {
  let host: RunningHost;
  let admin: { readonly client: HostClient; readonly id: string };

  beforeAll(async () => {
    host = await startHost();
    admin = await deviceOf(host, ["manage", "pair"]);
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  /** A request made with a fresh invitation, as a phone makes one. */
  async function asked(name: string): Promise<string> {
    const issued = await admin.client.newCode(randomBytes(16).toString("base64url"), (await admin.client.pairing()).code?.generation ?? null);
    const id = randomBytes(16).toString("base64url");
    await new HostClient({ baseUrl: host.url, transport: fetchTransport() }).submitPairing(id, { code: issued.code, generation: issued.generation, deviceName: name, scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });
    return id;
  }

  it("an approval whose answer was lost, its page closed, the App restarted: checked, never approved again; meanwhile no other decided", async () => {
    const records = new MemoryRecords();
    const firstId = await asked("Studio iPhone");
    const page = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(records), losing(admin.client, ["approve"])), { clock: still });
    await page.load();
    await page.approve(page.snapshot().requests.find((request) => request.id === firstId)!);
    expect(page.snapshot().decisions[firstId]).toMatchObject({ step: "unknown" });
    page.leave(); // Close

    // A newer request arrives; the App restarts (a new store over the same records).
    const secondId = await asked("Kitchen iPad");
    const again = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(records)), { clock: still });
    await again.load();
    expect(again.snapshot().decisions[firstId]).toMatchObject({ step: "unknown" });
    expect(again.snapshot().requests.map((request) => request.id)).toContain(secondId);
    expect(again.decidable(secondId)).toBe(false);
    await again.approve(again.snapshot().requests.find((request) => request.id === secondId)!);
    expect(again.snapshot().decisions[secondId]).toBeUndefined(); // Not sent

    await again.check(firstId); // The Host's records: it was approved, its device holds it
    expect(again.snapshot().decisions[firstId]).toMatchObject({ step: "approved", access: "current" });
    expect(again.decidable(secondId)).toBe(true);
    expect((await admin.client.pairing()).requests.find((request) => request.id === secondId)?.state).toBe("pending"); // B never decided
  }, 60_000);

  it("an invitation whose answer was lost: asked again by its operation, the Host answers the same invitation; the code unchanged meanwhile proves nothing", async () => {
    const access = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), losing(admin.client, ["newCode"])), { clock: still });
    await access.load();
    await access.invite();
    const step = access.snapshot().invite;
    expect(step).toMatchObject({ step: "unknown" });
    const made = (await access.load(), access.snapshot().code!.generation); // The Host made it
    await access.checkInvite();
    const shown = access.snapshot().invite;
    expect(shown).toMatchObject({ step: "unreachable" }); // Loopback only: made, not offered
    await access.load();
    expect(access.snapshot().code!.generation).toBe(made); // Asked again: no second invitation
  }, 60_000);

  it("a revocation whose answer was lost: the device gone at the next reading settles it", async () => {
    const target = await deviceOf(host, ["manage"]);
    const access = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), losing(admin.client, ["revokeDevice"])), { clock: still });
    await access.load();
    await access.revoke(target.id);
    expect(access.snapshot().revocations[target.id]).toMatchObject({ step: "unknown" });
    await access.checkRevoke(target.id);
    expect(access.snapshot().revocations[target.id]).toEqual({ step: "revoked" });
  }, 60_000);
});

describe("an invitation arriving late (review of df350c15, item 1)", () => {
  let host: RunningHost;
  let admin: { readonly client: HostClient; readonly id: string };

  beforeAll(async () => {
    host = await startHost();
    admin = await deviceOf(host, ["manage", "pair"]);
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  async function phoneAsks(issued: IssuedCode): Promise<string> {
    const id = randomBytes(16).toString("base64url");
    await new HostClient({ baseUrl: host.url, transport: fetchTransport() }).submitPairing(id, { code: issued.code, generation: issued.generation, deviceName: "Kitchen iPad", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });
    return id;
  }

  it("A not arrived, asked about (no record), B asked for and made, a phone asking with B, A arriving then: refused by the Host, B and its request stand", async () => {
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];
    const ops = [opA, opB];
    const a = delaying(admin.client);
    const page = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), a.client), { clock: still, newOperation: () => ops.shift()! });
    await page.load();
    await page.invite(); // A: its answer lost, not arrived yet
    await page.checkInvite();
    expect(page.snapshot().invite).toMatchObject({ step: "unknown", operation: opA, missing: true }); // No record: kept
    await page.inviteAnother(); // B, asked for and confirmed
    const b = (await admin.client.codeOperation(opB)).issued!;
    const waiting = await phoneAsks(b);

    expect(await a.arrive()).toMatchObject({ kind: "conflict", detail: { code: "pairing_code_changed" } }); // A, late
    const now = await admin.client.pairing();
    expect(now.code).toMatchObject({ generation: b.generation, state: "active" });
    expect(now.requests.find((request) => request.id === waiting)?.state).toBe("pending");
    expect((await admin.client.codeOperation(opA)).state).toBe("failed"); // Ended, never made
  }, 120_000);

  it("the other order: A arriving first, B asked for as if it had not: refused, A stands and is recovered; no other invitation made", async () => {
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];
    const ops = [opA, opB];
    const a = delaying(admin.client);
    const page = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), a.client), { clock: still, newOperation: () => ops.shift()! });
    await page.load();
    await page.invite();
    const madeA = (await a.arrive()) as IssuedCode; // A arrives first
    await page.inviteAnother(); // B, from what the page read before A arrived
    expect(page.snapshot().invite).toEqual({ step: "refused", code: "pairing_code_changed" });
    expect((await admin.client.pairing()).code).toMatchObject({ generation: madeA.generation, state: "active" });

    await page.load(); // A, still held, taken up again
    expect(page.snapshot().invite).toMatchObject({ step: "unknown", operation: opA });
    await page.checkInvite();
    expect(page.snapshot().invite).toMatchObject({ step: "unreachable" }); // A, as made (this Host on loopback)
    expect((await admin.client.pairing()).code?.generation).toBe(madeA.generation);
    await expect(admin.client.codeOperation(opB)).resolves.toMatchObject({ state: "failed" });
  }, 120_000);
});

describe("two runtimes on one storage (review of 82d4343a)", () => {
  let host: RunningHost;
  let admin: { readonly client: HostClient; readonly id: string };

  beforeAll(async () => {
    host = await startHost();
    admin = await deviceOf(host, ["manage", "pair"]);
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  it("A made, its answer late in one runtime; the other recovers A and makes B, B's answer lost; A's answer then keeps B, which a restart recovers", async () => {
    const records = new MemoryRecords();
    const lock = runtimeLock(`two-runtimes-${randomBytes(4).toString("hex")}`);
    const runtime = () => new HeldChanges({ records, lock }).scope("entry-1");
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];

    const a = answeringLate(admin.client);
    const first = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), a.client), { clock: still, newOperation: () => opA });
    await first.load();
    const sendingA = first.invite();
    for (let waited = 0; waited < 5_000 && (await admin.client.codeOperation(opA).catch(() => null))?.state !== "done"; waited += 50) await delay(50);

    const second = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), losing(admin.client, ["newCode"])), { clock: still, newOperation: () => opB });
    await second.load();
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: opA });
    await second.checkInvite(); // A, recovered as the Host made it
    expect(second.snapshot().invite.step).toBe("unreachable"); // Made (this test Host is on loopback only)
    await second.invite(); // B, replacing A; its answer lost
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });

    first.leave();
    a.answer(); // A's answer, late, its page left
    await sendingA;
    await settle();
    const kept = await runtime().list();
    expect(kept.map((change) => (change as { operation: string }).operation)).toEqual([opB]);

    const restarted = new HostAccess(portOf(admin, ["manage", "pair"], runtime()), { clock: still });
    await restarted.load();
    expect(restarted.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });
    await restarted.checkInvite();
    const b = (await admin.client.codeOperation(opB)).issued!;
    expect(restarted.snapshot().invite.step).toBe("unreachable"); // B, as the Host made it
    expect((await admin.client.pairing()).code?.generation).toBe(b.generation);
    expect(await runtime().list()).toEqual([]);
  }, 120_000);

  it("across a Host restart (review of d5f04912): A made replacing none, its answer late; the other runtime recovers A; the Host restarts; B made replacing none, its answer lost; A's answer then keeps B, which a reopened page recovers", async () => {
    await host.halt();
    await host.resume(); // A fresh start: no code current
    const records = new MemoryRecords();
    const lock = runtimeLock(`restarted-${randomBytes(4).toString("hex")}`);
    const runtime = () => new HeldChanges({ records, lock }).scope("entry-1");
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];

    const a = answeringLate(admin.client);
    const first = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), a.client), { clock: still, newOperation: () => opA });
    await first.load();
    expect(first.snapshot().code).toBeNull();
    const sendingA = first.invite(); // A replacing none
    for (let waited = 0; waited < 5_000 && (await admin.client.codeOperation(opA).catch(() => null))?.state !== "done"; waited += 50) await delay(50);

    const second = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), losing(admin.client, ["newCode"])), { clock: still, newOperation: () => opB });
    await second.load();
    await second.checkInvite();
    expect(second.snapshot().invite.step).toBe("unreachable"); // A, recovered as made

    await host.halt();
    await host.resume(); // Restarted: no code current again, A's operation forgotten
    await second.load();
    expect(second.snapshot().code).toBeNull();
    await second.invite(); // B replacing none; its answer lost
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });

    first.leave();
    a.answer(); // A's answer, late
    await sendingA;
    await settle();
    expect((await runtime().list()).map((change) => (change as { operation: string }).operation)).toEqual([opB]);

    const reopened = new HostAccess(portOf(admin, ["manage", "pair"], runtime()), { clock: still });
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });
    await reopened.checkInvite();
    const b = (await admin.client.codeOperation(opB)).issued!;
    expect(reopened.snapshot().invite.step).toBe("unreachable"); // B, as the Host made it
    expect((await admin.client.pairing()).code?.generation).toBe(b.generation); // Nothing else made
    expect(await runtime().list()).toEqual([]);
  }, 180_000);

  it("a Host restart between the reading and the asking (review of 52419f4c): A replacing none, on its way; another client's B read, then the Host restarts; no record of A: kept; A arrives, its answer lost; a reopened page recovers A, nothing made by checking", async () => {
    await host.halt();
    await host.resume(); // A fresh start: no code current
    const records = new MemoryRecords();
    const lock = runtimeLock(`restart-between-${randomBytes(4).toString("hex")}`);
    const runtime = () => new HeldChanges({ records, lock }).scope("entry-1");
    const opA = randomBytes(16).toString("base64url");

    const a = delaying(admin.client);
    const first = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), a.client), { clock: still, newOperation: () => opA });
    await first.load();
    expect(first.snapshot().code).toBeNull();
    await first.invite(); // A replacing none: its answer lost, not arrived yet
    expect(first.snapshot().invite).toMatchObject({ step: "unknown", operation: opA });
    const b = await admin.client.newCode(randomBytes(16).toString("base64url"), null); // Another client's B

    const restarting = { armed: false };
    const restartAfterReading = new Proxy(admin.client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name !== "pairing" || typeof value !== "function") return value;
        return async (...given: unknown[]) => {
          const read = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
          if (restarting.armed) {
            restarting.armed = false;
            await host.halt();
            await host.resume(); // Between the reading (B) and the asking: none current again
          }
          return read;
        };
      },
    });
    const second = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), restartAfterReading), { clock: still });
    await second.load();
    expect(second.snapshot().code?.generation).toBe(b.generation);
    restarting.armed = true;
    await second.checkInvite();
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: opA, missing: true }); // Kept
    expect((await runtime().list()).map((change) => (change as { operation: string }).operation)).toEqual([opA]);
    expect((await admin.client.pairing()).code).toBeNull(); // Asking made nothing

    const madeA = (await a.arrive()) as IssuedCode; // A arrives: the Host, none current, makes it; its answer lost
    expect(madeA.generation).toBeTruthy();
    first.leave();
    second.leave();

    const reopened = new HostAccess(portOf(admin, ["manage", "pair"], runtime()), { clock: still });
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: opA });
    await reopened.checkInvite();
    expect(reopened.snapshot().invite.step).toBe("unreachable"); // A, as the Host made it (on loopback)
    expect((await admin.client.pairing()).code?.generation).toBe(madeA.generation); // Nothing made by checking
    expect(await runtime().list()).toEqual([]);
  }, 180_000);

  it("A held, never arrived; B asked for and confirmed, made, its answer lost (review of 0d127e7f): reopened, B is taken up and recovered, A kept; A arriving then is refused, and its end is found", async () => {
    await host.halt();
    await host.resume(); // A fresh start: no code current
    const records = new MemoryRecords();
    const lock = runtimeLock(`newest-${randomBytes(4).toString("hex")}`);
    const runtime = () => new HeldChanges({ records, lock }).scope("entry-1");
    const kept = async () => (await runtime().list()).map((change) => (change as { operation: string }).operation);
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];
    const ops = [opA, opB];

    const a = delaying(admin.client); // A held back on its way
    const first = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), losing(a.client, ["newCode"])), { clock: still, newOperation: () => ops.shift()! });
    await first.load();
    expect(first.snapshot().code).toBeNull();
    await first.invite(); // A, replacing none
    await first.checkInvite();
    expect(first.snapshot().invite).toMatchObject({ step: "unknown", operation: opA, missing: true });
    await first.inviteAnother(); // B, confirmed: the Host makes it, its answer lost
    expect(first.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });
    expect(await kept()).toEqual([opA, opB]);
    first.leave();

    const reopened = new HostAccess(portOf(admin, ["manage", "pair"], runtime()), { clock: still });
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: opB }); // The one asked for last
    await reopened.checkInvite();
    const b = (await admin.client.codeOperation(opB)).issued!;
    expect(reopened.snapshot().invite.step).toBe("unreachable"); // B, as the Host made it (on loopback)
    expect((await admin.client.pairing()).code?.generation).toBe(b.generation); // Nothing made by checking
    expect(await kept()).toEqual([opA]); // A not known: kept
    await expect(admin.client.codeOperation(opA)).rejects.toMatchObject({ detail: { code: "not_found" } });

    expect(await a.arrive()).toMatchObject({ kind: "conflict", detail: { code: "pairing_code_changed" } }); // A, late: B current
    const again = new HostAccess(portOf(admin, ["manage", "pair"], runtime()), { clock: still });
    await again.load();
    expect(again.snapshot().invite).toMatchObject({ step: "unknown", operation: opA });
    await again.checkInvite();
    expect(again.snapshot().invite).toEqual({ step: "refused", code: "not_made" }); // As the Host says
    expect(await kept()).toEqual([]);
    expect((await admin.client.pairing()).code?.generation).toBe(b.generation);
  }, 180_000);
});

describe("an invitation recovered after the Host restarted (review of 4e7903e3, item 1)", () => {
  let host: RunningHost;

  beforeAll(async () => {
    host = await startHost();
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  it("A's answer lost, the Host restarted, B made since with a request waiting: recovering A makes nothing, B and its request stand; A, replacing none, kept (review of 52419f4c)", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const page = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), losing(admin.client, ["newCode"])), { clock: still });
    await page.load();
    await page.invite();
    expect(page.snapshot().invite).toMatchObject({ step: "unknown" });

    await host.halt(); // Restarted: the Host keeps its devices, not its operations
    await host.resume();
    const b = await admin.client.newCode(randomBytes(16).toString("base64url"), (await admin.client.pairing()).code?.generation ?? null);
    const waitingId = randomBytes(16).toString("base64url");
    await new HostClient({ baseUrl: host.url, transport: fetchTransport() }).submitPairing(waitingId, { code: b.code, generation: b.generation, deviceName: "Kitchen iPad", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });

    await page.checkInvite(); // Continue checking A
    // No record of A, B read: A replaced none, which a restarted Host has again, so it may still
    // be made: kept, never taken for gone.
    expect(page.snapshot().invite).toMatchObject({ step: "unknown", missing: true });
    const pairing = await admin.client.pairing();
    expect(pairing.code).toMatchObject({ generation: b.generation, state: "active" });
    expect(pairing.requests.find((request) => request.id === waitingId)?.state).toBe("pending");
  }, 120_000);
});

describe("two Hosts, each its own devices", () => {
  let one: RunningHost;
  let two: RunningHost;

  beforeAll(async () => {
    [one, two] = await Promise.all([startHost(), startHost()]);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([one?.stop(), two?.stop()]);
  });

  it("each page lists its own Host's devices only; a credential of one is nothing on the other", async () => {
    // One local request at a time on each Host: its devices made one after another.
    const [a, b] = await Promise.all([deviceOf(one, ["manage", "pair"]), deviceOf(two, ["manage", "pair"])]);
    const others = [await deviceOf(one, ["manage"]), await deviceOf(one, ["manage"]), await deviceOf(two, ["manage"])];
    const onOne = new HostAccess(portOf(a, ["manage", "pair"]), { clock: still });
    const onTwo = new HostAccess(portOf(b, ["manage", "pair"]), { clock: still });
    await Promise.all([onOne.load(), onTwo.load()]);
    expect(onOne.snapshot().hostId).not.toBe(onTwo.snapshot().hostId);
    expect(onOne.snapshot().devices.map((device) => device.id).sort()).toEqual([a.id, others[0]!.id, others[1]!.id].sort());
    expect(onTwo.snapshot().devices.map((device) => device.id).sort()).toEqual([b.id, others[2]!.id].sort());

    // One's device revoked on one; two's devices untouched.
    await onOne.revoke(others[0]!.id);
    await onTwo.load();
    expect(onTwo.snapshot().devices).toHaveLength(2);
    const crossed = new HostClient({ baseUrl: two.url, transport: fetchTransport() }).withCredential(credential());
    await expect(crossed.devices()).rejects.toMatchObject({ kind: "unauthorized" });
  }, 120_000);

  it("the owner's calls name their Host: another answering this computer refuses them, having done nothing", async () => {
    const status = async (on: RunningHost) => ((await on.local("GET", "/api/host/status")).json as { host_id: string }).host_id;
    let current = one;
    const json = <T,>(answer: { status: number; json: unknown }) => answer.json as T;
    const refused = (answer: { status: number; json: unknown }) => (answer.json as { error: { code: string } }).error.code;
    let verified = true;
    const owner = ownerPort({
      ...nativeRest(),
      host: async () => ({ ...HOST_INFO, hostId: await status(current) }),
      pairing: async () => json<PairingView>(await current.local("GET", "/api/pairing")),
      decision: async () => "other_host",
      approve: async () => ({ outcome: "unknown" }),
      reject: async () => ({ outcome: "unknown" }),
      close: () => undefined,
      devices: async (hostId) => {
        if (!verified) return "lapsed"; // As the native side: nothing read
        const answer = await current.local("GET", "/api/devices", undefined, hostId);
        return answer.status === 421 ? "other_host" : json<{ devices: DeviceView[] }>(answer).devices;
      },
      invite: async (hostId, operation) => {
        const answer = await current.local("POST", "/api/pairing/codes", { operation }, hostId);
        return answer.status === 201 ? { outcome: "done", answer: json<IssuedCode>(answer) } : { outcome: "refused", code: refused(answer) };
      },
      session: async () => (verified ? { state: "verified", endsAt: Date.now() + 300_000 } : { state: "lapsed", endsAt: null }),
      codeOperation: async (operation, hostId) => {
        if (!verified) return "lapsed";
        const answer = await current.local("GET", `/api/pairing/codes/operations/${operation}`, undefined, hostId);
        if (answer.status === 404) return null;
        return answer.status === 421 ? "other_host" : json<CodeOperation>(answer);
      },
      revoke: async (deviceId, hostId) => {
        const answer = await current.local("DELETE", `/api/devices/${deviceId}`, undefined, hostId);
        return answer.status === 200 ? { outcome: "done", answer: json<{ device: DeviceView }>(answer).device } : { outcome: "refused", code: refused(answer) };
      },
    }, heldOf(new MemoryRecords(), "owner"));
    const kept = await deviceOf(one, ["manage"]);
    const access = new HostAccess(owner, { clock: still });
    await access.load();
    const shownHost = access.snapshot().hostId!;
    expect(shownHost).toBe(await status(one));

    // Two answers this computer now: the page's invitation and revocation are meant for one.
    current = two;
    await access.invite();
    expect(access.snapshot().invite).toEqual({ step: "refused", code: "other_host" });
    await access.revoke(kept.id);
    expect(access.snapshot().revocations[kept.id]).toEqual({ step: "refused", code: "other_host" });
    expect((await one.local("GET", "/api/devices")).json).toMatchObject({ devices: expect.arrayContaining([expect.objectContaining({ id: kept.id })]) });
    await access.load();
    expect(access.snapshot().load).toBe("elsewhere"); // Two's list is never shown as one's
    current = one;
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "ready", hostId: shownHost });
    current = two;
    await access.load();
    await access.follow(); // Asked for: two shown, as itself, nothing of one's kept
    expect(access.snapshot()).toMatchObject({ load: "ready", hostId: await status(two), revocations: {} });

    // The owner's verification ends: the device list is no longer read, nor shown.
    verified = false;
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed", devices: [] });
  }, 120_000);
});

describe("a Host reachable on this computer's network", () => {
  let host: RunningHost;
  const lan = Object.values(networkInterfaces()).flat().some((address) => address !== undefined && !address.internal && address.family === "IPv4");

  beforeAll(async () => {
    host = await startHost({ bind: "0.0.0.0" });
  }, 120_000);

  afterAll(async () => {
    await host?.stop();
  });

  it("its invitation names a route another device can use, and is offered", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const access = new HostAccess(portOf(admin, ["manage", "pair"]), { clock: still });
    await access.load();
    await access.invite();
    // Without a network address on this machine, the Host has none to name: said so, never 127.0.0.1.
    expect(access.snapshot().invite).toMatchObject({ step: lan ? "shown" : "unreachable" });
  }, 60_000);

  /** A made, its answer lost (one page); another page takes A up and asks for B, confirmed,
   * replacing the code it reads (A's, unless `between` makes another first), through `sendingB`;
   * storage shared, a third page reopened over `reading`. */
  async function aThenB(admin: { readonly client: HostClient; readonly id: string }, sendingB: HostClient, between?: (a: IssuedCode) => Promise<unknown>) {
    const records = new MemoryRecords();
    const lock = runtimeLock(`made-last-${randomBytes(4).toString("hex")}`);
    const runtime = () => new HeldChanges({ records, lock }).scope("entry-1");
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];
    const first = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), losing(admin.client, ["newCode"])), { clock: still, newOperation: () => opA });
    await first.load();
    await first.invite(); // A: made, its answer lost
    first.leave();
    const a = (await admin.client.codeOperation(opA)).issued!;
    await between?.(a);
    const second = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), sendingB), { clock: still, newOperation: () => opB });
    await second.load();
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: opA });
    if (between === undefined) expect(second.snapshot().code?.generation).toBe(a.generation); // A read as the Host's code
    await second.inviteAnother(); // B, replacing A
    second.leave();
    const reopen = (reading: HostClient) => new HostAccess(portOf(admin, ["manage", "pair"], runtime(), reading), { clock: still });
    return { opA, opB, reopen, kept: async () => (await runtime().list()).map((change) => (change as { operation: string }).operation) };
  }

  (lan ? it : it.skip)("of several made, the one the Host made last (review of 0ee72b0b, item 1): B, held back, arrives after the check read A; B shown and current, never A", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const b = delaying(admin.client);
    const { opB, reopen, kept } = await aThenB(admin, b.client);
    const arming = { armed: false };
    const reading = new Proxy(admin.client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name !== "pairing" || typeof value !== "function") return value;
        return async (...given: unknown[]) => {
          const read = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
          if (arming.armed) {
            arming.armed = false;
            await b.arrive(); // After the reading (A), before the asking: B made
          }
          return read;
        };
      },
    });
    const reopened = reopen(reading);
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });
    arming.armed = true;
    await reopened.checkInvite();
    const made = (await admin.client.codeOperation(opB)).issued!;
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: made.generation } });
    await reopened.load();
    expect(reopened.invitation(Date.now())).toBe("active");
    expect((await admin.client.pairing()).code?.generation).toBe(made.generation); // Nothing made by checking
    expect(await kept()).toEqual([]);
  }, 120_000);

  (lan ? it : it.skip)("asking about another stopped (review of 0ee72b0b, item 2): B found made, the Host stopped before A is asked; said as last confirmed, B shown, A held", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const { opA, opB, reopen, kept } = await aThenB(admin, losing(admin.client, ["newCode"]));
    let halted = false;
    const stopping = new Proxy(admin.client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name !== "codeOperation" || typeof value !== "function") return value;
        return async (...given: unknown[]) => {
          if (given[0] === opA && !halted) {
            halted = true;
            await host.halt(); // The Host stops: A not asked
          }
          return (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        };
      },
    });
    const made = (await admin.client.codeOperation(opB)).issued!; // B, as the Host made it
    const reopened = reopen(stopping);
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: opB });
    await reopened.checkInvite();
    await host.resume();
    expect(reopened.snapshot()).toMatchObject({ load: "ready", current: false });
    expect(reopened.snapshot().problem).toMatch(/didn't answer/);
    // B made, not confirmed current (review of ba93b774): shown so, both kept
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", confirmed: false, issued: { generation: made.generation } });
    expect(await kept()).toEqual([opA, opB]);

    await reopened.checkInvite(); // Checked on, the Host back (restarted: B's code gone)
    expect(reopened.invitation(Date.now())).toBe("replaced"); // B, read as ended
    expect(await kept()).not.toContain(opB);
  }, 180_000);

  /** `client`, its reading of the pairing followed, once armed, by `then` (before its answer is
   * used): something happening between a check's reading and its asking. */
  function afterReading(client: HostClient, then: () => Promise<unknown>) {
    const arming = { armed: false };
    const reading = new Proxy(client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name !== "pairing" || typeof value !== "function") return value;
        return async (...given: unknown[]) => {
          const read = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
          if (arming.armed) {
            arming.armed = false;
            await then();
          }
          return read;
        };
      },
    });
    return { reading, arm: () => (arming.armed = true) };
  }

  (lan ? it : it.skip)("review of ba93b774, item 1: B, held back, made after the check read A: current at once with the Host's code read after asking, before any later reading; records let go", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const b = delaying(admin.client);
    const { opB, reopen, kept } = await aThenB(admin, b.client);
    const { reading, arm } = afterReading(admin.client, () => b.arrive());
    const reopened = reopen(reading);
    await reopened.load();
    arm();
    await reopened.checkInvite();
    const made = (await admin.client.codeOperation(opB)).issued!;
    expect(reopened.snapshot().code?.generation).toBe(made.generation);
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", confirmed: true, issued: { generation: made.generation } });
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(await kept()).toEqual([]);
  }, 120_000);

  (lan ? it : it.skip)("review of ba93b774, item 2, as reported: B made; asking about A finds no Host; the Host restarts; A, replacing none, arrives and is made. Reading again asks nothing; checking on asks A: A current", async () => {
    await host.halt();
    await host.resume(); // A fresh start: no code current
    const admin = await deviceOf(host, ["manage", "pair"]);
    const records = new MemoryRecords();
    const lock = runtimeLock(`reported-${randomBytes(4).toString("hex")}`);
    const runtime = () => new HeldChanges({ records, lock }).scope("entry-1");
    const kept = async () => (await runtime().list()).map((change) => (change as { operation: string }).operation);
    const [opA, opB] = [randomBytes(16).toString("base64url"), randomBytes(16).toString("base64url")];
    const ops = [opA, opB];
    const a = delaying(admin.client); // A held back on its way
    const first = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), losing(a.client, ["newCode"])), { clock: still, newOperation: () => ops.shift()! });
    await first.load();
    expect(first.snapshot().code).toBeNull();
    await first.invite(); // A, replacing none
    await first.checkInvite(); // No record of it yet: kept
    await first.inviteAnother(); // B, replacing none: made, its answer lost
    first.leave();

    let offline = true;
    const asking = new Proxy(admin.client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name !== "codeOperation" || typeof value !== "function") return value;
        return async (...given: unknown[]) => {
          if (offline && given[0] === opA) throw new HostError("unreachable", "offline");
          return (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        };
      },
    });
    const reopened = new HostAccess(portOf(admin, ["manage", "pair"], runtime(), asking), { clock: still });
    await reopened.load();
    await reopened.checkInvite(); // B found made; A, no Host
    expect(reopened.snapshot()).toMatchObject({ current: false, heldInvites: 1, invite: { step: "shown", confirmed: false } });
    expect(await kept()).toEqual([opA, opB]);

    await host.halt();
    await host.resume(); // Restarted: no code current, B's operation forgotten
    const madeA = (await a.arrive()) as IssuedCode; // A arrives: made
    expect(madeA.generation).toBeTruthy();
    offline = false;

    await reopened.load(); // Try again: the facts
    expect(reopened.snapshot()).toMatchObject({ current: true, heldInvites: 1 });
    expect(reopened.invitation(Date.now())).toBe("replaced"); // B ended: the Host restarted
    await reopened.checkInvite(); // Continue checking: A asked
    expect(reopened.snapshot()).toMatchObject({ heldInvites: 0, invite: { step: "shown", confirmed: true, issued: { generation: madeA.generation } } });
    expect(reopened.invitation(Date.now())).toBe("active");
    expect((await admin.client.pairing()).code?.generation).toBe(madeA.generation); // Nothing made by checking
    expect(await kept()).toEqual([]);
  }, 240_000);

  (lan ? it : it.skip)("review of ba93b774, item 3: A, then another client's C, then B replacing C, made after the check read C: B current, as the Host's code read after asking says", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const b = delaying(admin.client);
    const { opB, reopen, kept } = await aThenB(admin, b.client, (a) => admin.client.newCode(randomBytes(16).toString("base64url"), a.generation));
    const { reading, arm } = afterReading(admin.client, () => b.arrive());
    const reopened = reopen(reading);
    await reopened.load();
    arm();
    await reopened.checkInvite();
    const made = (await admin.client.codeOperation(opB)).issued!;
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", confirmed: true, issued: { generation: made.generation } });
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(await kept()).toEqual([]);
  }, 120_000);

  (lan ? it : it.skip)("review of a49ef52e: a reading reads A, its devices' answer held back; B created meanwhile; the reading ends: B current, a reading begun after it reads B; one later reads B replaced; left and back, nothing held", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const records = new MemoryRecords();
    const held = { holding: false, release: () => undefined as void, called: () => undefined as void };
    const readings: number[] = [];
    let events = 0;
    const holdingDevices = new Proxy(admin.client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (typeof value !== "function" || (name !== "devices" && name !== "pairing" && name !== "newCode")) return value;
        return async (...given: unknown[]) => {
          events += 1;
          if (name === "pairing") readings.push(events);
          if (name === "newCode") readings.push(-events);
          if (name === "devices" && held.holding) {
            held.holding = false;
            held.called();
            await new Promise<void>((done) => (held.release = done)); // Its answer held back
          }
          return (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        };
      },
    });
    const access = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(records), holdingDevices), { clock: still });
    await access.load();
    const a = access.snapshot().code?.generation ?? null;
    held.holding = true;
    const asked = new Promise<void>((done) => (held.called = done));
    const background = access.load();
    await asked; // The code read (A); the devices' answer held back
    await access.invite(); // B, made by the Host
    const b = (access.snapshot().invite as { issued: IssuedCode }).issued.generation;
    expect(b).not.toBe(a);
    held.release();
    await background;
    for (let waited = 0; waited < 5_000 && readings.filter((at) => at > 0).length < 3; waited += 50) await delay(50);
    await settle();
    expect(access.snapshot().code?.generation).toBe(b);
    expect(access.invitation(Date.now())).toBe("active");
    const created = -readings.find((at) => at < 0)!;
    expect(readings.filter((at) => at > created).length).toBeGreaterThan(0); // A reading begun after B was asked for
    expect((await admin.client.pairing()).code?.generation).toBe(b);

    await admin.client.newCode(randomBytes(16).toString("base64url"), b); // Another client's C
    await access.load();
    expect(access.invitation(Date.now())).toBe("replaced"); // A later reading still says so

    access.leave();
    const again = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(records)), { clock: still });
    await again.load();
    expect(again.snapshot()).toMatchObject({ heldInvites: 0, invite: { step: "none" } });
  }, 120_000);

  /** `client`, one answer at a time held back or failed when asked: its next devices' answer
   * (`holdDevices`, `asked` once called, `releaseDevices`), its next pairing's (`holdPairing`,
   * `releasePairing`; `failPairing`: failed, as no Host). */
  function gated(client: HostClient) {
    const gates = { devices: false, pairing: false, failing: false, releaseDevices: () => undefined as void, releasePairing: () => undefined as void, asked: () => undefined as void };
    const proxy = new Proxy(client, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (typeof value !== "function" || (name !== "devices" && name !== "pairing")) return value;
        return async (...given: unknown[]) => {
          if (name === "pairing" && gates.failing) {
            gates.failing = false;
            throw new HostError("unreachable", "offline");
          }
          if (name === "pairing" && gates.pairing) {
            gates.pairing = false;
            await new Promise<void>((done) => (gates.releasePairing = done));
          }
          if (name === "devices" && gates.devices) {
            gates.devices = false;
            gates.asked();
            await new Promise<void>((done) => (gates.releaseDevices = done));
          }
          return (value as (...args: unknown[]) => Promise<unknown>).apply(target, given);
        };
      },
    });
    return { client: proxy, gates, devicesAsked: () => new Promise<void>((done) => (gates.asked = done)) };
  }

  (lan ? it : it.skip)("review of 36e1a1cb, item 2: a phone's request waiting with A read before B, that reading ending after B's answer and the one after it failing: not waiting; this computer's own still waiting", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const making = new HostAccess(portOf(admin, ["manage", "pair"]), { clock: still });
    await making.load();
    await making.invite(); // A
    const a = (making.snapshot().invite as { issued: IssuedCode }).issued;
    making.leave();
    const phoneId = randomBytes(16).toString("base64url");
    await browser(host).submitPairing(phoneId, { code: a.code, generation: a.generation, deviceName: "Kitchen iPad", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) }); // Its network entry speaks TLS: asked at the local entry, as the Host answers there alike
    expect((await host.local("POST", "/api/pairing/local/open", { operation: randomBytes(16).toString("base64url") })).status).toBe(200);
    const localId = randomBytes(16).toString("base64url");
    await browser(host).submitLocal(localId, { deviceName: "This computer's browser", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });

    const { client, gates, devicesAsked } = gated(admin.client);
    const access = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), client), { clock: still });
    await access.load();
    expect(access.snapshot().requests.map((request) => request.id).sort()).toEqual([phoneId, localId].sort());
    gates.devices = true;
    const asked = devicesAsked();
    const background = access.load(); // Reads the phone's request; its devices' answer held back
    await asked;
    gates.failing = true; // The reading after B's answer: no Host
    await access.invite(); // B: the Host ends A and the phone's request
    gates.releaseDevices();
    await background;
    for (let waited = 0; waited < 5_000 && access.snapshot().current; waited += 50) await delay(50);
    expect(access.snapshot().current).toBe(false);
    expect(access.snapshot().requests.map((request) => request.id)).toEqual([localId]);
    expect((await admin.client.pairing()).requests.find((request) => request.id === phoneId)?.state ?? "gone").not.toBe("pending"); // As the Host has it

    // This computer's own, untouched: waiting, as the Host has it; its own user decides it there
    expect((await admin.client.pairing()).requests.find((request) => request.id === localId)?.state).toBe("pending");
    expect((await host.approve(localId)).status).toBe(200);
  }, 120_000);

  (lan ? it : it.skip)("review of 36e1a1cb, item 1: B's answer late; a device approved with B meanwhile and the page read B used; the reading after the answer held: said used, never active", async () => {
    const admin = await deviceOf(host, ["manage", "pair"]);
    const opB = randomBytes(16).toString("base64url");
    const late = answeringLate(admin.client);
    const { client, gates } = gated(late.client);
    const access = new HostAccess(portOf(admin, ["manage", "pair"], heldOf(), client), { clock: still, newOperation: () => opB });
    await access.load();
    const creating = access.invite(); // B: made by the Host, its answer held
    for (let waited = 0; waited < 5_000 && (await admin.client.codeOperation(opB).catch(() => null))?.state !== "done"; waited += 50) await delay(50);
    const b = (await admin.client.codeOperation(opB)).issued!;
    const phoneId = randomBytes(16).toString("base64url");
    await browser(host).submitPairing(phoneId, { code: b.code, generation: b.generation, deviceName: "Kitchen iPad", scopes: ["manage"], credentialSha256: sha256(credential().reveal()) });
    await admin.client.approve((await admin.client.pairing()).requests.find((request) => request.id === phoneId)!); // B used
    await access.load(); // Begun after B was asked for, before its answer: B used
    gates.pairing = true; // The reading after B's answer, held
    late.answer();
    await creating;
    await settle();
    expect(access.invitation(Date.now())).toBe("used");
    gates.releasePairing();
  }, 120_000);

  (lan ? it : it.skip)("review of 36e1a1cb, item 1: B made replacing none, its answer late; the Host restarted and the page read none: not confirmed, its record kept; the reading after the answer says it ended, let go", async () => {
    await host.halt();
    await host.resume(); // None current
    const admin = await deviceOf(host, ["manage", "pair"]);
    const opB = randomBytes(16).toString("base64url");
    const records = new MemoryRecords();
    const held = heldOf(records);
    const late = answeringLate(admin.client);
    const { client, gates } = gated(late.client);
    const access = new HostAccess(portOf(admin, ["manage", "pair"], held, client), { clock: still, newOperation: () => opB });
    await access.load();
    expect(access.snapshot().code).toBeNull();
    const creating = access.invite(); // B, replacing none: made, its answer held
    for (let waited = 0; waited < 5_000 && (await admin.client.codeOperation(opB).catch(() => null))?.state !== "done"; waited += 50) await delay(50);
    await host.halt();
    await host.resume(); // Restarted: none again
    await access.load(); // None read: nothing tells whether before B or after
    gates.pairing = true; // The reading after B's answer, held
    late.answer();
    await creating;
    await settle();
    expect(access.invitation(Date.now())).toBe("unconfirmed");
    expect((await held.list()).map((change) => (change as { operation: string }).operation)).toEqual([opB]);
    gates.releasePairing();
    for (let waited = 0; waited < 5_000 && access.invitation(Date.now()) === "unconfirmed"; waited += 50) await delay(50);
    expect(access.invitation(Date.now())).toBe("replaced");
    expect(await held.list()).toEqual([]);
  }, 180_000);
});
