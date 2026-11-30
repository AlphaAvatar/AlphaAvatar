/**
 * In-memory stores for registry tests, with synthetic data only. Each can fail its next
 * operation of a kind, or hold a write until the test lets it go, to test failures and
 * interleavings; each exposes what it holds, to check what was written where.
 */
import {
  StorageError,
  type KeyValueStore,
  type SecretPersistence,
  type SecretStore,
} from "../../src/platform/storage/types";

type Operation = "get" | "set" | "delete" | "names" | "persistenceOf";

class Faults {
  readonly #failing = new Map<Operation, number>();
  readonly #holding = new Map<Operation, Promise<void>[]>();

  /** The next `times` calls of `operation` fail. */
  fail(operation: Operation, times = 1): void {
    this.#failing.set(operation, times);
  }

  /** The next call of `operation` waits until the returned function is called. */
  hold(operation: Operation): () => void {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    this.#holding.set(operation, [...(this.#holding.get(operation) ?? []), held]);
    return release;
  }

  async check(operation: Operation): Promise<void> {
    const held = this.#holding.get(operation)?.shift();
    if (held !== undefined) await held;
    const left = this.#failing.get(operation) ?? 0;
    if (left > 0) {
      this.#failing.set(operation, left - 1);
      const failure = operation === "get" || operation === "names" ? "read_failed" : "write_failed";
      throw new StorageError(failure, `Synthetic ${operation} failure`);
    }
  }
}

export class MemoryRecords implements KeyValueStore {
  readonly values = new Map<string, string>();
  readonly faults = new Faults();

  async get(key: string) {
    await this.faults.check("get");
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string) {
    await this.faults.check("set");
    this.values.set(key, value);
  }

  async delete(key: string) {
    await this.faults.check("delete");
    this.values.delete(key);
  }
}

export class MemorySecrets implements SecretStore {
  readonly values = new Map<string, { value: string; persistence: SecretPersistence }>();
  readonly faults = new Faults();

  constructor(readonly persistences: readonly SecretPersistence[] = ["session", "remembered"]) {}

  async get(name: string) {
    await this.faults.check("get");
    return this.values.get(name)?.value ?? null;
  }

  async persistenceOf(name: string) {
    await this.faults.check("persistenceOf");
    return this.values.get(name)?.persistence ?? null;
  }

  async set(name: string, value: string, persistence: SecretPersistence) {
    await this.faults.check("set");
    this.values.set(name, { value, persistence });
  }

  async delete(name: string) {
    await this.faults.check("delete");
    this.values.delete(name);
  }

  async names() {
    await this.faults.check("names");
    return [...this.values.keys()].sort();
  }

  /** A new browser session: what was kept for the last one is gone. */
  endSession(): void {
    for (const [name, kept] of this.values) {
      if (kept.persistence === "session") this.values.delete(name);
    }
  }
}
