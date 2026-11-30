import { runtimeLock, type StorageLock } from "./lock";

/** On iOS: the App's one JavaScript runtime is every writer of its storage, so its own lock
 * covers them all. */
export function storageLock(name: string): StorageLock {
  return runtimeLock(name);
}
