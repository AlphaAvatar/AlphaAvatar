/**
 * The Web secret store against IndexedDB (fake-indexeddb, as a browser behaves) and real
 * WebCrypto (Node's): secrets sealed, keys non-extractable, a session's secrets ending with it,
 * remembered ones only when asked, and no weaker store when a secure one is missing. Every
 * secret here is synthetic.
 */
import { describe, expect, it } from "@jest/globals";
import { IDBFactory } from "fake-indexeddb";

import { StorageError } from "../../src/platform/storage/types";
import { webSecretStore, type WebSecretStoreSources } from "../../src/platform/storage/web-secret-store";

const SECRET = "synthetic-device-token-0123456789-abcdef";

/** sessionStorage as a browser tab has it: strings under keys, for one session. */
class SessionStorage implements Storage {
  readonly #values = new Map<string, string>();

  get length() {
    return this.#values.size;
  }

  clear() {
    this.#values.clear();
  }

  getItem(key: string) {
    return this.#values.get(key) ?? null;
  }

  key(index: number) {
    return [...this.#values.keys()][index] ?? null;
  }

  removeItem(key: string) {
    this.#values.delete(key);
  }

  setItem(key: string, value: string) {
    this.#values.set(key, String(value));
  }

  values(): string[] {
    return [...this.#values.values()];
  }
}

/** A browser: one IndexedDB, one session at a time. */
function browser() {
  const indexedDB = new IDBFactory();
  let session = new SessionStorage();
  let now = Date.parse("2026-11-30T12:00:00Z");
  const sources = (): WebSecretStoreSources => ({
    indexedDB,
    crypto: globalThis.crypto,
    sessionStorage: session,
    now: () => now,
  });
  return {
    indexedDB,
    get session() {
      return session;
    },
    /** The store as a page opens it, in the current session. */
    open: () => webSecretStore(sources()),
    /** The browser closed and opened again: sessionStorage starts empty. */
    newSession: () => {
      session = new SessionStorage();
    },
    later: (ms: number) => {
      now += ms;
    },
  };
}

/** Everything the browser's secret database holds, as stored. */
async function database(indexedDB: IDBFactory): Promise<{ keys: unknown[]; secrets: unknown[] }> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("alphaavatar-secrets", 1);
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  const all = (store: string) =>
    new Promise<unknown[]>((resolve, reject) => {
      const reading = db.transaction(store).objectStore(store).getAll();
      reading.onsuccess = () => resolve(reading.result);
      reading.onerror = () => reject(reading.error);
    });
  const found = { keys: await all("keys"), secrets: await all("secrets") };
  db.close();
  return found;
}

function holds(value: unknown, secret: string): boolean {
  const text = JSON.stringify(value, (_key, item: unknown) =>
    item instanceof ArrayBuffer || ArrayBuffer.isView(item)
      ? Buffer.from(item as ArrayBuffer).toString("utf8")
      : item,
  );
  return text.includes(secret) || text.includes(Buffer.from(secret).toString("base64"));
}

async function failure(call: Promise<unknown>): Promise<StorageError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof StorageError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe("a secret kept for the session (the default)", () => {
  it("is sealed in sessionStorage, nowhere in plain text, and read back", async () => {
    const page = browser();
    const store = page.open();
    await store.set("alphaavatar.token.h1", SECRET, "session");

    expect(await store.get("alphaavatar.token.h1")).toBe(SECRET);
    expect(await store.persistenceOf("alphaavatar.token.h1")).toBe("session");
    expect(page.session.values().some((value) => holds(value, SECRET))).toBe(false);
    const stored = await database(page.indexedDB);
    expect(stored.secrets).toEqual([]);
    expect(holds(stored, SECRET)).toBe(false);
  });

  it("outlives a reload of the page, not the browser session", async () => {
    const page = browser();
    await page.open().set("alphaavatar.token.h1", SECRET, "session");

    expect(await page.open().get("alphaavatar.token.h1")).toBe(SECRET);

    page.newSession();
    const next = page.open();
    expect(await next.get("alphaavatar.token.h1")).toBeNull();
    expect(await next.names()).toEqual([]);
  });
});

describe("a secret remembered (the user's choice)", () => {
  it("is sealed in IndexedDB under a key that cannot be exported, and outlives the session", async () => {
    const page = browser();
    await page.open().set("alphaavatar.token.h1", SECRET, "remembered");
    page.newSession();
    const next = page.open();

    expect(await next.get("alphaavatar.token.h1")).toBe(SECRET);
    expect(await next.persistenceOf("alphaavatar.token.h1")).toBe("remembered");

    const stored = await database(page.indexedDB);
    expect(holds(stored, SECRET)).toBe(false);
    for (const { key } of stored.keys as { key: CryptoKey }[]) {
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("raw", key)).rejects.toBeDefined();
    }
  });

  it("moves between the two ways when asked, never kept both", async () => {
    const page = browser();
    const store = page.open();
    await store.set("alphaavatar.token.h1", SECRET, "remembered");
    await store.set("alphaavatar.token.h1", SECRET, "session");

    expect((await database(page.indexedDB)).secrets).toEqual([]);
    await store.set("alphaavatar.token.h1", SECRET, "remembered");
    expect(page.session.values().filter((value) => value.includes('"iv"'))).toEqual([]);
    expect(await store.persistenceOf("alphaavatar.token.h1")).toBe("remembered");
  });
});

describe("the store", () => {
  it("deletes both ways and lists what it holds", async () => {
    const page = browser();
    const store = page.open();
    await store.set("alphaavatar.token.a", SECRET, "session");
    await store.set("alphaavatar.token.b", SECRET, "remembered");

    expect(await store.names()).toEqual(["alphaavatar.token.a", "alphaavatar.token.b"]);
    await store.delete("alphaavatar.token.a");
    await store.delete("alphaavatar.token.b");
    expect(await store.names()).toEqual([]);
    expect(await store.get("alphaavatar.token.b")).toBeNull();
  });

  it("reads a sealed secret that was changed as no secret", async () => {
    const page = browser();
    const store = page.open();
    await store.set("alphaavatar.token.h1", SECRET, "session");
    const key = "alphaavatar.secret.alphaavatar.token.h1";
    const sealed = JSON.parse(page.session.getItem(key)!) as { iv: string; data: string };
    page.session.setItem(key, JSON.stringify({ ...sealed, data: Buffer.from("changed").toString("base64") }));

    expect(await store.get("alphaavatar.token.h1")).toBeNull();
  });

  it("removes keys of sessions long over, keeping the current one's", async () => {
    const page = browser();
    await page.open().set("alphaavatar.token.old", SECRET, "session");
    page.newSession();
    page.later(8 * 24 * 60 * 60 * 1000);
    const next = page.open();
    await next.set("alphaavatar.token.new", SECRET, "session");

    expect((await database(page.indexedDB)).keys).toHaveLength(1);
    expect(await next.get("alphaavatar.token.new")).toBe(SECRET);
  });

  it("refuses names that are not plain", async () => {
    const store = browser().open();
    await expect(store.set("../escape", SECRET, "session")).rejects.toThrow(RangeError);
  });
});

describe("a browser context without a secure store", () => {
  it.each([
    ["no IndexedDB", { indexedDB: undefined }],
    ["no WebCrypto", { crypto: {} as Crypto }],
    ["no sessionStorage", { sessionStorage: undefined }],
  ])("with %s keeps nothing, and nothing a weaker way", async (_label, missing) => {
    const session = new SessionStorage();
    const store = webSecretStore({
      indexedDB: new IDBFactory(),
      crypto: globalThis.crypto,
      sessionStorage: session,
      ...missing,
    });

    const error = await failure(store.set("alphaavatar.token.h1", SECRET, "session"));
    expect(error.failure).toBe("unavailable");
    expect(error.message).not.toContain(SECRET);
    expect(session.values()).toEqual([]);
    expect((await failure(store.get("alphaavatar.token.h1"))).failure).toBe("unavailable");
  });
});
