/**
 * The Host's local authorization window over a stand-in bridge: these tests show the window's
 * protocol and its states only. The bridge's native side (the operating system's
 * authentication, the Host's local socket) is not here, nor is any real window.
 */
import { describe, expect, it, jest } from "@jest/globals";

import type { HostWindowBridge, HostWindowOutcome } from "../../src/platform/desktop";
import type { PairingDecision, PairingRequest, PairingView } from "../../src/protocol";
import { HostWindow } from "../../src/services/hosts/host/access/window/host-window";
import { settle } from "../support/clock";
import { HOST_INFO, nativeRest } from "../support/host-bridge";

const REQUEST: PairingRequest = {
  id: "Zm9yLXRoZS10ZXN0LTAwMQ",
  kind: "local",
  generation: "g",
  device_name: "AlphaAvatar in a browser",
  fingerprint: "AAAA-BBBB-CCCC-DDDD",
  comparison_code: "714206",
  credential_sha256: "a".repeat(64),
  scopes: ["manage", "pair"],
  state: "pending",
  created_at: "2026-12-06T00:00:00Z",
  expires_at: "2026-12-06T00:10:00Z",
  decided_at: null,
  device_id: null,
};

function view(...requests: PairingRequest[]): PairingView {
  return viewOn(HOST_INFO.hostId!, ...requests);
}

/** Host `hostId`'s pairing, as it answers: its requests and its own ID in the one answer. */
function viewOn(hostId: string, ...requests: PairingRequest[]): PairingView {
  return { host_id: hostId, code: null, requests, first_authorization: "open", local_window: null };
}

const DEVICE = { id: "d1", name: "AlphaAvatar in a browser", fingerprint: "AAAA-BBBB-CCCC-DDDD", scopes: ["manage", "pair"], created_at: "2026-12-06T00:01:00Z", last_seen_at: null, confirmed_at: null } as unknown as PairingDecision["device"];

/** A stand-in bridge: each decision answers `outcome` (or throws it); `decisions`, what the Host
 * answers reading a request's decision, in turn (its last kept). */
function bridge(outcome: HostWindowOutcome | Error, views: PairingView[] = [view(REQUEST)], decisions: (PairingDecision | "other_host" | Error)[] = []) {
  const read = [...views];
  const decided = [...decisions];
  return {
    pairing: jest.fn(async () => (read.length > 1 ? read.shift()! : read[0]!)),
    decision: jest.fn(async (_id: string, _sha: string, _hostId: string | null) => {
      const next = decided.length > 1 ? decided.shift()! : decided[0]!;
      if (next instanceof Error) throw next;
      return next;
    }),
    approve: jest.fn(async (_id: string, _shown: unknown, _host: string, _recording?: () => void) => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
    reject: jest.fn(async (_id: string, _host: string) => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
    close: jest.fn(),
    ...nativeRest(),
  } satisfies HostWindowBridge;
}

/** Resolved by hand: a bridge call still under way. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

describe("the Host's local authorization window", () => {
  it("outside the Host's application, has no bridge, and decides nothing", async () => {
    const window = new HostWindow(null);
    await window.load();
    await window.approve();
    await window.check();
    expect(window.snapshot()).toEqual({ step: "unavailable" });
  });

  it("reviews the first device's request and approves it as shown, passing no authentication of its own", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" });
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toEqual({ step: "review", request: REQUEST, canceled: false, changed: false });
    await window.approve();
    expect(given.approve).toHaveBeenCalledWith(REQUEST.id, { comparisonCode: "714206", credentialSha256: "a".repeat(64), scopes: ["manage", "pair"] }, HOST_INFO.hostId!, expect.any(Function));
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
  });

  it("authenticates, then records: each shown as the native side says it, a rejection only recorded", async () => {
    const decision = held<HostWindowOutcome>();
    let recording: (() => void) | undefined;
    const given = { ...bridge({ outcome: "approved", deviceId: "d1" }), approve: jest.fn((_id: string, _shown: unknown, _host: string, said?: () => void) => { recording = said; return decision.promise; }) };
    const window = new HostWindow(given);
    await window.load();
    const approving = window.approve();
    expect(window.snapshot()).toMatchObject({ step: "deciding", decision: "approve", stage: "authenticating" });
    recording!();
    expect(window.snapshot()).toMatchObject({ step: "deciding", stage: "recording" });
    decision.release({ outcome: "approved", deviceId: "d1" });
    await approving;
    expect(window.snapshot()).toMatchObject({ step: "approved" });

    const rejecting = new HostWindow(bridge({ outcome: "rejected" }));
    await rejecting.load();
    const rejected = rejecting.reject();
    expect(rejecting.snapshot()).toMatchObject({ step: "deciding", decision: "reject", stage: "recording" });
    await rejected;
  });

  it("decides nothing when the operator cancels the system's authentication, or it fails", async () => {
    const canceled = bridge({ outcome: "canceled" });
    const window = new HostWindow(canceled);
    await window.load();
    await window.approve();
    expect(window.snapshot()).toEqual({ step: "review", request: REQUEST, canceled: true, changed: false });
    expect(canceled.decision).not.toHaveBeenCalled();

    const failed = new HostWindow(bridge({ outcome: "not_verified" }));
    await failed.load();
    await failed.approve();
    expect(failed.snapshot()).toMatchObject({ step: "not_verified" });
    await failed.check(); // Nothing to read: nothing was decided
    expect(failed.snapshot()).toMatchObject({ step: "not_verified" });
    failed.review(); // Back to the same request's review; or authenticate again from here
    expect(failed.snapshot()).toMatchObject({ step: "review", canceled: false });
    window.review();
    expect(window.snapshot()).toEqual({ step: "review", request: REQUEST, canceled: false, changed: false });
  });

  it("an unknown result reads what became of the same request (its ID and credential hash), never decides again", async () => {
    for (const [answer, step] of [
      [{ host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE }, "approved"],
      [{ host_id: "host-a", request: { ...REQUEST, state: "rejected" }, device: null }, "rejected"],
      [{ host_id: "host-a", request: REQUEST, device: null }, "unknown"], // Still waiting proves nothing: checked again
      [{ host_id: "host-a", request: { ...REQUEST, state: "expired" }, device: null }, "ended"],
      [{ host_id: "host-a", request: { ...REQUEST, state: "completed", device_id: "d1" }, device: null }, "approved"],
    ] as const) {
      const given = bridge(new Error("no answer"), [view(REQUEST)], [answer as PairingDecision]);
      const window = new HostWindow(given);
      await window.load();
      await window.approve();
      expect(window.snapshot()).toMatchObject({ step: "unknown", decision: "approve", unread: false });
      await window.check();
      expect(given.decision).toHaveBeenCalledWith(REQUEST.id, REQUEST.credential_sha256, HOST_INFO.hostId);
      expect(window.snapshot()).toMatchObject({ step });
      expect(given.approve).toHaveBeenCalledTimes(1); // Never decided again by itself
    }
  });

  it("an approval stands with its device; recorded without one, its access is gone; neither (a restart) tells nothing of before", async () => {
    const approved = new HostWindow(bridge({ outcome: "unknown" }, [view(REQUEST)], [{ host_id: "host-a", request: null, device: DEVICE }]));
    await approved.load();
    await approved.approve();
    await approved.check();
    expect(approved.snapshot()).toMatchObject({ step: "approved", deviceId: "d1", request: REQUEST });

    // Approved, its answer lost, then the client withdrew (revoking itself) or another device revoked it.
    const revoked = new HostWindow(bridge({ outcome: "unknown" }, [view(REQUEST)], [{ host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: null }]));
    await revoked.load();
    await revoked.approve();
    await revoked.check();
    expect(revoked.snapshot()).toMatchObject({ step: "approved", deviceId: null });

    // The Host restarted: no record, no device. Never taken for an approval, a rejection or none.
    const gone = new HostWindow(bridge({ outcome: "unknown" }, [view(REQUEST), view()], [{ host_id: "host-a", request: null, device: null }]));
    await gone.load();
    await gone.reject();
    await gone.check();
    expect(gone.snapshot()).toMatchObject({ step: "untold" });
  });

  it("a check that cannot reach the Host leaves the result unknown, and says so", async () => {
    const given = bridge(new Error("no answer"), [view(REQUEST)], [new Error("socket"), { host_id: "host-a", request: null, device: DEVICE }]);
    const window = new HostWindow(given);
    await window.load();
    await window.approve();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "unknown", unread: true });
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "approved" });
  });

  it("approval recorded late: unknown, still pending when checked (never reviewed or decided again), then approved", async () => {
    const given = bridge({ outcome: "unknown" }, [view(REQUEST)], [{ host_id: "host-a", request: REQUEST, device: null }, { host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE }]);
    const window = new HostWindow(given);
    await window.load();
    await window.approve();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "unknown", decision: "approve", pending: true });
    await window.approve(); // Nothing to approve from here
    await window.reject();
    expect(given.approve).toHaveBeenCalledTimes(1);
    expect(given.reject).not.toHaveBeenCalled();

    await window.check(); // The approval was written meanwhile
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
  });

  it("rejection recorded late: unknown, still pending when checked, then rejected", async () => {
    const given = bridge({ outcome: "unknown" }, [view(REQUEST)], [{ host_id: "host-a", request: REQUEST, device: null }, { host_id: "host-a", request: { ...REQUEST, state: "rejected" }, device: null }]);
    const window = new HostWindow(given);
    await window.load();
    await window.reject();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "unknown", decision: "reject", pending: true });
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "rejected" });
    expect(given.reject).toHaveBeenCalledTimes(1);
  });

  it("a request changed after it was shown is never approved as it was: the Host refuses, and it is reviewed again as it is now", async () => {
    const changed = { ...REQUEST, comparison_code: "130572", credential_sha256: "b".repeat(64) };
    const given = bridge({ outcome: "refused", code: "pairing_mismatch" }, [view(REQUEST)], [{ host_id: "host-a", request: changed, device: null }]);
    const window = new HostWindow(given);
    await window.load();
    await window.approve();
    expect(window.snapshot()).toMatchObject({ step: "refused", code: "pairing_mismatch" });
    await window.check();
    expect(window.snapshot()).toEqual({ step: "review", request: changed, canceled: false, changed: true });
    expect(given.approve).toHaveBeenCalledTimes(1);
  });

  it("rejects, or says the Host refused a decision on a request decided meanwhile", async () => {
    const rejected = new HostWindow(bridge({ outcome: "rejected" }));
    await rejected.load();
    await rejected.reject();
    expect(rejected.snapshot()).toMatchObject({ step: "rejected" });

    const refused = new HostWindow(bridge({ outcome: "refused", code: "pairing_decided" }));
    await refused.load();
    await refused.approve();
    expect(refused.snapshot()).toMatchObject({ step: "refused", code: "pairing_decided" });
  });

  it("a page left takes no result that arrives after it: neither a decision nor a check", async () => {
    const decision = held<HostWindowOutcome>();
    const given = { ...bridge({ outcome: "approved", deviceId: "d1" }), approve: jest.fn(() => decision.promise) };
    const window = new HostWindow(given);
    await window.load();
    const approving = window.approve();
    expect(window.snapshot()).toMatchObject({ step: "deciding" });
    window.leave();
    decision.release({ outcome: "approved", deviceId: "d1" });
    await approving;
    expect(window.snapshot()).toEqual({ step: "reading" }); // The next page reads afresh

    const read = held<PairingDecision>();
    const checking = new HostWindow({ ...bridge({ outcome: "unknown" }), decision: jest.fn(() => read.promise) });
    await checking.load();
    await checking.approve();
    const check = checking.check();
    checking.leave();
    await checking.load(); // Another page: the same request, waiting
    read.release({ host_id: "host-a", request: null, device: DEVICE });
    await check;
    expect(checking.snapshot()).toMatchObject({ step: "review" });
  });

  it("Continue checking twice: one query, its answer shown once; an older answer never brings the review (and Approve) back", async () => {
    const older = held<PairingDecision>();
    const decision = jest.fn<(id: string, sha: string) => Promise<PairingDecision>>(() => older.promise);
    const given = { ...bridge(new Error("no answer")), decision };
    const window = new HostWindow(given);
    await window.load();
    await window.approve();
    const first = window.check();
    const second = window.check(); // Asked again while the first is under way: the same one
    expect(decision).toHaveBeenCalledTimes(1);

    older.release({ host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE });
    await Promise.all([first, second]);
    expect(window.snapshot()).toMatchObject({ step: "approved" });
    await window.approve(); // Nothing to approve from here
    expect(given.approve).toHaveBeenCalledTimes(1);
  });

  it("a decision is never taken while another operation is under way, nor a second one beside it", async () => {
    const decision = held<HostWindowOutcome>();
    const given = { ...bridge({ outcome: "approved", deviceId: "d1" }), approve: jest.fn((_id: string, _shown: unknown, _host: string, _recording?: () => void) => decision.promise) };
    const window = new HostWindow(given);
    await window.load();
    const approving = window.approve();
    await window.approve();
    await window.reject();
    await window.check();
    expect(given.approve).toHaveBeenCalledTimes(1);
    expect(given.reject).not.toHaveBeenCalled();
    expect(given.decision).not.toHaveBeenCalled();
    decision.release({ outcome: "approved", deviceId: "d1" });
    await approving;
    expect(window.snapshot()).toMatchObject({ step: "approved" });
  });

  it("a page left does not hold the next one's operations back", async () => {
    const read = held<PairingDecision>();
    const given = { ...bridge(new Error("no answer"), [view(REQUEST)], [{ host_id: "host-a", request: null, device: DEVICE }]), decision: jest.fn((_id: string, _sha: string) => read.promise) };
    const window = new HostWindow(given);
    await window.load();
    await window.approve();
    void window.check(); // Under way when the page leaves
    window.leave();
    await window.load(); // The next page reads at once
    expect(window.snapshot()).toMatchObject({ step: "review" });
    read.release({ host_id: "host-a", request: null, device: DEVICE });
    await Promise.resolve();
    expect(window.snapshot()).toMatchObject({ step: "review" });
  });

  it("shows nothing to decide when no first device waits, and says when the Host cannot be read", async () => {
    const none = new HostWindow(bridge({ outcome: "unknown" }, [view()]));
    await none.load();
    expect(none.snapshot()).toEqual({ step: "none" });
    const unreadable = new HostWindow({ ...bridge({ outcome: "unknown" }), pairing: jest.fn(async () => { throw new Error("socket"); }) });
    await unreadable.load();
    expect(unreadable.snapshot()).toEqual({ step: "unreadable" });
  });
});

describe("the request shown and its Host, from one answer (review of 8e6b9e5e)", () => {
  const A = HOST_INFO.hostId!;
  const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const R_B: PairingRequest = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwMg", device_name: "B's browser", comparison_code: "550012", credential_sha256: "b".repeat(64) };

  it("the application's Host read says A, the pairing answers B (B in A's place between them): B's request, decided on B, never a mixed one", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [viewOn(B, R_B)]);
    given.host.mockResolvedValue(HOST_INFO); // A, read just before
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "review", request: R_B });
    await window.approve();
    expect(given.approve).toHaveBeenCalledWith(R_B.id, expect.anything(), B, expect.any(Function));
    expect(window.snapshot()).toMatchObject({ step: "approved", request: R_B });
    await window.load();
    await window.reject();
    expect(given.reject).toHaveBeenCalledWith(R_B.id, B);
  });

  // Each way back from a decision another Host refused: reading again, whichever Host answers now.
  const ways: [string, (window: HostWindow, given: ReturnType<typeof bridge>) => void | Promise<void>][] = [
    ["Check the request", (window) => window.check()],
    ["the application saying the same request waits", (_window, given) => given.waits(REQUEST.id)],
    ["the service changing", (_window, given) => given.changed()],
    ["the window shown again, its page kept", (_window, given) => given.showsAgain()],
  ];
  for (const [way, back] of ways) {
    it(`A's request shown, B answering now: Approve refused by B, nothing decided; ${way}: B's request reviewed and approved on B`, async () => {
      const given = bridge({ outcome: "approved", deviceId: "d1" }, [viewOn(A, REQUEST), viewOn(B, R_B)]);
      given.approve.mockResolvedValueOnce({ outcome: "refused", code: "other_host" });
      const window = new HostWindow(given);
      await window.load();
      await window.approve();
      expect(given.approve).toHaveBeenLastCalledWith(REQUEST.id, expect.anything(), A, expect.any(Function));
      expect(window.snapshot()).toMatchObject({ step: "refused", code: "other_host" });
      await back(window, given);
      await settle();
      expect(window.snapshot()).toMatchObject({ step: "review", request: R_B });
      await window.approve();
      expect(given.approve).toHaveBeenLastCalledWith(R_B.id, expect.anything(), B, expect.any(Function));
      expect(window.snapshot()).toMatchObject({ step: "approved", request: R_B });
    });
  }

  it("a decision held, its result not known, on A: still read first, by A; B's waiting request never takes its place, nor clears it", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [viewOn(B, R_B)], ["other_host", { host_id: A, request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE }]);
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: A, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST });
    given.waits(R_B.id);
    given.showsAgain();
    given.changed();
    await settle();
    // B's list may be read for a newer request (O71), but B's request is never A's newer one.
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST, newer: null });
    await window.check();
    expect(given.decision).toHaveBeenLastCalledWith(REQUEST.id, REQUEST.credential_sha256, A);
    expect(window.snapshot()).toMatchObject({ step: "unknown", elsewhere: true });
    expect(given.settled).not.toHaveBeenCalled();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
    expect(given.settled).toHaveBeenCalledWith(REQUEST.id, A);
  });
});

describe("a decision held is its Host's: another Host answering never ends it (review of 5b476a87, item 1)", () => {
  const A = HOST_INFO.hostId!;
  const approvedOnA = { host_id: A, request: { ...REQUEST, state: "approved" as const, device_id: "d1" }, device: DEVICE };

  it("A's result not known; B answers the check: the decision kept, not settled, never \"history lost\"; A back, it is read and settled", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [view(REQUEST)], ["other_host", approvedOnA]);
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: A, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    await window.check();
    expect(given.decision).toHaveBeenLastCalledWith(REQUEST.id, REQUEST.credential_sha256, A); // Meant for A
    expect(window.snapshot()).toMatchObject({ step: "unknown", elsewhere: true, unbound: false });
    expect(given.settled).not.toHaveBeenCalled();
    await window.check(); // A answers again
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
    expect(given.settled).toHaveBeenCalledWith(REQUEST.id, A);
  });

  it("its Host kept across the window opened again and the application restarted: each new window checks with it", async () => {
    for (const reopened of [1, 2]) {
      const given = bridge({ outcome: "approved", deviceId: "d1" }, [view(REQUEST)], [approvedOnA]);
      given.held.mockResolvedValue({ decision: "reject", phase: "unknown", hostId: A, request: REQUEST });
      // The application's own Host read says another now: the held decision's Host is used.
      given.host.mockResolvedValue({ ...HOST_INFO, hostId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
      const window = new HostWindow(given);
      await window.load();
      await window.check();
      expect(given.decision).toHaveBeenCalledWith(REQUEST.id, REQUEST.credential_sha256, A);
      expect(reopened).toBeGreaterThan(0);
    }
  });

  it("its own Host has no record and no device holds it: its history lost, said so, and only then let go (for that Host)", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [view(REQUEST)], [{ host_id: A, request: null, device: null }]);
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: A, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "untold" });
    expect(given.settled).toHaveBeenCalledWith(REQUEST.id, A);
  });

  it("kept from before Hosts were named: an empty answer ends nothing; its request's own records do", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [view(REQUEST)], [{ host_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", request: null, device: null }, approvedOnA]);
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: null, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    await window.check();
    expect(given.decision).toHaveBeenLastCalledWith(REQUEST.id, REQUEST.credential_sha256, null);
    expect(window.snapshot()).toMatchObject({ step: "unknown", unbound: true });
    expect(given.settled).not.toHaveBeenCalled();
    await window.check(); // The request's own Host: its record and device
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
    expect(given.settled).toHaveBeenCalledWith(REQUEST.id, null);
  });

  it("a decision meant for the Host shown: B answering refuses it, nothing decided, nothing held", async () => {
    const given = bridge({ outcome: "refused", code: "other_host" });
    const window = new HostWindow(given);
    await window.load();
    await window.approve();
    expect(given.approve).toHaveBeenCalledWith(REQUEST.id, expect.anything(), A, expect.any(Function));
    expect(window.snapshot()).toMatchObject({ step: "refused", code: "other_host" });
  });
});

describe("a decision the native side holds (the window closed, the application restarted)", () => {
  it("one whose result is not known: a window opened again checks that request, never offers a decision; settled once read", async () => {
    const given = { ...bridge({ outcome: "approved", deviceId: "d1" }, [view(REQUEST)], [{ host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE }]) };
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: HOST_INFO.hostId, request: REQUEST });
    const window = new HostWindow(given);
    const steps: string[] = [];
    window.subscribe(() => steps.push(window.snapshot().step));
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "unknown", decision: "approve", request: REQUEST });
    // Never shown as under way (no system prompt said to wait for), nor waited for as one.
    expect(steps).not.toContain("deciding");
    expect(given.outcome).not.toHaveBeenCalled();
    await window.approve(); // Nothing to approve from here
    expect(given.approve).not.toHaveBeenCalled();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
    expect(given.settled).toHaveBeenCalledWith(REQUEST.id, HOST_INFO.hostId);
  });

  it("still pending when checked: kept, not settled, nothing decided again", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [view(REQUEST)], [{ host_id: "host-a", request: REQUEST, device: null }]);
    given.held.mockResolvedValue({ decision: "reject", phase: "unknown", hostId: HOST_INFO.hostId, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "unknown", pending: true });
    expect(given.settled).not.toHaveBeenCalled();
    expect(given.reject).not.toHaveBeenCalled();
  });

  it("one under way when a window opens again: its phase shown, then its outcome", async () => {
    const outcome = held<HostWindowOutcome>();
    const given = bridge({ outcome: "approved", deviceId: "d1" });
    given.held.mockResolvedValue({ decision: "approve", phase: "recording", hostId: HOST_INFO.hostId, request: REQUEST });
    given.outcome.mockImplementation(() => outcome.promise);
    const window = new HostWindow(given);
    const loading = window.load();
    await Promise.resolve();
    await Promise.resolve();
    expect(window.snapshot()).toMatchObject({ step: "deciding", stage: "recording" });
    await window.approve(); // None beside it
    expect(given.approve).not.toHaveBeenCalled();
    outcome.release({ outcome: "approved", deviceId: "d1" });
    await loading;
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
  });

  it("a decision asked while the native side holds another (another window): that one is shown", async () => {
    const given = bridge({ outcome: "busy" });
    const window = new HostWindow(given);
    await window.load();
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: HOST_INFO.hostId, request: REQUEST });
    await window.approve();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST });
  });

  it("authentication under way can be cancelled from the page; at any other step it is not asked", async () => {
    const decision = held<HostWindowOutcome>();
    const given = { ...bridge({ outcome: "approved", deviceId: "d1" }), approve: jest.fn((_id: string, _shown: unknown, _host: string, _recording?: () => void) => decision.promise) };
    const window = new HostWindow(given);
    await window.load();
    window.cancelAuthentication();
    expect(given.cancelAuthentication).not.toHaveBeenCalled();
    const approving = window.approve();
    window.cancelAuthentication();
    expect(given.cancelAuthentication).toHaveBeenCalledTimes(1);
    decision.release({ outcome: "canceled" });
    await approving;
    expect(window.snapshot()).toMatchObject({ step: "review", canceled: true });
  });

  it("a request arriving while none waits is read at once; the page left, nothing more is heard", async () => {
    const given = bridge({ outcome: "unknown" }, [view(), view(REQUEST)]);
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toEqual({ step: "none" });
    given.changed();
    await Promise.resolve();
    await settle(); // Its Host read, then its request
    expect(window.snapshot()).toMatchObject({ step: "review", request: REQUEST });
    window.leave();
    given.changed();
    expect(given.pairing).toHaveBeenCalledTimes(2);
  });
});

describe("the same window hidden and shown again, its page kept (the application keeps its WKWebView)", () => {
  const B: PairingRequest = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwMg", device_name: "Second browser", comparison_code: "550012", credential_sha256: "b".repeat(64) };

  it("A rejected and the window closed; B arrives: the window shows B under review", async () => {
    const given = bridge({ outcome: "rejected" }, [view(REQUEST), view(B)]);
    const window = new HostWindow(given);
    await window.load();
    await window.reject();
    expect(window.snapshot()).toMatchObject({ step: "rejected", request: REQUEST });
    window.close(); // Hidden, not unloaded: the same service, the same page
    expect(given.close).toHaveBeenCalled();
    given.waits(B.id);
    await settle();
    expect(window.snapshot()).toMatchObject({ step: "review", request: { id: B.id } });
    given.waits(B.id); // Told again while it waits: nothing read again
    await settle();
    expect(given.pairing).toHaveBeenCalledTimes(2);
  });

  it("A's result not known: A is checked first; B is shown only once A's result is read", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" }, [view(B)], [{ host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE }]);
    given.held.mockResolvedValueOnce({ decision: "approve", phase: "unknown", hostId: HOST_INFO.hostId, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: { id: REQUEST.id } });
    given.waits(B.id);
    await settle();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: { id: REQUEST.id } }); // Not dropped for B
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "approved", request: { id: REQUEST.id } });
    given.waits(B.id);
    await settle();
    expect(window.snapshot()).toMatchObject({ step: "review", request: { id: B.id } });
  });

  it("a decision under way is never replaced by another request", async () => {
    let decide!: (outcome: HostWindowOutcome) => void;
    const given = { ...bridge({ outcome: "rejected" }, [view(REQUEST), view(B)]), reject: jest.fn(() => new Promise<HostWindowOutcome>((done) => (decide = done))) };
    const window = new HostWindow(given);
    await window.load();
    const rejecting = window.reject();
    await settle();
    given.waits(B.id);
    await settle();
    expect(window.snapshot()).toMatchObject({ step: "deciding", request: { id: REQUEST.id } });
    decide({ outcome: "rejected" });
    await rejecting;
    expect(window.snapshot()).toMatchObject({ step: "rejected", request: { id: REQUEST.id } });
  });
});

describe("a request Devices & access opened the window for (stage 2: invitations)", () => {
  const INVITED: PairingRequest = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwNA", kind: "invitation", device_name: "Studio iPhone", comparison_code: "220481", credential_sha256: "c".repeat(64), scopes: ["manage"] };
  const A = HOST_INFO.hostId!;

  it("shows that request, an invited device's, not the first device's waiting beside it; decided on its Host", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d4" }, [view(REQUEST, INVITED)]);
    const window = new HostWindow(given, { focus: INVITED.id });
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "review", request: INVITED });
    await window.approve();
    expect(given.approve).toHaveBeenCalledWith(INVITED.id, { comparisonCode: "220481", credentialSha256: INVITED.credential_sha256, scopes: ["manage"] }, A, expect.any(Function));
  });

  it("that request no longer waiting: none shown, never the first device's in its place", async () => {
    const window = new HostWindow(bridge({ outcome: "rejected" }, [view(REQUEST, { ...INVITED, state: "expired" })]), { focus: INVITED.id });
    await window.load();
    expect(window.snapshot()).toEqual({ step: "none" });
  });

  it("the application bringing the window up for the first device's request: that one shown instead", async () => {
    const given = bridge({ outcome: "rejected" }, [view(REQUEST, INVITED)]);
    const window = new HostWindow(given, { focus: INVITED.id });
    await window.load();
    given.waits(REQUEST.id);
    await settle();
    expect(window.snapshot()).toMatchObject({ step: "review", request: REQUEST });
  });

  it("O71: a decision held not known; a newer request is shown beside it, view only, and the decision held stays what is recovered", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d4" }, [view(INVITED)], [{ host_id: A, request: REQUEST, device: null }]);
    given.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: A, request: REQUEST });
    const window = new HostWindow(given, { focus: INVITED.id });
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST, newer: INVITED });
    await window.approve();
    await window.reject();
    expect(given.approve).not.toHaveBeenCalled();
    expect(given.reject).not.toHaveBeenCalled();
    await window.check();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST, pending: true, newer: INVITED });
    expect(given.settled).not.toHaveBeenCalled();
  });

  it("O71: a newer request arriving while the result is not known is shown, never in the decision's place", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d4" }, [view(REQUEST), view(REQUEST, INVITED)]);
    given.held.mockResolvedValue({ decision: "reject", phase: "unknown", hostId: A, request: REQUEST });
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST, newer: null });
    given.showsAgain();
    await settle();
    expect(window.snapshot()).toMatchObject({ step: "unknown", request: REQUEST, newer: INVITED });
  });
});
