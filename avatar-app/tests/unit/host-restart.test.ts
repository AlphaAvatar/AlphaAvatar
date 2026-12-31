/**
 * Restarting a Host from the App (Batch 3 Setup unit D): asked once, written down first; known
 * done only once the connection reads the Host started after its operation ended; not within
 * its bound, said not back yet; an answer lost as the Host closed read back by its request ID
 * once the Host answers again, never asked anew.
 */
import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import type { ConnectionView } from "../../src/services/hosts/host/connection/connection-view";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { HostRestart, RECOVERY_MS, REFRESH_MS, restartShown, type HostRestartState } from "../../src/services/hosts/host/host-restart";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const BEFORE = "2026-12-28T10:00:00.000000+00:00";
const ENDED = "2026-12-28T10:05:00.000000+00:00";
const AFTER = "2026-12-28T10:05:02.500000+00:00";
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

function restart(state: OperationView["state"], more: Partial<OperationView> = {}): OperationView {
  return { id: "op1", kind: "host.restart", target: {}, state, phase: state, progress: null, checks: null, cancellable: false, error: null, key: null, requested_by: { kind: "device", device: "phone" }, created_at: "", started_at: null, ended_at: state === "succeeded" ? ENDED : null, revision: 1, result: null, ...more };
}

/** The Host's connection as the App holds it: when the Host it reads started, and the Host's
 * answers to what is asked. */
class Connection {
  startedAt: string | null = BEFORE;
  /** Whether the Host read reports a restart still needed. */
  stale = false;
  refreshes = 0;
  readonly asked: OperationAsk[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async () => restart("succeeded");
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  readonly #listeners = new Set<() => void>();

  readonly snapshot = (): ConnectionView => ({ host: this.startedAt === null ? { freshness: "unknown" } : { freshness: "current", value: { startedAt: this.startedAt }, at: 0 } }) as unknown as ConnectionView;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly refresh = () => {
    this.refreshes += 1;
  };
  readonly operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, options: { readonly signal?: AbortSignal } = {}) => work(this.client(), options.signal ?? new AbortController().signal);

  /** The Host read as started at `at` (null: not read). */
  read(at: string | null): void {
    this.startedAt = at;
    for (const listener of this.#listeners) listener();
  }

  client(): HostClient {
    return {
      startOperation: (ask: OperationAsk) => {
        this.asked.push(ask);
        return this.start(ask);
      },
      operationRequest: (key: string) => this.request(key),
      setupParts: async () => ({ installs: true, parts: [], environment: { runs: "envs/new", current: "envs/new", restart_required: this.stale } }),
      operations: async () => ({ operations: [], journal: READING }),
      operation: async () => {
        throw new HostError("unreachable", "no route");
      },
    } as unknown as HostClient;
  }
}

let locks = 0;
let clock = 0;
function restartOf(records: MemoryRecords, secrets: MemorySecrets, connection: Connection): HostRestart {
  locks += 1;
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`restart-${locks}`), sha256 });
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => connection.operate(work, { signal });
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  return new HostRestart(operations, { hostId: () => HOST, supervisor: () => connection, now: () => clock });
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(test()).toBe(true);
}

beforeEach(() => {
  clock = 0;
});

describe("a Host restarted from the App", () => {
  it("asks once, stopping the Avatar only as the person agreed, and is back once read started after its operation ended", async () => {
    const connection = new Connection();
    const restarting = restartOf(new MemoryRecords(), new MemorySecrets(), connection);
    restarting.start();
    await restarting.ask({ stopAvatar: true });
    expect(connection.asked).toEqual([{ endpoint: "host.restart", body: { stop_avatar: true } }]);
    await until(() => restarting.snapshot().back !== null);
    expect(restarting.snapshot().back).toEqual({ endedAt: ENDED, state: "waiting", ready: null });

    connection.read(null); // Closed: nothing read
    expect(restarting.snapshot().back?.state).toBe("waiting");
    expect(restartShown(restarting.snapshot())).toBe("restarting"); // A page showing the Host says so
    connection.read(AFTER);
    expect(restarting.snapshot().back).toEqual({ endedAt: ENDED, state: "back", ready: "checking" });
    expect(restartShown(restarting.snapshot())).toBe("checking"); // Back, what it runs not read yet
    await until(() => restarting.snapshot().back?.ready === "ready");
    expect(restartShown(restarting.snapshot())).toBeNull(); // Confirmed back: its readings stand
    restarting.leave();
  });

  it("is said restarting or checking to the pages showing the Host until confirmed back, never once it did not happen", () => {
    const ended = (state: "succeeded" | "failed"): HostRestartState["asked"] => ({ step: "ended", change: "restart", operation: restart(state), summary: null });
    expect(restartShown({ asked: { step: "idle" }, back: null })).toBeNull();
    expect(restartShown({ asked: { step: "sending", change: "restart" }, back: null })).toBe("restarting");
    expect(restartShown({ asked: { step: "unknown", change: "restart", why: "no_answer", final: false }, back: null })).toBe("checking");
    expect(restartShown({ asked: ended("succeeded"), back: { endedAt: ENDED, state: "late", ready: null } })).toBe("checking");
    expect(restartShown({ asked: ended("succeeded"), back: { endedAt: ENDED, state: "back", ready: "stale" } })).toBe("checking");
    expect(restartShown({ asked: ended("failed"), back: null })).toBeNull();
    expect(restartShown({ asked: { step: "refused", change: "restart", code: "avatar_running", details: null }, back: null })).toBeNull();
  });

  it("back, but still reporting a restart needed, is not ready; read again on asking", async () => {
    const connection = new Connection();
    connection.stale = true;
    const restarting = restartOf(new MemoryRecords(), new MemorySecrets(), connection);
    try {
      restarting.start();
      await restarting.ask({ stopAvatar: false });
      connection.read(AFTER);
      await until(() => restarting.snapshot().back?.ready === "stale");
      connection.stale = false;
      const refreshes = connection.refreshes;
      restarting.recheck();
      await until(() => restarting.snapshot().back?.ready === "ready");
      // 33403078 review: checked again, the same Host verified again; no restart asked anew.
      expect(connection.refreshes).toBe(refreshes + 1);
      expect(connection.asked).toHaveLength(1);
    } finally {
      restarting.leave();
    }
  });

  it("33403078 review: still followed, each check again as asked reads it back once more, never asks another", async () => {
    const connection = new Connection();
    connection.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const restarting = restartOf(new MemoryRecords(), new MemorySecrets(), connection);
    try {
      restarting.start();
      await restarting.ask({ stopAvatar: false });
      const read: string[] = [];
      connection.request = async (key) => {
        read.push(key);
        return { key, found: "operation", operation: restart("running", { key }), ended: null, journal: READING };
      };
      restarting.recheck();
      await until(() => read.length > 0 && restarting.snapshot().asked.step === "accepted");
      await new Promise((settle) => setTimeout(settle, 10));
      const once = read.length;
      restarting.recheck();
      await until(() => read.length > once);
      expect(connection.asked).toHaveLength(1);
    } finally {
      restarting.leave();
    }
  });

  it("33403078 review: its result not known, checking again reads the original restart back by its request, never asks another", async () => {
    const connection = new Connection();
    connection.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const restarting = restartOf(new MemoryRecords(), new MemorySecrets(), connection);
    try {
      restarting.start();
      await restarting.ask({ stopAvatar: false });
      expect(restarting.snapshot().asked).toMatchObject({ step: "unknown", change: "restart" });
      const read: string[] = [];
      connection.request = async (key) => {
        read.push(key);
        return { key, found: "operation", operation: restart("succeeded", { key }), ended: null, journal: READING };
      };
      restarting.recheck();
      await until(() => restarting.snapshot().asked.step === "ended");
      expect(read).toHaveLength(1);
      expect(connection.asked).toHaveLength(1);
    } finally {
      restarting.leave();
    }
  });

  it("not read started again within its bound, is said not back yet, and still watched", async () => {
    jest.useFakeTimers();
    try {
      const connection = new Connection();
      const restarting = restartOf(new MemoryRecords(), new MemorySecrets(), connection);
      restarting.start();
      await restarting.ask({ stopAvatar: false });
      await jest.advanceTimersByTimeAsync(0);
      expect(restarting.snapshot().back?.state).toBe("waiting");
      clock = RECOVERY_MS;
      await jest.advanceTimersByTimeAsync(REFRESH_MS);
      expect(restarting.snapshot().back?.state).toBe("late");
      expect(connection.refreshes).toBeGreaterThan(0); // Checked again as it waits
      connection.read(AFTER);
      expect(restarting.snapshot().back?.state).toBe("back");
      restarting.leave();
    } finally {
      jest.useRealTimers();
    }
  });

  it("whose answer was lost as it closed, is read back by its request ID once it answers again, never asked anew", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    const connection = new Connection();
    connection.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const restarting = restartOf(records, secrets, connection);
    restarting.start();
    await restarting.ask({ stopAvatar: false });
    expect(restarting.snapshot().asked).toMatchObject({ step: "unknown", change: "restart" });

    connection.request = async (key) => ({ key, found: "operation", operation: restart("succeeded", { key }), ended: null, journal: READING });
    connection.read(AFTER);
    await until(() => restarting.snapshot().back?.state === "back");
    expect(connection.asked).toHaveLength(1);
    restarting.leave();
  });
});

afterEach(() => {
  jest.useRealTimers();
});
