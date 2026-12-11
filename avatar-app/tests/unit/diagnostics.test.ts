/** Diagnostics on demand on iOS (src/platform/environment/diagnostics.native.ts; review of
 * 5735bf2d): on only in a build made for them, each line led by the wall clock (ms since the
 * epoch), the time base the native code, the CI and the Host share. */
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import type { Diagnostics } from "../../src/platform/environment";

function made(module: object | null): Diagnostics | null {
  jest.doMock("../../modules/alphaavatar-transport", () => ({ nativeTransportModule: () => module }));
  let diagnostics: Diagnostics | null = null;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    diagnostics = (require("../../src/platform/environment") as typeof import("../../src/platform/environment")).diagnostics();
  });
  return diagnostics;
}

afterEach(() => {
  jest.dontMock("../../modules/alphaavatar-transport");
});

describe("diagnostics on iOS", () => {
  it("in a build made for them: each line to the native module, led by the wall clock and `js`; an attempt's name found by its signal", () => {
    const given: string[] = [];
    const diagnostics = made({ diagnosing: () => true, diagnose: (line: string) => void given.push(line) })!;
    const before = Date.now();
    diagnostics.note("probe p1.0.0 start");
    const after = Date.now();
    const [line] = given;
    const at = Number(/^at=(\d+) js probe p1\.0\.0 start$/.exec(line!)?.[1]);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(after);

    const signal = new AbortController().signal;
    diagnostics.name(signal, "p1.0.0");
    expect(diagnostics.traceOf(signal)).toBe("p1.0.0");
    expect(diagnostics.traceOf(new AbortController().signal)).toBeUndefined();
    expect(diagnostics.traceOf(undefined)).toBeUndefined();
  });

  it("in any other build, or without the module (Expo Go): none", () => {
    expect(made({ diagnosing: () => false, diagnose: () => undefined })).toBeNull();
    expect(made({})).toBeNull();
    expect(made(null)).toBeNull();
  });
});
