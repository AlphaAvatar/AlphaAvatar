/**
 * In-memory stores for registry tests, with synthetic data only. Each can fail its next
 * operations of a kind (having done them or not, saying so or not), or hold one until the
 * test lets it go, to test failures and interleavings; each exposes what it holds, to check
 * what was written where. Two registries over the same stores are two tabs of one browser.
 */
import {
  StorageError,
  type KeyValueStore,
  type SecretPersistence,
  type SecretStore,
  type StorageOutcome,
} from "../../src/platform/storage/types";
import type { ScopedDrafts } from "../../src/services/hosts/host/setup/edit/drafts";

type Operation = "get" | "set" | "delete" | "names" | "persistenceOf";

interface Fault {
  /** Whether the operation was done before it failed. */
  readonly done: boolean;
  /** What the failure says it left. */
  readonly outcome: StorageOutcome;
}

class Faults {
  readonly #failing = new Map<Operation, (Fault | null)[]>();
  readonly #holding = new Map<Operation, (Promise<void> | null)[]>();

  /** After `skip` calls of `operation` that pass, the next `times` fail: by default undone,
   * and saying so. */
  fail(operation: Operation, times = 1, { skip = 0, ...fault }: Partial<Fault> & { skip?: number } = {}): void {
    const made: Fault = { done: false, outcome: "unchanged", ...fault };
    const planned = [...Array<null>(skip).fill(null), ...Array<Fault>(times).fill(made)];
    this.#failing.set(operation, [...(this.#failing.get(operation) ?? []), ...planned]);
  }

  /** After `skip` calls of `operation` that go on, the next waits until the returned function is
   * called. */
  hold(operation: Operation, skip = 0): () => void {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    this.#holding.set(operation, [...(this.#holding.get(operation) ?? []), ...Array<null>(skip).fill(null), held]);
    return release;
  }

  /** Run `work` as `operation`, with the fault planned for it. */
  async run<T>(operation: Operation, work: () => T): Promise<T> {
    const held = this.#holding.get(operation)?.shift();
    if (held !== undefined && held !== null) await held;
    const fault = this.#failing.get(operation)?.shift();
    if (fault === undefined || fault === null) return work();
    if (fault.done) work();
    const failure = operation === "get" || operation === "names" || operation === "persistenceOf"
      ? "read_failed"
      : "write_failed";
    throw new StorageError(failure, `Synthetic ${operation} failure`, fault.outcome);
  }
}

export class MemoryRecords implements KeyValueStore {
  readonly values = new Map<string, string>();
  readonly faults = new Faults();
  /** Writes that took effect. */
  writes = 0;

  get(key: string) {
    return this.faults.run("get", () => this.values.get(key) ?? null);
  }

  async set(key: string, value: string) {
    await this.faults.run("set", () => {
      this.values.set(key, value);
      this.writes += 1;
    });
  }

  async delete(key: string) {
    await this.faults.run("delete", () => void this.values.delete(key));
  }
}

export class MemorySecrets implements SecretStore {
  readonly values = new Map<string, { value: string; persistence: SecretPersistence }>();
  readonly faults = new Faults();
  /** Times closed. */
  closed = 0;

  constructor(readonly persistences: readonly SecretPersistence[] = ["session", "remembered"]) {}

  get(name: string) {
    return this.faults.run("get", () => this.values.get(name)?.value ?? null);
  }

  persistenceOf(name: string) {
    return this.faults.run("persistenceOf", () => this.values.get(name)?.persistence ?? null);
  }

  async set(name: string, value: string, persistence: SecretPersistence) {
    const kept = this.persistences.includes(persistence) ? persistence : this.persistences[0]!;
    await this.faults.run("set", () => void this.values.set(name, { value, persistence: kept }));
  }

  async delete(name: string) {
    await this.faults.run("delete", () => void this.values.delete(name));
  }

  names() {
    return this.faults.run("names", () => [...this.values.keys()].sort());
  }

  async close() {
    this.closed += 1;
  }

  /** The secrets' values, in the order of their names. */
  secretValues(): string[] {
    return [...this.values.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, kept]) => kept.value);
  }

  /** A new browser session: what was kept for the last one is gone. */
  endSession(): void {
    for (const [name, kept] of this.values) {
      if (kept.persistence === "session") this.values.delete(name);
    }
  }
}

/** `drafts` whose reads, or writes, fail while `failing` says so: this device's store of them
 * failing for a while, as a Keychain locked or full does. */
export function faultyDrafts(drafts: ScopedDrafts, failing: { read: boolean; write: boolean }): ScopedDrafts {
  const read = () => Promise.reject(new StorageError("read_failed", "Synthetic read failure"));
  const write = () => Promise.reject(new StorageError("write_failed", "Synthetic write failure"));
  return {
    get: (bundle) => (failing.read ? read() : drafts.get(bundle)),
    put: (draft) => (failing.write ? write() : drafts.put(draft)),
    remove: (bundle) => (failing.write ? write() : drafts.remove(bundle)),
    bundles: () => drafts.bundles(),
  };
}
