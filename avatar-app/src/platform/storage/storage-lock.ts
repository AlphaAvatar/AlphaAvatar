import { webLock, type StorageLock, type WebLocks } from "./lock";

function browserLocks(): WebLocks | undefined {
  const locks = (globalThis.navigator as { locks?: WebLocks } | undefined)?.locks;
  return typeof locks?.request === "function" ? locks : undefined;
}

/** On the Web: the browser's Web Locks, across the App's tabs; without them, no saved Hosts
 * (see `webLock`). */
export function storageLock(name: string): StorageLock {
  return webLock(name, browserLocks());
}
