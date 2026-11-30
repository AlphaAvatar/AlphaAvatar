import AsyncStorage from "@react-native-async-storage/async-storage";

import { StorageError, type KeyValueStore } from "./types";

/** The calls of AsyncStorage this store uses: a test can give its own. */
export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * Ordinary records in AsyncStorage: the app's own storage on iOS, `localStorage` on the Web.
 * Never for secrets (see `SecretStore`). A failure rejects; nothing is reported as saved.
 */
export function asyncStorageStore(storage: AsyncStorageLike = AsyncStorage): KeyValueStore {
  return {
    async get(key) {
      try {
        return await storage.getItem(key);
      } catch {
        throw new StorageError("read_failed", `Reading ${key} failed`);
      }
    },
    async set(key, value) {
      try {
        await storage.setItem(key, value);
      } catch {
        throw new StorageError("write_failed", `Writing ${key} failed`);
      }
    },
    async delete(key) {
      try {
        await storage.removeItem(key);
      } catch {
        throw new StorageError("write_failed", `Removing ${key} failed`);
      }
    },
  };
}
