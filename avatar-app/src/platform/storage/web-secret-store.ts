import {
  StorageError,
  secretName,
  type SecretPersistence,
  type SecretStore,
} from "./types";

/**
 * Secrets in a Web browser, never in plain text: each is sealed with AES-GCM under a key that
 * WebCrypto made non-extractable and IndexedDB keeps.
 *
 * - `session`, the default: the sealed secret is in `sessionStorage`, so it ends with the
 *   browser session (it outlives a reload of the page, not the session). Its key belongs to
 *   that session.
 * - `remembered`, only when the user chose it: the sealed secret is in IndexedDB too, under a
 *   key of its own.
 *
 * Without IndexedDB, WebCrypto or `sessionStorage` (a page that is not a secure context, for
 * instance) every operation fails as `unavailable`; nothing is ever kept a weaker way. This
 * guards secrets at rest; a script running in the page can still use them.
 */

const DATABASE = "alphaavatar-secrets";
const KEYS = "keys";
const SECRETS = "secrets";
const REMEMBERED_KEY = "remembered";
const SESSION_ID = "alphaavatar.secrets.session";
const SESSION_SECRET = "alphaavatar.secret.";
// A session's key outlives its sealed secrets when the browser closes; one left this long is
// removed. Live sessions in other tabs keep theirs: their age is not known here.
const STALE_SESSION_KEY_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredKey {
  readonly key: CryptoKey;
  readonly createdAt: number;
}

interface Sealed {
  readonly iv: string;
  readonly data: string;
}

export interface WebSecretStoreSources {
  readonly indexedDB?: IDBFactory;
  readonly crypto?: Crypto;
  readonly sessionStorage?: Storage;
  readonly now?: () => number;
}

function request<T>(made: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    made.onsuccess = () => resolve(made.result);
    made.onerror = () => reject(made.error);
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function base64(bytes: Uint8Array): string {
  let text = "";
  bytes.forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text);
}

function bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

export function webSecretStore(sources: WebSecretStoreSources = {}): SecretStore {
  const indexedDB = "indexedDB" in sources ? sources.indexedDB : globalThis.indexedDB;
  const crypto = "crypto" in sources ? sources.crypto : globalThis.crypto;
  const session = "sessionStorage" in sources ? sources.sessionStorage : globalThis.sessionStorage;
  const now = sources.now ?? Date.now;

  let opened: Promise<{ db: IDBDatabase; sessionKeyId: string }> | undefined;

  async function open(): Promise<{ db: IDBDatabase; sessionKeyId: string }> {
    if (indexedDB === undefined || crypto?.subtle === undefined || session === undefined) {
      throw new StorageError(
        "unavailable",
        "This browser context keeps no secrets: it lacks IndexedDB, WebCrypto or sessionStorage",
      );
    }
    let db: IDBDatabase;
    try {
      const opening = indexedDB.open(DATABASE, 1);
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore(KEYS);
        opening.result.createObjectStore(SECRETS);
      };
      db = await request(opening);
    } catch {
      throw new StorageError("unavailable", "The browser's secret database could not be opened");
    }

    let sessionId: string;
    try {
      sessionId = session.getItem(SESSION_ID) ?? crypto.randomUUID();
      session.setItem(SESSION_ID, sessionId);
    } catch {
      throw new StorageError("unavailable", "This browser session cannot keep secrets");
    }
    const sessionKeyId = `session.${sessionId}`;

    // Keys of sessions long over: their sealed secrets ended with their sessions.
    try {
      const reading = db.transaction(KEYS, "readwrite");
      const keys = reading.objectStore(KEYS);
      const ids = (await request(keys.getAllKeys())) as string[];
      for (const id of ids) {
        if (!id.startsWith("session.") || id === sessionKeyId) continue;
        const stored = (await request(keys.get(id))) as StoredKey | undefined;
        if (stored === undefined || now() - stored.createdAt > STALE_SESSION_KEY_MS) {
          keys.delete(id);
        }
      }
      await done(reading);
    } catch {
      // Removing old keys is housekeeping; it is tried again when the store next opens.
    }
    return { db, sessionKeyId };
  }

  function ready() {
    opened ??= open().catch((error: unknown) => {
      opened = undefined; // Tried again on the next operation.
      throw error;
    });
    return opened;
  }

  async function key(db: IDBDatabase, id: string, create: boolean): Promise<CryptoKey | null> {
    const stored = (await request(
      db.transaction(KEYS).objectStore(KEYS).get(id),
    )) as StoredKey | undefined;
    if (stored !== undefined) return stored.key;
    if (!create) return null;

    const made = await crypto!.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const writing = db.transaction(KEYS, "readwrite");
    writing.objectStore(KEYS).put({ key: made, createdAt: now() } satisfies StoredKey, id);
    await done(writing);
    return made;
  }

  async function seal(sealing: CryptoKey, value: string): Promise<Sealed> {
    const iv = crypto!.getRandomValues(new Uint8Array(12));
    const data = await crypto!.subtle.encrypt(
      { name: "AES-GCM", iv },
      sealing,
      new TextEncoder().encode(value),
    );
    return { iv: base64(iv), data: base64(new Uint8Array(data)) };
  }

  async function unseal(opening: CryptoKey, sealed: Sealed): Promise<string | null> {
    try {
      const data = await crypto!.subtle.decrypt(
        { name: "AES-GCM", iv: bytes(sealed.iv) },
        opening,
        bytes(sealed.data),
      );
      return new TextDecoder().decode(data);
    } catch {
      return null; // Not sealed with this key, or changed: as if it were not there.
    }
  }

  function sessionSealed(name: string): Sealed | null {
    const text = session!.getItem(`${SESSION_SECRET}${name}`);
    if (text === null) return null;
    try {
      return JSON.parse(text) as Sealed;
    } catch {
      return null;
    }
  }

  async function rememberedSealed(db: IDBDatabase, name: string): Promise<Sealed | null> {
    const found = (await request(db.transaction(SECRETS).objectStore(SECRETS).get(name))) as
      | Sealed
      | undefined;
    return found ?? null;
  }

  async function guarded<T>(failure: "read_failed" | "write_failed", work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof StorageError) throw error;
      const verb = failure === "read_failed" ? "Reading" : "Writing";
      throw new StorageError(failure, `${verb} a secret in this browser failed`);
    }
  }

  return {
    persistences: ["session", "remembered"],

    async get(name) {
      secretName(name);
      const { db, sessionKeyId } = await ready();
      return guarded("read_failed", async () => {
        const inSession = sessionSealed(name);
        if (inSession !== null) {
          const sessionKey = await key(db, sessionKeyId, false);
          const value = sessionKey === null ? null : await unseal(sessionKey, inSession);
          if (value !== null) return value;
        }
        const remembered = await rememberedSealed(db, name);
        if (remembered === null) return null;
        const rememberedKey = await key(db, REMEMBERED_KEY, false);
        return rememberedKey === null ? null : unseal(rememberedKey, remembered);
      });
    },

    async persistenceOf(name) {
      secretName(name);
      const { db } = await ready();
      return guarded("read_failed", async () => {
        if (sessionSealed(name) !== null) return "session" as const;
        return (await rememberedSealed(db, name)) === null ? null : ("remembered" as const);
      });
    },

    async set(name, value, persistence: SecretPersistence) {
      secretName(name);
      const { db, sessionKeyId } = await ready();
      await guarded("write_failed", async () => {
        if (persistence === "session") {
          const sealed = await seal((await key(db, sessionKeyId, true))!, value);
          session!.setItem(`${SESSION_SECRET}${name}`, JSON.stringify(sealed));
          const removing = db.transaction(SECRETS, "readwrite");
          removing.objectStore(SECRETS).delete(name);
          await done(removing);
        } else {
          const sealed = await seal((await key(db, REMEMBERED_KEY, true))!, value);
          const writing = db.transaction(SECRETS, "readwrite");
          writing.objectStore(SECRETS).put(sealed, name);
          await done(writing);
          session!.removeItem(`${SESSION_SECRET}${name}`);
        }
      });
    },

    async delete(name) {
      secretName(name);
      const { db } = await ready();
      await guarded("write_failed", async () => {
        session!.removeItem(`${SESSION_SECRET}${name}`);
        const removing = db.transaction(SECRETS, "readwrite");
        removing.objectStore(SECRETS).delete(name);
        await done(removing);
      });
    },

    async names() {
      const { db } = await ready();
      return guarded("read_failed", async () => {
        const found = new Set<string>();
        for (let index = 0; index < session!.length; index += 1) {
          const stored = session!.key(index);
          if (stored?.startsWith(SESSION_SECRET)) found.add(stored.slice(SESSION_SECRET.length));
        }
        const remembered = (await request(
          db.transaction(SECRETS).objectStore(SECRETS).getAllKeys(),
        )) as string[];
        remembered.forEach((name) => found.add(name));
        return [...found].sort();
      });
    },
  };
}
