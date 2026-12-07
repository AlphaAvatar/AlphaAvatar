import AsyncStorage from "@react-native-async-storage/async-storage";

import { desktopBridge } from "../desktop/app-window";
import { StorageError, type KeyValueStore } from "./types";

/** The calls of AsyncStorage this store uses: a test can give its own. */
export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * Ordinary records in AsyncStorage: the app's own storage on iOS, `localStorage` on the Web; in
 * the desktop application's App window, the application's own (its Application Support).
 * Never for secrets (see `SecretStore`). A failure rejects; nothing is reported as saved. A
 * write or removal that failed may or may not have been done (AsyncStorage does not say), so
 * its outcome is `unknown`: the caller reads back what is there.
 */
export function asyncStorageStore(storage: AsyncStorageLike = desktopBridge()?.records ?? AsyncStorage): KeyValueStore {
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
        throw new StorageError("write_failed", `Writing ${key} failed`, "unknown");
      }
    },
    async delete(key) {
      try {
        await storage.removeItem(key);
      } catch {
        throw new StorageError("write_failed", `Removing ${key} failed`, "unknown");
      }
    },
  };
}
