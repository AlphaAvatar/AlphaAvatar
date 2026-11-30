export { asyncStorageStore } from "./key-value-store";
export { runtimeLock, webLock, type StorageLock, type WebLocks } from "./lock";
export { storageLock } from "./storage-lock";
export { createSecretStore } from "./secret-store";
export { StorageError, secretName } from "./types";
export type {
  KeyValueStore,
  SecretPersistence,
  SecretStore,
  StorageFailure,
  StorageOutcome,
} from "./types";
