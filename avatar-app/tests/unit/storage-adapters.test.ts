/** The ordinary-record adapter, and the state interface over the registry. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { HostRegistry } from "../../src/services/host-registry";
import { asyncStorageStore, type AsyncStorageLike } from "../../src/platform/storage/key-value-store";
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
    for (const call of [store.get("k"), store.set("k", "v"), store.delete("k")]) {
      const error = await call.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StorageError);
      expect((error as Error).message).not.toContain("synthetic-value");
    }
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
