/**
 * Devices & access of one Host as a service over a stand-in port (`AccessPort`) and the real store
 * of changes held apart from pages (`HeldChanges`, over memory records): what it reads, what each
 * change sends (once, written down first), how one whose answer was lost is checked (never made
 * again), and that a page left or an App restarted loses none of it (review of 69161a32). The
 * ports themselves (a device's supervisor, the owner's bridge) are tested apart; real Hosts in
 * the integration tests.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { HostError, type CodeOperation, type DeviceView, type IssuedCode, type PairingCode, type PairingDecision, type PairingRequest, type PairingView } from "../../src/protocol";
import type { OwnerSession } from "../../src/platform/desktop";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HeldChanges, type ScopedChanges } from "../../src/services/hosts/host/access/held-changes";
import { HostAccess, invitationState } from "../../src/services/hosts/host/access/host-access";
import { devicePort, type AccessPort, type Change, type RemoteRead } from "../../src/services/hosts/host/access/ports";
import { FakeClock, settle } from "../support/clock";
import { MemoryRecords } from "../support/stores";
import type { BorrowedSupervisor } from "../../src/services/hosts/host/connection/connection-supervisor";
import type { HostClient } from "../../src/services/hosts/host/connection/host-client";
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
    routes: (routes ?? []).map((address) => ({ address, source: "configured" as const })),
    state: "active",
    tls_spki: null,
    url: null,
  };
}

const G0 = "0123456789abcdef";
const G1 = "1".repeat(16);
const G2 = "2".repeat(16);
const code = (generation: string, state: PairingCode["state"] = "active"): PairingCode => ({ created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation, state });

/** A request waiting, made with the invitation `generation` (the Host's code then). */
function request(id: string, name = "Studio iPhone", generation = G0): PairingRequest {
  return {
    id,
    kind: "invitation",
    generation,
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

let locks = 0;
/** A store of held changes over `records` (an App's storage: the same records, the App restarted). */
function store(records = new MemoryRecords()) {
  locks += 1;
  return { records, changes: new HeldChanges({ records, lock: runtimeLock(`access-${locks}`) }) };
}

/** A port whose answers each test sets; every call counted. `held`: where its changes are kept. */
function port(overrides: Partial<AccessPort> = {}, held: ScopedChanges = store().changes.scope("entry-1")) {
  const decides = {
    kinds: ["invitation"] as readonly ("invitation" | "local")[],
    approve: jest.fn(async (_request: PairingRequest, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device("d1") })),
    reject: jest.fn(async (given: PairingRequest, _signal: AbortSignal): Promise<Change<PairingRequest>> => ({ outcome: "done", value: { ...given, state: "rejected" } })),
    decision: jest.fn(async (given: PairingRequest, _signal: AbortSignal): Promise<PairingDecision> => ({ host_id: HOST, request: given, device: null })),
  };
  const base = {
    kind: "device" as "device" | "owner",
    selfId: "d0",
    held,
    pairing: jest.fn(async (_signal: AbortSignal): Promise<PairingView | "other_host"> => view()),
    devices: jest.fn(async (_hostId: string, _signal: AbortSignal): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d0", "This phone")]),
    invite: jest.fn(async (_hostId: string, _operation: string, _replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued() })),
    recover: jest.fn(async (_hostId: string, operation: string, _signal: AbortSignal): Promise<CodeOperation | null | "other_host" | "unverified" | "lapsed"> => ({ host_id: HOST, operation, state: "done", issued: issued() })),
    revoke: jest.fn(async (deviceId: string, _hostId: string, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device(deviceId) })),
    remote: jest.fn(async (_hostId: string, _request: { readonly id: string; readonly baseRevision: number } | null, _signal: AbortSignal): Promise<Change<RemoteRead>> => ({ outcome: "unknown" })),
    changeRemote: null as AccessPort["changeRemote"],
    decides,
    verification: null as AccessPort["verification"],
  };
  return { ...base, ...overrides } as typeof base; // Each override is a stand-in too
}

/** A clock that never fires by itself: the page's reading again is not what these tests are about. */
const still = { now: () => Date.now(), setTimeout: () => 0, clearTimeout: () => undefined };

let operations = 0;
const newOperation = () => `b3BlcmF0aW9uLTAwMDAw${String((operations += 1) % 100).padStart(2, "0")}`;

async function ready(given: ReturnType<typeof port>) {
  const access = new HostAccess(given, { clock: still, newOperation });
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
    const given = port({ pairing: jest.fn(async () => view([request("r1", undefined, G1), { ...request("r2", undefined, G1), state: "approved" }], code(G1))) });
    const access = await ready(given);
    expect(access.snapshot()).toMatchObject({ load: "ready", current: true, hostId: HOST, code: { generation: G1 } });
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["r1"]); // History is not a request waiting
    expect(given.devices).toHaveBeenCalledWith(HOST, expect.anything());
  });

  it("what this device may do is the Host's to say as it reads (review of ad7a96fc), never what it saved of its own access: refused (403), said so (P08), not taken for the Host unreadable, nothing sent", async () => {
    const given = port({ pairing: jest.fn(async (): Promise<PairingView> => Promise.reject(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" }))) });
    const access = new HostAccess(given, { clock: still, newOperation });
    expect(access.snapshot().load).toBe("reading"); // Nothing said of it before the Host answers
    await access.load();
    expect(access.snapshot().load).toBe("forbidden");
    await access.invite();
    expect(given.invite).not.toHaveBeenCalled();
  });

  it("another Host answering this computer: nothing of its shown", async () => {
    const given = port({ pairing: jest.fn(async () => "other_host" as const) });
    const access = await ready(given);
    expect(access.snapshot()).toMatchObject({ load: "elsewhere", hostId: null, devices: [] });
  });

  it("bound to the Host it first read: another answering later is said, never shown; shown only when asked", async () => {
    const OTHER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    const access = await ready(given);
    given.pairing.mockResolvedValue(view([request("r9")], code(G0), OTHER));
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "elsewhere", hostId: HOST, requests: [] });
    expect(given.devices).not.toHaveBeenLastCalledWith(OTHER, expect.anything());
    await access.follow();
    expect(access.snapshot()).toMatchObject({ load: "ready", hostId: OTHER, requests: [{ id: "r9" }] });
  });

  it("a read that fails after one that did not: what was shown stays, said as last confirmed, not current; current again once read", async () => {
    let now = Date.parse("2026-12-09T08:00:00Z");
    const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
    const given = port();
    const access = new HostAccess(given, { clock, newOperation });
    await access.load();
    const confirmed = now;
    now += 60_000;
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    expect(await access.load()).toBe(false);
    expect(access.snapshot()).toMatchObject({ load: "ready", current: false, confirmedAt: confirmed, problem: "unreachable", devices: [{ id: "d0" }] });
    await access.load();
    expect(access.snapshot()).toMatchObject({ current: true, confirmedAt: now, problem: null });
  });

  it("read again as the person asks (review of ad7a96fc): said as a reading until the Host answers, then as it answers; never a reading's timer deciding it", async () => {
    const given = port();
    const access = await ready(given);
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "ready", current: false });
    const answer = later<PairingView>();
    given.pairing.mockImplementationOnce(() => answer.promise);
    const retried = access.retry();
    expect(access.snapshot().load).toBe("reading");
    answer.resolve(view());
    expect(await retried).toBe(true);
    expect(access.snapshot()).toMatchObject({ load: "ready", current: true });
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.load();
    given.pairing.mockRejectedValueOnce(new HostError("host_stopping", "Stopping", { status: 503, code: "host_stopping" }));
    expect(await access.retry()).toBe(false);
    expect(access.snapshot()).toMatchObject({ load: "unreadable", problem: "host_stopping" }); // No result: never drawn as no access or an empty list
  });
});

describe("what is sent is sent from the Host as read now (review of ad7a96fc)", () => {
  it("a form or a confirmation left open, then a reading fails: nothing is sent from it (an invitation, a decision, a revocation); read again, each is sent", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))), devices: jest.fn(async () => [device("d0", "This phone"), device("d1")]) });
    const access = await ready(given);
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.load(); // The page's own reading, while the form and confirmations are open
    await access.invite();
    await access.approve(shown);
    await access.revoke("d1");
    expect(given.invite).not.toHaveBeenCalled();
    expect(given.decides.approve).not.toHaveBeenCalled();
    expect(given.revoke).not.toHaveBeenCalled();
    expect(access.snapshot()).toMatchObject({ invite: { step: "refused", code: "not_current" }, decisions: { r1: { step: "refused", code: "not_current" } }, revocations: { d1: { step: "refused", code: "not_current" } } });
    expect(await given.held.list()).toEqual([]); // Nothing written down either

    await access.retry();
    await access.approve(shown);
    await access.revoke("d1");
    await access.invite();
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.revoke).toHaveBeenCalledTimes(1);
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  it("a confirmation older than what stands for the Host now: read again first, then sent only if it still is; a request expired, or no longer waiting there, never decided", async () => {
    let now = Date.parse("2026-12-09T08:00:00Z");
    const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
    const waiting = request("r1");
    const expiring = { ...request("r2"), expires_at: "2026-12-09T08:01:00Z" };
    const given = port({ pairing: jest.fn(async () => view([waiting, expiring], code(G0))) });
    const access = new HostAccess(given, { clock, newOperation });
    await access.load();
    now += 60_000; // No reading for a minute
    const reads = given.pairing.mock.calls.length;
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.approve(waiting);
    expect(given.pairing.mock.calls.length).toBe(reads + 1); // Read again first, and it failed
    expect(given.decides.approve).not.toHaveBeenCalled();
    expect(access.snapshot().decisions.r1).toEqual({ step: "refused", code: "not_current" });

    await access.retry();
    await access.approve(expiring);
    expect(access.snapshot().decisions.r2).toEqual({ step: "refused", code: "expired" });
    given.pairing.mockImplementation(async () => view([], code(G0))); // Decided elsewhere meanwhile
    now += 60_000;
    await access.approve(waiting);
    expect(access.snapshot().decisions.r1).toEqual({ step: "refused", code: "gone" });
    expect(given.decides.approve).not.toHaveBeenCalled();
  });

  it("this device's access revoked while a confirmation is open: nothing it showed is kept, and nothing is sent", async () => {
    const given = port({ devices: jest.fn(async () => [device("d0", "This phone"), device("d1")]) });
    const access = await ready(given);
    given.pairing.mockRejectedValueOnce(new HostError("unauthorized", "Unknown device", { status: 401, code: "unauthorized" }));
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "revoked", devices: [], requests: [] });
    await access.revoke("d1");
    await access.invite();
    expect(given.revoke).not.toHaveBeenCalled();
    expect(given.invite).not.toHaveBeenCalled();
  });
});

/** This computer's owner: its verification as the native side tells it, without any Host. */
function owner(devices: ReturnType<typeof port>["devices"], verify = jest.fn(async (): Promise<"verified" | "canceled" | "not_verified"> => "verified"), clock: { now(): number } = Date) {
  let session: OwnerSession = { state: "unverified", endsAt: null };
  const cancel = jest.fn();
  const prompt = jest.fn(async () => {
    const verified = await verify();
    if (verified === "verified") session = { state: "verified", endsAt: clock.now() + 300_000 };
    return verified;
  });
  const state = jest.fn(async () => session);
  const given = port({ kind: "owner", selfId: null, decides: null, devices, verification: { verify: prompt, cancel, state } });
  return { given, verify, cancel, state, session: (next: OwnerSession) => (session = next) };
}

describe("the owner's protected review (reviews of 69161a32 and 4e7903e3)", () => {
  it("never verified: locked, nothing of the review read or shown; verified: read", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, verify } = owner(devices);
    given.pairing.mockResolvedValue(view([request("r1")], code(G0)));
    const access = await ready(given);
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "needed", requests: [], devices: [] });
    expect(given.pairing).not.toHaveBeenCalled(); // Told without asking any Host
    expect(devices).not.toHaveBeenCalled();
    await access.verify();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(access.snapshot()).toMatchObject({ load: "ready", lock: null, devices: [{ id: "d1" }], requests: [{ id: "r1" }] });
  });

  it("the prompt cancelled, or failed: still locked, said which; cancelling a prompt under way ends it", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const prompt = later<"verified" | "canceled" | "not_verified">();
    const { given, cancel, verify } = owner(devices, jest.fn(() => prompt.promise));
    const access = await ready(given);
    const verifying = access.verify();
    await settle();
    expect(access.snapshot().lock).toBe("verifying");
    access.cancelVerification();
    expect(cancel).toHaveBeenCalled();
    prompt.resolve("canceled");
    await verifying;
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "canceled" });
    verify.mockResolvedValueOnce("not_verified");
    await access.verify();
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "failed" });
    await access.load(); // Read again meanwhile: still said as failed, not as never verified
    expect(access.snapshot().lock).toBe("failed");
  });

  it("the verification lapsed since: locked again, said so; an invitation refused for it sends nothing and keeps nothing", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, session } = owner(devices);
    session({ state: "verified", endsAt: Date.now() + 300_000 });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "not_verified" });
    await access.invite();
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed", invite: { step: "none" } });
    expect(await given.held.list()).toEqual([]);
    session({ state: "lapsed", endsAt: null });
    const asked = devices.mock.calls.length;
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed", devices: [] });
    expect(devices.mock.calls.length).toBe(asked);
  });

  it("review of 4e7903e3, item 4: no Host answering, the verification ends: hidden at its end, whatever the Host does", async () => {
    const clock = new FakeClock();
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, session } = owner(devices, undefined, clock);
    session({ state: "verified", endsAt: clock.now() + 60_000 });
    const access = new HostAccess(given, { clock, newOperation });
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "ready", verifiedUntil: clock.now() + 60_000, devices: [{ id: "d1" }] });
    given.pairing.mockRejectedValue(new HostError("unreachable", "No route")); // The Host stops answering
    await access.load();
    expect(access.snapshot()).toMatchObject({ load: "ready", current: false, devices: [{ id: "d1" }] }); // Last confirmed
    session({ state: "lapsed", endsAt: null });
    await clock.advance(60_000);
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed", devices: [], requests: [] });
    await access.load(); // Still no Host: still locked, told by the verification alone
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed" });
  });

  it("review of 4e7903e3, item 4: a reading begun before the lock shows nothing when it arrives after", async () => {
    const clock = new FakeClock();
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, session } = owner(devices, undefined, clock);
    session({ state: "verified", endsAt: clock.now() + 60_000 });
    const access = new HostAccess(given, { clock, newOperation });
    const answer = later<PairingView>();
    given.pairing.mockReturnValueOnce(answer.promise);
    const reading = access.load();
    await settle();
    session({ state: "lapsed", endsAt: null });
    await clock.advance(60_000); // Locked while the reading waits
    answer.resolve(view([request("r1")]));
    await reading;
    expect(access.snapshot()).toMatchObject({ load: "locked", devices: [], requests: [] });
  });

  it("review of 4e7903e3, item 2: an invitation not known, its recovery met an ended verification: kept, and asked again once verified", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, session } = owner(devices);
    session({ state: "verified", endsAt: Date.now() + 300_000 });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    const operation = (access.snapshot().invite as { operation: string }).operation;
    session({ state: "lapsed", endsAt: null });
    await access.checkInvite();
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed" });
    expect(given.recover).not.toHaveBeenCalled(); // Nothing asked while locked
    expect(await given.held.list()).toHaveLength(1); // The original kept

    await access.verify();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", operation }); // Its way back
    await access.checkInvite();
    expect(given.recover).toHaveBeenLastCalledWith(HOST, operation, expect.anything());
    expect(access.snapshot().invite).toMatchObject({ step: "shown" });
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(await given.held.list()).toEqual([]);
  });
});

describe("inviting a device", () => {
  it("made once for two taps, as an operation; shown with its link while its code is the Host's current one", async () => {
    const given = port();
    const access = await ready(given);
    given.pairing.mockResolvedValue(view([], code("0123456789abcdef")));
    await Promise.all([access.invite(), access.invite()]);
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(given.invite).toHaveBeenCalledWith(HOST, expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), null, expect.anything()); // Replacing the code read: none
    expect(access.snapshot().invite).toMatchObject({ step: "shown", link: expect.stringContaining("alphaavatar://pair?") });
    await access.load(); // Its code, as the pairing lists it
    expect(access.invitation(Date.now())).toBe("active");
    expect(await given.held.list()).toEqual([]); // Known: let go
  });

  it("ended: by its time, a newer code (or the Host restarted), its request decided, or invalidated; none said before a code read since it was had (review of ba93b774)", () => {
    const issuedG1 = issued(G1, undefined, "2026-12-08T00:10:00Z");
    const made = { step: "shown" as const, issued: issuedG1, link: "alphaavatar://pair", operation: "b3BlcmF0aW9uLTAwMDAwMDE", confirmed: true };
    expect(invitationState(made, code(G1), Date.parse("2026-12-08T00:10:00Z"))).toBe("expired");
    expect(invitationState(made, code(G2), 0)).toBe("replaced");
    expect(invitationState(made, null, 0)).toBe("replaced");
    expect(invitationState(made, code(G1, "consumed"), 0)).toBe("used");
    expect(invitationState(made, code(G1, "invalidated"), 0)).toBe("invalidated");
    expect(invitationState(made, code(G1), 0)).toBe("active");
    const unread = { ...made, confirmed: false };
    expect(invitationState(unread, code(G2), 0)).toBe("unconfirmed"); // A code read before it says nothing of it
    expect(invitationState(unread, null, 0)).toBe("unconfirmed");
    expect(invitationState(unread, code(G2), Date.parse("2026-12-08T00:10:00Z"))).toBe("expired"); // Its time, the Host's own
  });

  it("naming this computer's loopback only, or no route at all: never offered, said why", async () => {
    const given = port();
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "done", value: issued(G1, ["https://127.0.0.1:8091"]) });
    await access.invite();
    expect(access.snapshot().invite).toMatchObject({ step: "unreachable", problem: "local_only" });
    given.invite.mockResolvedValueOnce({ outcome: "done", value: issued(G2, null) });
    await access.invite();
    expect(access.snapshot().invite).toMatchObject({ step: "unreachable", problem: "no_route", detail: "No address a device reaches is known" });
  });

  it("its answer lost: the code unchanged proves nothing; recovered by asking about its operation, never made again, none made meanwhile", async () => {
    const given = port({ pairing: jest.fn(async () => view([], code("0000000000000000"))) });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    const step = access.snapshot().invite;
    expect(step).toMatchObject({ step: "unknown", unread: false });
    const operation = (step as { operation: string }).operation;
    await access.load(); // The pairing still at the code before: proves nothing either way
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", operation });
    await access.invite(); // No other invitation while this one is not known
    expect(given.invite).toHaveBeenCalledTimes(1);

    given.recover.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", operation, unread: true });
    given.recover.mockResolvedValueOnce({ host_id: HOST, operation, state: "pending", issued: null });
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", pending: true });
    await access.checkInvite();
    expect(given.recover.mock.calls.map((call) => call[1])).toEqual([operation, operation, operation]);
    expect(given.invite).toHaveBeenCalledTimes(1); // Never made again
    expect(access.snapshot().invite).toMatchObject({ step: "shown" });
    expect(await given.held.list()).toEqual([]);
  });

  it("review of df350c15, item 1: no record of A while the code it replaces is still current: kept (it may still arrive); another asked for and made, A let go", async () => {
    const given = port({ pairing: jest.fn(async () => view([request("r9", "Kitchen iPad")], code(G2))) });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    expect(given.invite).toHaveBeenLastCalledWith(HOST, expect.any(String), G2, expect.anything()); // Replacing G2
    const a = (access.snapshot().invite as { operation: string }).operation;
    given.recover.mockResolvedValueOnce(null);
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", operation: a, missing: true });
    expect(await given.held.list()).toHaveLength(1); // Not proof that it ended or was never made
    await access.invite(); // Not by itself
    expect(given.invite).toHaveBeenCalledTimes(1);

    given.invite.mockResolvedValueOnce({ outcome: "done", value: issued(G1) });
    await access.inviteAnother(); // Asked for, confirmed: B, replacing G2 as A would
    expect(given.invite).toHaveBeenCalledTimes(2);
    expect(given.invite.mock.calls[1]![2]).toBe(G2);
    expect(access.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: G1 } });
    await settle(); // The reading after B's answer: B's record let go
    expect(await given.held.list()).toEqual([]); // A can never be made after B: let go
  });

  it("review of 52419f4c: A replacing none, no record; another asked for, confirmed and made replacing none: A kept (a restarted Host may still make it), taken up again by a reopened page", async () => {
    const records = new MemoryRecords();
    const shared = runtimeLock(`shared-${(locks += 1)}`);
    const runtime = () => new HeldChanges({ records, lock: shared }).scope("entry-1");
    const host = hostCodes();
    const ops = [OP_A, OP_B];
    const reads = { pairing: jest.fn(async () => host.view()), recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)) };
    const sent = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => (operation === OP_A ? { outcome: "unknown" } : host.make(operation, replaces)));
    const access = new HostAccess(port({ ...reads, invite: sent }, runtime()), { clock: still, newOperation: () => ops.shift()! });
    await access.load();
    await access.invite(); // A, replacing none: not arrived
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A, missing: true });
    await access.inviteAnother(); // B, asked for and confirmed, replacing none as A did
    expect(sent).toHaveBeenLastCalledWith(HOST, OP_B, null, expect.anything());
    expect(access.snapshot().invite).toMatchObject({ step: "shown" });
    await settle(); // The reading after B's answer: B's record let go
    expect((await runtime().list()).map((change) => (change as { operation: string }).operation)).toEqual([OP_A]); // A kept

    host.restart();
    expect(host.make(OP_A, null)).toMatchObject({ outcome: "done" }); // A arriving at the restarted Host: made
    const reopened = new HostAccess(port(reads, runtime()), { clock: still, newOperation });
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A });
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(sent).toHaveBeenCalledTimes(2); // Nothing made by checking
    expect(await runtime().list()).toEqual([]);
  });

  it("no record of A, and the code changed since it was asked for: the Host can never make it now; said so, let go, nothing made", async () => {
    const given = port({ pairing: jest.fn(async () => view([request("r9", "Kitchen iPad", G2)], code(G2))) });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    given.pairing.mockResolvedValue(view([request("r9", "Kitchen iPad", G1)], code(G1))); // Another code since, and a request with it
    given.recover.mockResolvedValueOnce(null);
    await access.checkInvite();
    expect(access.snapshot().invite).toEqual({ step: "untold" });
    expect(given.invite).toHaveBeenCalledTimes(1); // Recovery never creates
    expect(await given.held.list()).toEqual([]);
    expect(access.snapshot()).toMatchObject({ code: { generation: G1 }, requests: [{ id: "r9" }] });
  });

  it("refused because another code was made since this page read it: nothing made, said so, read again", async () => {
    const given = port({ pairing: jest.fn(async () => view([], code(G2))) });
    const access = await ready(given);
    given.pairing.mockResolvedValue(view([], code(G1)));
    given.invite.mockResolvedValueOnce({ outcome: "refused", code: "pairing_code_changed" });
    await access.invite();
    expect(access.snapshot().invite).toEqual({ step: "refused", code: "pairing_code_changed" });
    expect(await given.held.list()).toEqual([]);
    await settle();
    expect(access.snapshot().code?.generation).toBe(G1);
  });

  it("review of 4e7903e3, item 2: its recovery answered by another Host: the original kept, its Host's own answer settles it", async () => {
    const given = port();
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite();
    given.recover.mockResolvedValueOnce("other_host");
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", elsewhere: true });
    expect(await given.held.list()).toHaveLength(1);
    await access.checkInvite(); // Its Host back
    expect(access.snapshot().invite).toMatchObject({ step: "shown" });
    expect(await given.held.list()).toEqual([]);
  });

  it("an invitation refused as not this device's (`forbidden`, review of fc60d141): said of it, the page kept; P08 only once a reading after it is refused too", async () => {
    const given = port();
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await access.invite();
    await settle();
    expect(access.snapshot()).toMatchObject({ load: "ready", invite: { step: "refused", code: "forbidden" } });

    given.invite.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    given.pairing.mockRejectedValue(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" })); // `pair` gone indeed
    await access.invite();
    await settle();
    expect(access.snapshot().load).toBe("forbidden");
  });
});

describe("deciding a request (a device holding `pair`)", () => {
  it("approved as shown, once for two taps, written down before it was sent and let go once known", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))) });
    let heldWhenSent: unknown[] = [];
    given.decides.approve.mockImplementationOnce(async () => {
      heldWhenSent = [...(await given.held.list())];
      return { outcome: "done", value: device("d1") };
    });
    const access = await ready(given);
    await Promise.all([access.approve(shown), access.approve(shown)]);
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(heldWhenSent).toEqual([{ kind: "approve", hostId: HOST, request: shown }]);
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "approved", access: "current", device: { id: "d1" } });
    expect(await given.held.list()).toEqual([]);
  });

  it("not written down: not sent", async () => {
    const shown = request("r1");
    const records = new MemoryRecords();
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))) }, store(records).changes.scope("entry-1"));
    const access = await ready(given);
    records.faults.fail("set");
    await access.approve(shown);
    expect(given.decides.approve).not.toHaveBeenCalled();
    expect(access.snapshot().decisions.r1).toEqual({ step: "refused", code: "storage" });
  });

  it("an answer lost: read by the request (never decided again); still pending proves nothing; its device, its record alone, or neither", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))) });
    given.decides.approve.mockResolvedValue({ outcome: "unknown" });
    const access = await ready(given);
    await access.approve(shown);
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown", decision: "approve" });

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: shown, device: null });
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown", pending: true });
    given.decides.decision.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "unknown", unread: true });
    expect(await given.held.list()).toHaveLength(1); // Kept until it is known

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...shown, state: "approved" }, device: null });
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toEqual({ step: "approved", device: null, access: "gone" }); // History, not access now
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(await given.held.list()).toEqual([]);
  });

  it("an answer lost and the Host restarted since: nothing told, let go", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))) });
    given.decides.reject.mockResolvedValue({ outcome: "unknown" });
    given.decides.decision.mockResolvedValue({ host_id: HOST, request: null, device: null });
    const access = await ready(given);
    await access.reject(shown);
    await access.check("r1");
    expect(access.snapshot().decisions.r1).toEqual({ step: "untold" });
    expect(await given.held.list()).toEqual([]);
  });

  it("O71: while one decision is not known, another request can be seen but not decided", async () => {
    const first = request("r1");
    const newer = request("r2", "Kitchen iPad");
    const given = port({ pairing: jest.fn(async () => view([first, newer], code(G0))) });
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.approve(first);
    expect(access.decidable("r2")).toBe(false);
    await access.approve(newer);
    await access.reject(newer);
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.decides.reject).not.toHaveBeenCalled();

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...first, state: "approved" }, device: device("d1") });
    await access.check("r1");
    expect(access.decidable("r2")).toBe(true);
    await access.approve(newer);
    expect(given.decides.approve).toHaveBeenLastCalledWith(newer, expect.anything());
  });

  it("refused by the Host (decided meanwhile): said so, and may be read again; refused as not this device's (`forbidden`, review of fc60d141): no longer deciding, the page kept, another decided; P08 only once a reading is refused too", async () => {
    const shown = request("r1");
    const other = request("r2", "Kitchen iPad");
    const given = port({ pairing: jest.fn(async () => view([shown, other], code(G0))) });
    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "pairing_decided" });
    const access = await ready(given);
    await access.approve(shown);
    expect(access.snapshot().decisions.r1).toEqual({ step: "refused", code: "pairing_decided" });
    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await access.approve(shown);
    await settle();
    expect(access.snapshot()).toMatchObject({ load: "ready", decisions: { r1: { step: "refused", code: "forbidden" } } });
    expect(access.decidable("r2")).toBe(true);
    await access.approve(other); // Another, still this device's to decide
    expect(access.snapshot().decisions.r2).toMatchObject({ step: "approved" });

    given.decides.reject.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    given.pairing.mockRejectedValue(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" })); // `pair` gone indeed
    await access.reject(shown);
    await settle();
    expect(access.snapshot().load).toBe("forbidden");
  });
});

describe("what this device may decide, and a refusal of one change (review of fc60d141)", () => {
  const local = (id: string): PairingRequest => ({ ...request(id, "This computer's browser"), kind: "local", generation: "local-window" });

  it("a request made at the Host's own computer: never decided from a device, nothing sent, never left deciding; one made with an invitation still is", async () => {
    const own = local("rl");
    const invited = request("r1");
    const given = port({ pairing: jest.fn(async () => view([own, invited], code(G0))) });
    const access = await ready(given);
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["rl", "r1"]); // Shown
    expect(access.mayDecide(own)).toBe(false);
    expect(access.mayDecide(invited)).toBe(true);
    await access.approve(own);
    await access.reject(own);
    expect(given.decides.approve).not.toHaveBeenCalled();
    expect(given.decides.reject).not.toHaveBeenCalled();
    expect(access.snapshot().decisions.rl).toBeUndefined();
    expect(await given.held.list()).toEqual([]);
    await access.approve(invited);
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "approved" });
  });

  it("one change refused as not this device's: what else is held stays, each as it was (an invitation and a revocation not known); the page read again, not P08", async () => {
    const shown = request("r1");
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))), devices: jest.fn(async () => [device("d1"), device("d2")]) });
    const access = await ready(given);
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await access.invite(); // Its answer lost
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    await access.revoke("d2"); // Its answer lost
    await settle();
    expect(await given.held.list()).toHaveLength(2);

    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await access.approve(shown);
    await settle();
    expect(access.snapshot()).toMatchObject({ load: "ready", decisions: { r1: { step: "refused", code: "forbidden" } }, invite: { step: "unknown" }, revocations: { d2: { step: "unknown" } } });
    expect((await given.held.list()).map((change) => change.kind).sort()).toEqual(["invite", "revoke"]);
  });

  it("a revocation sent again and refused as not this device's: the first still not known, kept; the page read again, not P08", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1"), device("d2")]) });
    const access = await ready(given);
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    await access.revoke("d2");
    await access.checkRevoke("d2"); // Still listed: says nothing
    expect(access.snapshot().revocations.d2).toMatchObject({ step: "unknown", listed: true });
    given.revoke.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await access.revoke("d2"); // Sent again
    expect(given.revoke).toHaveBeenCalledTimes(2);
    await settle();
    expect(access.snapshot()).toMatchObject({ load: "ready", revocations: { d2: { step: "unknown", attempt: "forbidden" } } });
    expect(await given.held.list()).toHaveLength(1);
  });
});

describe("a decision's recovery outlives its page (review of 69161a32, item 2)", () => {
  it("approve A, answer lost, page closed and shown again: A still checked, B seen but not approved", async () => {
    const a = request("r1");
    const b = request("r2", "Kitchen iPad");
    const { changes } = store();
    const given = port({ pairing: jest.fn(async () => view([a, b], code(G0))) }, changes.scope("entry-1"));
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const first = await ready(given);
    await first.approve(a);
    first.leave(); // Close

    const again = await ready(given); // Back: a new page, its own service
    expect(again.snapshot().decisions.r1).toMatchObject({ step: "unknown", decision: "approve" });
    expect(again.snapshot().decided.r1).toEqual(a);
    expect(again.decidable("r2")).toBe(false);
    await again.approve(b);
    expect(given.decides.approve).toHaveBeenCalledTimes(1); // B never sent

    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...a, state: "approved" }, device: device("d1") });
    await again.check("r1");
    expect(again.snapshot().decisions.r1).toMatchObject({ step: "approved", access: "current" });
    expect(again.decidable("r2")).toBe(true);
  });

  it("the App restarted: what was written down is found again by the same Host's page, never another's", async () => {
    const a = request("r1");
    const records = new MemoryRecords();
    const before = port({ pairing: jest.fn(async () => view([a], code(G0))) }, store(records).changes.scope("entry-1"));
    before.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    await (await ready(before)).approve(a);

    const restarted = store(records).changes; // Another runtime, the same storage
    const same = await ready(port({ pairing: jest.fn(async () => view([a], code(G0))) }, restarted.scope("entry-1")));
    expect(same.snapshot().decisions.r1).toMatchObject({ step: "unknown" });
    const other = await ready(port({ pairing: jest.fn(async () => view([a], code(G0))) }, restarted.scope("entry-2")));
    expect(other.snapshot().decisions).toEqual({}); // Another saved Host: nothing of entry-1's
  });

  it("closed while the approval is still being sent: the page shown again waits on the same answer, sends nothing", async () => {
    const a = request("r1");
    const answer = later<Change<DeviceView>>();
    const given = port({ pairing: jest.fn(async () => view([a], code(G0))) });
    given.decides.approve.mockReturnValueOnce(answer.promise);
    const first = await ready(given);
    const sending = first.approve(a);
    await settle();
    first.leave();

    const again = await ready(given);
    expect(again.snapshot().decisions.r1).toEqual({ step: "deciding", decision: "approve" });
    expect(again.decidable("r2")).toBe(false);
    answer.resolve({ outcome: "done", value: device("d1") });
    await sending;
    await settle();
    expect(again.snapshot().decisions.r1).toMatchObject({ step: "approved", access: "current" });
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(await given.held.list()).toEqual([]);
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

  it("an answer lost: still listed proves nothing (kept unknown, never 'not revoked'); gone settles it; sent again only when asked, the same revocation", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "unknown", listed: false, unread: false, attempt: null });
    await access.checkRevoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "unknown", listed: true, unread: false, attempt: null });
    expect(given.revoke).toHaveBeenCalledTimes(1); // Never sent again by the check
    expect(await given.held.list()).toHaveLength(1);

    await access.revoke("d1"); // Asked: the same revocation again
    expect(given.revoke).toHaveBeenCalledTimes(2);
    expect(given.revoke.mock.calls.map((call) => call[0])).toEqual(["d1", "d1"]);
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
  });

  it("an answer lost, the device gone at the next reading: revoked, let go", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    given.devices.mockResolvedValue([]);
    await access.checkRevoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
    expect(await given.held.list()).toEqual([]);
  });

  it("an answer lost, and the Host unread too: still not known", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValue({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    given.pairing.mockRejectedValue(new HostError("unreachable", "No route"));
    await access.checkRevoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "unknown", listed: false, unread: true, attempt: null });
  });

  it("already gone on the Host (not found): revoked, which is what was asked", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValue({ outcome: "refused", code: "not_found" });
    const access = await ready(given);
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
  });

  it("an answer lost, page closed and shown again: still not known, from what was written down", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    const first = await ready(given);
    await first.revoke("d1");
    first.leave();
    const again = await ready(given);
    expect(again.snapshot().revocations.d1).toEqual({ step: "unknown", listed: false, unread: false, attempt: null });
  });
});

/** A Host's codes as the Host keeps them: one made only while the code it replaces is current
 * (a code is never current again), an operation's result kept and answered as made; restarted,
 * it keeps neither its current code nor its operations. `first`: a code current from the start;
 * `stamp`: the Host's clock for the nth code made (a second apart by default). */
function hostCodes(first: string | null = null, stamp = (made: number) => new Date(Date.UTC(2026, 11, 8, 0, 0, made)).toISOString()) {
  let current: string | null = first;
  let made = 0;
  const operations = new Map<string, IssuedCode>();
  return {
    get current() {
      return current;
    },
    restart() {
      current = null;
      operations.clear();
    },
    make(operation: string, replaces: string | null): Change<IssuedCode> {
      const known = operations.get(operation);
      if (known !== undefined) return { outcome: "done", value: known };
      if (replaces !== current) return { outcome: "refused", code: "pairing_code_changed" };
      made += 1;
      current = String(made).padStart(16, "0");
      const value = { ...issued(current), created_at: stamp(made) };
      operations.set(operation, value);
      return { outcome: "done", value };
    },
    recover(operation: string): CodeOperation | null {
      const value = operations.get(operation);
      return value === undefined ? null : { host_id: HOST, operation, state: "done", issued: value };
    },
    view: () => view([], current === null ? null : code(current)),
  };
}

const OP_A = "aW52aXRhdGlvbi1hLTAwMDE";
const OP_B = "aW52aXRhdGlvbi1iLTAwMDE";

describe("an invitation's late success lets go only what it proves (review of 82d4343a, item 1)", () => {
  it("two runtimes on one storage: A made, its answer late in one; the other recovers A, makes B, B's answer lost; A's answer then (its page left) keeps B, found again after a restart", async () => {
    const records = new MemoryRecords();
    const shared = runtimeLock(`shared-${(locks += 1)}`); // Both runtimes' writers hold one lock
    const runtime = () => new HeldChanges({ records, lock: shared }).scope("entry-1");
    const host = hostCodes();
    const late = later<void>();
    const reads = { pairing: jest.fn(async () => host.view()), recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)) };

    // Runtime one: A, made by the Host at once, its answer late.
    const one = port({ ...reads, invite: jest.fn(async (_hostId: string, operation: string, replaces: string | null) => { const made = host.make(operation, replaces); await late.promise; return made; }) }, runtime());
    const first = new HostAccess(one, { clock: still, newOperation: () => OP_A });
    await first.load();
    const sendingA = first.invite();
    await settle();

    // Runtime two: finds A held (not its own to wait on), recovers it, then makes B, whose answer is lost.
    const two = port({ ...reads, invite: jest.fn(async (_hostId: string, operation: string, replaces: string | null) => (host.make(operation, replaces), { outcome: "unknown" as const })) }, runtime());
    const second = new HostAccess(two, { clock: still, newOperation: () => OP_B });
    await second.load();
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A });
    await second.checkInvite();
    expect(second.snapshot().invite).toMatchObject({ step: "shown" }); // A, recovered
    await second.invite();
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });

    first.leave(); // A's page left; its answer arrives after
    late.resolve();
    await sendingA;
    await settle();
    expect((await two.held.list()).map((change) => (change as { operation: string }).operation)).toEqual([OP_B]);

    // Closed and opened again, or the App restarted: B is still checked, and recovered.
    const third = new HostAccess(port(reads, runtime()), { clock: still, newOperation });
    await third.load();
    expect(third.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
    await third.checkInvite();
    expect(third.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(await one.held.list()).toEqual([]);
  });

  it("an ordinary replacement still lets go the earlier one it proves dead: A not arrived, B made replacing the same (non-null) code", async () => {
    const host = hostCodes("00000000000000ff");
    const ops = [OP_A, OP_B];
    const given = port({ pairing: jest.fn(async () => host.view()), recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)), invite: jest.fn(async (_hostId: string, operation: string, replaces: string | null) => (operation === OP_A ? { outcome: "unknown" as const } : host.make(operation, replaces))) });
    const access = new HostAccess(given, { clock: still, newOperation: () => ops.shift()! });
    await access.load();
    await access.invite(); // A: not arrived
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", missing: true });
    await access.inviteAnother(); // B, replacing the code A would have
    expect(access.snapshot().invite).toMatchObject({ step: "shown" });
    await settle(); // The reading after B's answer: B's record let go
    expect(await given.held.list()).toEqual([]); // A can never be made: let go
    expect(host.make(OP_A, "00000000000000ff")).toEqual({ outcome: "refused", code: "pairing_code_changed" }); // As the Host says
  });

  it("review of d5f04912: A made replacing none, its answer late; the Host restarted (none current again); B made replacing none, its answer lost; A's answer then keeps B, found again after a restart, nothing made by recovering", async () => {
    const records = new MemoryRecords();
    const shared = runtimeLock(`shared-${(locks += 1)}`);
    const runtime = () => new HeldChanges({ records, lock: shared }).scope("entry-1");
    const host = hostCodes();
    const late = later<void>();
    const reads = { pairing: jest.fn(async () => host.view()), recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)) };

    const one = port({ ...reads, invite: jest.fn(async (_hostId: string, operation: string, replaces: string | null) => { const made = host.make(operation, replaces); await late.promise; return made; }) }, runtime());
    const first = new HostAccess(one, { clock: still, newOperation: () => OP_A });
    await first.load();
    const sendingA = first.invite(); // A replacing none: made, its answer late
    await settle();

    const makes = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal) => (host.make(operation, replaces), { outcome: "unknown" as const }));
    const second = new HostAccess(port({ ...reads, invite: makes }, runtime()), { clock: still, newOperation: () => OP_B });
    await second.load();
    await second.checkInvite();
    expect(second.snapshot().invite).toMatchObject({ step: "shown" }); // A, recovered

    host.restart(); // None current again
    await second.load();
    expect(second.snapshot().code).toBeNull();
    await second.invite(); // B replacing none: made, its answer lost
    expect(makes).toHaveBeenLastCalledWith(HOST, OP_B, null, expect.anything());
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });

    first.leave();
    late.resolve(); // A's answer, late
    await sendingA;
    await settle();
    expect((await runtime().list()).map((change) => (change as { operation: string }).operation)).toEqual([OP_B]);

    const reopened = new HostAccess(port(reads, runtime()), { clock: still, newOperation });
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(makes).toHaveBeenCalledTimes(1); // Nothing made by recovering
    expect(await runtime().list()).toEqual([]);
  });
});

describe("an invitation made between the two readings is recovered (review of 82d4343a, item 2)", () => {
  /** A port whose A arrives right after the check's first question to the Host. `first`: a
   * code current from the start (A replacing it). */
  function racing(first: string | null = null) {
    const host = hostCodes(first);
    const arriving = { armed: false };
    const arrive = () => {
      if (!arriving.armed) return;
      arriving.armed = false;
      host.make(OP_A, first);
    };
    const given = port({
      pairing: jest.fn(async () => {
        const read = host.view();
        arrive();
        return read;
      }),
      recover: jest.fn(async (_hostId: string, operation: string) => {
        const found = host.recover(operation);
        arrive();
        return found;
      }),
      invite: jest.fn(async (): Promise<Change<IssuedCode>> => ({ outcome: "unknown" })), // A: on its way
    });
    return { host, arriving, given };
  }

  it("A arriving between the two: recovered as made, never taken for lost; nothing made by checking", async () => {
    const { host, arriving, given } = racing();
    const access = new HostAccess(given, { clock: still, newOperation: () => OP_A });
    await access.load();
    await access.invite();
    arriving.armed = true;
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(await given.held.list()).toEqual([]);
  });

  it("no record, the code it replaces still current when read: kept; read failing, another Host, the verification ended, still being made: kept", async () => {
    const { given } = racing();
    const access = new HostAccess(given, { clock: still, newOperation: () => OP_A });
    await access.load();
    await access.invite();
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", missing: true });

    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", unread: true });
    given.recover.mockRejectedValueOnce(new HostError("unreachable", "No route"));
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", unread: true });
    given.recover.mockResolvedValueOnce("other_host");
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", elsewhere: true });
    given.recover.mockResolvedValueOnce({ host_id: HOST, operation: OP_A, state: "pending", issued: null });
    await access.checkInvite();
    expect(access.snapshot().invite).toMatchObject({ step: "unknown", pending: true });
    expect(await given.held.list()).toHaveLength(1); // Kept through every one
  });

  it("the owner's verification ending between the reading and the asking: locked, A kept, asked again once verified", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, session } = owner(devices);
    session({ state: "verified", endsAt: Date.now() + 300_000 });
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.invite();
    given.recover.mockResolvedValueOnce("lapsed");
    await access.checkInvite();
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed" });
    expect(await given.held.list()).toHaveLength(1);
  });

  it("truly gone: no record after another code was read in place of the (non-null) one it replaces, the Host can never make it: said so, let go", async () => {
    const FIRST = "00000000000000ff";
    const { host, given } = racing(FIRST);
    const access = new HostAccess(given, { clock: still, newOperation: () => OP_A });
    await access.load();
    await access.invite();
    host.make("b3RoZXItY29kZS1vcGVyYQ", FIRST); // Another code made first
    await access.checkInvite();
    expect(access.snapshot().invite).toEqual({ step: "untold" });
    expect(await given.held.list()).toEqual([]);
    expect(host.make(OP_A, FIRST)).toEqual({ outcome: "refused", code: "pairing_code_changed" });
  });

  it("review of 52419f4c: A replacing none, on its way; B made; the Host restarts between the reading and the asking; no record of A: kept, and once A arrives (its answer lost) a reopened page recovers it, nothing made by checking", async () => {
    const records = new MemoryRecords();
    const shared = runtimeLock(`shared-${(locks += 1)}`);
    const runtime = () => new HeldChanges({ records, lock: shared }).scope("entry-1");
    const host = hostCodes();
    let arriveA: () => void = () => undefined;
    const sent = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => {
      arriveA = () => void host.make(operation, replaces); // On its way: arrives later, its answer lost
      return { outcome: "unknown" };
    });
    const first = new HostAccess(port({ pairing: jest.fn(async () => host.view()), invite: sent }, runtime()), { clock: still, newOperation: () => OP_A });
    await first.load();
    await first.invite(); // A, replacing none
    host.make("b3RoZXItY2xpZW50cy1iMQ", null); // Another client's B

    const restartBeforeAsking = { armed: false }; // Armed for the check only
    const reads = {
      pairing: jest.fn(async () => {
        const read = host.view();
        if (restartBeforeAsking.armed) {
          restartBeforeAsking.armed = false;
          host.restart(); // Between the reading (B) and the asking: none current again
        }
        return read;
      }),
      recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)),
    };
    const second = new HostAccess(port(reads, runtime()), { clock: still, newOperation });
    await second.load();
    restartBeforeAsking.armed = true;
    await second.checkInvite();
    expect(second.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A, missing: true });
    expect(await runtime().list()).toHaveLength(1); // Kept, its way back
    expect(host.current).toBeNull(); // Asking changed nothing

    arriveA(); // A arrives: the Host, none current, makes it; its answer lost
    expect(host.recover(OP_A)).toMatchObject({ state: "done" });
    const reopened = new HostAccess(port({ pairing: jest.fn(async () => host.view()), recover: reads.recover }, runtime()), { clock: still, newOperation });
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A });
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(sent).toHaveBeenCalledTimes(1); // Nothing made by checking
    expect(await runtime().list()).toEqual([]);
  });
});

describe("every invitation held is asked about, the newest shown (review of 0d127e7f)", () => {
  const OP_C1 = "aW52aXRhdGlvbi1jLTAwMDE";
  const OP_C2 = "aW52aXRhdGlvbi1jLTAwMDI";
  const held = (records: MemoryRecords, lock: string) => new HeldChanges({ records, lock: runtimeLock(lock) }).scope("entry-1");
  const operationsOf = async (changes: ScopedChanges) => (await changes.list()).map((change) => (change as { operation: string }).operation);

  /** A Host as it keeps its codes, the page's invitations sent through `sent`, the reopened page
   * asking through the same Host; storage shared. */
  function setting(sent: (host: ReturnType<typeof hostCodes>, operation: string, replaces: string | null) => Change<IssuedCode>, first: string | null = null) {
    const records = new MemoryRecords();
    const lock = `shared-${(locks += 1)}`;
    const host = hostCodes(first);
    const reads = { pairing: jest.fn(async () => host.view()), recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)) };
    const invite = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal) => sent(host, operation, replaces));
    const ops = [OP_A, OP_B];
    const page = new HostAccess(port({ ...reads, invite }, held(records, lock)), { clock: still, newOperation: () => ops.shift()! });
    const reopen = () => new HostAccess(port(reads, held(records, lock)), { clock: still, newOperation });
    return { host, reads, invite, page, reopen, kept: () => operationsOf(held(records, lock)) };
  }

  it("A not arrived; B asked for and confirmed, made, its answer lost; [A, B] held: reopened, B is taken up and recovered, A kept, nothing made", async () => {
    const { host, reads, invite, page, reopen, kept } = setting((host, operation, replaces) => (operation === OP_B && host.make(operation, replaces), { outcome: "unknown" }));
    await page.load();
    await page.invite(); // A, replacing none: never arrives
    await page.checkInvite();
    expect(page.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A, missing: true });
    await page.inviteAnother(); // B, confirmed: made, its answer lost
    expect(page.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
    expect(await kept()).toEqual([OP_A, OP_B]);
    page.leave();

    const reopened = reopen();
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B }); // The one asked for last
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(reads.recover.mock.calls.map((call) => call[1])).toContain(OP_B);
    expect(await kept()).toEqual([OP_A]); // A still not known: kept, never taken for failed
    expect(invite).toHaveBeenCalledTimes(2); // Nothing made by checking
  });

  it("the other way round: A arrives and is made, B never does; the newest (B) shown, the check finds A made and shows it, B kept", async () => {
    let arriveA = () => undefined as unknown;
    const { host, invite, page, reopen, kept } = setting((host, operation, replaces) => {
      if (operation === OP_A) arriveA = () => host.make(operation, replaces);
      return { outcome: "unknown" };
    });
    await page.load();
    await page.invite();
    await page.checkInvite(); // A: no record yet
    await page.inviteAnother(); // B: never arrives
    arriveA(); // A arrives, the Host having none: made, its answer lost
    page.leave();

    const reopened = reopen();
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } }); // A, found by asking
    expect(await kept()).toEqual([OP_B]); // B, replacing none, may still arrive: kept
    expect(invite).toHaveBeenCalledTimes(2);
  });

  it("the shown one ended unmade while another is still not known: that one shown in its place, kept", async () => {
    const { host, page, reopen, kept } = setting(() => ({ outcome: "unknown" })); // Neither arrives
    await page.load();
    await page.invite(); // A, replacing none
    host.make(OP_C1, null); // Another client's C1
    await page.load();
    await page.inviteAnother(); // B, replacing C1, confirmed
    host.make(OP_C2, host.current); // Another client's C2, replacing C1: B can never be made
    page.leave();

    const reopened = reopen();
    await reopened.load();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_A, missing: true }); // B gone; A in its place
    expect(await kept()).toEqual([OP_A]);
  });
});

const OP_C = "aW52aXRhdGlvbi1jLTAwMDM";

/** A made, its answer lost; the page reads the Host's code then (`between`: what is made
 * before it does); B asked for and confirmed, held back on its way. Reopened, B is taken up,
 * and arrives once the check has read the Host's code, before asking (`unreadAfter`: no Host
 * answers the reading after that, once). */
async function bArrivingAfterTheReading(host: ReturnType<typeof hostCodes>, between: () => void = () => undefined, recover?: (operation: string) => Promise<unknown>, unreadAfter = false) {
  const records = new MemoryRecords();
  const lock = `shared-${(locks += 1)}`;
  const changes = () => new HeldChanges({ records, lock: runtimeLock(lock) }).scope("entry-1");
  let arriveB = () => undefined as unknown;
  const sent = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => {
    if (operation === OP_A) host.make(operation, replaces); // Made, its answer lost
    else arriveB = () => host.make(operation, replaces);
    return { outcome: "unknown" };
  });
  const ops = [OP_A, OP_B];
  const plain = { pairing: jest.fn(async () => host.view()), recover: jest.fn(async (_hostId: string, operation: string) => host.recover(operation)) };
  const page = new HostAccess(port({ ...plain, invite: sent }, changes()), { clock: still, newOperation: () => ops.shift()! });
  await page.load();
  await page.invite(); // A
  between();
  await page.load(); // The Host's code read (A's, or what was made since)
  const before = host.current;
  await page.inviteAnother(); // B, replacing it: held back
  expect(sent).toHaveBeenLastCalledWith(HOST, OP_B, before, expect.anything());
  page.leave();

  const arming = { armed: false, failing: false };
  const reads = {
    pairing: jest.fn(async () => {
      if (arming.failing) {
        arming.failing = false;
        throw new HostError("unreachable", "offline");
      }
      const read = host.view();
      if (arming.armed) {
        arming.armed = false;
        arming.failing = unreadAfter;
        arriveB(); // After the reading, before the asking: B made, replacing that code
      }
      return read;
    }),
    recover: jest.fn(async (_hostId: string, operation: string) => (recover !== undefined && operation === OP_A ? recover(operation) : host.recover(operation))) as AccessPort["recover"],
  };
  const reopened = new HostAccess(port(reads, changes()), { clock: still, newOperation });
  await reopened.load();
  expect(reopened.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
  arming.armed = true;
  await reopened.checkInvite();
  return { reopened, sent, reads, reopen: () => new HostAccess(port(reads, changes()), { clock: still, newOperation }), kept: async () => (await changes().list()).map((change) => (change as { operation: string }).operation) };
}


describe("of several made, the one the Host made last is shown; asking about another stopped is said (review of 0ee72b0b)", () => {
  it("item 1: A read as the Host's code, B made after the reading: B shown, never A for being read; current at the next reading", async () => {
    const host = hostCodes();
    const { reopened, sent, kept } = await bArrivingAfterTheReading(host);
    const b = host.current;
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: b } });
    expect(await kept()).toEqual([]); // Both known made
    await reopened.load();
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(sent).toHaveBeenCalledTimes(2); // Nothing made by checking
  });

  it("item 1, its order: A then another client's C, B made after the reading replacing C; none the code read: the one made last (B), never A for B's record being let go first", async () => {
    const host = hostCodes();
    const { reopened, kept } = await bArrivingAfterTheReading(host, () => void host.make(OP_C, host.current));
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
    expect(await kept()).toEqual([]);
  });

  it("item 1: B replaced A though the Host's clock went back between them: B, as the one that replaced A", async () => {
    const host = hostCodes(null, (made) => new Date(Date.UTC(2026, 11, 8, 0, 0, 60 - made)).toISOString());
    const { reopened } = await bArrivingAfterTheReading(host);
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
  });

  it.each([
    ["no Host answered", async () => Promise.reject(new HostError("unreachable", "offline")), { load: "ready", current: false }],
    ["another Host answered", async () => "other_host", { load: "elsewhere" }],
    ["the verification ended", async () => "lapsed", { load: "locked", lock: "lapsed" }],
  ])("item 2: B found made, asking about A then stopped (%s): said of the page; B shown, not confirmed (review of ba93b774), A and B held; read again and checked on, B confirmed, both let go", async (_what, fail, said) => {
    const host = hostCodes();
    let failing = true;
    const { reopened, kept } = await bArrivingAfterTheReading(host, () => undefined, async (operation) => (failing ? fail() : host.recover(operation)));
    expect(reopened.snapshot()).toMatchObject(said);
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", confirmed: false, issued: { generation: host.current } });
    expect(reopened.invitation(Date.now())).toBe("unconfirmed");
    expect(await kept()).toEqual([OP_A, OP_B]); // A not known; B made, not known current: kept
    expect(reopened.snapshot().heldInvites).toBe(1); // A, beside B
    await reopened.invite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } }); // Nothing made by itself meanwhile

    failing = false; // The Host answering again (verified again, its own again)
    await reopened.load();
    await reopened.checkInvite();
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", confirmed: true, issued: { generation: host.current } });
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(await kept()).toEqual([]); // A made and ended, B current: both known
    expect(reopened.snapshot().heldInvites).toBe(0);
  });
});

describe("a made invitation said current only by the Host's code read after it; held ones checked on (review of ba93b774)", () => {
  it("item 1: B found made after the check read A: the Host's code read again with it, B current at once (no later reading), nothing else made", async () => {
    const host = hostCodes();
    const { reopened, reads, sent, kept } = await bArrivingAfterTheReading(host);
    const readings = reads.pairing.mock.calls.length;
    expect(reopened.snapshot().code?.generation).toBe(host.current);
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(reads.pairing.mock.calls.length).toBe(readings); // No reading since: as the check left it
    expect(sent).toHaveBeenCalledTimes(2); // A and B only
    expect(await kept()).toEqual([]);
  });

  it("item 1: the reading after the asking failed: B not confirmed, never said ended, nothing made by itself, both held; reopened (the App restarted), checked again: B current", async () => {
    const host = hostCodes();
    const { reopened, sent, kept, reopen } = await bArrivingAfterTheReading(host, () => undefined, undefined, true);
    expect(reopened.snapshot()).toMatchObject({ current: false, invite: { step: "shown", confirmed: false } });
    expect(reopened.invitation(Date.now())).toBe("unconfirmed");
    await reopened.invite();
    expect(sent).toHaveBeenCalledTimes(2); // A and B only
    expect(await kept()).toEqual([OP_A, OP_B]);
    reopened.leave();

    const again = reopen();
    await again.load();
    expect(again.snapshot().invite).toMatchObject({ step: "unknown", operation: OP_B });
    await again.checkInvite();
    expect(again.snapshot().invite).toMatchObject({ step: "shown", confirmed: true, issued: { generation: host.current } });
    expect(again.invitation(Date.now())).toBe("active");
    expect(await kept()).toEqual([]);
  });

  it("item 2, as reported: B made; asking about A found no Host; the Host restarted; A, replacing none, arrived and was made. A reading alone asks nothing (A still beside); checking on asks A: A current, shown", async () => {
    const host = hostCodes();
    const records = new MemoryRecords();
    const lock = `shared-${(locks += 1)}`;
    const changes = () => new HeldChanges({ records, lock: runtimeLock(lock) }).scope("entry-1");
    let arriveA = () => undefined as unknown;
    const sent = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => {
      if (operation === OP_A) arriveA = () => host.make(operation, replaces); // Held back on its way
      else host.make(operation, replaces); // Made, its answer lost
      return { outcome: "unknown" };
    });
    const ops = [OP_A, OP_B];
    let offline = false;
    const reads = {
      pairing: jest.fn(async () => host.view()),
      recover: jest.fn(async (_hostId: string, operation: string) => {
        if (offline && operation === OP_A) throw new HostError("unreachable", "offline");
        return host.recover(operation);
      }),
    };
    const page = new HostAccess(port({ ...reads, invite: sent }, changes()), { clock: still, newOperation: () => ops.shift()! });
    await page.load();
    await page.invite(); // A, replacing none
    await page.checkInvite(); // No record of it yet: kept
    await page.inviteAnother(); // B, replacing none: made
    page.leave();

    const reopened = new HostAccess(port(reads, changes()), { clock: still, newOperation });
    await reopened.load();
    offline = true;
    await reopened.checkInvite(); // B found made; A not asked
    expect(reopened.snapshot()).toMatchObject({ current: false, heldInvites: 1, invite: { step: "shown", confirmed: false } });
    host.restart();
    arriveA(); // A arrives: made
    offline = false;

    await reopened.load(); // Try again (the facts): the code read; A not asked by it
    expect(reopened.snapshot()).toMatchObject({ current: true, heldInvites: 1 });
    expect(reopened.invitation(Date.now())).toBe("replaced"); // B, read as ended: the Host restarted
    const askedA = reads.recover.mock.calls.filter((call) => call[1] === OP_A).length;
    await reopened.invite();
    expect(sent).toHaveBeenCalledTimes(2); // Nothing made by itself while A is not known

    await reopened.checkInvite(); // Continue checking
    expect(reads.recover.mock.calls.filter((call) => call[1] === OP_A).length).toBe(askedA + 1);
    expect(reopened.snapshot()).toMatchObject({ heldInvites: 0, invite: { step: "shown", confirmed: true, operation: OP_A, issued: { generation: host.current } } });
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(await operationsOfHeld(changes())).toEqual([]);
  });

  it("item 3: A, then another client's C, then B replacing C, made after the reading, the Host's clock gone back: B, as the code read after asking says; never by the clock", async () => {
    const host = hostCodes(null, (made) => new Date(Date.UTC(2026, 11, 8, 0, 0, 60 - made)).toISOString());
    const { reopened, kept } = await bArrivingAfterTheReading(host, () => void host.make(OP_C, host.current));
    expect(reopened.snapshot().invite).toMatchObject({ step: "shown", confirmed: true, issued: { generation: host.current } });
    expect(reopened.invitation(Date.now())).toBe("active");
    expect(await kept()).toEqual([]);
  });

  it("item 3: none of those made is the code read after asking (another made since): none said current; said ended, records let go, nothing made", async () => {
    const host = hostCodes();
    const { reopened, sent, kept } = await bArrivingAfterTheReading(host, () => undefined, async (operation) => {
      const found = host.recover(operation);
      host.make("aW52aXRhdGlvbi1kLTAwMDQ", host.current); // Another client's D, meanwhile
      return found;
    });
    expect(reopened.invitation(Date.now())).toBe("replaced");
    expect(await kept()).toEqual([]);
    expect(sent).toHaveBeenCalledTimes(2);
  });
});

async function operationsOfHeld(changes: ScopedChanges): Promise<string[]> {
  return (await changes.list()).map((change) => (change as { operation: string }).operation);
}

describe("a reading begun before an invitation's answer never takes the place of what it told (review of a49ef52e)", () => {
  const G_A = "00000000000000aa";

  /** A Host keeping its codes (`first` current); its device list, when `holding`, held back until
   * `release`, and its next pairing, when `holdingPairing`, until `releasePairing`; invitations
   * made at once and answered. */
  function interleaving(first: string | null) {
    const host = hostCodes(first);
    const held = { holding: false, release: () => undefined as void, holdingPairing: false, releasePairing: () => undefined as void };
    const pairing = jest.fn(async () => {
      if (held.holdingPairing) {
        held.holdingPairing = false;
        await new Promise<void>((done) => (held.releasePairing = done));
      }
      return host.view();
    });
    const devices = jest.fn(async (): Promise<readonly DeviceView[]> => {
      if (held.holding) {
        held.holding = false;
        await new Promise<void>((done) => (held.release = done));
      }
      return [];
    });
    const invite = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal) => host.make(operation, replaces));
    const records = new MemoryRecords();
    const lock = `shared-${(locks += 1)}`;
    const changes = () => new HeldChanges({ records, lock: runtimeLock(lock) }).scope("entry-1");
    const given = port({ pairing, devices, invite }, changes());
    return { host, held, pairing, devices, invite, given, changes, page: () => new HostAccess(port({ pairing, devices, invite }, changes()), { clock: still, newOperation }) };
  }

  /** A background reading reads the code (its devices held back); B made and answered meanwhile;
   * the reading then ends, the one begun after B's answer held back (`between`: what the page
   * shows then) and then let go. */
  async function bDuringAReading(first: string | null) {
    const setting = interleaving(first);
    const access = setting.page();
    await access.load();
    setting.held.holding = true;
    const background = access.load(); // Reads the code; its devices held back
    await settle();
    expect(setting.devices).toHaveBeenCalledTimes(2);
    await access.invite(); // B: made, answered
    expect(access.invitation(Date.now())).toBe("active");
    setting.held.holdingPairing = true; // The next reading, begun after B's answer
    setting.held.release();
    await background;
    await settle();
    const between = { code: access.snapshot().code?.generation ?? null, said: access.invitation(Date.now()), readings: setting.pairing.mock.calls.length };
    setting.held.releasePairing();
    await settle();
    return { ...setting, access, between };
  }

  it.each([
    ["A current", G_A],
    ["none current", null],
  ])("as reported (%s): the earlier reading ends after B's answer: B stays current, nothing to create over it; then a reading begun after B's answer", async (_what, first) => {
    const { access, host, pairing, invite, between } = await bDuringAReading(first);
    expect(between).toEqual({ code: host.current, said: "active", readings: 3 }); // The earlier one ended: B as told
    expect(access.snapshot().code?.generation).toBe(host.current);
    expect(access.invitation(Date.now())).toBe("active");
    expect(access.snapshot().invite).toMatchObject({ step: "shown", confirmed: true, issued: { generation: host.current } });
    expect(pairing).toHaveBeenCalledTimes(3); // The first, the earlier one, and one begun after B's answer
    expect(pairing.mock.invocationCallOrder[2]!).toBeGreaterThan(invite.mock.invocationCallOrder[0]!);
  });

  it.each([
    ["another client's C made", (host: ReturnType<typeof hostCodes>, _pairing: jest.Mock) => void host.make("aW52aXRhdGlvbi1jLTAwMDM", host.current), "replaced"],
    ["B used", (host: ReturnType<typeof hostCodes>, pairing: jest.Mock) => void pairing.mockImplementationOnce(async () => view([], code(host.current!, "consumed"))), "used"],
    ["B invalidated", (host: ReturnType<typeof hostCodes>, pairing: jest.Mock) => void pairing.mockImplementationOnce(async () => view([], code(host.current!, "invalidated"))), "invalidated"],
    ["the Host restarted", (host: ReturnType<typeof hostCodes>) => host.restart(), "replaced"],
  ])("after it, a reading begun later still says what became of B (%s)", async (_what, change, said) => {
    const { access, host, pairing } = await bDuringAReading(G_A);
    change(host, pairing);
    await access.load();
    expect(access.invitation(Date.now())).toBe(said);
  });

  it("left and come back after it: nothing held, B the Host's code; creating another replaces B, not refused", async () => {
    const { access, host, changes, page, invite } = await bDuringAReading(G_A);
    const b = host.current;
    access.leave();
    const again = page();
    await again.load();
    expect(again.snapshot()).toMatchObject({ heldInvites: 0, invite: { step: "none" }, code: { generation: b } });
    expect(await changes().list()).toEqual([]);
    await again.invite();
    expect(invite).toHaveBeenLastCalledWith(HOST, expect.any(String), b, expect.anything());
    expect(again.snapshot().invite).toMatchObject({ step: "shown", issued: { generation: host.current } });
  });

  it.each([
    ["C made after B, read before B's answer", "C", "replaced"],
    ["A read before B was made, B answered after", "A", "active"],
  ])("the other order: a reading ends before B's late answer (%s)", async (_what, seen, said) => {
    const setting = interleaving(G_A);
    let answer = () => undefined as void;
    const gate = new Promise<void>((done) => (answer = done));
    setting.invite.mockImplementation(async (_hostId: string, operation: string, replaces: string | null) => {
      if (seen === "C") {
        const made = setting.host.make(operation, replaces); // B made now
        setting.host.make("aW52aXRhdGlvbi1jLTAwMDM", setting.host.current); // And another client's C
        await gate;
        return made;
      }
      await gate; // Read before B is made
      return setting.host.make(operation, replaces);
    });
    const access = setting.page();
    await access.load();
    const creating = access.invite();
    await settle();
    await access.load(); // Begun after B was asked for, ended before its answer
    answer();
    await creating;
    expect(access.invitation(Date.now())).toBe(said);
  });
});

describe("a late answer never undoes what was read after it; requests an invitation ended never decided (review of 36e1a1cb)", () => {
  const OP = "aW52aXRhdGlvbi1iLTAwMDE";
  const G_A = "00000000000000aa";

  /** A Host keeping its codes (`first` current), each code's state as `states` says; B's answer
   * held until `answer`; the reading after B's answer (the third), when `holding`, held until
   * `release`, or failing when `failing`. */
  function lateAnswer(first: string | null) {
    const host = hostCodes(first);
    const states = new Map<string, PairingCode["state"]>();
    const gates = { answer: () => undefined as void, release: () => undefined as void, holding: false, failing: false };
    const answered = new Promise<void>((done) => (gates.answer = done));
    let readings = 0;
    const pairing = jest.fn(async () => {
      readings += 1;
      if (readings >= 3 && gates.failing) throw new HostError("unreachable", "offline");
      if (readings >= 3 && gates.holding) {
        gates.holding = false;
        await new Promise<void>((done) => (gates.release = done));
      }
      return view([], host.current === null ? null : code(host.current, states.get(host.current) ?? "active"));
    });
    const invite = jest.fn(async (_hostId: string, operation: string, replaces: string | null, _signal: AbortSignal) => {
      const made = host.make(operation, replaces);
      await answered;
      return made;
    });
    const records = new MemoryRecords();
    const held = new HeldChanges({ records, lock: runtimeLock(`late-${(locks += 1)}`) }).scope("entry-1");
    const access = new HostAccess(port({ pairing, invite }, held), { clock: still, newOperation: () => OP });
    return { host, states, gates, pairing, access, held };
  }

  it.each([["consumed", "used"], ["invalidated", "invalidated"]] as const)("item 1: B read %s before its late answer: said %s, never active again, its record let go; the reading after it held, still so", async (state, said) => {
    const { host, states, gates, access, held } = lateAnswer(G_A);
    await access.load();
    const creating = access.invite(); // B made; its answer held
    await settle();
    states.set(host.current!, state); // A device approved with B, or B invalidated
    await access.load(); // Begun after B was asked for, before its answer
    gates.holding = true;
    gates.answer();
    await creating;
    expect(access.invitation(Date.now())).toBe(said);
    expect(await held.list()).toEqual([]);
    gates.release();
    await settle();
    expect(access.invitation(Date.now())).toBe(said);
  });

  it("item 1: B made replacing none; the Host restarted and none was read; B's answer late: not confirmed, never active, its record kept; a reading after it then says it ended", async () => {
    const { host, gates, access, held } = lateAnswer(null);
    await access.load();
    const creating = access.invite(); // B, replacing none: made; its answer held
    await settle();
    host.restart();
    await access.load(); // None read: before B, or after a restart? Nothing tells
    gates.holding = true;
    gates.answer();
    await creating;
    expect(access.invitation(Date.now())).toBe("unconfirmed");
    expect(access.snapshot().invite).toMatchObject({ step: "shown", confirmed: false });
    expect(await held.list()).toHaveLength(1); // Its way back kept
    await access.invite();
    expect(access.snapshot().invite).toMatchObject({ step: "shown", confirmed: false }); // Nothing made by itself
    gates.release(); // The reading begun after B's answer: none, after it
    await settle();
    expect(access.invitation(Date.now())).toBe("replaced");
    expect(await held.list()).toEqual([]);
  });

  it("item 1: a reading begun after B's answer says none: B ended (none after a restart); its record let go", async () => {
    const { host, gates, access, held } = lateAnswer(G_A);
    await access.load();
    const creating = access.invite();
    await settle();
    gates.answer();
    await creating;
    await settle();
    expect(access.invitation(Date.now())).toBe("active");
    host.restart();
    await access.load();
    expect(access.invitation(Date.now())).toBe("replaced");
    expect(access.snapshot().code).toBeNull();
    expect(await held.list()).toEqual([]);
  });

  /** A Host whose code is A, a request waiting with A and one of this computer's own; B made at
   * once when asked (A's request ended by it, a request then waiting with B). The page's own
   * reading reads, its devices held back, while B is made; the reading after B's answer `after`. */
  async function aRequestAndB(after: "held" | "failed" | "read") {
    let current = G_A;
    const local: PairingRequest = { ...request("rl", "This computer"), kind: "local", generation: "local-window" };
    const waiting = () => [local, ...(current === G_A ? [request("ra", "Kitchen iPad", G_A)] : [request("rb", "Office iPad", current)])];
    let readings = 0;
    const gates = { holdDevices: false, releaseDevices: () => undefined as void, releaseAfter: () => undefined as void };
    const pairing = jest.fn(async () => {
      readings += 1;
      if (readings === 3 && after === "failed") throw new HostError("unreachable", "offline");
      if (readings === 3 && after === "held") await new Promise<void>((done) => (gates.releaseAfter = done));
      return view(waiting(), code(current));
    });
    const devices = jest.fn(async (): Promise<readonly DeviceView[]> => {
      if (gates.holdDevices) {
        gates.holdDevices = false;
        await new Promise<void>((done) => (gates.releaseDevices = done));
      }
      return [];
    });
    const invite = jest.fn(async (_hostId: string, _operation: string, replaces: string | null): Promise<Change<IssuedCode>> => {
      if (replaces !== current) return { outcome: "refused", code: "pairing_code_changed" };
      current = G1;
      return { outcome: "done", value: issued(G1) };
    });
    const given = port({ pairing, devices, invite });
    const access = await ready(given);
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["rl", "ra"]);
    gates.holdDevices = true;
    const background = access.load(); // Reads A's request; its devices held back
    await settle();
    await access.invite(); // B: the Host ends A's request
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["rl"]);
    gates.releaseDevices();
    await background;
    await settle();
    return { access, given, gates };
  }

  it.each(["held", "failed"] as const)("item 2: A's request read before B, that reading ending after B's answer, the one after it %s: A's request never waiting again; this computer's own still waiting", async (after) => {
    const { access } = await aRequestAndB(after);
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["rl"]);
  });

  it("item 2: the reading after B's answer read: B's own request waiting, A's never", async () => {
    const { access } = await aRequestAndB("read");
    expect(access.snapshot().requests.map((shown) => shown.id)).toEqual(["rl", "rb"]);
  });
});

describe("recovery that could not be made keeps the original (review of 4e7903e3, item 2)", () => {
  it("a revocation sent again, refused by another Host: the first still not known, held; sent again later and done: revoked", async () => {
    const given = port({ devices: jest.fn(async () => [device("d1")]) });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    await access.checkRevoke("d1"); // Still listed
    given.revoke.mockResolvedValueOnce({ outcome: "refused", code: "other_host" });
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "unknown", listed: true, unread: false, attempt: "other_host" });
    expect(await given.held.list()).toEqual([{ kind: "revoke", hostId: HOST, deviceId: "d1" }]);
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
    expect(await given.held.list()).toEqual([]);
  });

  it("the owner's revocation sent again as the verification ended: kept; after verifying, its way back is there", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1")]);
    const { given, session } = owner(devices);
    session({ state: "verified", endsAt: Date.now() + 300_000 });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    const access = await ready(given);
    await access.revoke("d1");
    await access.checkRevoke("d1");
    given.revoke.mockResolvedValueOnce({ outcome: "not_verified" });
    await access.revoke("d1");
    expect(access.snapshot()).toMatchObject({ load: "locked", lock: "lapsed" });
    expect(await given.held.list()).toHaveLength(1);
    await access.verify();
    expect(access.snapshot().revocations.d1).toMatchObject({ step: "unknown" }); // Shown again, never hidden
    await access.checkRevoke("d1");
    await access.revoke("d1");
    expect(access.snapshot().revocations.d1).toEqual({ step: "revoked" });
  });
});

describe("a result known, its record not let go (review of 4e7903e3, item 3)", () => {
  it("A approved, letting its record go failed once: A shown approved, never sent again; let go at the next reading, B decided", async () => {
    const a = request("r1");
    const b = request("r2", "Kitchen iPad");
    const records = new MemoryRecords();
    const given = port({ pairing: jest.fn(async () => view([a, b], code(G0))) }, store(records).changes.scope("entry-1"));
    const access = await ready(given);
    records.faults.fail("set", 2, { skip: 1 }); // Written down; letting it go fails, and at the reading after
    await access.approve(a);
    await settle();
    expect(access.snapshot().decisions.r1).toMatchObject({ step: "approved", access: "current" });
    expect(access.snapshot().clearing).toBe(true);
    expect(await given.held.list()).toHaveLength(1);
    await access.load(); // Storage works again: let go by itself, at the next reading
    expect(access.snapshot().clearing).toBe(false);
    expect(await given.held.list()).toEqual([]);
    await access.approve(b);
    expect(given.decides.approve.mock.calls.map((call) => call[0].id)).toEqual(["r1", "r2"]);
  });

  it("still failing when B is asked: B not sent, said so; asked again once storage works, A let go first and B sent", async () => {
    const a = request("r1");
    const b = request("r2", "Kitchen iPad");
    const records = new MemoryRecords();
    const given = port({ pairing: jest.fn(async () => view([a, b], code(G0))) }, store(records).changes.scope("entry-1"));
    const access = await ready(given);
    records.faults.fail("set", 3, { skip: 1 }); // Letting A go fails at the reading after, and at B
    await access.approve(a);
    await settle();
    await access.approve(b);
    expect(access.snapshot().decisions.r2).toEqual({ step: "refused", code: "clearing" });
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    await access.clear(); // Asked: storage works again
    expect(access.snapshot().clearing).toBe(false);
    await access.approve(b);
    expect(given.decides.approve.mock.calls.map((call) => call[0].id)).toEqual(["r1", "r2"]);
  });
});

describe("a page left", () => {
  it("shows nothing that arrives after it; what it sent is kept for the next page", async () => {
    const shown = request("r1");
    const invited = later<Change<IssuedCode>>();
    const approved = later<Change<DeviceView>>();
    const revoked = later<Change<DeviceView>>();
    const given = port({ pairing: jest.fn(async () => view([shown], code(G0))), devices: jest.fn(async () => [device("d1")]), invite: jest.fn(() => invited.promise), revoke: jest.fn(() => revoked.promise) });
    given.decides.approve.mockReturnValue(approved.promise);
    const access = await ready(given);
    const pending = [access.invite(), access.approve(shown), access.revoke("d1")];
    await settle();
    access.leave();
    invited.resolve({ outcome: "unknown" });
    approved.resolve({ outcome: "unknown" });
    revoked.resolve({ outcome: "unknown" });
    await Promise.all(pending);
    expect(access.snapshot()).toMatchObject({ load: "reading", invite: { step: "none" }, decisions: {}, revocations: {} });
    expect((await given.held.list()).map((change) => change.kind).sort()).toEqual(["approve", "invite", "revoke"]);
  });

  it("reads again while shown, and no more once left, even with a read under way then", async () => {
    const timers: (() => void)[] = [];
    const clock = { now: () => Date.now(), setTimeout: (work: () => void) => timers.push(work), clearTimeout: () => undefined };
    const reading = later<PairingView>();
    const given = port();
    const access = new HostAccess(given, { clock, newOperation });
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
    const access = new HostAccess(given, { clock: still, newOperation });
    const loading = access.load();
    await settle(); // The Host asked
    access.leave();
    expect(seen!.aborted).toBe(true);
    reading.resolve(view([request("r1")]));
    await loading;
    expect(access.snapshot().requests).toEqual([]);
  });
});

describe("a device's port (its supervisor)", () => {
  const entry = { credential: { deviceId: "d0", scopes: ["manage", "pair"] } } as unknown as HostEntry;
  const held = store().changes.scope("entry-1");

  function supervisor(client: Partial<HostClient>, before: Error | null = null): BorrowedSupervisor {
    return {
      operate: async <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>) => {
        if (before !== null) throw before; // Refused before the credential went (route, identity)
        return work(client as HostClient, new AbortController().signal);
      },
    } as unknown as BorrowedSupervisor;
  }

  it("a change's outcome: done; the Host's refusal (its code); a server failure after sending: not known; nothing sent: refused", async () => {
    const signal = new AbortController().signal;
    const named: string[] = [];
    const done = devicePort(entry, supervisor({ newCode: async (operation: string, replaces: string | null) => (named.push(`${operation}:${replaces}`), issued()) }), held);
    expect(await done.invite(HOST, "b3BlcmF0aW9uLTAwMDAwMDE", G1, signal)).toMatchObject({ outcome: "done" });
    expect(named).toEqual([`b3BlcmF0aW9uLTAwMDAwMDE:${G1}`]); // Named, and replacing the code seen
    const refused = devicePort(entry, supervisor({ revokeDevice: async () => Promise.reject(new HostError("forbidden", "No", { status: 403, code: "forbidden" })) }), held);
    expect(await refused.revoke("d1", HOST, signal)).toEqual({ outcome: "refused", code: "forbidden" });
    const failed = devicePort(entry, supervisor({ approve: async () => Promise.reject(new HostError("server", "Failed", { status: 500 })) }), held);
    expect(await failed.decides!.approve(request("r1"), signal)).toEqual({ outcome: "unknown" });
    const lost = devicePort(entry, supervisor({ reject: async () => Promise.reject(new HostError("unreachable", "No answer")) }), held);
    expect(await lost.decides!.reject(request("r1"), signal)).toEqual({ outcome: "unknown" });
    const unsent = devicePort(entry, supervisor({}, new HostError("unreachable", "No route")), held);
    expect(await unsent.invite(HOST, "b3BlcmF0aW9uLTAwMDAwMDE", null, signal)).toEqual({ outcome: "refused", code: "unreachable" });
  });
});
