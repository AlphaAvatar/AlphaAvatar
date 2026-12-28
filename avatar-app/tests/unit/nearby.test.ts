/**
 * Hosts announced on this network (KD-63): browsed through the platform's module only while a
 * page watches (the last watch's end ends it), each a candidate listed once by address, with the
 * saved Host whose host_id it claims as a hint; the system's Local Network refusal, a failure, and
 * a platform that cannot browse each said as such; an address the platform gave up finding said
 * so, and tried again by a retry that begins the browse again for every watch. Nothing is
 * fetched from what is found.
 */
import { describe, expect, it } from "@jest/globals";

import { browserOver } from "../../src/platform/network/nearby-browser";
import type { BorrowedRegistry } from "../../src/services/hosts/host-registry";
import { NearbyHosts } from "../../src/services/hosts/add/nearby/nearby";
import { FakeNativeModule } from "../support/native-module";
import { savedHost } from "../support/screens";

const HOST_ID = "a".repeat(32);

function nearby(module: FakeNativeModule | null) {
  const saved = savedHost({ id: "entry-1", name: "Studio", identity: { state: "confirmed", hostId: HOST_ID, identityKey: "k", fingerprint: "F", sequence: 1, confirmedAt: "2026-12-16T00:00:00Z" } });
  const registry = { snapshot: () => ({ hosts: [saved] }) } as unknown as BorrowedRegistry;
  return new NearbyHosts({ browser: module === null ? null : browserOver(module as never), registry });
}

describe("Hosts on this network", () => {
  it("browses only while watched, and lists each address once with the saved Host it claims", () => {
    const module = new FakeNativeModule();
    const service = nearby(module);
    expect(service.snapshot()).toEqual({ step: "idle" });

    const first = service.watch();
    const second = service.watch();
    expect(module.browses.size).toBe(1);
    expect(service.snapshot()).toEqual({ step: "browsing", found: [] });

    module.found({
      state: "ready",
      problem: null,
      found: [
        { name: "Studio", hostId: HOST_ID, address: "https://192.168.1.20:8092" },
        { name: "Studio (2)", hostId: HOST_ID, address: "https://192.168.1.20:8092" },
        { name: "Den", hostId: null, address: null },
        { name: "Attic", hostId: "b".repeat(32), address: "https://192.168.1.30:8092" },
      ],
    });
    expect(service.snapshot()).toEqual({
      step: "browsing",
      found: [
        { name: "Attic", hostId: "b".repeat(32), address: "https://192.168.1.30:8092", resolution: "resolved", saved: null },
        { name: "Studio", hostId: HOST_ID, address: "https://192.168.1.20:8092", resolution: "resolved", saved: "entry-1" },
        { name: "Den", hostId: null, address: null, resolution: "resolving", saved: null }, // A build that tells no resolution
      ],
    });

    first();
    first(); // Ended once only
    expect(module.browses.size).toBe(1);
    second();
    expect(module.browses.size).toBe(0);
    expect(service.snapshot()).toEqual({ step: "idle" });
  });

  it("says the system refused, or the browse failed; a platform that cannot browse says so", () => {
    const module = new FakeNativeModule();
    const service = nearby(module);
    const stop = service.watch();
    module.found({ state: "blocked", problem: null, found: [] });
    expect(service.snapshot()).toEqual({ step: "blocked" });
    module.found({ state: "failed", problem: "NoAuth", found: [] });
    expect(service.snapshot()).toEqual({ step: "failed", problem: "NoAuth" });
    stop();

    const none = nearby(null);
    expect(none.snapshot()).toEqual({ step: "unsupported" });
    none.watch()();
    expect(none.snapshot()).toEqual({ step: "unsupported" });
  });

  it("drops what a browse still tells once stopped, and the runtime's close ends a browse; a watch stopped after it changes nothing", () => {
    const module = new FakeNativeModule();
    const service = nearby(module);
    const stop = service.watch();
    service.close();
    expect(module.browses.size).toBe(0);
    module.found({ state: "ready", problem: null, found: [{ name: "Late", hostId: null, address: "https://192.168.1.40:8092" }] });
    expect(service.snapshot()).toEqual({ step: "idle" });

    // A borrower (supervision) stopping its watch after the close: no count below none, and no
    // browse begins again.
    stop();
    service.watch()();
    service.retry();
    expect(module.browses.size).toBe(0);
    expect(module.starts).toBe(1);
  });

  it("says an address given up as such, last, and a retry begins the browse again for every watch", () => {
    const module = new FakeNativeModule();
    const service = nearby(module);
    const page = service.watch();
    const supervision = service.watch();
    module.found({
      state: "ready",
      problem: null,
      found: [
        { name: "Attic", hostId: null, address: null, resolution: "failed" },
        { name: "Bedroom", hostId: null, address: null, resolution: "resolving" },
        { name: "Den", hostId: HOST_ID, address: "https://192.168.1.20:8092", resolution: "resolved" },
      ],
    });
    const listed = service.snapshot();
    expect(listed.step === "browsing" ? listed.found.map((host) => [host.name, host.resolution]) : listed).toEqual([
      ["Den", "resolved"],
      ["Bedroom", "resolving"],
      ["Attic", "failed"],
    ]);

    service.retry();
    expect(module.starts).toBe(2); // Begun again, the same watches on it
    expect(module.browses.size).toBe(1);
    expect(service.snapshot()).toEqual({ step: "browsing", found: [] });
    module.found({ state: "ready", problem: null, found: [{ name: "Attic", hostId: null, address: "https://192.168.1.40:8092", resolution: "resolved" }] });
    expect(service.snapshot()).toMatchObject({ step: "browsing", found: [{ name: "Attic", address: "https://192.168.1.40:8092", resolution: "resolved" }] });

    page();
    expect(module.browses.size).toBe(1); // Supervision still watches
    supervision();
    expect(module.browses.size).toBe(0);
    service.retry(); // None watching: nothing begins
    expect(module.starts).toBe(2);
  });
});
