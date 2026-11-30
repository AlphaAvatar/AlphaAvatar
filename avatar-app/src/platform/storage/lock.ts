/**
 * One storage operation at a time under a name, across everything that shares the store.
 *
 * - Web: the Web Locks API, so every tab and window of the App's origin waits its turn.
 * - Elsewhere (iOS has one JavaScript runtime): a lock shared by everything in this runtime.
 *
 * A lock is held until `work` settles, and released when it fails.
 */
export type StorageLock = <T>(work: () => Promise<T>) => Promise<T>;

interface WebLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

const held = new Map<string, Promise<unknown>>();

/** A lock for this runtime only: what the Web Locks API gives across tabs, within one. */
export function runtimeLock(name: string): StorageLock {
  return (work) => {
    const next = (held.get(name) ?? Promise.resolve()).then(work);
    const settled = next.catch(() => undefined);
    held.set(name, settled);
    void settled.then(() => {
      if (held.get(name) === settled) held.delete(name);
    });
    return next;
  };
}

export function storageLock(name: string): StorageLock {
  const locks = (globalThis.navigator as { locks?: WebLocks } | undefined)?.locks;
  if (locks === undefined || typeof locks.request !== "function") return runtimeLock(name);
  return (work) => locks.request(name, work);
}
