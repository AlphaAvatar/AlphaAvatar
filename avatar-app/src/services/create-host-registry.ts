import { randomId } from "../platform/random";
import { asyncStorageStore, createSecretStore, storageLock } from "../platform/storage";
import { HostRegistry } from "./host-registry";

/** The registry over this platform's stores: AsyncStorage for records, the platform's secret
 * store (IndexedDB and WebCrypto on the Web, the Keychain on iOS) for secrets, and one lock
 * every registry over them shares (across tabs on the Web). */
export function createHostRegistry(): HostRegistry {
  return new HostRegistry({
    records: asyncStorageStore(),
    secrets: createSecretStore(),
    newId: randomId,
    lock: storageLock("alphaavatar.hosts"),
  });
}
