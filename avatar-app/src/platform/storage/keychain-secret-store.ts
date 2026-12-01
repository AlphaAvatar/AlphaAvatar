import * as SecureStore from "expo-secure-store";

import { StorageError, secretName, type SecretStore, type StorageOutcome } from "./types";

/** The calls of expo-secure-store this store uses: a test can give its own. */
export interface SecureStoreModule {
  getItemAsync(key: string, options?: SecureStore.SecureStoreOptions): Promise<string | null>;
  setItemAsync(key: string, value: string, options?: SecureStore.SecureStoreOptions): Promise<void>;
  deleteItemAsync(key: string, options?: SecureStore.SecureStoreOptions): Promise<void>;
  readonly AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: SecureStore.KeychainAccessibilityConstant;
}

// The Keychain cannot list its items, and they outlive an app's removal; this item lists the
// names written, so that secrets nobody refers to any more can still be found and removed.
const INDEX = "alphaavatar.secrets.index";

/**
 * Secrets in the iOS Keychain (expo-secure-store): readable after the device's first unlock,
 * on this device only, so never synchronized through iCloud nor moved to another device by a
 * backup. Every secret is kept remembered: the Keychain has no browser session.
 *
 * The index is written before a secret and cleared after it, so it always lists every secret
 * there is, and at worst a name whose secret is already gone: a delete that removed the secret
 * succeeds even when clearing its name fails.
 *
 * Failures: expo-secure-store writes an item with one `SecItemAdd` or `SecItemUpdate`, so a
 * failed write changed nothing; it deletes an item under three aliases, so a failed delete may
 * have removed it or not (`unknown`).
 */
export function keychainSecretStore(store: SecureStoreModule = SecureStore): SecretStore {
  const options: SecureStore.SecureStoreOptions = {
    keychainService: "alphaavatar",
    keychainAccessible: store.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  };
  // Index updates are read-modify-write: one at a time.
  let indexing: Promise<unknown> = Promise.resolve();

  async function call<T>(
    failure: "read_failed" | "write_failed",
    work: () => Promise<T>,
    outcome: StorageOutcome = "unchanged",
  ) {
    try {
      return await work();
    } catch {
      const message =
        failure === "read_failed"
          ? "Reading a secret in the Keychain failed"
          : outcome === "unknown"
            ? "Removing a secret from the Keychain failed; whether it is still there is unknown"
            : "Writing a secret in the Keychain failed; nothing was changed";
      throw new StorageError(failure, message, outcome);
    }
  }

  async function readIndex(): Promise<string[]> {
    const text = await call("read_failed", () => store.getItemAsync(INDEX, options));
    if (text === null) return [];
    try {
      const names: unknown = JSON.parse(text);
      return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
    } catch {
      throw new StorageError("corrupt", "The Keychain's list of secrets cannot be read");
    }
  }

  function updateIndex(change: (names: Set<string>) => void): Promise<void> {
    const next = indexing.then(async () => {
      const names = new Set(await readIndex());
      const before = names.size;
      change(names);
      if (names.size !== before) {
        const text = JSON.stringify([...names].sort());
        await call("write_failed", () => store.setItemAsync(INDEX, text, options));
      }
    });
    indexing = next.catch(() => undefined);
    return next;
  }

  return {
    persistences: ["remembered"],

    get(name) {
      secretName(name);
      return call("read_failed", () => store.getItemAsync(name, options));
    },

    async persistenceOf(name) {
      secretName(name);
      const value = await call("read_failed", () => store.getItemAsync(name, options));
      return value === null ? null : "remembered";
    },

    async set(name, value) {
      secretName(name);
      await updateIndex((names) => names.add(name));
      await call("write_failed", () => store.setItemAsync(name, value, options));
    },

    async delete(name) {
      secretName(name);
      await call("write_failed", () => store.deleteItemAsync(name, options), "unknown");
      // The secret is gone; a name left listed is removed again when the list is next cleaned.
      await updateIndex((names) => names.delete(name)).catch(() => undefined);
    },

    async names() {
      await indexing;
      return (await readIndex()).sort();
    },

    // The Keychain holds nothing open between calls.
    async close() {},
  };
}
