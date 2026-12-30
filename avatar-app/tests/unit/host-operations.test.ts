/**
 * Long operations as this App asks for them (Batch 3, first stage): written down before they are
 * sent, sent once; a refusal lets go, a lost answer is kept and read back by its request ID; "no
 * trace" is "never accepted" only when the reading taken before proves it, and only then is the
 * same request sent again; following stops waiting without canceling anything; the App restarted
 * finds what it held; a Host that refuses the reading keeps it held. Review of 3f5fa63: a body's
 * credentials never reach the App's records (P1); one snapshot is kept and sent (P2); every copy
 * carries its reading, and a copy sent again that the Host refuses for it stays not known (P2).
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations, sealed } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations, neverAccepted, type OperationsPort } from "../../src/services/hosts/host/operations/host-operations";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const START: OperationAsk = { endpoint: "avatar.start", body: { target: "demo", overrides: [] } };
const SECRET = "sk-fictional-vdb-0042";
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");
const READING: Journal = { epoch: "e1", sequence: 7, forgotten_through: 0 };

function operation(id: string, state: OperationView["state"], revision = 1, key: string | null = null): OperationView {
  return {
    id,
    kind: "avatar.start",
    target: { run: "r1" },
    state,
    phase: state,
    progress: null, checks: null,
    cancellable: state === "running",
    error: null,
    key,
    requested_by: { kind: "device", device: "phone" },
    created_at: "2026-12-20T00:00:00Z",
    started_at: null,
    ended_at: null,
    revision,
    result: null,
  };
}

/** A Host as the operations see it: what each call answers, and what it was asked. */
class FakeHost {
  readonly asked: { readonly key: string; readonly ask: OperationAsk; readonly reading: Journal | null }[] = [];
  readonly canceled: string[] = [];
  start: (key: string) => Promise<OperationView> = async (key) => operation("op1", "running", 1, key);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  waits: OperationView[] = [];
  /** Before anything is sent: the Host not reached at all. */
  unreachable = false;
  /** Awaited as the Host is reached, before the request goes (a connection being made). */
  preparing: Promise<void> | null = null;

  port(): OperationsPort {
    const client = {
      startOperation: (ask: OperationAsk, key: string, reading: Journal | null) => {
        this.asked.push({ key, ask: JSON.parse(JSON.stringify(ask)) as OperationAsk, reading });
        return this.start(key);
      },
      operationRequest: (key: string) => this.request(key),
      operations: async () => ({ operations: [], journal: READING }),
      operation: async (_id: string, _wait: unknown, { signal }: { signal?: AbortSignal } = {}) => {
        const next = this.waits.shift();
        if (next !== undefined) return next;
        return new Promise<OperationView>((_, reject) => signal?.addEventListener("abort", () => reject(new HostError("aborted", "stopped waiting"))));
      },
      cancelOperation: async (id: string) => {
        this.canceled.push(id);
        return operation(id, "cancel_requested");
      },
    } as unknown as HostClient;
    return {
      operate: async (work, signal) => {
        if (this.unreachable) throw new HostError("unreachable", "no route", { code: "disconnected" });
        if (this.preparing !== null) await this.preparing;
        return work(client, signal);
      },
    };
  }
}

let locks = 0;
function setup(records = new MemoryRecords(), host = new FakeHost(), secrets = new MemorySecrets(), persistence: "session" | "remembered" = "remembered") {
  locks += 1;
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`operations-${locks}`), sha256 });
  let keys = 0;
  const operations = new HostOperations(host.port(), store.scope("entry-1", persistence), {
    newKey: () => `${"K".repeat(21)}${(keys += 1)}`,
    now: () => 1_000,
    sha256,
  });
  return { records, secrets, host, store, operations };
}
const never = new AbortController().signal;

describe("long operations asked of a Host", () => {
  it("writes the request down before it is sent, and keeps it until its end is shown", async () => {
    const { host, operations } = setup();
    let heldWhenSent: unknown = null;
    host.start = async (key) => {
      heldWhenSent = (await operations.held()).map((one) => one.key);
      return operation("op1", "running", 1, key);
    };

    const asked = await operations.ask(HOST, START, READING, never);
    expect(heldWhenSent).toEqual(["KKKKKKKKKKKKKKKKKKKKK1"]);
    expect(asked.kind).toBe("accepted");
    const held = await operations.held();
    expect(held).toEqual([{ hostId: HOST, key: "KKKKKKKKKKKKKKKKKKKKK1", endpoint: "avatar.start", bodySha256: expect.stringMatching(/^[0-9a-f]{64}$/), reading: READING, operationId: "op1", copies: 1, askedAt: 1_000 }]);
    await operations.settle(held[0]!);
    expect(await operations.held()).toEqual([]);
  });

  it("lets a refusal go: nothing ran, whether the Host refused it or it was never sent", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("conflict", "An Avatar is running", { status: 409, code: "avatar_running" });
    };
    expect(await operations.ask(HOST, START, READING, never)).toEqual({ kind: "refused", code: "avatar_running", details: undefined });
    host.unreachable = true;
    expect((await operations.ask(HOST, START, READING, never)).kind).toBe("refused");
    expect(await operations.held()).toEqual([]);
  });

  it("keeps a request whose answer was lost, and reads it back, never sending it again", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const asked = await operations.ask(HOST, START, READING, never);
    expect(asked.kind).toBe("unknown");
    const [held] = await operations.held();

    host.request = async (key) => ({ key, found: "operation", operation: operation("op9", "running", 3, key), ended: null, journal: READING });
    expect(await operations.recover(held!, never)).toEqual({ kind: "operation", operation: operation("op9", "running", 3, held!.key) });
    expect((await operations.held())[0]!.operationId).toBe("op9");
    expect(host.asked).toHaveLength(1); // Read back, not sent again
  });

  it("says never accepted only when the reading taken before proves it, and only then sends the same request again", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("server", "bad gateway", { status: 502 });
    };
    await operations.ask(HOST, START, READING, never);
    const [held] = await operations.held();

    expect(await operations.recover(held!, never)).toEqual({ kind: "never_accepted" });
    host.start = async (key) => operation("op2", "running", 1, key);
    const again = await operations.resend(held!, never);
    expect(again.kind).toBe("accepted");
    expect(host.asked.map((one) => one.key)).toEqual([held!.key, held!.key]); // The same request

    // Without proof, no trace is not known.
    expect(neverAccepted(null, READING)).toEqual({ kind: "not_known", why: "no_reading" });
    expect(neverAccepted(READING, { ...READING, epoch: "e2" })).toEqual({ kind: "not_known", why: "other_record" });
    expect(neverAccepted(READING, { ...READING, sequence: 20, forgotten_through: 8 })).toEqual({ kind: "not_known", why: "forgotten" });
    expect(neverAccepted(READING, { ...READING, sequence: 20, forgotten_through: 7 })).toEqual({ kind: "never_accepted" });
  });

  it("says an operation whose result is no longer kept ended, as the Host says it did", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await operations.ask(HOST, START, READING, never);
    const [held] = await operations.held();
    const ended = { id: "op3", kind: "avatar.start" as const, state: "succeeded" as const, error: null, key: held!.key, requested_by: null, created_at: "2026-12-20T00:00:00Z", ended_at: "2026-12-20T00:01:00Z" };
    host.request = async (key) => ({ key, found: "ended", operation: null, ended, journal: READING });
    expect(await operations.recover(held!, never)).toEqual({ kind: "ended", ended });
  });

  it("finds what it held after the App restarted, and keeps it when the Host refuses the reading", async () => {
    const first = setup();
    first.host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await first.operations.ask(HOST, START, READING, never);

    const after = setup(first.records); // The same device's records, a new runtime
    const [held] = await after.operations.held();
    expect(held!.endpoint).toBe("avatar.start");
    after.host.request = async () => {
      throw new HostError("forbidden", "manage is needed", { status: 403, code: "forbidden" });
    };
    await expect(after.operations.recover(held!, never)).rejects.toMatchObject({ kind: "forbidden" });
    expect(await after.operations.held()).toHaveLength(1); // Still held, its outcome not known
  });

  it("keeps what a request's path names through its first copy, a lost answer, the App restarted and its copy sent again; its body a secret still", async () => {
    const asks: OperationAsk[] = [
      { endpoint: "configs.write", params: { kind: "profiles", name: "alpha/plugins/foundation/voice/main" }, body: { text: `api: ${SECRET}\n`, base_revision: `sha256:${"a".repeat(64)}` } },
      { endpoint: "setup.save", params: { name: "alpha" }, body: { revisions: { "bundles/alpha": `sha256:${"b".repeat(64)}` }, changes: [], profiles: {}, reaches: ["alpha"] } },
    ];
    for (const ask of asks) {
      const first = setup();
      first.host.start = async () => {
        throw new HostError("timeout", "no answer");
      };
      expect((await first.operations.ask(HOST, ask, READING, never)).kind).toBe("unknown");
      expect(first.host.asked[0]!.ask).toEqual(ask);
      expect(JSON.stringify([...first.records.values.entries()])).not.toContain(SECRET);

      const after = setup(first.records, new FakeHost(), first.secrets); // The same device, a new runtime
      const [held] = await after.operations.held();
      expect([held!.endpoint, held!.params]).toEqual([ask.endpoint, "params" in ask ? ask.params : undefined]);
      expect(await after.operations.recover(held!, never)).toEqual({ kind: "never_accepted" });
      expect((await after.operations.resend(held!, never)).kind).toBe("accepted");
      expect(after.host.asked.map((one) => [one.key, one.ask])).toEqual([[held!.key, ask]]); // The same request, the same target
    }
  });

  it("reads a request written down before any endpoint named a path, and sends it again as it was", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    const { kept, digest } = await sealed(JSON.stringify(START.body), "N".repeat(22), sha256);
    const held = { hostId: HOST, key: "K".repeat(22), endpoint: "avatar.start", bodySha256: digest, reading: READING, operationId: null, copies: 1, askedAt: 1 };
    await records.set("alphaavatar.operations", JSON.stringify({ version: 3, held: { "entry-1": [held] } }));
    await secrets.set(`alphaavatar.operation.${held.key}`, kept, "remembered");
    const { host, operations } = setup(records, new FakeHost(), secrets);
    const [found] = await operations.held();
    expect(found).toEqual(held);
    expect((await operations.resend(found!, never)).kind).toBe("accepted");
    expect(host.asked[0]!.ask).toEqual(START);
  });

  it("follows an operation to its end, and stopping the wait cancels nothing", async () => {
    const { host, operations } = setup();
    host.waits = [operation("op1", "running", 2), operation("op1", "succeeded", 3)];
    const seen: string[] = [];
    const end = await operations.follow(operation("op1", "running", 1), (changed) => seen.push(changed.state), never);
    expect(end.state).toBe("succeeded");
    expect(seen).toEqual(["running", "succeeded"]);

    const leaving = new AbortController();
    const following = operations.follow(operation("op4", "running", 1), () => undefined, leaving.signal);
    leaving.abort();
    await expect(following).rejects.toMatchObject({ kind: "aborted" });
    expect(host.canceled).toEqual([]); // Only asked for explicitly
    await operations.cancel("op4", never);
    expect(host.canceled).toEqual(["op4"]);
  });

  it("keeps a body's credentials out of the App's records, as a secret, and removes it with the request (review of 3f5fa63, P1)", async () => {
    const { records, secrets, host, operations } = setup(new MemoryRecords(), new FakeHost(), new MemorySecrets(), "session");
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const check: OperationAsk = { endpoint: "configs.check", body: { target: "demo", overrides: [`memory.vdb_config.api_key=${SECRET}`] } };
    await operations.ask(HOST, check, READING, never);

    expect(JSON.stringify([...records.values.entries()])).not.toContain(SECRET);
    const kept = secrets.values.get("alphaavatar.operation.KKKKKKKKKKKKKKKKKKKKK1")!;
    expect([JSON.parse(JSON.parse(kept.value).body), kept.persistence]).toEqual([check.body, "session"]);
    const [held] = await operations.held();
    // The record's digest is of the body with a nonce kept beside it alone: nothing of the body.
    expect(held!.bodySha256).not.toBe(await sha256(JSON.stringify(check.body)));
    await operations.settle(held!);
    expect(secrets.values.size).toBe(0);

    // A body left behind by a failure is removed with the next request let go.
    await secrets.set("alphaavatar.operation.left-behind", "{}", "remembered");
    await operations.ask(HOST, START, READING, never);
    await operations.settle((await operations.held())[0]!);
    expect([...secrets.values.keys()]).toEqual([]);
  });

  it("sends again only the body it kept, and nothing when the body is gone or not that request's", async () => {
    const { secrets, host, operations } = setup(new MemoryRecords(), new FakeHost(), new MemorySecrets(), "session");
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await operations.ask(HOST, START, READING, never);
    const [held] = await operations.held();

    await secrets.set(`alphaavatar.operation.${held!.key}`, JSON.stringify({ target: "other" }), "session");
    expect(await operations.resend(held!, never)).toEqual({ kind: "unsendable" }); // Not this request's
    secrets.endSession();
    expect(await operations.resend(held!, never)).toEqual({ kind: "unsendable" }); // Gone with the session
    expect(host.asked).toHaveLength(1);
  });

  it("keeps and sends one snapshot of what was asked, whatever the caller changes after (review of 3f5fa63, P2)", async () => {
    const { secrets, host, operations } = setup();
    let release!: () => void;
    const reached = new Promise<void>((done) => (release = done));
    host.start = async (key) => {
      await reached;
      return operation("op1", "running", 1, key);
    };
    const body = { target: "original", overrides: ["a=1"] };
    const asking = operations.ask(HOST, { endpoint: "configs.check", body }, READING, never);
    await new Promise((done) => setTimeout(done, 0));
    body.target = "changed";
    body.overrides.push("b=2");
    release();
    await asking;

    const kept = { target: "original", overrides: ["a=1"] };
    expect(host.asked[0]!.ask.body).toEqual(kept);
    expect(JSON.parse(JSON.parse(secrets.values.get("alphaavatar.operation.KKKKKKKKKKKKKKKKKKKKK1")!.value).body)).toEqual(kept);
  });

  it("sends its reading with every copy; a copy sent again that the Host refuses for it stays not known (review of 3f5fa63, P2)", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await operations.ask(HOST, START, READING, never);
    const [held] = await operations.held();
    host.start = async () => {
      throw new HostError("conflict", "The record moved past its reading", { status: 409, code: "request_expired" });
    };
    expect(await operations.resend(held!, never)).toEqual({ kind: "unknown", held: { ...held!, copies: 2 } });
    expect(await operations.held()).toHaveLength(1); // Whether the first ran cannot be told
    expect(host.asked.map((copy) => copy.reading)).toEqual([READING, READING]);

    // Its first copy refused so: nothing ran (its reading was too old), and it is let go.
    const fresh = setup();
    fresh.host.start = host.start;
    expect(await fresh.operations.ask(HOST, START, READING, never)).toMatchObject({ kind: "refused", code: "request_expired" });
    expect(await fresh.operations.held()).toEqual([]);
  });

  it("takes an operation that ended, answered to a copy sent again, for the request's end, and keeps it (review of fca03d7, P2)", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await operations.ask(HOST, START, READING, never);
    const [held] = await operations.held();
    const ended = { id: "op5", kind: "avatar.start" as const, state: "succeeded" as const, error: null, key: held!.key, requested_by: null, created_at: "2026-12-20T00:00:00Z", ended_at: "2026-12-20T00:01:00Z" };
    host.start = async () => {
      throw new HostError("conflict", "It already succeeded", { status: 409, code: "operation_ended", details: { ended } });
    };
    expect(await operations.resend(held!, never)).toEqual({ kind: "ended", ended });
    expect(await operations.held()).toHaveLength(1); // Let go by its page, once shown
  });

  it("never lets a request go for a copy sent again that is refused or never leaves (review of fca03d7, P2)", async () => {
    const { host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    await operations.ask(HOST, START, READING, never);
    const [held] = await operations.held();
    for (const [kind, status, code] of [["forbidden", 403, "forbidden"], ["unauthorized", 401, "unauthorized"]] as const) {
      host.start = async () => {
        throw new HostError(kind, "refused", { status, code });
      };
      expect((await operations.resend(held!, never)).kind).toBe("unknown");
    }
    host.unreachable = true;
    expect((await operations.resend(held!, never)).kind).toBe("unknown");
    expect(await operations.held()).toEqual([expect.objectContaining({ key: held!.key, copies: 4 })]);
  });

  it("never lets a request go for a late first copy refused after another copy was answered (review of fca03d7, P2)", async () => {
    const { host, operations } = setup();
    let refuseFirst!: (error: unknown) => void;
    host.start = () => new Promise<OperationView>((_, reject) => (refuseFirst = reject));
    const first = operations.ask(HOST, START, READING, never);
    while (host.asked.length === 0) await new Promise((done) => setTimeout(done, 0)); // On its way
    const [held] = await operations.held();

    expect(await operations.recover(held!, never)).toEqual({ kind: "never_accepted" });
    host.start = async (key) => operation("op7", "running", 1, key);
    expect((await operations.resend(held!, never)).kind).toBe("accepted");
    refuseFirst(new HostError("conflict", "The record moved past its reading", { status: 409, code: "request_expired" }));
    expect((await first).kind).toBe("unknown");
    expect(await operations.held()).toEqual([expect.objectContaining({ key: held!.key, operationId: "op7", copies: 2 })]);
  });

  it("keeps and sends the reading as it was asked with, whatever the caller changes after (review of fca03d7, P2)", async () => {
    const { host, operations } = setup();
    let release!: () => void;
    host.preparing = new Promise<void>((done) => (release = done));
    const reading = { ...READING };
    const asking = operations.ask(HOST, START, reading, never);
    while ((await operations.held()).length === 0) await new Promise((done) => setTimeout(done, 0)); // Written down
    reading.sequence = 8; // As the connection is being made
    release();
    await asking;
    expect(host.asked[0]!.reading).toEqual(READING);
    expect((await operations.held())[0]!.reading).toEqual(READING);
  });

  it("once a copy may have left, answers what became of it, never throws: an operation it could not write down is still its answer (Batch 3, Avatar page)", async () => {
    const { records, operations } = setup();
    records.faults.fail("set", 1, { skip: 1 }); // The record written; then its operation's write fails
    const asked = await operations.ask(HOST, START, READING, never);
    expect(asked).toMatchObject({ kind: "accepted", operation: { id: "op1" } });
    expect((await operations.held()).map((one) => one.operationId)).toEqual([null]); // Read back by its request ID
  });

  it("a lost answer with its record unreadable now is not known, kept as it was, never thrown", async () => {
    const { records, host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    records.faults.fail("get", 1, { skip: 1 }); // Written down; then reading it back fails
    const asked = await operations.ask(HOST, START, READING, never);
    expect(asked).toMatchObject({ kind: "unknown", held: { key: "KKKKKKKKKKKKKKKKKKKKK1" } });
    expect(host.asked).toHaveLength(1);
  });

  it("review of 5cdf947, item 4: read back, the operation the Host answers is the answer, though writing it down fails", async () => {
    const { records, host, operations } = setup();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const asked = await operations.ask(HOST, START, READING, never);
    if (asked.kind !== "unknown") throw new Error(asked.kind);
    host.request = async (key) => ({ key, found: "operation", operation: operation("op1", "succeeded", 3, key), ended: null, journal: READING });
    records.faults.fail("set");
    expect(await operations.recover(asked.held, never)).toMatchObject({ kind: "operation", operation: { id: "op1", state: "succeeded" } });
    expect((await operations.held())[0]!.operationId).toBeNull(); // Read back by its request ID again
  });

  it("never writes down a request in a form the next read would refuse: nothing is sent, and every Host's requests stay readable", async () => {
    const records = new MemoryRecords();
    const host = new FakeHost();
    const store = new HeldOperations({ records, secrets: new MemorySecrets(), lock: runtimeLock("operations-form"), sha256 });
    const operations = new HostOperations(host.port(), store.scope("entry-1", "remembered"), { newKey: () => "short", sha256 });
    await expect(operations.ask(HOST, START, READING, never)).rejects.toMatchObject({ name: "StorageError", failure: "write_failed" });
    expect(host.asked).toEqual([]);
    expect(await operations.held()).toEqual([]);
  });
});
