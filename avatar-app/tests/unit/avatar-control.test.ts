/**
 * Starting and stopping an Avatar from its page (Batch 3): asked once, written down first, followed
 * to its end and let go only once shown; a lost answer is not known, read back when the page is
 * shown again (the App restarted), and sent again, the same request, only when the Host's record
 * proves it was never accepted; leaving cancels nothing; nothing new is asked while one is held.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type EndedOperationView, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HostAvatar } from "../../src/services/hosts/host/avatar/avatar-control";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const REVIEWED = `sha256:${"a".repeat(64)}`;
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

function operation(state: OperationView["state"], revision: number, more: Partial<OperationView> = {}): OperationView {
  return {
    id: "op1",
    kind: "avatar.start",
    target: { run: "r1", target: "home" },
    state,
    phase: state,
    progress: null, checks: null,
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

/** An operation the Host keeps only by its end. */
function ended(state: EndedOperationView["state"], error: EndedOperationView["error"] = null): EndedOperationView {
  return { id: "op1", kind: "avatar.start", state, error, key: null, requested_by: { kind: "device", device: "phone" }, created_at: "2026-12-20T00:00:00Z", ended_at: "2026-12-20T00:01:00Z" };
}

/** The Host as these requests see it. */
class Host {
  readonly asked: { readonly key: string; readonly ask: OperationAsk }[] = [];
  readonly canceled: string[] = [];
  start: () => Promise<OperationView> = async () => operation("running", 1);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  /** What the next waits answer; none left: a read of it fails, or, `gone`, says the Host keeps
   * that operation whole no longer (only its end, by request ID). */
  waits: OperationView[] = [];
  gone = false;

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
        if (next !== undefined) return next;
        if (this.gone) throw new HostError("not_found", "Kept no longer", { status: 404, code: "not_found" });
        throw new HostError("unreachable", "no route");
      },
      cancelOperation: async (id: string) => {
        this.canceled.push(id);
        return operation("cancel_requested", 9);
      },
    } as unknown as HostClient;
  }
}

let locks = 0;
// This device's secrets, kept with its records: a page shown again, or the App restarted, has both.
const secretsOf = new WeakMap<MemoryRecords, MemorySecrets>();
function page(records: MemoryRecords, host: Host) {
  locks += 1;
  const secrets = secretsOf.get(records) ?? new MemorySecrets();
  secretsOf.set(records, secrets);
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`avatar-${locks}`), sha256 });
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
    await control.ask("start", { target: "home", revision: REVIEWED });
    // Bound to the revision reviewed (review of 5cdf947, item 1).
    expect(host.asked).toEqual([{ key: expect.any(String), ask: { endpoint: "avatar.start", body: { target: "home", overrides: [], reviewed: { "bundles/home": REVIEWED } } } }]);
    expect(control.snapshot()).toMatchObject({ step: "ended", change: "start", operation: { state: "succeeded" } });
    expect(await operations.held()).toHaveLength(1); // Not let go until shown
    expect(refreshed.count).toBe(1);
    await control.done();
    expect(control.snapshot()).toEqual({ step: "idle" });
    expect(await operations.held()).toEqual([]);
  });

  it("review: leaves a Setup's own start to that Setup: never taken up, followed or let go here", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.waits = [operation("succeeded", 2), operation("succeeded", 2)];
    const { control, operations } = page(records, host);
    const start: OperationAsk = { endpoint: "avatar.start", body: { target: "studio", overrides: [], reviewed: { "bundles/studio": REVIEWED } } };
    await operations.ask(HOST, start, READING, new AbortController().signal, "setup.s1");
    control.start();
    // Taken up, it would be read back and shown ended; left to the Setup, nothing is.
    for (let tries = 0; tries < 50; tries += 1) await new Promise((done) => setTimeout(done, 0));
    expect(control.snapshot()).toEqual({ step: "idle" });
    expect(host.waits).toHaveLength(2);
    await control.done();
    expect(await operations.held()).toHaveLength(1);
  });

  it("says a lost answer is not known; shown again, the page reads it back and follows it; leaving cancels nothing", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = page(records, host);
    await first.control.ask("start", { target: "home", revision: REVIEWED });
    expect(first.control.snapshot()).toEqual({ step: "unknown", change: "start", why: "no_answer", final: false });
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
    await control.ask("start", { target: "home", revision: REVIEWED });
    const key = host.asked[0]!.key;

    // Not proved: still not known, nothing sent.
    host.request = async (asked) => ({ key: asked, found: "none", operation: null, ended: null, journal: { ...READING, forgotten_through: 9 } });
    await control.check();
    expect(control.snapshot()).toEqual({ step: "unknown", change: "start", why: "forgotten", final: true });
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
    await control.ask("start", { target: "home", revision: REVIEWED });
    await control.done(); // No answer: read back, never let go
    expect(control.snapshot()).toEqual({ step: "unknown", change: "start", why: "no_answer", final: false });
    expect(await operations.held()).toHaveLength(1);

    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { ...READING, epoch: "e2" } });
    await control.check();
    expect(control.snapshot()).toEqual({ step: "unknown", change: "start", why: "other_record", final: true });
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
    await control.ask("start", { target: "home", revision: REVIEWED });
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
    await control.ask("start", { target: "home", revision: REVIEWED });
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
    await page(records, host).control.ask("start", { target: "home", revision: REVIEWED });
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
    await control.ask("start", { target: "home", revision: REVIEWED });
    expect(control.snapshot()).toEqual({ step: "refused", change: "start", code: "unsaved", details: null });
    expect(host.asked).toEqual([]);
    expect(await operations.held()).toEqual([]);
  });

  it("review of 5cdf947, item 2: an operation kept only by its end is read back by its request ID, never asked for by its ID again", async () => {
    const host = new Host();
    host.waits = [operation("running", 2)];
    const { control } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home", revision: REVIEWED });
    expect(control.snapshot()).toMatchObject({ step: "accepted", stale: true }); // A reading failed
    const summary = ended("succeeded");
    host.gone = true;
    host.request = async (key) => ({ key, found: "ended", operation: null, ended: summary, journal: READING });
    let byKey = 0;
    const request = host.request;
    host.request = (key) => ((byKey += 1), request(key));
    await control.check();
    expect(control.snapshot()).toEqual({ step: "ended", change: "start", operation: null, summary });
    expect(byKey).toBe(1);
    expect(host.asked).toHaveLength(1);
  });

  it("review of 5cdf947, item 2: one the Host stops keeping whole while followed is read back by its request ID at once", async () => {
    const host = new Host();
    host.gone = true; // Its first wait already finds it kept only by its end
    const summary = ended("failed", { code: "avatar_failed", message: "Cannot construct Host" });
    host.request = async (key) => ({ key, found: "ended", operation: null, ended: summary, journal: READING });
    const { control } = page(new MemoryRecords(), host);
    await control.ask("start", { target: "home", revision: REVIEWED });
    expect(control.snapshot()).toMatchObject({ step: "ended", summary: { state: "failed" } });
  });

  it("review of 5cdf947, item 3: a copy that cannot be counted before it is sent again leaves the request kept and said so; checked, the same request goes", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await page(records, host).control.ask("start", { target: "home", revision: REVIEWED });
    const key = host.asked[0]!.key;

    // Shown again: proved never accepted, but counting its copy fails: nothing sent, kept.
    host.start = async () => operation("running", 1);
    host.waits = [operation("succeeded", 2)];
    const { control, operations } = page(records, host);
    records.faults.fail("set");
    control.start();
    await settled(control, "storage");
    expect(control.snapshot()).toEqual({ step: "storage", change: "start" });
    expect(host.asked).toHaveLength(1);
    await control.ask("start", { target: "home", revision: REVIEWED }); // Nothing new over it
    expect(host.asked).toHaveLength(1);

    await control.check();
    expect(host.asked.map((one) => one.key)).toEqual([key, key]);
    expect(control.snapshot()).toMatchObject({ step: "ended", operation: { state: "succeeded" } });
    expect(await operations.held()).toHaveLength(1);
  });

  it("review of 5cdf947, item 3: requests this device cannot read on showing open nothing new; read, the one held is taken up", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await page(records, host).control.ask("start", { target: "home", revision: REVIEWED });

    const { control, operations } = page(records, host);
    records.faults.fail("get");
    control.start();
    await settled(control, "storage");
    expect(control.snapshot()).toEqual({ step: "storage", change: null });
    await control.ask("start", { target: "home", revision: REVIEWED });
    expect(host.asked).toHaveLength(1);

    host.request = async (key) => ({ key, found: "operation", operation: operation("running", 2, { key }), ended: null, journal: READING });
    host.waits = [operation("succeeded", 3)];
    await control.check();
    expect(control.snapshot()).toMatchObject({ step: "ended", operation: { state: "succeeded" } });
    expect(host.asked).toHaveLength(1);
    expect(await operations.held()).toHaveLength(1); // Still the one request
  });

  it("asks nothing new while a request is held, even when the page was not taken up first: it reads that one back", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await page(records, host).control.ask("start", { target: "home", revision: REVIEWED });
    host.request = async (key) => ({ key, found: "operation", operation: operation("running", 2, { key }), ended: null, journal: READING });
    host.waits = [operation("succeeded", 3)];
    const { control } = page(records, host); // Never shown (start not called)
    await control.ask("stop", { run: "r1" });
    expect(host.asked).toHaveLength(1);
    expect(control.snapshot()).toMatchObject({ step: "ended", change: "start" });
  });

  it("review of 5cdf947, item 4: what the Host answered when read back stands, though writing it down here fails", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await page(records, host).control.ask("start", { target: "home", revision: REVIEWED });
    host.request = async (key) => ({ key, found: "operation", operation: operation("succeeded", 3, { key }), ended: null, journal: READING });
    const { control } = page(records, host);
    records.faults.fail("set"); // Writing its operation down fails
    control.start();
    await settled(control, "ended");
    expect(control.snapshot()).toMatchObject({ step: "ended", operation: { state: "succeeded" } });
  });

  it("a request it could not let go stays kept and said so, with its end; checked, only this device's record is written again, nothing read from the Host or asked of it (review of 171becca)", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.waits = [operation("succeeded", 2)];
    const { control, operations } = page(records, host);
    await control.ask("start", { target: "home", revision: REVIEWED });
    records.faults.fail("set");
    await control.done();
    expect(control.snapshot()).toMatchObject({ step: "storage", change: "start", ended: "succeeded", finishing: { step: "ended", operation: { state: "succeeded" } } }); // How it ended, kept with it
    expect(await operations.held()).toHaveLength(1);
    const asked = host.asked.length;
    host.waits = []; // Nothing of the Host's is read again
    await control.check();
    expect(control.snapshot()).toEqual({ step: "idle" });
    expect(await operations.held()).toEqual([]);
    expect(host.asked).toHaveLength(asked);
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
