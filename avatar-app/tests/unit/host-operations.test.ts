/**
 * Long operations as this App asks for them (Batch 3, first stage): written down before they are
 * sent, sent once; a refusal lets go, a lost answer is kept and read back by its request ID; "no
 * trace" is "never accepted" only when the reading taken before proves it, and only then is the
 * same request sent again; following stops waiting without canceling anything; the App restarted
 * finds what it held; a Host that refuses the reading keeps it held.
 */
import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host-client";
import { HeldOperations } from "../../src/services/operations/held-operations";
import { HostOperations, neverAccepted, type OperationsPort } from "../../src/services/operations/host-operations";
import { MemoryRecords } from "../support/stores";

const HOST = "a".repeat(32);
const START: OperationAsk = { endpoint: "avatar.start", body: { target: "demo", overrides: [] } };
const READING: Journal = { epoch: "e1", sequence: 7, forgotten_through: 0 };

function operation(id: string, state: OperationView["state"], revision = 1, key: string | null = null): OperationView {
  return {
    id,
    kind: "avatar.start",
    target: { run: "r1" },
    state,
    phase: state,
    progress: null,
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
  readonly asked: { readonly key: string; readonly ask: OperationAsk }[] = [];
  readonly canceled: string[] = [];
  start: (key: string) => Promise<OperationView> = async (key) => operation("op1", "running", 1, key);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  waits: OperationView[] = [];
  /** Before anything is sent: the Host not reached at all. */
  unreachable = false;

  port(): OperationsPort {
    const client = {
      startOperation: (ask: OperationAsk, key: string) => {
        this.asked.push({ key, ask });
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
        return work(client, signal);
      },
    };
  }
}

let locks = 0;
function setup(records = new MemoryRecords(), host = new FakeHost()) {
  locks += 1;
  const store = new HeldOperations({ records, lock: runtimeLock(`operations-${locks}`) });
  let keys = 0;
  const operations = new HostOperations(host.port(), store.scope("entry-1"), {
    newKey: () => `${"K".repeat(21)}${(keys += 1)}`,
    now: () => 1_000,
  });
  return { records, host, store, operations };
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
    expect(held).toEqual([{ hostId: HOST, key: "KKKKKKKKKKKKKKKKKKKKK1", ask: START, reading: READING, operationId: "op1", askedAt: 1_000 }]);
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
    expect(held!.ask).toEqual(START);
    after.host.request = async () => {
      throw new HostError("forbidden", "manage is needed", { status: 403, code: "forbidden" });
    };
    await expect(after.operations.recover(held!, never)).rejects.toMatchObject({ kind: "forbidden" });
    expect(await after.operations.held()).toHaveLength(1); // Still held, its outcome not known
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
});
