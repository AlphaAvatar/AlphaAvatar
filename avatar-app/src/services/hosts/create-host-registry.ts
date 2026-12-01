import { randomId } from "../../platform/random";
import { asyncStorageStore, createSecretStore, storageLock } from "../../platform/storage";
import { HostRegistry } from "./host-registry";

/** The registry over this platform's stores: AsyncStorage for records, the platform's secret
 * store (IndexedDB and WebCrypto on the Web, the Keychain on iOS) for secrets, and the lock
 * every writer of them holds (Web Locks across tabs on the Web; without them, none: the
 * registry then fails to load as `unavailable`). */
export function createHostRegistry(): HostRegistry {
  return new HostRegistry({
    records: asyncStorageStore(),
    secrets: createSecretStore(),
    newId: randomId,
    lock: storageLock("alphaavatar.hosts"),
  });
}
