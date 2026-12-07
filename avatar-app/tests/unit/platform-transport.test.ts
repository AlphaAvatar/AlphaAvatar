/** The Host transport each platform gets; the App project resolves platform files as iOS does. */
import { describe, expect, it, jest } from "@jest/globals";

type PlatformTransport = typeof import("../../src/platform/http/platform-transport");

/** platformTransport, from the module evaluated anew (as Fast Refresh would evaluate it). */
function evaluated(): PlatformTransport["platformTransport"] {
  let made: PlatformTransport["platformTransport"] | null = null;
  jest.isolateModules(() => {
    // A module evaluated anew in an isolated registry is required, not imported.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    made = (require("../../src/platform/http/platform-transport") as PlatformTransport).platformTransport;
  });
  return made!;
}

describe("on iOS", () => {
  it("a build without the App's native module (Expo Go, this test) has no Host transport, and does not fail", () => {
    expect(evaluated()()).toBeNull();
  });

  it("each transport is an owner of its own, under the one code of its JS runtime; a reload makes another", () => {
    const opened: [string, string][] = [];
    let ids = 0;
    // expo-crypto's stand-in in tests answers one UUID: a counter tells the calls apart here.
    jest.doMock("../../src/platform/crypto/random", () => ({ randomId: () => `id-${(ids += 1)}` }));
    jest.doMock("../../modules/alphaavatar-transport", () => ({
      nativeTransportModule: () => ({
        open: (runtime: string, owner: string) => void opened.push([runtime, owner]),
        send: async () => ({ ok: false, status: 0, text: "", tls: null, spki: null, failure: "network", message: "Synthetic" }),
        cancel: () => undefined,
        close: async () => undefined,
      }),
    }));
    try {
      [0, 1, 2].forEach(() => evaluated()()!.open());
      // A reload: a new global object, without the code the last runtime kept on its own.
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("alphaavatar.transport.runtime")];
      evaluated()()!.open();
    } finally {
      jest.dontMock("../../src/platform/crypto/random");
      jest.dontMock("../../modules/alphaavatar-transport");
    }

    const runtimes = opened.map(([runtime]) => runtime);
    expect(new Set(runtimes.slice(0, 3)).size).toBe(1);
    expect(runtimes[3]).not.toBe(runtimes[0]);
    expect(new Set(opened.map(([, owner]) => owner)).size).toBe(4);
  });
});
