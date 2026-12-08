/**
 * Devices & access of one Host as a service over a stand-in port (`AccessPort`): what it reads,
 * what each change sends (once), how an answer lost is read again and never sent again, and that
 * a page left takes nothing that arrives after it. The ports themselves (a device's supervisor,
 * the owner's bridge) are tested apart; real Hosts in the integration tests.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { HostError, type DeviceView, type IssuedCode, type PairingCode, type PairingDecision, type PairingRequest, type PairingView } from "../../src/protocol";
import { HostAccess, invitationState } from "../../src/services/access/host-access";
import { devicePort, type AccessPort, type Change } from "../../src/services/access/ports";
import { settle } from "../support/clock";
import type { BorrowedSupervisor } from "../../src/services/connection/connection-supervisor";
import type { HostClient } from "../../src/services/hosts/host-client";
import type { HostEntry } from "../../src/services/hosts/host-registry";

const HOST = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEL8zjCQW2sy7VAMHITQkupElJ8yEauPy5XI-vBAvrgcr18KW9qKiiFlUqdkbP_uutOpc6ZWIwNQqowW48D-H-LQ";

function link(routes: readonly string[], generation = "0123456789abcdef"): string {
  const fields: [string, string][] = [["v", "2"], ["ik", KEY], ["code", "ABCD2345"], ["g", generation], ["expires", "2099-01-01T00:10:00+00:00"], ...routes.map((route): [string, string] => ["r", route])];
  return `alphaavatar://pair?${new URLSearchParams(fields).toString()}`;
}

function issued(generation = "0123456789abcdef", routes: readonly string[] | null = ["https://192.168.1.20:8091"], expires = "2099-01-01T00:10:00Z"): IssuedCode {
  return {
    code: "ABCD2345",
    created_at: "2026-12-08T00:00:00Z",
    expires_at: expires,
    generation,
    host_fingerprint: "FP",
    host_id: HOST,
    invitation: routes === null ? null : link(routes, generation),
    invitation_problem: routes === null ? "No address a device reaches is known" : null,
    invitation_url: null,
    state: "active",
    tls_spki: null,
    url: null,
  };
}

const G1 = "1".repeat(16);
const G2 = "2".repeat(16);
const code = (generation: string, state: PairingCode["state"] = "active"): PairingCode => ({ created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation, state });

function request(id: string, name = "Studio iPhone"): PairingRequest {
  return {
    id,
    kind: "invitation",
    generation: "0123456789abcdef",
    device_name: name,
    fingerprint: "AAAA-BBBB",
    comparison_code: "714206",
    credential_sha256: id.padEnd(64, "a").slice(0, 64),
    scopes: ["manage"],
    state: "pending",
    created_at: "2026-12-08T00:01:00Z",
    expires_at: "2099-01-01T00:10:00Z",
    decided_at: null,
    device_id: null,
  };
}

function device(id: string, name = "Studio iPhone"): DeviceView {
  return { id, name, fingerprint: "AAAA-BBBB", scopes: ["manage"], created_at: "2026-12-08T00:02:00Z", confirmed_at: null, last_seen_at: null };
}

const view = (requests: PairingRequest[] = [], current: PairingCode | null = null, host = HOST): PairingView => ({ host_id: host, code: current, first_authorization: "closed", local_window: null, requests });

/** A port whose answers each test sets; every call counted. */
function port(overrides: Partial<AccessPort> = {}) {
  const decides = {
    approve: jest.fn(async (_request: PairingRequest, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device("d1") })),
    reject: jest.fn(async (given: PairingRequest, _signal: AbortSignal): Promise<Change<PairingRequest>> => ({ outcome: "done", value: { ...given, state: "rejected" } })),
    decision: jest.fn(async (given: PairingRequest, _signal: AbortSignal): Promise<PairingDecision> => ({ host_id: HOST, request: given, device: null })),
  };
  const base = {
    kind: "device" as "device" | "owner",
    allowed: true,
    selfId: "d0",
    pairing: jest.fn(async (_signal: AbortSignal): Promise<PairingView | "other_host"> => view()),
    devices: jest.fn(async (_hostId: string, _signal: AbortSignal): Promise<readonly DeviceView[] | "other_host"> => [device("d0", "This phone")]),
    invite: jest.fn(async (_hostId: string, _signal: AbortSignal): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued() })),
    revoke: jest.fn(async (deviceId: string, _hostId: string, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device(deviceId) })),
    decides,
  };
  return { ...base, ...overrides } as typeof base; // Each override is a stand-in too
}

/** A clock that never fires by itself: the page's reading again is not what these tests are about. */
const still = { now: () => Date.now(), setTimeout: () => 0, clearTimeout: () => undefined };

async function ready(given: ReturnType<typeof port>) {
  const access = new HostAccess(given, { clock: still });
  await access.load();
  return access;
}

/** A promise settled by the test, for an answer that arrives late. */
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe("reading a Host's access", () => {
  it("its pending requests and devices, from the Host that answered (its own ID with them)", async () => {
    const given = port({ pairing: jest.fn(async () => view([request("r1"), { ...request("r2"), state: "approved" }], code(G1))) });
    const access = await ready(given);
    expect(access.snapshot()).toMatchObject({ load: "ready", hostId: HOST, code: { generation: G1 } });
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["r1"]); // History is not a request waiting
    expect(given.devices).toHaveBeenCalledWith(HOST, expect.anything());
  });

  it("this device without `pair`: said so (P08), and the Host is never asked", async () => {
    const given = port({ allowed: false });
    const access = await ready(given);
    expect(access.snapshot().load).toBe("forbidden");
    expect(given.pairing).not.toHaveBeenCalled();
    await access.invite();
    expect(given.invite).not.toHaveBeenCalled();
  });

  it("a Host refusing this device (403): said so, not taken for the Host unreadable", async () => {
    const given = port({ pairing: jest.fn(async (): Promise<PairingView> => Promise.reject(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" }))) });
    const access = await ready(given);
    expect(access.snapshot().load).toBe("forbidden");
  });

  it("another Host answering this computer: nothing of its shown", async () => {
    const given = port({ pairing: jest.fn(async () => "other_host" as const) });
    const access = await ready(given);
    expect(access.snapshot()).toMatchObject({ load: "elsewhere", hostId: null, devices: [] });
  });

  it("bound to the Host it first read: another answering later is said, never shown; shown only when asked, nothing of the first kept", async () => {
    const OTHER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    given.pairing.mockResolvedValue(view([request("r9")], null, OTHER));
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "elsewhere", hostId: HOST, requests: [] });
    expect(given.devices).not.toHaveBeenLastCalledWith(OTHER, expect.anything());
    await access.follow();
    expect(access.snapshot()).toMatchObject({ load: "ready", hostId: OTHER, revocations: {}, requests: [{ id: "r9" }] });
  });

  it("unreadable after it was read: what was shown stays, said to be from before", async () => {
    const given = port();
    const access = await ready(given);
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "ready", problem: "No route", devices: [{ id: "d0" }] });
  });
});

describe("inviting a device", () => {
  it("made once for two taps; shown with its link while its code is the Host's current one", async () => {
    const given = port();
    const access = await ready(given);
    given.pairing.mockResolvedValue(view([], code("0123456789abcdef")));
    await Promise.all([access.invite(), access.invite()]);
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(given.invite).toHaveBeenCalledWith(HOST, expect.anything());
    const step = access.snapshot().invite;
    expect(step).toMatchObject({ step: "shown", link: expect.stringContaining("alphaavatar://pair?") });
    expect(access.invitation(Date.now())).toBe("active");
  });

  it("ended: by its time, a newer code (or the Host restarted), its request decided, or invalidated", () => {
    const made = issued(G1, undefined, "2026-12-08T00:10:00Z");
    expect(invitationState(made, code(G1), Date.parse("2026-12-08T00:10:00Z"))).toBe("expired");
    expect(invitationState(made, code(G2), 0)).toBe("replaced");
    expect(invitationState(made, null, 0)).toBe("replaced");
    expect(invitationState(made, code(G1, "consumed"), 0)).toBe("used");
    expect(invitationState(made, code(G1, "invalidated"), 0)).toBe("invalidated");
    expect(invitationState(made, code(G1), 0)).toBe("active");
  });

  it("naming this computer's loopback only, or no route at all: never offered, said why", async () => {
    const given = port();
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "done", value: issued(G1, ["https://127.0.0.1:8091"]) });
    await access.invite();
    expect(access.snapshot().invite).toMatchObject({ step: "unreachable", problem: expect.stringContaining("own computer") });
    given.invite.mockResolvedValueOnce({ outcome: "done", value: issued(G2, null) });
    await access.invite();
    expect(access.snapshot().invite).toMatchObject({ step: "unreachable", problem: "No address a device reaches is known" });
  });

  it("its answer lost: read from the pairing, never made again by itself (a newer code: made, its link unseen)", async () => {
    const given = port({ pairing: jest.fn(async () => view([], code("g0"))) });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    expect(access.snapshot().invite).toEqual({ step: "unknown", before: "g0" });
    given.pairing.mockResolvedValue(view([], code(G1)));
    await access.checkInvite();
    expect(access.snapshot().invite).toEqual({ step: "unseen" });
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  it("its answer lost, and the code unchanged: none was made", async () => {
    const given = port({ pairing: jest.fn(async () => view([], code("g0"))) });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    await access.checkInvite();
    expect(access.snapshot().invite).toEqual({ step: "none" });
  });

  it("the owner's verification lapsed: nothing sent, said so; a refusal of this device's access: P08", async () => {
    const given = port();
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "not_verified" });
    await access.invite();
    expect(access.snapshot().invite).toEqual({ step: "not_verified" });
    given.invite.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await access.invite();
    expect(access.snapshot().load).toBe("forbidden");
  });
});

describe("deciding a request (a device holding `pair`)", () => {
  it("approved as shown, once for two taps", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown])) });
    const access = await ready(given);
    await Promise.all([access.approve(shown), access.approve(shown)]);
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.decides.approve).toHaveBeenCalledWith(shown, expect.anything());
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "approved", access: "current", device: { id: "d1" } });
  });

  it("rejected", async () => {
    const shown = request("r1");
    const access = await ready(port({ pairing: jest.fn(async () => view([shown])) }));
    await access.reject(shown);
    expect(access.snapshot().decisions.r1).toEqual({ step: "rejected" });
  });

  it("an answer lost: read by the request (never decided again); its device, its record alone, or neither", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown])) });
    given.decides.approve.mockResolvedValue({ outcome: "unknown" });
    const access = await ready(given);
    await access.approve(shown);
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown", decision: "approve" });

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: shown, device: null });
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown", pending: true }); // Still waiting says nothing

    given.decides.decision.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown", unread: true });

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...shown, state: "approved" }, device: null });
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toEqual({ step: "approved", device: null, access: "gone" }); // History, not access now
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
  });

  it("an answer lost and the Host restarted since: nothing told", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown])) });
    given.decides.reject.mockResolvedValue({ outcome: "unknown" });
    given.decides.decision.mockResolvedValue({ host_id: HOST, request: null, device: null });
    const access = await ready(given);
    await access.reject(shown);
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toEqual({ step: "untold" });
  });

  it("O71: while one decision is not known, another request can be seen but not decided", async () => {
    const first = request("r1");
    const newer = request("r2", "Kitchen iPad");
    const given = port({ pairing: jest.fn(async () => view([first, newer])) });
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.approve(first);
    expect(access.decidable("r2")).toBe(false);
    await access.approve(newer);
    await access.reject(newer);
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.decides.reject).not.toHaveBeenCalled();
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown" }); // Still the one to recover

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...first, state: "approved" }, device: device("d1") });
    await access.check("r1");
    expect(access.decidable("r2")).toBe(true);
    await access.approve(newer);
    expect(given.decides.approve).toHaveBeenLastCalledWith(newer, expect.anything());
  });

  it("refused by the Host (decided meanwhile): said so, and may be read again; this device's access refused: P08", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown])) });
    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "pairing_decided" });
    const access = await ready(given);
    await access.approve(shown);
    expect(access.snapshot().decisions.r1).toEqual({ step: "refused", code: "pairing_decided" });
    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await access.approve(shown);
    expect(access.snapshot().load).toBe("forbidden");
  });
});

describe("revoking a device", () => {
  it("revoked once for two taps, on the Host shown", async () => {
    const given = port({ devices: jest.fn(async () => [device("d0", "This phone"), device("d1")]) });
    const access = await ready(given);
    await Promise.all([access.revoke("d1"), access.revoke("d1")]);
    expect(given.revoke).toHaveBeenCalledTimes(1);
    expect(given.revoke).toHaveBeenCalledWith("d1", HOST, expect.anything());
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
  });

  it("never this device's own access from here", async () => {
    const given = port();
    const access = await ready(given);
    await access.revoke("d0");
    expect(given.revoke).not.toHaveBeenCalled();
  });

  it("an answer lost: read from the devices (still listed: not revoked; gone: revoked), never revoked again", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValue({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "unknown", unread: false });
    await access.checkRevoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "kept" });

    await access.revoke("d1");
    given.devices.mockResolvedValue([]);
    await access.checkRevoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
    expect(given.revoke).toHaveBeenCalledTimes(2); // The second only after the first was read as not done
  });

  it("an answer lost, and the Host unread too: still not known (never the list read before taken for now)", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValue({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    given.pairing.mockRejectedValue(new HostError("unreachable", "No route"));
    await access.checkRevoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "unknown", unread: true });
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown" });
  });

  it("already gone on the Host (not found): revoked, which is what was asked", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValue({ outcome: "refused", code: "not_found" });
    const access = await ready(given);
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
  });
});

describe("a page left", () => {
  it("takes nothing that arrives after it: an invitation, a decision, a revocation", async () => {
    const shown = request("r1");
    const invited = later<Change<IssuedCode>>();
    const approved = later<Change<DeviceView>>();
    const revoked = later<Change<DeviceView>>();
    const given = port({ pairing: jest.fn(async () => view([shown])), devices: jest.fn(async () => [device("d1")]), invite: jest.fn(() => invited.promise), revoke: jest.fn(() => revoked.promise) });
    given.decides.approve.mockReturnValue(approved.promise);
    const access = await ready(given);
    const pending = [access.invite(), access.approve(shown), access.revoke("d1")];
    access.leave();
    invited.resolve({ outcome: "done", value: issued() });
    approved.resolve({ outcome: "done", value: device("d2") });
    revoked.resolve({ outcome: "done", value: device("d1") });
    await Promise.all(pending);
    expect(access.snapshot()).toMatchObject({ load: "reading", invite: { step: "none" }, decisions: {}, revocations: {} });
  });

  it("reads again while shown, and no more once left, even with a read under way then", async () => {
    const timers: (() => void)[] = [];
    const clock = { now: () => Date.now(), setTimeout: (work: () => void) => timers.push(work), clearTimeout: () => undefined };
    const reading = later<PairingView>();
    const given = port();
    const access = new HostAccess(given, { clock });
    access.start();
    await settle();
    expect(timers).toHaveLength(1);
    given.pairing.mockReturnValueOnce(reading.promise);
    timers.shift()!(); // The page's next read, under way
    access.leave();
    reading.resolve(view());
    await settle();
    expect(timers).toHaveLength(0);
  });

  it("a read under way ends with the page: its signal aborted", async () => {
    const reading = later<PairingView>();
    let seen: AbortSignal | null = null;
    const given = port({
      pairing: jest.fn((signal: AbortSignal) => {
        seen = signal;
        return reading.promise;
      }),
    });
    const access = new HostAccess(given, { clock: still });
    const loading = access.load();
    access.leave();
    expect(seen!.aborted).toBe(true);
    reading.resolve(view([request("r1")]));
    await loading;
    expect(access.snapshot().requests).toEqual([]);
  });
});

describe("a device's port (its supervisor)", () => {
  const entry = { credential: { deviceId: "d0", scopes: ["manage", "pair"] } } as unknown as HostEntry;

  function supervisor(client: Partial<HostClient>, before: Error | null = null): BorrowedSupervisor {
    return {
      operate: async <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>) => {
        if (before !== null) throw before; // Refused before the credential went (route, identity)
        return work(client as HostClient, new AbortController().signal);
      },
    } as unknown as BorrowedSupervisor;
  }

  it("may manage access only with `pair`: manage is not approval", () => {
    expect(devicePort(entry, supervisor({})).allowed).toBe(true);
    const manageOnly = { credential: { deviceId: "d0", scopes: ["manage"] } } as unknown as HostEntry;
    expect(devicePort(manageOnly, supervisor({})).allowed).toBe(false);
  });

  it("a change's outcome: done; the Host's refusal (its code); a server failure after sending: not known; nothing sent: refused", async () => {
    const signal = new AbortController().signal;
    const done = devicePort(entry, supervisor({ newCode: async () => issued() }));
    expect(await done.invite(HOST, signal)).toMatchObject({ outcome: "done" });
    const refused = devicePort(entry, supervisor({ revokeDevice: async () => Promise.reject(new HostError("forbidden", "No", { status: 403, code: "forbidden" })) }));
    expect(await refused.revoke("d1", HOST, signal)).toEqual({ outcome: "refused", code: "forbidden" });
    const failed = devicePort(entry, supervisor({ approve: async () => Promise.reject(new HostError("server", "Failed", { status: 500 })) }));
    expect(await failed.decides!.approve(request("r1"), signal)).toEqual({ outcome: "unknown" });
    const lost = devicePort(entry, supervisor({ reject: async () => Promise.reject(new HostError("unreachable", "No answer")) }));
    expect(await lost.decides!.reject(request("r1"), signal)).toEqual({ outcome: "unknown" });
    const unsent = devicePort(entry, supervisor({}, new HostError("unreachable", "No route")));
    expect(await unsent.invite(HOST, signal)).toEqual({ outcome: "refused", code: "unreachable" });
  });
});
