/**
 * How the Keychain store calls expo-secure-store, against a stand-in of it: which accessibility
 * and service every item gets, the order of the index and the secret, and how failures are
 * reported. This is not the Keychain itself: that is checked on a device (plan §13.14).
 */
import { describe, expect, it } from "@jest/globals";
import type { SecureStoreOptions } from "expo-secure-store";

import {
  keychainSecretStore,
  type SecureStoreModule,
} from "../../src/platform/storage/keychain-secret-store";
import { runtimeLock } from "../../src/platform/storage/lock";
import { StorageError } from "../../src/platform/storage/types";
import { DeviceToken } from "../../src/protocol";
import { HostRegistry } from "../../src/services/hosts/host-registry";
import { MemoryRecords } from "../support/stores";

const SECRET = "synthetic-device-token-0123456789-abcdef";
const THIS_DEVICE_ONLY = 4 as SecureStoreModule["AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY"];

function standIn() {
  const items = new Map<string, string>();
  const calls: { call: string; key: string; options: SecureStoreOptions | undefined }[] = [];
  let failing: string | null = null;
  const fail = (call: string) => {
    if (failing === call) {
      failing = null;
      throw new Error(`Keychain error for ${SECRET}`); // A platform error may quote anything.
    }
  };
  const module: SecureStoreModule = {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: THIS_DEVICE_ONLY,
    async getItemAsync(key, options) {
      calls.push({ call: "get", key, options });
      fail("get");
      return items.get(key) ?? null;
    },
    async setItemAsync(key, value, options) {
      calls.push({ call: "set", key, options });
      fail("set");
      items.set(key, value);
    },
    async deleteItemAsync(key, options) {
      calls.push({ call: "delete", key, options });
      fail("delete");
      items.delete(key);
    },
  };
  return { module, items, calls, failNext: (call: string) => (failing = call) };
}

describe("the Keychain store", () => {
  it("keeps every item after first unlock, on this device only, under the App's service", async () => {
    const keychain = standIn();
    const store = keychainSecretStore(keychain.module);
    await store.set("alphaavatar.token.h1", SECRET, "session");
    await store.get("alphaavatar.token.h1");
    await store.delete("alphaavatar.token.h1");

    expect(keychain.calls.length).toBeGreaterThan(0);
    for (const { options } of keychain.calls) {
      expect(options).toEqual({
        keychainService: "alphaavatar",
        keychainAccessible: THIS_DEVICE_ONLY,
      });
    }
  });

  it("keeps every secret remembered: the Keychain has no browser session", async () => {
    const store = keychainSecretStore(standIn().module);
    expect(store.persistences).toEqual(["remembered"]);
    await store.set("alphaavatar.token.h1", SECRET, "session");
    expect(await store.persistenceOf("alphaavatar.token.h1")).toBe("remembered");
  });

  it("lists a secret before writing it and after removing it, so its list holds them all", async () => {
    const keychain = standIn();
    const store = keychainSecretStore(keychain.module);
    await store.set("alphaavatar.token.h1", SECRET, "remembered");
    await store.delete("alphaavatar.token.h1");

    const writes = keychain.calls.filter((call) => call.call !== "get").map((call) => `${call.call} ${call.key}`);
    expect(writes).toEqual([
      "set alphaavatar.secrets.index",
      "set alphaavatar.token.h1",
      "delete alphaavatar.token.h1",
      "set alphaavatar.secrets.index",
    ]);
    expect(await store.names()).toEqual([]);
  });

  it("keeps its list whole under concurrent writes", async () => {
    const keychain = standIn();
    const store = keychainSecretStore(keychain.module);
    await Promise.all(
      ["a", "b", "c", "d"].map((name) => store.set(`alphaavatar.token.${name}`, SECRET, "remembered")),
    );

    expect(await store.names()).toEqual([
      "alphaavatar.token.a",
      "alphaavatar.token.b",
      "alphaavatar.token.c",
      "alphaavatar.token.d",
    ]);
  });

  it("reports a failure as storage's, never with what the platform's error quoted", async () => {
    const keychain = standIn();
    const store = keychainSecretStore(keychain.module);
    keychain.failNext("set");
    const error = await store.set("alphaavatar.token.h1", SECRET, "remembered").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StorageError);
    // One SecItemAdd or SecItemUpdate: a failed write changed nothing.
    expect(error).toMatchObject({ failure: "write_failed", outcome: "unchanged" });
    expect((error as Error).message).not.toContain(SECRET);
    expect(keychain.items.has("alphaavatar.token.h1")).toBe(false);
  });

  it("says a failed delete may or may not have removed the secret: it deletes three aliases", async () => {
    const keychain = standIn();
    const store = keychainSecretStore(keychain.module);
    await store.set("alphaavatar.token.h1", SECRET, "remembered");
    keychain.failNext("delete");

    const error = await store.delete("alphaavatar.token.h1").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ failure: "write_failed", outcome: "unknown" });
  });

  it("reports a secret removed when only clearing its name from the list failed", async () => {
    const keychain = standIn();
    const store = keychainSecretStore(keychain.module);
    await store.set("alphaavatar.token.h1", SECRET, "remembered");
    keychain.failNext("set"); // The list's update, after the secret is gone.

    await store.delete("alphaavatar.token.h1");
    expect(await store.get("alphaavatar.token.h1")).toBeNull();
    expect(await store.persistenceOf("alphaavatar.token.h1")).toBeNull();
    // Still listed, which is allowed: the next clean-up removes the name.
    expect(await store.names()).toEqual(["alphaavatar.token.h1"]);
    await store.delete("alphaavatar.token.h1");
    expect(await store.names()).toEqual([]);
  });

  it("lets the registry forget a Host whose token went though its name stayed listed", async () => {
    const keychain = standIn();
    const records = new MemoryRecords();
    const secrets = keychainSecretStore(keychain.module);
    let ids = 0;
    const open = () =>
      new HostRegistry({ records, secrets, newId: () => `id-${(ids += 1)}`, lock: runtimeLock("keychain") });
    const hosts = open();
    await hosts.load();
    const host = await hosts.confirmTarget({
      address: "http://127.0.0.1:8091",
      record: null,
      name: "Mac",
      hostId: "a".repeat(32),
      fingerprint: "F",
      trust: { kind: "loopback", spki: null },
    });
    await hosts.storeToken(host.id, {
      token: new DeviceToken(SECRET),
      deviceId: "device-1",
      scopes: ["manage"],
      hostId: "a".repeat(32),
      address: "http://127.0.0.1:8091",
      pin: null,
      persistence: "remembered",
    });
    keychain.failNext("set"); // Clearing the token's name from the list, once it is removed.

    await hosts.forget(host.id);
    expect(hosts.snapshot().hosts).toEqual([]);
    expect([...keychain.items.keys()]).toEqual(["alphaavatar.secrets.index"]);

    await open().load(); // Its clean-up removes the name left listed.
    expect(await secrets.names()).toEqual([]);
  });
});
