/** The ordinary-record adapter, the storage lock, and the state interface over the registry. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { HostRegistry } from "../../src/services/host-registry";
import { asyncStorageStore, type AsyncStorageLike } from "../../src/platform/storage/key-value-store";
import { runtimeLock, storageLock } from "../../src/platform/storage/lock";
import { StorageError } from "../../src/platform/storage/types";
import { useHostRegistry } from "../../src/state/hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

// The adapter's own module loads AsyncStorage's native module; these tests give it a store.
jest.mock("@react-native-async-storage/async-storage", () =>
  jest.requireActual("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

describe("the AsyncStorage adapter", () => {
  it("passes values through and reports failures as storage's, naming the key only", async () => {
    const values = new Map<string, string>();
    let failing = false;
    const storage: AsyncStorageLike = {
      async getItem(key) {
        if (failing) throw new Error("disk said synthetic-value");
        return values.get(key) ?? null;
      },
      async setItem(key, value) {
        if (failing) throw new Error("disk said synthetic-value");
        values.set(key, value);
      },
      async removeItem(key) {
        if (failing) throw new Error("disk said synthetic-value");
        values.delete(key);
      },
    };
    const store = asyncStorageStore(storage);
    await store.set("alphaavatar.hosts", "synthetic-value");
    expect(await store.get("alphaavatar.hosts")).toBe("synthetic-value");

    failing = true;
    const outcomes = [];
    for (const call of [store.get("k"), store.set("k", "v"), store.delete("k")]) {
      const error = await call.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StorageError);
      expect((error as Error).message).not.toContain("synthetic-value");
      outcomes.push((error as StorageError).outcome);
    }
    // AsyncStorage does not say whether a failed write was done: the caller reads back.
    expect(outcomes).toEqual(["unchanged", "unknown", "unknown"]);
  });
});

describe("the storage lock", () => {
  it("runs work under one name one at a time, and goes on after a failure", async () => {
    const lock = runtimeLock("test-lock");
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));

    const first = lock(async () => {
      order.push("first in");
      await gate;
      order.push("first out");
    });
    const second = lock(async () => {
      order.push("second");
      throw new Error("synthetic");
    });
    const third = lock(async () => void order.push("third"));
    release();

    await first;
    await expect(second).rejects.toThrow("synthetic");
    await third;
    expect(order).toEqual(["first in", "first out", "second", "third"]);
  });

  it("uses the browser's Web Locks, shared by its tabs, where there are some", async () => {
    const requested: string[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        locks: {
          request: (name: string, work: () => Promise<unknown>) => {
            requested.push(name);
            return work();
          },
        },
      },
    });
    try {
      expect(await storageLock("alphaavatar.hosts")(async () => "done")).toBe("done");
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, "navigator");
      else Object.defineProperty(globalThis, "navigator", original);
    }
    expect(requested).toEqual(["alphaavatar.hosts"]);
  });
});

describe("useHostRegistry", () => {
  it("renders the registry's list again when it changes", async () => {
    let ids = 0;
    const registry = new HostRegistry({
      records: new MemoryRecords(),
      secrets: new MemorySecrets(),
      newId: () => `host-${(ids += 1)}`,
    });
    const { result } = await renderHook(() => useHostRegistry(registry));
    expect(result.current.state).toBe("idle");

    await act(async () => {
      await registry.load();
      await registry.add({ name: "Mac", address: "http://127.0.0.1:8091" });
    });
    expect(result.current.state).toBe("ready");
    expect(result.current.hosts.map((host) => host.name)).toEqual(["Mac"]);
  });
});
