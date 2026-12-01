import { appActivity } from "../platform/activity";
import { platformTransport } from "../platform/http";
import { randomId, randomKey, sha256Hex } from "../platform/random";
import { asyncStorageStore, createSecretStore, storageLock } from "../platform/storage";
import { AppRuntime, type AppPlatform } from "./runtime";

/** This platform's resources, made with nothing opened yet: the runtime opens them. */
function platformResources(): AppPlatform {
  return {
    records: asyncStorageStore(),
    secrets: createSecretStore(),
    lock: storageLock("alphaavatar.hosts"),
    transport: platformTransport(),
    activity: appActivity(),
    newId: randomId,
    newKey: randomKey,
    sha256: sha256Hex,
  };
}

let current: AppRuntime | null = null;

/**
 * The App's runtime over this platform: one per JS runtime, made on first use (the root
 * layout's). It lives as long as its JS runtime: no screen, and no provider, closes it.
 */
export function appRuntime(): AppRuntime {
  current ??= new AppRuntime(platformResources());
  return current;
}

// Metro's module object: when Fast Refresh replaces this module in development, the runtime it
// made closes before the next is made. A reload ends the JS runtime, and the native module
// reclaims what it left (modules/alphaavatar-transport).
declare const module: { hot?: { dispose(callback: () => void): void } } | undefined;
if (typeof module !== "undefined") {
  module.hot?.dispose(() => {
    void current?.close().catch(() => undefined);
    current = null;
  });
}
