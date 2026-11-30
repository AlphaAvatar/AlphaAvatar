/**
 * The Web secret store against IndexedDB (fake-indexeddb, as a browser behaves) and real
 * WebCrypto (Node's): secrets sealed under one non-extractable key, made once even when tabs
 * race for it; a session's secrets ending with it; remembered ones only when asked; failures
 * in the middle of an operation that leave what they say; and no weaker store when a secure
 * one is missing. Every secret here is synthetic.
 */
import { describe, expect, it } from "@jest/globals";
import { IDBFactory } from "fake-indexeddb";

import { StorageError } from "../../src/platform/storage/types";
import { webSecretStore, type WebSecretStoreSources } from "../../src/platform/storage/web-secret-store";

const SECRET = "synthetic-device-token-0123456789-abcdef";
const OLD = "synthetic-older-device-token-0123456789";
const NEW = "synthetic-newer-device-token-0123456789";
const NAME = "alphaavatar.token.h1.g1";

/** sessionStorage as a browser tab has it: strings under keys, for one session. Its next
 * `setItem` or `removeItem` can be made to fail, as a full or broken storage does. */
class SessionStorage implements Storage {
  readonly #values = new Map<string, string>();
  readonly #failing = new Map<"setItem" | "removeItem", number>();

  get length() {
    return this.#values.size;
  }

  failNext(call: "setItem" | "removeItem", times = 1) {
    this.#failing.set(call, times);
  }

  #fail(call: "setItem" | "removeItem") {
    const left = this.#failing.get(call) ?? 0;
    if (left === 0) return;
    this.#failing.set(call, left - 1);
    throw new DOMException("Synthetic storage failure", "QuotaExceededError");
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
    this.#fail("removeItem");
    this.#values.delete(key);
  }

  setItem(key: string, value: string) {
    this.#fail("setItem");
    this.#values.set(key, String(value));
  }

  values(): string[] {
    return [...this.#values.values()];
  }
}

/**
 * The browser's IndexedDB, whose writes to the secrets can be aborted after their request is
 * made: the transaction ends, and nothing of it is written, as when a browser aborts one
 * (storage full, the page closing). After `skip` writes that pass, the next `times` abort.
 */
function faultyIndexedDB(indexedDB: IDBFactory) {
  let skips = 0;
  let aborts = 0;
  const factory = {
    open(name: string, version?: number) {
      const opening = indexedDB.open(name, version);
      opening.addEventListener("success", () => {
        const db = opening.result;
        const transaction = db.transaction.bind(db);
        db.transaction = ((stores: string | string[], mode?: IDBTransactionMode) => {
          const made = transaction(stores, mode);
          if (mode === "readwrite" && stores === "secrets" && aborts > 0) {
            if (skips > 0) skips -= 1;
            else {
              aborts -= 1;
              queueMicrotask(() => made.abort());
            }
          }
          return made;
        }) as IDBDatabase["transaction"];
      });
      return opening;
    },
  } as unknown as IDBFactory;
  return {
    factory,
    abortNextWrites: (times = 1, skip = 0) => {
      aborts += times;
      skips += skip;
    },
  };
}

/** A browser: one IndexedDB, and tabs, each with its own sessionStorage. */
function browser() {
  const indexedDB = new IDBFactory();
  const faulty = faultyIndexedDB(indexedDB);
  let now = Date.parse("2026-11-30T12:00:00Z");
  const tab = (session = new SessionStorage()) => {
    const sources: WebSecretStoreSources = {
      indexedDB: faulty.factory,
      crypto: globalThis.crypto,
      sessionStorage: session,
      now: () => now,
    };
    return { session, store: webSecretStore(sources), reload: () => webSecretStore(sources) };
  };
  return {
    indexedDB,
    tab,
    abortNextWrites: faulty.abortNextWrites,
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

function sealedInSession(session: SessionStorage): string[] {
  return session.values().filter((value) => value.includes('"iv"'));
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
    const { session, store } = page.tab();
    await store.set(NAME, SECRET, "session");

    expect(await store.get(NAME)).toBe(SECRET);
    expect(await store.persistenceOf(NAME)).toBe("session");
    expect(session.values().some((value) => holds(value, SECRET))).toBe(false);
    const stored = await database(page.indexedDB);
    expect(stored.secrets).toEqual([]);
    expect(holds(stored, SECRET)).toBe(false);
  });

  it("outlives a reload of the page, not the browser session", async () => {
    const page = browser();
    const tab = page.tab();
    await tab.store.set(NAME, SECRET, "session");

    expect(await tab.reload().get(NAME)).toBe(SECRET);

    const next = page.tab().store; // A new session: its sessionStorage starts empty.
    expect(await next.get(NAME)).toBeNull();
    expect(await next.names()).toEqual([]);
  });

  it("stays readable in a tab open for days, whatever other tabs open meanwhile", async () => {
    const page = browser();
    const old = page.tab();
    await old.store.set(NAME, SECRET, "session");
    page.later(8 * 24 * 60 * 60 * 1000);
    const fresh = page.tab();
    await fresh.store.set("alphaavatar.token.h2.g1", OLD, "session");
    await fresh.store.set("alphaavatar.token.h3.g1", NEW, "remembered");

    expect(await old.store.get(NAME)).toBe(SECRET);
    expect(await old.reload().get(NAME)).toBe(SECRET);
    expect((await database(page.indexedDB)).keys).toHaveLength(1);
  });
});

describe("a secret remembered (the user's choice)", () => {
  it("is sealed in IndexedDB under a key that cannot be exported, and outlives the session", async () => {
    const page = browser();
    await page.tab().store.set(NAME, SECRET, "remembered");
    const next = page.tab().store;

    expect(await next.get(NAME)).toBe(SECRET);
    expect(await next.persistenceOf(NAME)).toBe("remembered");

    const stored = await database(page.indexedDB);
    expect(holds(stored, SECRET)).toBe(false);
    expect(stored.keys).toHaveLength(1);
    for (const { key } of stored.keys as { key: CryptoKey }[]) {
      expect(key.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("raw", key)).rejects.toBeDefined();
    }
  });

  it("moves between the two ways when asked, never kept both", async () => {
    const page = browser();
    const { session, store } = page.tab();
    await store.set(NAME, SECRET, "remembered");
    await store.set(NAME, SECRET, "session");

    expect((await database(page.indexedDB)).secrets).toEqual([]);
    await store.set(NAME, SECRET, "remembered");
    expect(sealedInSession(session)).toEqual([]);
    expect(await store.persistenceOf(NAME)).toBe("remembered");
  });
});

describe("one sealing key", () => {
  it("is made once when two tabs save their first secrets at the same moment", async () => {
    const page = browser();
    const [first, second] = [page.tab(), page.tab()];
    await Promise.all([
      first.store.set("alphaavatar.token.h1.g1", OLD, "remembered"),
      second.store.set("alphaavatar.token.h2.g1", NEW, "remembered"),
    ]);

    const reader = page.tab().store;
    expect(await reader.get("alphaavatar.token.h1.g1")).toBe(OLD);
    expect(await reader.get("alphaavatar.token.h2.g1")).toBe(NEW);
    expect(await first.store.get("alphaavatar.token.h2.g1")).toBe(NEW);
    expect((await database(page.indexedDB)).keys).toHaveLength(1);
  });

  it("serves secrets kept either way, and never goes away", async () => {
    const page = browser();
    const tab = page.tab();
    await tab.store.set("alphaavatar.token.a.g1", OLD, "session");
    await tab.store.set("alphaavatar.token.b.g1", NEW, "remembered");
    await tab.store.delete("alphaavatar.token.a.g1");
    await tab.store.delete("alphaavatar.token.b.g1");

    expect((await database(page.indexedDB)).keys).toHaveLength(1);
  });
});

describe("a move between the two ways that fails in the middle", () => {
  it("from remembered to session: the remembered copy cannot go, so the move is taken back", async () => {
    const page = browser();
    const tab = page.tab();
    await tab.store.set(NAME, OLD, "remembered");
    page.abortNextWrites(); // Removing the remembered copy.

    const error = await failure(tab.store.set(NAME, NEW, "session"));
    expect(error).toMatchObject({ failure: "write_failed", outcome: "unchanged" });
    expect(error.message).toMatch(/nothing was changed/);
    for (const store of [tab.store, tab.reload()]) {
      expect(await store.get(NAME)).toBe(OLD);
      expect(await store.persistenceOf(NAME)).toBe("remembered");
    }
    expect(sealedInSession(tab.session)).toEqual([]);
  });

  it("from remembered to session: taking it back fails too, so both are kept, the new one read", async () => {
    const page = browser();
    const tab = page.tab();
    await tab.store.set(NAME, OLD, "remembered");
    page.abortNextWrites();
    tab.session.failNext("removeItem"); // Taking the session copy back.

    const error = await failure(tab.store.set(NAME, NEW, "session"));
    expect(error.outcome).toBe("partial");
    expect(error.message).toMatch(/kept for this session and read from there.*remembered copy.*still kept/);
    for (const store of [tab.store, tab.reload()]) {
      expect(await store.get(NAME)).toBe(NEW);
      expect(await store.persistenceOf(NAME)).toBe("session");
    }
    expect((await database(page.indexedDB)).secrets).toHaveLength(1);
    expect(error.message).not.toContain(NEW);
  });

  it("from session to remembered: the session copy cannot go, so the move is taken back", async () => {
    const page = browser();
    const tab = page.tab();
    await tab.store.set(NAME, OLD, "session");
    tab.session.failNext("removeItem");

    const error = await failure(tab.store.set(NAME, NEW, "remembered"));
    expect(error.outcome).toBe("unchanged");
    for (const store of [tab.store, tab.reload()]) {
      expect(await store.get(NAME)).toBe(OLD);
      expect(await store.persistenceOf(NAME)).toBe("session");
    }
    expect((await database(page.indexedDB)).secrets).toEqual([]);
  });

  it("from session to remembered: taking it back fails too, so both are kept, the new one read", async () => {
    const page = browser();
    const tab = page.tab();
    await tab.store.set(NAME, OLD, "session");
    tab.session.failNext("removeItem");
    page.abortNextWrites(1, 1); // Remembering passes; taking the remembered copy back aborts.

    const error = await failure(tab.store.set(NAME, NEW, "remembered"));
    expect(error.outcome).toBe("partial");
    expect(error.message).toMatch(/remembered and read from there.*session.*still kept/);
    for (const store of [tab.store, tab.reload()]) {
      expect(await store.get(NAME)).toBe(NEW);
      expect(await store.persistenceOf(NAME)).toBe("remembered");
    }
    expect(sealedInSession(tab.session)).toHaveLength(1);
  });
});

describe("the store", () => {
  it("deletes both ways and lists what it holds", async () => {
    const { store } = browser().tab();
    await store.set("alphaavatar.token.a.g1", SECRET, "session");
    await store.set("alphaavatar.token.b.g1", SECRET, "remembered");

    expect(await store.names()).toEqual(["alphaavatar.token.a.g1", "alphaavatar.token.b.g1"]);
    await store.delete("alphaavatar.token.a.g1");
    await store.delete("alphaavatar.token.b.g1");
    expect(await store.names()).toEqual([]);
    expect(await store.get("alphaavatar.token.b.g1")).toBeNull();
  });

  it("says a delete that could not reach the remembered copy changed nothing", async () => {
    const page = browser();
    const { store } = page.tab();
    await store.set(NAME, SECRET, "remembered");
    page.abortNextWrites();

    expect((await failure(store.delete(NAME))).outcome).toBe("unchanged");
    expect(await store.get(NAME)).toBe(SECRET);
  });

  it("reads a sealed secret that was changed as no secret", async () => {
    const { session, store } = browser().tab();
    await store.set(NAME, SECRET, "session");
    const key = `alphaavatar.secret.${NAME}`;
    const sealed = JSON.parse(session.getItem(key)!) as { iv: string; data: string };
    session.setItem(key, JSON.stringify({ ...sealed, data: Buffer.from("changed").toString("base64") }));

    expect(await store.get(NAME)).toBeNull();
  });

  it("refuses names that are not plain", async () => {
    const { store } = browser().tab();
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

    const error = await failure(store.set(NAME, SECRET, "session"));
    expect(error.failure).toBe("unavailable");
    expect(error.message).not.toContain(SECRET);
    expect(session.values()).toEqual([]);
    expect((await failure(store.get(NAME))).failure).toBe("unavailable");
  });
});
