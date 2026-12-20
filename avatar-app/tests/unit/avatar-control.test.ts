/**
 * Starting and stopping an Avatar from its page (Batch 3): asked once, written down first, followed
 * to its end and let go only once shown; a lost answer is not known, read back when the page is
 * shown again (the App restarted), and sent again, the same request, only when the Host's record
 * proves it was never accepted; leaving cancels nothing; nothing new is asked while one is held.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host-client";
import { HostAvatar } from "../../src/services/operations/avatar-control";
import { HeldOperations } from "../../src/services/operations/held-operations";
import { HostOperations } from "../../src/services/operations/host-operations";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

function operation(state: OperationView["state"], revision: number, more: Partial<OperationView> = {}): OperationView {
  return {
    id: "op1",
    kind: "avatar.start",
    target: { run: "r1", target: "home" },
    state,
    phase: state,
    progress: null,
    cancellable: state === "running",
    error: null,
    key: null,
    requested_by: { kind: "device", device: "phone" },
    created_at: "2026-12-20T00:00:00Z",
    started_at: null,
    ended_at: null,
    revision,
    result: null,
    ...more,
  };
}

/** The Host as these requests see it. */
class Host {
  readonly asked: { readonly key: string; readonly ask: OperationAsk }[] = [];
  readonly canceled: string[] = [];
  start: () => Promise<OperationView> = async () => operation("running", 1);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  /** What the next waits answer; none left: a read of it fails. */
  waits: OperationView[] = [];

  client(): HostClient {
    return {
      startOperation: (ask: OperationAsk, key: string) => {
        this.asked.push({ key, ask });
        return this.start();
      },
      operationRequest: (key: string) => this.request(key),
      operations: async () => ({ operations: [], journal: READING }),
      operation: async () => {
        const next = this.waits.shift();
        if (next === undefined) throw new HostError("unreachable", "no route");
        return next;
      },
      cancelOperation: async (id: string) => {
        this.canceled.push(id);
        return operation("cancel_requested", 9);
      },
    } as unknown as HostClient;
  }
}

let locks = 0;
function page(records: MemoryRecords, host: Host) {
  locks += 1;
  const store = new HeldOperations({ records, secrets: new MemorySecrets(), lock: runtimeLock(`avatar-${locks}`), sha256 });
  const client = host.client();
  // As the supervisor does: a wait stopped asks nothing more.
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => (signal.aborted ? Promise.reject(signal.reason) : work(client, signal));
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  const refreshed = { count: 0 };
  const control = new HostAvatar(operations, { hostId: () => HOST, refresh: () => (refreshed.count += 1) });
  return { control, operations, refreshed };
}

async function settled(control: HostAvatar, step: string): Promise<void> {
  for (let tries = 0; control.snapshot().step !== step && tries < 200; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(control.snapshot().step).toBe(step);
}

describe("an Avatar started and stopped from its page", () => {
  it("asks a start once against the record as read, follows it to its end, and lets it go only once shown", async () => {
    const host = new Host();
    host.waits = [operation("running", 2), operation("succeeded", 3)];
    const { control, operations, refreshed } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home" });
    expect(host.asked).toEqual([{ key: expect.any(String), ask: { endpoint: "avatar.start", body: { target: "home", overrides: [] } } }]);
    expect(control.snapshot()).toMatchObject({ step: "ended", change: "start", operation: { state: "succeeded" } });
    expect(await operations.held()).toHaveLength(1); // Not let go until shown
    expect(refreshed.count).toBe(1);
    await control.done();
    expect(control.snapshot()).toEqual({ step: "idle" });
    expect(await operations.held()).toEqual([]);
  });

  it("says a lost answer is not known; shown again, the page reads it back and follows it; leaving cancels nothing", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = page(records, host);
    await first.control.ask("start", { target: "home" });
    expect(first.control.snapshot()).toEqual({ step: "unknown", change: "start", why: "no_answer" });
    first.control.leave();

    // The page shown again (or the App restarted): the same request read back, then followed.
    host.request = async (key) => ({ key, found: "operation", operation: operation("running", 2, { key }), ended: null, journal: READING });
    host.waits = [operation("succeeded", 3)];
    const again = page(records, host);
    again.control.start();
    await settled(again.control, "ended");
    expect(again.control.snapshot()).toMatchObject({ step: "ended", operation: { state: "succeeded" } });
    expect(host.asked).toHaveLength(1);
    expect(host.canceled).toEqual([]);
  });

  it("sends the same request again only when the record proves it was never accepted; else keeps it not known", async () => {
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const { control } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home" });
    const key = host.asked[0]!.key;

    // Not proved: still not known, nothing sent.
    host.request = async (asked) => ({ key: asked, found: "none", operation: null, ended: null, journal: { ...READING, forgotten_through: 9 } });
    await control.check();
    expect(control.snapshot()).toEqual({ step: "unknown", change: "start", why: "forgotten" });
    expect(host.asked).toHaveLength(1);

    // Proved never accepted: the same request (its key), once.
    host.request = async (asked) => ({ key: asked, found: "none", operation: null, ended: null, journal: READING });
    host.start = async () => operation("running", 1);
    host.waits = [operation("succeeded", 2)];
    await control.check();
    expect(host.asked.map((one) => one.key)).toEqual([key, key]);
    expect(control.snapshot()).toMatchObject({ step: "ended", operation: { state: "succeeded" } });
  });

  it("lets a request go only once no reading can tell what it did; one still to be read back stays", async () => {
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const { control, operations } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home" });
    await control.done(); // No answer: read back, never let go
    expect(control.snapshot()).toEqual({ step: "unknown", change: "start", why: "no_answer" });
    expect(await operations.held()).toHaveLength(1);

    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { ...READING, epoch: "e2" } });
    await control.check();
    expect(control.snapshot()).toEqual({ step: "unknown", change: "start", why: "other_record" });
    await control.done();
    expect(control.snapshot()).toEqual({ step: "idle" });
    expect(await operations.held()).toEqual([]);
    expect(host.asked).toHaveLength(1); // Never asked again
  });

    it("lets a refusal go, and asks nothing new while a start or stop is held", async () => {
    const host = new Host();
    host.start = async () => {
      throw new HostError("conflict", "An Avatar is running", { status: 409, code: "avatar_running" });
    };
    const { control, operations } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home" });
    expect(control.snapshot()).toEqual({ step: "refused", change: "start", code: "avatar_running" });
    expect(await operations.held()).toEqual([]);
    await control.ask("stop", { run: "r1" }); // Its refusal not yet shown away: nothing asked
    expect(host.asked).toHaveLength(1);
    await control.done();
    expect(control.snapshot()).toEqual({ step: "idle" });
  });

  it("says a start that failed as the Host reported it, and one it could not read again as stale, followed again on a check", async () => {
    const host = new Host();
    const failed = operation("failed", 3, { error: { code: "avatar_configuration", message: "Cannot load application configuration" } });
    host.waits = [operation("running", 2)]; // Then the reading fails
    const { control } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home" });
    expect(control.snapshot()).toMatchObject({ step: "accepted", stale: true, operation: { revision: 2 } });
    host.waits = [failed];
    await control.check();
    expect(control.snapshot()).toMatchObject({ step: "ended", operation: { state: "failed", error: { code: "avatar_configuration" } } });
    expect(host.canceled).toEqual([]);
  });

  it("shown, left and shown again at once (a page mounted twice): the second showing takes the request up", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await page(records, host).control.ask("start", { target: "home" });
    host.request = async (key) => ({ key, found: "operation", operation: operation("running", 2, { key }), ended: null, journal: READING });
    host.waits = [operation("succeeded", 3)];
    const { control } = page(records, host);
    control.start();
    control.leave(); // Before its first step ran
    control.start();
    await settled(control, "ended");
    expect(host.asked).toHaveLength(1);
  });

  it("sends nothing when this device cannot write the request down, and says so", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    const { control, operations } = page(records, host);
    records.faults.fail("set");
    await control.ask("start", { target: "home" });
    expect(control.snapshot()).toEqual({ step: "refused", change: "start", code: "unsaved" });
    expect(host.asked).toEqual([]);
    expect(await operations.held()).toEqual([]);
  });

  it("asks a stop for the run shown, never another", async () => {
    const host = new Host();
    host.start = async () => operation("running", 1, { kind: "avatar.stop" });
    host.waits = [operation("succeeded", 2, { kind: "avatar.stop" })];
    const { control } = page(new MemoryRecords(), host);
    await control.ask("stop", { run: "r1" });
    expect(host.asked[0]!.ask).toEqual({ endpoint: "avatar.stop", body: { run: "r1" } });
    expect(control.snapshot()).toMatchObject({ step: "ended", change: "stop" });
  });
});
