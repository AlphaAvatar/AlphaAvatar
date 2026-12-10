/** iOS's Local Network setting as the App reads it (src/platform/network/local-network.native.ts),
 * over a stand-in for the native module's connections (TN3179; review of 151bfd27). */
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import type { LocalNetwork } from "../../src/platform/network";

type End = { readonly id: string; readonly said: string };

interface Native {
  readonly checked: [string, number, number][];
  /** Each watch started: its ID, host and port, and how many listened for ends as it started. */
  readonly watched: { id: string; host: string; port: number; listening: number }[];
  readonly ended: string[];
  readonly listeners: Set<(end: End) => void>;
  /** Tell every listener a watch's end, as the module's `onLocalNetwork` event does. */
  tell(id: string, said: string): void;
}

/** The App's reader over a native module whose check says `said`; a watch starts synchronously
 * and its end is told as an event (`endLocalNetwork` tells `ended`, as the module does). */
function reader(said: (host: string) => Promise<string>, module: "full" | "none" | "refusing" = "full"): { local: LocalNetwork | null; native: Native } {
  const listeners = new Set<(end: End) => void>();
  const native: Native = {
    checked: [],
    watched: [],
    ended: [],
    listeners,
    tell: (id, told) => [...listeners].forEach((listener) => listener({ id, said: told })),
  };
  jest.doMock("../../modules/alphaavatar-transport", () => ({
    nativeTransportModule: () =>
      module === "none"
        ? null
        : {
            localNetwork: (host: string, port: number, timeoutMs: number) => (native.checked.push([host, port, timeoutMs]), said(host)),
            watchLocalNetwork: (id: string, host: string, port: number) => {
              if (module === "refusing") throw new Error("no such function");
              native.watched.push({ id, host, port, listening: listeners.size });
            },
            endLocalNetwork: (id: string) => {
              native.ended.push(id);
              native.tell(id, "ended");
            },
            addListener: (_event: string, listener: (end: End) => void) => {
              listeners.add(listener);
              return { remove: () => listeners.delete(listener) };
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

  it("a watch listens before it starts; let through: allowed, once; ended by itself, it is never ended again", () => {
    const { local, native } = reader(async () => "blocked");
    const allowed = jest.fn();
    const stop = local!.watch("https://192.168.1.20:8091", allowed);
    expect(native.watched).toMatchObject([{ host: "192.168.1.20", port: 8091, listening: 1 }]);
    const { id } = native.watched[0]!;
    native.tell("another", "allowed"); // Another watch's end
    expect(allowed).not.toHaveBeenCalled();
    native.tell(id, "allowed");
    native.tell(id, "allowed");
    expect(allowed).toHaveBeenCalledTimes(1);
    expect(native.listeners.size).toBe(0);
    stop();
    expect(native.ended).toEqual([]);
  });

  it("review of f34a8c1b: stopped, the native watch is ended once and no longer listened to; what it tells late does nothing", () => {
    const { local, native } = reader(async () => "blocked");
    const late = jest.fn();
    const stop = local!.watch("https://192.168.1.20:8091", late);
    const { id } = native.watched[0]!;
    stop();
    stop();
    expect(native.ended).toEqual([id]);
    expect(native.listeners.size).toBe(0);
    native.tell(id, "allowed");
    expect(late).not.toHaveBeenCalled();

    // Each watch its own ID.
    local!.watch("https://192.168.1.20:8091", late);
    expect(native.watched[1]!.id).not.toBe(id);
  });

  it("a watch that ends (failed, or ended by the module) never says allowed, and is not ended again", () => {
    const { local, native } = reader(async () => "blocked");
    const allowed = jest.fn();
    const stop = local!.watch("https://192.168.1.20:8091", allowed);
    native.tell(native.watched[0]!.id, "ended");
    stop();
    expect(allowed).not.toHaveBeenCalled();
    expect(native.ended).toEqual([]);
  });

  it("a watch the module cannot start: nothing left listening, nothing to end; an address that is no URL: none started", () => {
    const { local, native } = reader(async () => "blocked", "refusing");
    const stop = local!.watch("https://192.168.1.20:8091", jest.fn());
    expect(native.listeners.size).toBe(0);
    stop();
    expect(native.ended).toEqual([]);
    local!.watch("not a URL", jest.fn())();
    expect(native.watched).toEqual([]);
  });

  it("without the native module (Expo Go): none", () => {
    expect(reader(async () => "allowed", "none").local).toBeNull();
  });
});
