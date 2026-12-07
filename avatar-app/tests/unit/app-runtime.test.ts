/**
 * The App's runtime across Fast Refresh: the module evaluated again finds the runtime in use;
 * one retired closes, and the next starts only after it (and every one before it) has closed;
 * a failed close is reported and does not keep the next from starting. The runtime and the
 * platform are stand-ins here: what is tested is the handing over.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { settle } from "../support/clock";

type AppRuntimeModule = typeof import("../../src/services/app-runtime");

interface Made {
  readonly after: Promise<unknown> | null;
  closes: number;
  finishClose: (error?: unknown) => void;
}

let made: Made[] = [];

/** The module, evaluated anew (as Fast Refresh evaluates it again). */
function evaluated(): AppRuntimeModule {
  let module: AppRuntimeModule | null = null;
  jest.isolateModules(() => {
    // A module evaluated anew in an isolated registry is required, not imported.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    module = require("../../src/services/app-runtime") as AppRuntimeModule;
  });
  return module!;
}

/** Whether `promise` has settled by now. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  await settle();
  return done;
}

beforeEach(() => {
  made = [];
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("alphaavatar.app.runtime")];
  jest.doMock("../../src/platform/environment/activity", () => ({ appActivity: () => ({}) }));
  jest.doMock("../../src/platform/http", () => ({ platformTransport: () => null }));
  jest.doMock("../../src/platform/crypto/random", () => ({ randomId: () => "id", randomKey: () => "key", sha256Hex: async () => "" }));
  jest.doMock("../../src/platform/storage", () => ({
    asyncStorageStore: () => ({}),
    createSecretStore: () => ({}),
    storageLock: () => ({}),
  }));
  jest.doMock("../../src/services/runtime", () => ({
    AppRuntime: class {
      readonly #made: Made;

      constructor(_platform: unknown, { after = null }: { after?: Promise<unknown> | null } = {}) {
        this.#made = { after, closes: 0, finishClose: () => undefined };
        made.push(this.#made);
      }

      close(): Promise<void> {
        this.#made.closes += 1;
        return new Promise<void>((resolve, reject) => {
          this.#made.finishClose = (error) => (error === undefined ? resolve() : reject(error));
        });
      }
    },
  }));
});

afterEach(() => {
  for (const name of ["platform/environment/activity", "platform/http", "platform/crypto/random", "platform/storage", "services/runtime"]) {
    jest.dontMock(`../../src/${name}`);
  }
  jest.restoreAllMocks();
});

describe("the App's runtime across Fast Refresh", () => {
  it("is one per JS runtime: the module evaluated again finds the one in use", () => {
    const first = evaluated().appRuntime();
    expect(evaluated().appRuntime()).toBe(first);
    expect(made).toHaveLength(1);
  });

  it("retired, closes; the next starts after it, and after every one retired before it", async () => {
    evaluated().appRuntime();
    evaluated().retireAppRuntime(); // Fast Refresh replaces the module: the first closes.
    evaluated().appRuntime(); // The module evaluated again makes the next.
    expect(made.map((runtime) => runtime.closes)).toEqual([1, 0]);
    const second = made[1]!;
    expect(await settled(second.after!)).toBe(false);

    evaluated().retireAppRuntime();
    evaluated().appRuntime();
    const third = made[2]!;
    made[1]!.finishClose(); // The second closed, the first not yet.
    expect(await settled(third.after!)).toBe(false);
    made[0]!.finishClose();
    expect(await settled(second.after!)).toBe(true);
    expect(await settled(third.after!)).toBe(true);
  });

  it("reports a retired runtime's failed close, and does not keep the next from starting", async () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    evaluated().appRuntime();
    evaluated().retireAppRuntime();
    evaluated().appRuntime();
    made[0]!.finishClose(new Error("synthetic close failure"));

    expect(await settled(made[1]!.after!)).toBe(true);
    await expect(made[1]!.after).resolves.toBeUndefined();
    expect(warned).toHaveBeenCalledWith(expect.stringContaining("did not close cleanly"), expect.any(Error));
  });

  it("retiring with no runtime in use does nothing", () => {
    evaluated().retireAppRuntime();
    expect(made).toEqual([]);
  });
});
