/** iOS's Local Network setting as the App reads it (src/platform/network/local-network.native.ts),
 * over a stand-in for the native module's connections (TN3179; review of 151bfd27). */
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import type { LocalNetwork } from "../../src/platform/network";

interface Native {
  readonly checked: [string, number, number][];
  readonly watched: { id: string; host: string; port: number; answer: (said: string) => void }[];
  readonly ended: string[];
}

/** The App's reader over a native module whose check says `said`; watches answer when told. */
function reader(said: (host: string) => Promise<string>, module: "full" | "none" = "full"): { local: LocalNetwork | null; native: Native } {
  const native: Native = { checked: [], watched: [], ended: [] };
  jest.doMock("../../modules/alphaavatar-transport", () => ({
    nativeTransportModule: () =>
      module === "none"
        ? null
        : {
            localNetwork: (host: string, port: number, timeoutMs: number) => (native.checked.push([host, port, timeoutMs]), said(host)),
            watchLocalNetwork: (id: string, host: string, port: number) => new Promise<string>((answer) => native.watched.push({ id, host, port, answer })),
            endLocalNetwork: (id: string) => {
              native.ended.push(id);
              native.watched.find((watch) => watch.id === id)?.answer("ended");
            },
          },
  }));
  let local: LocalNetwork | null = null;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    local = (require("../../src/platform/network") as typeof import("../../src/platform/network")).localNetworkOf();
  });
  return { local, native };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

afterEach(() => {
  jest.dontMock("../../modules/alphaavatar-transport");
});

describe("iOS's Local Network setting, as its connections find it", () => {
  it("checks the address's host and port (its scheme's port when none), within a deadline; says only what iOS says", async () => {
    const answers: Record<string, string> = { "192.168.1.20": "blocked", "192.168.1.21": "allowed", "fe80::1": "sideways" };
    const { local, native } = reader(async (host) => answers[host] ?? "unknown");
    expect(await local!.check("https://192.168.1.20:8091")).toBe("blocked");
    expect(await local!.check("https://192.168.1.21")).toBe("allowed");
    expect(await local!.check("http://[fe80::1]")).toBe("unknown"); // Not a word it knows
    expect(await local!.check("not a URL")).toBe("unknown");
    expect(native.checked).toEqual([
      ["192.168.1.20", 8091, 3000],
      ["192.168.1.21", 443, 3000],
      ["fe80::1", 80, 3000],
    ]);
  });

  it("the module failing to say: unknown", async () => {
    const { local } = reader(() => Promise.reject(new Error("gone")));
    expect(await local!.check("https://192.168.1.20:8091")).toBe("unknown");
  });

  it("a watch answers allowed once iOS lets the connection through; never after it was stopped; stopping ends the native watch once", async () => {
    const { local, native } = reader(async () => "blocked");
    const allowed = jest.fn();
    local!.watch("https://192.168.1.20:8091", allowed);
    expect(native.watched).toMatchObject([{ host: "192.168.1.20", port: 8091 }]);
    native.watched[0]!.answer("allowed");
    await settle();
    expect(allowed).toHaveBeenCalledTimes(1);

    const late = jest.fn();
    const stop = local!.watch("https://192.168.1.20:8091", late);
    const { id } = native.watched[1]!;
    expect(id).not.toBe(native.watched[0]!.id); // Each watch its own
    stop();
    stop();
    expect(native.ended).toEqual([id]);
    native.watched[1]!.answer("allowed"); // Late, after the stop
    await settle();
    expect(late).not.toHaveBeenCalled();
  });

  it("a watch that ends (failed, or ended by the module) never says allowed", async () => {
    const { local, native } = reader(async () => "blocked");
    const allowed = jest.fn();
    local!.watch("https://192.168.1.20:8091", allowed);
    native.watched[0]!.answer("ended");
    await settle();
    expect(allowed).not.toHaveBeenCalled();
  });

  it("without the native module (Expo Go): none", () => {
    expect(reader(async () => "allowed", "none").local).toBeNull();
  });
});
