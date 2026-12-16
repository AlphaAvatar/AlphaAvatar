import { platformCrypto, randomId, randomKey, sha256Hex } from "../platform/crypto";
import { platformLocalHost } from "../platform/desktop";
import { appActivity, clientKind, diagnostics, pageOrigin } from "../platform/environment";
import { platformTransport } from "../platform/http";
import { deviceNetwork, localNetworkOf, nearbyOf } from "../platform/network";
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
    network: deviceNetwork(),
    newId: randomId,
    newKey: randomKey,
    sha256: sha256Hex,
    crypto: platformCrypto(),
    pageOrigin: pageOrigin(),
    localHost: platformLocalHost(),
    client: clientKind(),
    localNetwork: localNetworkOf(),
    nearby: nearbyOf(),
    diagnostics: diagnostics(),
  };
}

const GENERATIONS = Symbol.for("alphaavatar.app.runtime");

/**
 * The runtime in use, and the close of those it replaced: on the global object, so that this
 * module evaluated again (Fast Refresh) finds them. A reload, a new global object, starts afresh.
 */
interface Generations {
  current: AppRuntime | null;
  closing: Promise<void>;
}

const generations = ((globalThis as Record<symbol, unknown>)[GENERATIONS] ??= {
  current: null,
  closing: Promise.resolve(),
}) as Generations;

/**
 * The App's runtime over this platform: one per JS runtime, made on first use (the root
 * layout's). It lives as long as its JS runtime: no screen, and no provider, closes it. One made
 * after another was retired starts once every runtime before it has closed.
 */
export function appRuntime(): AppRuntime {
  generations.current ??= new AppRuntime(platformResources(), { after: generations.closing });
  return generations.current;
}

/**
 * Retire the runtime in use, as Fast Refresh replaces this module: it closes, and the next waits
 * for that close (and those before it). A close that fails is reported here, in development's
 * console; the next starts all the same, over resources of its own.
 */
export function retireAppRuntime(): void {
  const retired = generations.current;
  if (retired === null) return;
  generations.current = null;
  const closed = retired.close().catch((error: unknown) => {
    console.warn("The App's runtime that Fast Refresh replaced did not close cleanly", error);
  });
  generations.closing = Promise.all([generations.closing, closed]).then(() => undefined);
}

// Metro's module object: Fast Refresh replacing this module in development retires its runtime.
// A reload ends the JS runtime, and the native module reclaims what it left
// (modules/alphaavatar-transport).
declare const module: { hot?: { dispose(callback: () => void): void } } | undefined;
if (typeof module !== "undefined") module.hot?.dispose(retireAppRuntime);
