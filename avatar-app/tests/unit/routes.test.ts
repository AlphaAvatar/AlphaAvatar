/**
 * Route probing on a clock and a network the tests control (log §46): which routes a network
 * allows, when each starts and how long it has, that the first to prove the Host is taken and
 * every other ended (what they get late, dropped), and what a failure on this network changes
 * for the next probe. Then the device's network as iOS reports it. All synthetic.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import type { Diagnostics } from "../../src/platform/environment";
import type { DeviceNetwork } from "../../src/platform/network";
import { HostError, relayRoute } from "../../src/protocol";
import { RouteProber, RoutesFailed, mostTelling, plainLoopback, routeKind, type RouteTiming } from "../../src/services/hosts/host/connection/routes";
import { IdentityError } from "../../src/services/hosts/host/connection/verify";
import { FakeClock, settle } from "../support/clock";
import { FakeDeviceNetwork } from "../support/fake-hosts";

const LAN = "https://192.168.1.20:8091";
const LAN_2 = "https://192.168.1.21:8091";
const LAN_3 = "https://192.168.1.22:8091";
const LAN_4 = "https://192.168.1.23:8091";
const REMOTE = "https://host.example";
const LOCAL = "http://127.0.0.1:8091";

let clock: FakeClock;
let network: FakeDeviceNetwork;

beforeEach(() => {
  clock = new FakeClock();
  network = new FakeDeviceNetwork("wifi");
});

/** What each route does when tried: answers (or fails) `after` ms, or never (`silent`); one
 * that ignores being ended answers all the same (`stubborn`). */
type Plan = { readonly after: number; readonly fails?: unknown; readonly stubborn?: boolean } | "silent";

function routes(plans: Record<string, Plan>) {
  const started: [string, number][] = [];
  const ended: string[] = [];
  const attempt = (address: string, signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      started.push([address, clock.now()]);
      const plan = plans[address]!;
      let timer: unknown = null;
      const stubborn = plan !== "silent" && plan.stubborn === true;
      signal.addEventListener(
        "abort",
        () => {
          ended.push(address);
          if (stubborn) return;
          if (timer !== null) clock.clearTimeout(timer);
          reject(new HostError("aborted", "Ended"));
        },
        { once: true },
      );
      if (plan === "silent") return;
      timer = clock.setTimeout(() => (plan.fails === undefined ? resolve(`over ${address}`) : reject(plan.fails)), plan.after);
    });
  return { attempt, started, ended };
}

function prober(timing: Partial<RouteTiming> = {}, on: DeviceNetwork = network): RouteProber {
  return new RouteProber({ network: on, clock, timing });
}

/** A probe's outcome once settled: what it took (route, when), or why it failed. */
function outcome<T>(probe: Promise<T>) {
  const seen: { value?: T; error?: unknown; at?: number } = {};
  void probe.then(
    (value) => Object.assign(seen, { value, at: clock.now() }),
    (error: unknown) => Object.assign(seen, { error, at: clock.now() }),
  );
  return seen;
}

describe("a route's kind", () => {
  it("is this device's, a local network's or another's, by its host", () => {
    expect([LOCAL, "http://localhost:8091", "http://[::1]:8091", "http://127.0.0.2:8091"].map(routeKind)).toEqual(["local", "local", "local", "local"]);
    const lan = ["https://10.0.0.5", "https://172.16.4.1", "https://172.31.0.1", "https://192.168.0.2", "https://169.254.3.3", "https://[fd12::1]", "https://[fe80::1]", "https://mac.local", "https://mac"];
    expect(lan.map(routeKind)).toEqual(lan.map(() => "lan"));
    const remote = ["https://172.32.0.1", "https://8.8.8.8", "https://[2001:db8::1]", "https://host.example"];
    expect(remote.map(routeKind)).toEqual(remote.map(() => "remote"));
  });

  it("is this device's only for a loopback IP address or localhost, never a name that begins like one", () => {
    const names = ["http://127.attacker.example:8091", "http://127.0.0.1.example:8091", "http://10.0.0.1.example", "http://127.0.0.300:8091"];
    expect(names.map(routeKind)).toEqual(["remote", "remote", "remote", "remote"]);
    expect(names.map(plainLoopback)).toEqual([false, false, false, false]);
    expect(["http://127.0.0.1:8091", "http://127.1.2.3", "http://localhost:8091", "http://[::1]:8091"].map(plainLoopback)).toEqual([true, true, true, true]);
    expect(plainLoopback("https://127.0.0.1:8091")).toBe(false); // Not plain HTTP
  });
});

describe("a probe", () => {
  it("takes the first route that proves the Host, ends the others, and drops what they still get", async () => {
    const tried = routes({ [LAN]: { after: 400 }, [LAN_2]: { after: 300, stubborn: true }, [REMOTE]: { after: 100 } });
    const probe = outcome(prober().probe([REMOTE, LAN, LAN_2], tried.attempt));
    await clock.advance(1_000);

    // Several routes reach it: the first to prove it is taken, not the first begun.
    expect(probe).toMatchObject({ value: { address: LAN_2, kind: "lan", value: `over ${LAN_2}`, network: "wifi" }, at: clock.now() - 700 });
    expect(tried.started).toEqual([
      [LAN, clock.now() - 1_000],
      [LAN_2, clock.now() - 1_000],
      [REMOTE, clock.now() - 750],
    ]);
    expect(tried.ended.sort()).toEqual([LAN, REMOTE]);
    expect(clock.pending).toBe(0);
  });

  it("starts a local network's routes at once and the others 250 ms later: an unreachable LAN holds nothing up", async () => {
    const tried = routes({ [LAN]: "silent", [REMOTE]: { after: 50 } });
    const probe = outcome(prober().probe([LAN, REMOTE], tried.attempt));
    await clock.advance(249);
    expect(tried.started.map(([address]) => address)).toEqual([LAN]);
    await clock.advance(51);

    expect(probe.value?.address).toBe(REMOTE); // At 300 ms, never waiting for the LAN's 1.5 s.
    expect(tried.ended).toEqual([LAN]);
    expect(clock.pending).toBe(0);
  });

  it("gives a LAN route 1.5 s; failed on this network, the others start at once next time; another network forgets it", async () => {
    const probing = prober();
    const lost = outcome(probing.probe([LAN], routes({ [LAN]: "silent" }).attempt));
    await clock.advance(1_499);
    expect(lost.error).toBeUndefined();
    await clock.advance(1);
    expect(lost.error).toBeInstanceOf(RoutesFailed);
    expect((lost.error as RoutesFailed).failures).toEqual([{ address: LAN, kind: "lan", error: expect.objectContaining({ kind: "timeout" }) }]);

    // The same network: the remote route at once, the LAN tried beside it.
    const fast = routes({ [LAN]: "silent", [REMOTE]: { after: 50 } });
    const next = outcome(probing.probe([LAN, REMOTE], fast.attempt));
    await clock.advance(50);
    expect(next.value?.address).toBe(REMOTE);
    expect(fast.started).toEqual([
      [LAN, clock.now() - 50],
      [REMOTE, clock.now() - 50],
    ]);

    // Another network (its epoch): what failed before says nothing; the LAN first again.
    network.change("wifi");
    const again = routes({ [LAN]: "silent", [REMOTE]: { after: 50 } });
    void probing.probe([LAN, REMOTE], again.attempt).catch(() => undefined);
    await clock.advance(300);
    expect(again.started.map(([address, at]) => [address, at - (clock.now() - 300)])).toEqual([
      [LAN, 0],
      [REMOTE, 250],
    ]);
  });

  it("starts the others at once when a LAN route fails before its time", async () => {
    const tried = routes({ [LAN]: { after: 20, fails: new HostError("unreachable", "Refused") }, [REMOTE]: { after: 50 } });
    const probe = outcome(prober().probe([LAN, REMOTE], tried.attempt));
    await clock.advance(70);
    expect(tried.started.map(([address, at]) => [address, at - (clock.now() - 70)])).toEqual([
      [LAN, 0],
      [REMOTE, 20],
    ]);
    expect(probe.value?.address).toBe(REMOTE);
  });

  it("on cellular tries no LAN route; offline only this device's; with none to try, fails at once saying so", async () => {
    network.change("cellular");
    const away = routes({ [LAN]: { after: 10 }, [REMOTE]: { after: 30 } });
    const taken = outcome(prober().probe([LAN, REMOTE], away.attempt));
    await clock.advance(30);
    expect(taken.value?.address).toBe(REMOTE);
    expect(away.started).toEqual([[REMOTE, clock.now() - 30]]); // At once: no LAN to wait for

    network.change("none");
    const offline = routes({ [LAN]: { after: 10 }, [REMOTE]: { after: 10 }, [LOCAL]: { after: 10 } });
    const here = outcome(prober().probe([LAN, REMOTE, LOCAL], offline.attempt));
    await clock.advance(10);
    expect(here.value?.address).toBe(LOCAL);
    expect(offline.started.map(([address]) => address)).toEqual([LOCAL]);

    const nothing = outcome(prober().probe([LAN, REMOTE], offline.attempt));
    await settle();
    expect(nothing.error).toBeInstanceOf(RoutesFailed);
    expect(nothing.error).toMatchObject({ failures: [], network: "none" });
  });

  it("on a network of a kind not told tries every route, a local network's first: never taken for no LAN", async () => {
    network.change("unknown");
    const tried = routes({ [LAN]: { after: 1_000 }, [REMOTE]: "silent" });
    const probe = outcome(prober().probe([REMOTE, LAN], tried.attempt));
    await clock.advance(1_000);
    expect(tried.started.map(([address, at]) => [address, at - (clock.now() - 1_000)])).toEqual([
      [LAN, 0],
      [REMOTE, 250],
    ]);
    expect(probe.value).toMatchObject({ address: LAN, network: "unknown" });
  });

  it("tries the route preferred on this network at once, whatever its kind", async () => {
    const tried = routes({ [LAN]: "silent", [REMOTE]: { after: 40 } });
    const probe = outcome(prober().probe([LAN, REMOTE], tried.attempt, { preferred: REMOTE }));
    await clock.advance(40);
    expect(tried.started.map(([address]) => address)).toEqual([REMOTE, LAN]);
    expect(probe.value?.address).toBe(REMOTE);
  });

  it("ends an attempt at its time there and then, its place freed and its late success dropped", async () => {
    const tried = routes({ [LAN]: { after: 2_000, stubborn: true }, [LAN_2]: { after: 10 } });
    const probe = outcome(prober({ parallel: 1 }).probe([LAN, LAN_2], tried.attempt));
    await clock.advance(1_500);
    expect(tried.started.map(([address, at]) => [address, at - (clock.now() - 1_500)])).toEqual([
      [LAN, 0],
      [LAN_2, 1_500], // Its place freed at once, not when the late answer comes.
    ]);
    await clock.advance(10);
    expect(probe.value?.address).toBe(LAN_2);

    const alone = outcome(prober().probe([LAN], routes({ [LAN]: { after: 2_000, stubborn: true } }).attempt));
    await clock.advance(1_500);
    expect(alone.error).toMatchObject({ failures: [{ address: LAN, error: expect.objectContaining({ kind: "timeout" }) }] });
    await clock.advance(1_000); // Its success, late: never taken.
    expect(alone.value).toBeUndefined();

    // Nor while another route is still being tried: a failure is final.
    const beside = outcome(prober().probe([LAN, REMOTE], routes({ [LAN]: { after: 2_000, stubborn: true }, [REMOTE]: "silent" }).attempt));
    await clock.advance(2_000);
    expect(beside.value).toBeUndefined();
    await clock.advance(10_000);
    expect(beside.error).toMatchObject({ failures: [{ address: LAN, error: expect.objectContaining({ kind: "timeout" }) }, { address: REMOTE }] });
  });

  it("keeps a place for the other routes: four unreachable LAN routes never hold them up", async () => {
    const tried = routes({ [LAN]: "silent", [LAN_2]: "silent", [LAN_3]: "silent", [LAN_4]: "silent", [REMOTE]: { after: 10 } });
    const probe = outcome(prober().probe([LAN, LAN_2, LAN_3, LAN_4, REMOTE], tried.attempt));
    await clock.advance(260);
    expect(tried.started.find(([address]) => address === REMOTE)?.[1]).toBe(clock.now() - 10); // At 250 ms
    expect(probe.value?.address).toBe(REMOTE);
  });

  it("tries a route demoted on this network only once every other failed, until it serves or the network changes", async () => {
    const probing = prober();
    probing.demote(LAN, 0); // It proved the Host, then failed its caller, on this network.
    const away = routes({ [LAN]: { after: 10 }, [REMOTE]: { after: 30 } });
    const first = outcome(probing.probe([LAN, REMOTE], away.attempt));
    await clock.advance(30);
    expect(first.value?.address).toBe(REMOTE); // At once: nothing to wait for
    expect(away.started).toEqual([[REMOTE, clock.now() - 30]]);

    const refused = { after: 5, fails: new HostError("unreachable", "Refused") };
    const last = routes({ [LAN]: { after: 10 }, [REMOTE]: refused });
    const second = outcome(probing.probe([LAN, REMOTE], last.attempt));
    await clock.advance(15);
    expect(second.value?.address).toBe(LAN); // All that is left: tried after all.
    expect(last.started.map(([address]) => address)).toEqual([REMOTE, LAN]);

    probing.restore(LAN, 0);
    const served = routes({ [LAN]: { after: 10 }, [REMOTE]: { after: 30 } });
    void probing.probe([LAN, REMOTE], served.attempt).catch(() => undefined);
    await settle();
    expect(served.started.map(([address]) => address)).toEqual([LAN]);
    await clock.advance(300);

    probing.demote(LAN, 0);
    network.change("wifi"); // Another network: what it failed of on the last one says nothing.
    const fresh = routes({ [LAN]: { after: 10 }, [REMOTE]: { after: 30 } });
    void probing.probe([LAN, REMOTE], fresh.attempt).catch(() => undefined);
    await settle();
    expect(fresh.started.map(([address]) => address)).toEqual([LAN]);
  });

  it("gives every route its turn once all are demoted: one at a time, the one demoted longest ago first", async () => {
    const probing = prober();
    probing.demote(LAN, 0); // The LAN's reads keep failing...
    probing.demote(REMOTE, 0); // ...the remote route's failed once.
    const both = { [LAN]: { after: 5 }, [REMOTE]: { after: 50 } };

    const first = routes(both);
    const lan = outcome(probing.probe([LAN, REMOTE], first.attempt));
    await clock.advance(5);
    expect(lan.value?.address).toBe(LAN); // Its turn: alone, though the faster
    expect(first.started.map(([address]) => address)).toEqual([LAN]);

    probing.demote(LAN, 0); // It failed its caller again: the remote route's turn now.
    const second = routes(both);
    const remote = outcome(probing.probe([LAN, REMOTE], second.attempt));
    await clock.advance(50);
    expect(remote.value?.address).toBe(REMOTE);
    expect(second.started.map(([address]) => address)).toEqual([REMOTE]);
  });

  it("counts a demotion or restoration only on the network its probe was on", async () => {
    const probing = prober();
    network.change("wifi"); // Epoch 1: a late answer from epoch 0 says nothing of it.
    probing.demote(LAN, 0);
    const tried = routes({ [LAN]: { after: 5 }, [REMOTE]: { after: 50 } });
    void probing.probe([LAN, REMOTE], tried.attempt).catch(() => undefined);
    await settle();
    expect(tried.started.map(([address]) => address)).toEqual([LAN]);
    await clock.advance(300);

    probing.demote(LAN, 1);
    probing.restore(LAN, 0); // Late, from the earlier network: the demotion stays.
    const again = routes({ [LAN]: { after: 5 }, [REMOTE]: { after: 50 } });
    void probing.probe([LAN, REMOTE], again.attempt).catch(() => undefined);
    await settle();
    expect(again.started.map(([address]) => address)).toEqual([REMOTE]);
  });

  it("starts no further round once its caller's signal aborted between two", async () => {
    const probing = prober();
    probing.demote(LAN, 0);
    const controller = new AbortController();
    const started: string[] = [];
    const attempt = (address: string, signal: AbortSignal) => {
      started.push(address);
      if (address === LAN) return Promise.resolve({ signal });
      // The remote route fails; the caller gives up right as its round ends, before the next.
      const failed = Promise.reject(new HostError("unreachable", "Refused"));
      failed.catch(() => queueMicrotask(() => controller.abort()));
      return failed;
    };
    const probe = outcome(probing.probe([LAN, REMOTE], attempt, { signal: controller.signal }));
    await settle();
    expect(controller.signal.aborted).toBe(true);
    expect(started).toEqual([REMOTE]);
    expect(probe.error).toMatchObject({ kind: "aborted" });
  });

  it("tries at most `parallel` routes at once, the next as one ends", async () => {
    const refused = { after: 100, fails: new HostError("unreachable", "Refused") };
    const tried = routes({ [LAN]: refused, [LAN_2]: refused, [LAN_3]: { after: 10 } });
    const probe = outcome(prober({ parallel: 2 }).probe([LAN, LAN_2, LAN_3], tried.attempt));
    await clock.advance(110);
    expect(tried.started.map(([address, at]) => [address, at - (clock.now() - 110)])).toEqual([
      [LAN, 0],
      [LAN_2, 0],
      [LAN_3, 100],
    ]);
    expect(probe.value?.address).toBe(LAN_3);
  });

  it("ends every attempt and timer when its caller's signal aborts, and gets nothing after", async () => {
    const tried = routes({ [LAN]: "silent", [REMOTE]: { after: 1_000, stubborn: true } });
    const controller = new AbortController();
    const probe = outcome(prober().probe([LAN, REMOTE], tried.attempt, { signal: controller.signal }));
    await clock.advance(300);
    controller.abort();
    await settle();
    expect(probe.error).toMatchObject({ kind: "aborted" });
    expect(tried.ended.sort()).toEqual([LAN, REMOTE]);
    expect(clock.pending).toBe(1); // The stubborn attempt's own answer, which nothing takes.
    await clock.advance(1_000);
    expect(probe.value).toBeUndefined();
  });

  it("says why no route proved the Host by its most telling failure", () => {
    const failure = (address: string, error: unknown) => ({ address, kind: routeKind(address), error });
    const timeout = failure(LAN, new HostError("timeout", "Late"));
    const refused = failure(REMOTE, new HostError("unreachable", "Refused"));
    const another = failure(LAN_2, new IdentityError("identity", "Another Host"));
    const version = failure(LAN_3, new HostError("version_mismatch", "Another version"));
    const replayed = failure(REMOTE, new IdentityError("replayed", "Old"));
    expect(mostTelling([refused, timeout])).toBe(timeout);
    expect(mostTelling([timeout, another])).toBe(another);
    expect(mostTelling([another, version])).toBe(version);
    expect(mostTelling([version, replayed])).toBe(replayed);
    expect(mostTelling([])).toBeNull();
  });
});

describe("diagnostics on demand: each attempt noted, its requests named (review of 5735bf2d)", () => {
  /** A recording stand-in of the platform's diagnostics, its traces as the platform's. */
  function recording() {
    const lines: string[] = [];
    const traces = new WeakMap<AbortSignal, string>();
    const diagnostics: Diagnostics = {
      note: (line) => void lines.push(line),
      name: (signal, trace) => void traces.set(signal, trace),
      traceOf: (signal) => (signal === undefined ? undefined : traces.get(signal)),
    };
    return { lines, diagnostics };
  }

  it("this device's route started at once with its whole budget (1.5 s), another 250 ms later with its own (10 s): each start, wait, spent budget and proof noted; each attempt's requests named", async () => {
    const { lines, diagnostics } = recording();
    const named = new Map<string, string | undefined>();
    const probe = new RouteProber({ network, clock, diagnostics });
    const taken = probe.probe([REMOTE, LOCAL], (address, signal) => {
      named.set(address, diagnostics.traceOf(signal));
      // This device's never answers in time; the other proves the identity at 2 s.
      return address === LOCAL ? new Promise<never>(() => undefined) : new Promise<string>((done) => clock.setTimeout(() => done("proved"), 1_750));
    });
    await settle();
    await clock.advance(2_000);
    expect(await taken).toMatchObject({ address: REMOTE, value: "proved" });
    expect(lines).toEqual([
      `probe p1.0.0 start kind=local route=${LOCAL} budget=1500`,
      "probe p1.0.1 waits ms=250 kind=remote",
      `probe p1.0.1 start kind=remote route=${REMOTE} budget=10000`,
      "probe p1.0.0 budget spent ms=1500",
      "probe p1.0.0 failed timeout",
      "probe p1.0.1 proved",
      "probe p1.0 taken running=0 network=wifi",
    ]);
    expect(Object.fromEntries(named)).toEqual({ [LOCAL]: "p1.0.0", [REMOTE]: "p1.0.1" });
  });

  it("every route failed, or the caller ending it: the probe's end noted with what still ran; without diagnostics, nothing", async () => {
    const { lines, diagnostics } = recording();
    const probe = new RouteProber({ network, clock, diagnostics });
    const failed = probe.probe([LAN], () => Promise.reject(new HostError("unreachable", "no")));
    await expect(failed).rejects.toBeInstanceOf(RoutesFailed);
    expect(lines).toEqual([`probe p1.0.0 start kind=lan route=${LAN} budget=1500`, "probe p1.0.0 failed unreachable", "probe p1.0 failed running=0 network=wifi"]);

    const caller = new AbortController();
    const ended = probe.probe([REMOTE], () => new Promise<never>(() => undefined), { signal: caller.signal });
    await settle();
    caller.abort();
    await expect(ended).rejects.toMatchObject({ kind: "aborted" });
    expect(lines.slice(3)).toEqual([`probe p2.0.0 start kind=remote route=${REMOTE} budget=10000`, "probe p2.0 stopped running=1 network=wifi"]);

    await expect(prober().probe([LAN], async () => "proved")).resolves.toMatchObject({ address: LAN });
  });
});

describe("the device's network on iOS", () => {
  type Listener = (change: { readonly kind: string }) => void;

  it("is the native path's kind, listened to only while someone listens, each report a change", () => {
    const listeners = new Set<Listener>();
    let kind = "wifi";
    jest.doMock("../../modules/alphaavatar-transport", () => ({
      nativeTransportModule: () => ({
        networkKind: () => kind,
        addListener: (_event: string, listener: Listener) => {
          listeners.add(listener);
          return { remove: () => listeners.delete(listener) };
        },
      }),
    }));
    let made: DeviceNetwork | null = null;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      made = (require("../../src/platform/network") as typeof import("../../src/platform/network")).deviceNetwork();
    });
    const device = made! as DeviceNetwork;
    expect(device.current()).toEqual({ kind: "wifi", epoch: 0 });
    expect(listeners.size).toBe(0);

    const seen: unknown[] = [];
    const stop = device.subscribe((state) => seen.push(state));
    expect(listeners.size).toBe(1);
    kind = "cellular";
    listeners.forEach((listener) => listener({ kind }));
    kind = "sideways"; // Not a kind this App knows: of a kind not told.
    listeners.forEach((listener) => listener({ kind }));
    expect(seen).toEqual([
      { kind: "cellular", epoch: 1 },
      { kind: "unknown", epoch: 2 },
    ]);
    stop();
    expect(listeners.size).toBe(0);
    jest.dontMock("../../modules/alphaavatar-transport");
  });

  it("without the native module (Expo Go), is of a kind not told and never changes", () => {
    let made: DeviceNetwork | null = null;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      made = (require("../../src/platform/network") as typeof import("../../src/platform/network")).deviceNetwork();
    });
    const device = made! as DeviceNetwork;
    expect(device.current()).toEqual({ kind: "unknown", epoch: 0 });
    expect(() => device.subscribe(() => undefined)()).not.toThrow();
  });
});

describe("a relay's route (KD-63)", () => {
  const RELAY = `https://relay.example.org/v1/hosts/${"a".repeat(32)}`;
  const NOT_RELAY = `https://relay.example.org/v1/hosts/${"A".repeat(32)}`;

  it("is told by its form alone: a relay service's route to a host_id, over HTTPS", () => {
    expect(routeKind(RELAY)).toBe("relay");
    expect(routeKind(NOT_RELAY)).toBe("remote"); // Not a host_id's form: a path like any other
    expect(routeKind(`http://relay.example.org/v1/hosts/${"a".repeat(32)}`)).toBe("remote");
  });

  it("waits for the direct routes: one that answers is taken over the relay, even the relay taken last", async () => {
    const probing = routes({ [REMOTE]: { after: 1_500 }, [RELAY]: { after: 100 } });
    const seen = outcome(prober().probe([RELAY, REMOTE], probing.attempt, { preferred: RELAY, relay: true }));
    await clock.advance(1_500);
    await settle();
    expect(seen.value?.address).toBe(REMOTE);
    expect(probing.started.map(([address]) => address)).toEqual([REMOTE]); // The relay never began
  });

  it("starts at once once every direct route failed, and after its wait when one says nothing", async () => {
    const start = clock.now();
    const failing = routes({ [LAN]: { after: 300, fails: new HostError("unreachable", "No") }, [RELAY]: { after: 100 } });
    const first = outcome(prober().probe([LAN, RELAY], failing.attempt, { relay: true }));
    await clock.advance(400);
    await settle();
    expect(first.value?.address).toBe(RELAY);
    expect(failing.started.map(([address, at]) => [address, at - start])).toEqual([
      [LAN, 0],
      [RELAY, 300],
    ]);

    const again = clock.now();
    const silent = routes({ [REMOTE]: "silent", [RELAY]: { after: 100 } });
    const second = outcome(prober().probe([REMOTE, RELAY], silent.attempt, { relay: true }));
    await clock.advance(2_100);
    await settle();
    expect(second.value?.address).toBe(RELAY);
    expect(silent.started.find(([address]) => address === RELAY)![1] - again).toBe(2_000);
  });

  it("is never tried unless the caller allows it (this device's choice for that Host), however the direct routes fail", async () => {
    const failing = routes({ [LAN]: { after: 100, fails: new HostError("unreachable", "No") }, [RELAY]: { after: 100 } });
    const seen = outcome(prober().probe([LAN, RELAY], failing.attempt));
    await clock.advance(3_000);
    await settle();
    expect(seen.error).toBeInstanceOf(RoutesFailed);
    expect(failing.started.map(([address]) => address)).toEqual([LAN]);

    const alone = routes({ [RELAY]: { after: 100 } });
    const only = outcome(prober().probe([RELAY], alone.attempt, { relay: false }));
    await settle();
    expect(only.error).toEqual(new RoutesFailed([], "wifi")); // None this caller may try
    expect(alone.started).toEqual([]);
  });

  it("is never tried offline, and its service is the relay's own origin", async () => {
    const offline = routes({ [RELAY]: { after: 100 } });
    const seen = outcome(prober({}, new FakeDeviceNetwork("none")).probe([RELAY], offline.attempt, { relay: true }));
    await clock.advance(200);
    await settle();
    expect(seen.error).toBeInstanceOf(RoutesFailed);
    expect(offline.started).toEqual([]);
    expect(relayRoute(RELAY)).toEqual({ service: "https://relay.example.org", hostId: "a".repeat(32), host: "relay.example.org", port: 443, tunnel: `https://${"a".repeat(32)}.relay.invalid` });
  });
});
