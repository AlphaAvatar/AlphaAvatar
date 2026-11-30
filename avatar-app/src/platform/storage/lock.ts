import { StorageError } from "./types";

/**
 * One storage operation at a time under a name, across everything that writes the store: the
 * only thing that keeps a late write from undoing another's (a forget, say). A lock is held
 * until `work` settles, and released when it fails.
 *
 * Which lock a platform uses is `storageLock`'s choice (`storage-lock.ts`, `.native.ts`).
 */
export type StorageLock = <T>(work: () => Promise<T>) => Promise<T>;

/** The Web Locks API, as browsers (and Node) give it. */
export interface WebLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

const held = new Map<string, Promise<unknown>>();

/** A lock shared by everything in this JavaScript runtime: on iOS, every writer there is. */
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

/**
 * A lock shared by every tab and window of the App's origin: `locks`, the browser's Web Locks
 * (exclusive). A browser without them (an old one, or a page that is not a secure context)
 * cannot keep another tab from writing between this one's read and write, so nothing runs:
 * each call fails as `unavailable`, and no lock that covers one tab only stands in for it.
 */
export function webLock(name: string, locks: WebLocks | undefined): StorageLock {
  if (locks === undefined) {
    return () =>
      Promise.reject(
        new StorageError(
          "unavailable",
          "This browser cannot keep its tabs from overwriting each other (it lacks Web Locks), " +
            "so it keeps no saved Hosts",
        ),
      );
  }
  return (work) => locks.request(name, () => work());
}
