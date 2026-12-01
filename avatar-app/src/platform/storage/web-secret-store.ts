import {
  StorageError,
  secretName,
  type SecretPersistence,
  type SecretStore,
  type StorageOutcome,
} from "./types";

/**
 * Secrets in a Web browser, never in plain text: each is sealed with AES-GCM under one key that
 * WebCrypto made non-extractable and IndexedDB keeps for this origin.
 *
 * - `session`, the default: the sealed secret is in `sessionStorage`, so it ends with the
 *   browser session (it outlives a reload of the page, not the session).
 * - `remembered`, only when the user chose it: the sealed secret is in IndexedDB.
 *
 * The key is made once, atomically, and never removed: no open tab, however long it stays
 * open, loses what it sealed, and no session's end has to be guessed. A sealed secret is
 * unreadable without the page's origin.
 *
 * Without IndexedDB, WebCrypto or `sessionStorage` (a page that is not a secure context, for
 * instance) every operation fails as `unavailable`; nothing is ever kept a weaker way. This
 * guards secrets at rest; a script running in the page can still use them.
 */

const DATABASE = "alphaavatar-secrets";
const KEYS = "keys";
const SECRETS = "secrets";
const SEALING_KEY = "sealing";
const SESSION_SECRET = "alphaavatar.secret.";

interface StoredKey {
  readonly key: CryptoKey;
  readonly createdAt: number;
}

/** A sealed secret, and when it was written: where two copies are found, the later is read. */
interface Sealed {
  readonly iv: string;
  readonly data: string;
  readonly written: number;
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

function sealedOf(value: unknown): Sealed | null {
  if (value === null || typeof value !== "object") return null;
  const { iv, data, written } = value as Partial<Sealed>;
  return typeof iv === "string" && typeof data === "string" && typeof written === "number"
    ? { iv, data, written }
    : null;
}

export function webSecretStore(sources: WebSecretStoreSources = {}): SecretStore {
  const indexedDB = "indexedDB" in sources ? sources.indexedDB : globalThis.indexedDB;
  const crypto = "crypto" in sources ? sources.crypto : globalThis.crypto;
  const session = "sessionStorage" in sources ? sources.sessionStorage : globalThis.sessionStorage;
  const now = sources.now ?? Date.now;

  let opened: Promise<IDBDatabase> | undefined;
  let closed = false;

  async function open(): Promise<IDBDatabase> {
    if (indexedDB === undefined || crypto?.subtle === undefined || session === undefined) {
      throw new StorageError(
        "unavailable",
        "This browser context keeps no secrets: it lacks IndexedDB, WebCrypto or sessionStorage",
      );
    }
    try {
      const opening = indexedDB.open(DATABASE, 1);
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore(KEYS);
        opening.result.createObjectStore(SECRETS);
      };
      return await request(opening);
    } catch {
      throw new StorageError("unavailable", "The browser's secret database could not be opened");
    }
  }

  function ready(): Promise<IDBDatabase> {
    if (closed) return Promise.reject(new StorageError("unavailable", "The secret store was closed"));
    opened ??= open().catch((error: unknown) => {
      opened = undefined; // Tried again on the next operation.
      throw error;
    });
    return opened;
  }

  /** The key, read; or made and added in one transaction, which no other page or instance can
   * interleave with: when two make one at once, both use the one added first. */
  async function sealingKey(db: IDBDatabase, create: boolean): Promise<CryptoKey | null> {
    const stored = (await request(db.transaction(KEYS).objectStore(KEYS).get(SEALING_KEY))) as
      | StoredKey
      | undefined;
    if (stored !== undefined) return stored.key;
    if (!create) return null;

    const made = await crypto!.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const adding = db.transaction(KEYS, "readwrite");
    const keys = adding.objectStore(KEYS);
    let chosen = made;
    const found = keys.get(SEALING_KEY);
    found.onsuccess = () => {
      const existing = found.result as StoredKey | undefined;
      if (existing !== undefined) chosen = existing.key;
      else keys.add({ key: made, createdAt: now() } satisfies StoredKey, SEALING_KEY);
    };
    await done(adding);
    return chosen;
  }

  /** Sealed as written after `other`, so that when both copies are kept, this one is read. */
  async function seal(key: CryptoKey, value: string, other: Sealed | null): Promise<Sealed> {
    const iv = crypto!.getRandomValues(new Uint8Array(12));
    const data = await crypto!.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(value),
    );
    const written = Math.max(now(), (other?.written ?? 0) + 1);
    return { iv: base64(iv), data: base64(new Uint8Array(data)), written };
  }

  async function unseal(key: CryptoKey, sealed: Sealed): Promise<string | null> {
    try {
      const data = await crypto!.subtle.decrypt(
        { name: "AES-GCM", iv: bytes(sealed.iv) },
        key,
        bytes(sealed.data),
      );
      return new TextDecoder().decode(data);
    } catch {
      return null; // Changed, or sealed with another key: as if it were not there.
    }
  }

  // The two places a secret can be.

  function sessionCopy(name: string): Sealed | null {
    const text = session!.getItem(SESSION_SECRET + name);
    if (text === null) return null;
    try {
      return sealedOf(JSON.parse(text));
    } catch {
      return null;
    }
  }

  async function rememberedCopy(db: IDBDatabase, name: string): Promise<Sealed | null> {
    return sealedOf(await request(db.transaction(SECRETS).objectStore(SECRETS).get(name)));
  }

  async function putRemembered(db: IDBDatabase, name: string, sealed: Sealed): Promise<void> {
    const writing = db.transaction(SECRETS, "readwrite");
    writing.objectStore(SECRETS).put(sealed, name);
    await done(writing);
  }

  async function deleteRemembered(db: IDBDatabase, name: string): Promise<void> {
    const removing = db.transaction(SECRETS, "readwrite");
    removing.objectStore(SECRETS).delete(name);
    await done(removing);
  }

  /** Each copy, with the later one first: the one a read gives. */
  async function copies(db: IDBDatabase, name: string) {
    const found: { persistence: SecretPersistence; sealed: Sealed }[] = [];
    const inSession = sessionCopy(name);
    if (inSession !== null) found.push({ persistence: "session", sealed: inSession });
    const remembered = await rememberedCopy(db, name);
    if (remembered !== null) found.push({ persistence: "remembered", sealed: remembered });
    return found.sort((first, second) => second.sealed.written - first.sealed.written);
  }

  function failed(outcome: StorageOutcome, message: string): StorageError {
    return new StorageError("write_failed", message, outcome);
  }

  async function reading<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError("read_failed", "Reading a secret in this browser failed");
    }
  }

  return {
    persistences: ["session", "remembered"],

    async get(name) {
      secretName(name);
      const db = await ready();
      return reading(async () => {
        const found = await copies(db, name);
        if (found.length === 0) return null;
        const key = await sealingKey(db, false);
        if (key === null) return null;
        for (const { sealed } of found) {
          const value = await unseal(key, sealed);
          if (value !== null) return value;
        }
        return null;
      });
    },

    async persistenceOf(name) {
      secretName(name);
      const db = await ready();
      return reading(async () => (await copies(db, name))[0]?.persistence ?? null);
    },

    /**
     * Keep `value` one way only. The new copy is written first, then a copy kept the other way
     * removed; when that fails, the new copy is taken back and the error says `unchanged`. Only
     * when taking it back fails too does it say `partial`: both copies are then kept, and the
     * new one, written later, is the one read.
     */
    async set(name, value, persistence: SecretPersistence) {
      secretName(name);
      const db = await ready();
      const sessionKey = SESSION_SECRET + name;
      let inSession: string | null;
      let remembered: Sealed | null;
      let sealed: Sealed;
      try {
        inSession = session!.getItem(sessionKey);
        remembered = await rememberedCopy(db, name);
        const other = persistence === "session" ? remembered : sessionCopy(name);
        sealed = await seal((await sealingKey(db, true))!, value, other);
      } catch {
        throw failed("unchanged", "Sealing a secret in this browser failed; nothing was changed");
      }

      if (persistence === "session") {
        try {
          session!.setItem(sessionKey, JSON.stringify(sealed));
        } catch {
          throw failed("unchanged", "Keeping a secret for this session failed; nothing was changed");
        }
        if (remembered === null) return;
        try {
          await deleteRemembered(db, name);
        } catch {
          try {
            if (inSession === null) session!.removeItem(sessionKey);
            else session!.setItem(sessionKey, inSession);
          } catch {
            throw failed(
              "partial",
              "The secret is kept for this session and read from there, but its remembered " +
                "copy could not be removed and is still kept",
            );
          }
          throw failed(
            "unchanged",
            "Its remembered copy could not be removed, so the secret was not moved to this " +
              "session; nothing was changed",
          );
        }
        return;
      }

      try {
        await putRemembered(db, name, sealed);
      } catch {
        throw failed("unchanged", "Remembering a secret in this browser failed; nothing was changed");
      }
      if (inSession === null) return;
      try {
        session!.removeItem(sessionKey);
      } catch {
        try {
          if (remembered === null) await deleteRemembered(db, name);
          else await putRemembered(db, name, remembered);
        } catch {
          throw failed(
            "partial",
            "The secret is remembered and read from there, but its copy for this session could " +
              "not be removed and is still kept",
          );
        }
        throw failed(
          "unchanged",
          "Its copy for this session could not be removed, so the secret was not remembered; " +
            "nothing was changed",
        );
      }
    },

    /** Remove both copies. When one is removed and the other cannot be, the error says which
     * stays (`partial`); when none could be, `unchanged`. */
    async delete(name) {
      secretName(name);
      const db = await ready();
      let removedSession = false;
      try {
        if (session!.getItem(SESSION_SECRET + name) !== null) {
          session!.removeItem(SESSION_SECRET + name);
          removedSession = true;
        }
      } catch {
        throw failed("unchanged", "Removing a secret's copy for this session failed; nothing was changed");
      }
      try {
        await deleteRemembered(db, name);
      } catch {
        throw removedSession
          ? failed(
              "partial",
              "The secret's copy for this session was removed; its remembered copy could not be and is still kept",
            )
          : failed("unchanged", "Removing a remembered secret failed; nothing was changed");
      }
    },

    async names() {
      const db = await ready();
      return reading(async () => {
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

    async close() {
      closed = true;
      // The connection closes once its transactions under way complete.
      const db = await opened?.catch(() => undefined);
      opened = undefined;
      db?.close();
    },
  };
}
