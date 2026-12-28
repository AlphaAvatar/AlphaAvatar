/**
 * Devices & access and the Host application's own page, as services over a stand-in bridge:
 * their steps, what each asks of the native side, and nothing begun beside an operation under
 * way. The native side (the system's verification, the Host's socket) is not here.
 */
import { describe, expect, it, jest } from "@jest/globals";

import type { HostWindowBridge, LocalChange, Verification } from "../../src/platform/desktop";
import type { LocalOperation, LocalWindow, PairingDecision, PairingRequest, PairingView } from "../../src/protocol";
import { HostHome } from "../../src/services/hosts/host/access/window/home/host-home";
import { HostRecovery } from "../../src/services/hosts/host/access/window/recovery/host-recovery";
import { HOST_INFO, nativeRest } from "../support/host-bridge";

const WINDOW: LocalWindow = { generation: "g2", opened_at: "2026-12-07T00:00:00Z", expires_at: "2026-12-07T00:10:00Z", reopened: true, ended: null };
const OPERATION = "b3Blbi1vcGVyYXRpb24tMQ";
/** The Host an operation was made on, and another that took its place on this computer's socket. */
const HOST_A = HOST_INFO.hostId!; // The Host the page shows (its application says so)
const HOST_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const REQUEST: PairingRequest = {
  id: "Zm9yLXRoZS10ZXN0LTAwMQ",
  kind: "local",
  generation: "g2",
  device_name: "Family browser",
  fingerprint: "AAAA-BBBB-CCCC-DDDD",
  comparison_code: "714206",
  credential_sha256: "a".repeat(64),
  scopes: ["manage", "pair"],
  state: "pending",
  created_at: "2026-12-07T00:01:00Z",
  expires_at: "2026-12-07T00:10:00Z",
  decided_at: null,
  device_id: null,
};

/** The device holding an approved request's credential now. */
const DEVICE = { id: "d2", name: "Family browser", fingerprint: "AAAA-BBBB-CCCC-DDDD", scopes: ["manage", "pair"], created_at: "2026-12-07T00:02:00Z", last_seen_at: null, confirmed_at: null } as NonNullable<PairingDecision["device"]>;
/** The first authorization's window: no end, never closed by a close. */
const FIRST: LocalWindow = { generation: "g1", opened_at: "2026-12-07T00:00:00Z", expires_at: null, reopened: false, ended: null };

function view(window: LocalWindow | null, ...requests: PairingRequest[]): PairingView {
  return { host_id: HOST_INFO.hostId!, code: null, requests, first_authorization: "closed", local_window: window };
}

/** What the Host says of an operation, in turn (its last kept): by default, done, its window as
 * opened (or none, closing), no request. */
function found(more: Partial<LocalOperation> = {}): LocalOperation {
  return { host_id: HOST_A, operation: OPERATION, kind: "open", state: "done", window: WINDOW, request: null, ...more };
}

/** `decisions`: what the Host says of a request now, in turn (its last kept): by default, no
 * device holds its credential. */
function bridge(more: { verification?: Verification; opened?: LocalChange; closed?: LocalChange; views?: PairingView[]; operations?: (LocalOperation | null | "other_host" | Error)[]; decisions?: (PairingDecision | "other_host" | Error)[] } = {}) {
  const views = [...(more.views ?? [view(WINDOW)])];
  const operations = [...(more.operations ?? [found()])];
  const decisions = [...(more.decisions ?? [{ host_id: HOST_A, request: null, device: null }])];
  return {
    pairing: jest.fn(async () => (views.length > 1 ? views.shift()! : views[0]!)),
    decision: jest.fn(async (_requestId: string, _credentialSha256: string, _hostId: string | null) => {
      const next = decisions.length > 1 ? decisions.shift()! : decisions[0]!;
      if (next instanceof Error) throw next;
      return next;
    }),
    approve: jest.fn(async () => ({ outcome: "unknown" as const })),
    reject: jest.fn(async () => ({ outcome: "unknown" as const })),
    close: jest.fn(),
    ...nativeRest(more),
    localOperation: jest.fn(async (_operation: string, _hostId: string) => {
      const next = operations.length > 1 ? operations.shift()! : operations[0]!;
      if (next instanceof Error) throw next;
      return next;
    }),
  } satisfies HostWindowBridge;
}

function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

async function verified(given: ReturnType<typeof bridge>): Promise<HostRecovery> {
  const recovery = new HostRecovery(given, () => OPERATION);
  await recovery.verify();
  expect(recovery.snapshot()).toEqual({ step: "verified" });
  return recovery;
}

describe("Devices & access", () => {
  it("outside the Host's application: nothing to verify or open", async () => {
    const recovery = new HostRecovery(null);
    await recovery.verify();
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "unavailable" });
  });

  it("is locked until the system verifies whoever uses this computer: cancelled or failed, still locked", async () => {
    for (const [verification, step] of [["canceled", "canceled"], ["not_verified", "not_verified"]] as const) {
      const given = bridge({ verification });
      const recovery = new HostRecovery(given);
      await recovery.allowBrowser(); // Not before verifying
      expect(given.openLocal).not.toHaveBeenCalled();
      await recovery.verify();
      expect(recovery.snapshot()).toEqual({ step });
      await recovery.allowBrowser();
      expect(given.openLocal).not.toHaveBeenCalled();
    }
  });

  it("the system's prompt can be cancelled while it is open, at no other step", async () => {
    const answer = held<Verification>();
    const given = { ...bridge(), verify: jest.fn(() => answer.promise) };
    const recovery = new HostRecovery(given);
    recovery.cancelVerification();
    expect(given.cancelAuthentication).not.toHaveBeenCalled();
    const verifying = recovery.verify();
    expect(recovery.snapshot()).toEqual({ step: "verifying" });
    recovery.cancelVerification();
    expect(given.cancelAuthentication).toHaveBeenCalledTimes(1);
    answer.release("canceled");
    await verifying;
    expect(recovery.snapshot()).toEqual({ step: "canceled" });
  });

  it("verified, opens the window for one request: open as the Host confirmed it, once however often asked", async () => {
    const opened = held<LocalChange>();
    const given = { ...bridge(), openLocal: jest.fn((_operation: string, _hostId: string) => opened.promise) };
    const recovery = await verified(given);
    const opening = recovery.allowBrowser();
    void recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "opening" });
    expect(given.openLocal).toHaveBeenCalledTimes(1);
    opened.release({ outcome: "done", window: WINDOW });
    await opening;
    expect(given.openLocal).toHaveBeenCalledWith(OPERATION, HOST_A); // Under an ID of its own, for the Host shown
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: null, operation: OPERATION, kept: false });
  });

  it("its verification lapsed: locked again, nothing opened", async () => {
    const recovery = await verified(bridge({ opened: { outcome: "not_verified" } }));
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "entry" });
  });

  it("opening not known is read by its operation, never done again, and never taken for closed while it waits", async () => {
    // Its answer lost while it waits for the Host's decision lock: no window yet, which proves
    // nothing (the open goes on, and opens it).
    const given = bridge({ opened: { outcome: "unknown" }, views: [view(null)], operations: [found({ state: "pending", window: null }), found()] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "unknown", doing: "open", unread: false, pending: false, operation: OPERATION });
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "unknown", doing: "open", unread: false, pending: true, operation: OPERATION });
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: null, operation: OPERATION, kept: false });
    expect(given.openLocal).toHaveBeenCalledTimes(1);
    expect(given.localOperation).toHaveBeenCalledWith(OPERATION, HOST_A);

    // Not done (it ended without being done): said so.
    const failed = await verified(bridge({ opened: { outcome: "unknown" }, operations: [found({ state: "failed", window: null })] }));
    await failed.allowBrowser();
    await failed.check();
    expect(failed.snapshot()).toEqual({ step: "refused", code: "not_done" });

    // The Host cannot be read: still unknown, and said so.
    const unread = await verified(bridge({ opened: { outcome: "unknown" }, operations: [new Error("no answer")] }));
    await unread.allowBrowser();
    await unread.check();
    expect(unread.snapshot()).toMatchObject({ step: "unknown", unread: true });
  });

  it("a window whose request was approved says the request was approved, never that it expired with nobody authorized", async () => {
    const approved = { ...REQUEST, state: "approved" as const, decided_at: "2026-12-07T00:02:00Z", device_id: "d2" };
    const taken = { ...WINDOW, ended: "taken" as const };
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, views: [view(null)], operations: [found(), found({ window: taken, request: approved })], decisions: [{ host_id: HOST_A, request: approved, device: DEVICE }] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toMatchObject({ step: "open" });
    await recovery.check(); // Its time over, or checked: the window gone from the Host's view
    expect(recovery.snapshot()).toEqual({ step: "decided", request: approved, window: taken, operation: OPERATION, access: "current" });
    expect(given.decision).toHaveBeenCalledWith(approved.id, approved.credential_sha256, HOST_A);
  });

  it("an approval is history: revoked since, or removed by the client itself, it is not said to have access; unread, not said either way", async () => {
    const taken = { ...WINDOW, ended: "taken" as const };
    for (const state of ["approved", "completed"] as const) {
      const approved = { ...REQUEST, state, decided_at: "2026-12-07T00:02:00Z", device_id: "d2" };
      // The owner revoked its device, or the client withdrew its own access: no device holds it.
      const revoked = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ window: taken, request: approved })], decisions: [{ host_id: HOST_A, request: approved, device: null }] });
      const gone = await verified(revoked);
      await gone.allowBrowser();
      await gone.check();
      expect(gone.snapshot()).toEqual({ step: "decided", request: approved, window: taken, operation: OPERATION, access: "gone" });

      // Its current access cannot be read: unchecked; checked again, read then.
      const unread = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ window: taken, request: approved })], decisions: [new Error("socket"), { host_id: HOST_A, request: approved, device: DEVICE }] });
      const unchecked = await verified(unread);
      await unchecked.allowBrowser();
      await unchecked.check();
      expect(unchecked.snapshot()).toMatchObject({ step: "decided", access: "unchecked" });
      await unchecked.check();
      expect(unchecked.snapshot()).toMatchObject({ step: "decided", access: "current" });
    }
  });

  it("the Host restarted (it keeps no operation): never said to be closed, expired, or that nobody was approved; verified again from there", async () => {
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, views: [view(null)], operations: [found(), null] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "untold", doing: "open" });
    await recovery.verify();
    expect(recovery.snapshot()).toEqual({ step: "verified" });
    expect(given.verify).toHaveBeenCalledTimes(2);
  });

  it("its time ended: what entered it is read again by the same operation, an approval recorded since included", async () => {
    const approved = { ...REQUEST, state: "approved" as const, decided_at: "2026-12-07T00:09:59Z", device_id: "d2" };
    const expired = { ...WINDOW, ended: "expired" as const };
    // The window ended by its time while the approval was being stored: the request still pending then.
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ window: expired, request: REQUEST }), found({ window: expired, request: approved })] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "expired", operation: OPERATION });
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "decided", request: approved, window: expired, operation: OPERATION, access: "gone" });
    expect(given.localOperation.mock.calls.map(([operation]) => operation)).toEqual([OPERATION, OPERATION, OPERATION]);
  });

  it("open: a request arriving is offered for review; its time ending with none made is expiry", async () => {
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ request: REQUEST })] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: REQUEST, operation: OPERATION, kept: false });

    const ends = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ window: { ...WINDOW, ended: "expired" } })] });
    const other = await verified(ends);
    await other.allowBrowser();
    await other.check();
    expect(other.snapshot()).toEqual({ step: "expired", operation: OPERATION });

    const rejected = { ...REQUEST, state: "rejected" as const };
    const spent = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ request: rejected })] });
    const third = await verified(spent);
    await third.allowBrowser();
    await third.check();
    expect(third.snapshot()).toEqual({ step: "decided", request: rejected, window: WINDOW, operation: OPERATION, access: null }); // Not "open": its one request taken
    expect(spent.decision).not.toHaveBeenCalled(); // Nothing approved: no access to read
  });

  it("closed before its time; one whose request waits the Host keeps open, and that is shown", async () => {
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, closed: { outcome: "done", window: null }, operations: [found(), found({ kind: "close", window: null })] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.closeWindow();
    expect(given.closeLocal).toHaveBeenCalledWith(OPERATION, HOST_A);
    expect(recovery.snapshot()).toEqual({ step: "closed", waiting: null, operation: OPERATION });

    // A request in it waits for a decision: the Host answers the close with the window as it is.
    const kept = bridge({ opened: { outcome: "done", window: WINDOW }, closed: { outcome: "done", window: WINDOW }, operations: [found(), found({ kind: "close", request: REQUEST })] });
    const other = await verified(kept);
    await other.allowBrowser();
    await other.closeWindow();
    expect(other.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: REQUEST, operation: OPERATION, kept: true });
  });

  it("the first authorization's window: opened as it is, and a close the Host answers with it still open is never taken for closed", async () => {
    // A Host with no device holding pair: its open answers the first authorization's window.
    const given = bridge({ opened: { outcome: "done", window: FIRST }, closed: { outcome: "done", window: FIRST }, operations: [found({ window: FIRST }), found({ kind: "close", window: FIRST })] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "open", window: FIRST, waiting: null, operation: OPERATION, kept: false });
    await recovery.closeWindow();
    expect(recovery.snapshot()).toEqual({ step: "open", window: FIRST, waiting: null, operation: OPERATION, kept: true });

    // The record not read: what the close itself answered, the window still open.
    const unread = bridge({ opened: { outcome: "done", window: FIRST }, closed: { outcome: "done", window: FIRST }, operations: [new Error("no answer")] });
    const other = await verified(unread);
    await other.allowBrowser();
    expect(other.snapshot()).toEqual({ step: "open", window: FIRST, waiting: null, operation: OPERATION, kept: false });
    await other.closeWindow();
    expect(other.snapshot()).toEqual({ step: "open", window: FIRST, waiting: null, operation: OPERATION, kept: true });
  });

  it("its approval read on one Host, the device read answered by another now in its place: not confirmed, never \"removed\"; read again from it, its access", async () => {
    const approved = { ...REQUEST, state: "approved" as const, decided_at: "2026-12-07T00:02:00Z", device_id: "d2" };
    const taken = { ...WINDOW, ended: "taken" as const };
    // A answers for the operation; B (no such request, no such device) answers the device read.
    const given = bridge({
      opened: { outcome: "done", window: WINDOW },
      operations: [found(), found({ window: taken, request: approved })],
      decisions: ["other_host", { host_id: HOST_A, request: approved, device: DEVICE }],
    });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "decided", request: approved, window: taken, operation: OPERATION, access: "other_host" });
    await recovery.check(); // A answers both again
    expect(recovery.snapshot()).toMatchObject({ step: "decided", access: "current" });
  });

  it("an operation answered for by another Host than the one that first did: its record not taken, said so; read again from the first", async () => {
    const approved = { ...REQUEST, state: "approved" as const, decided_at: "2026-12-07T00:02:00Z", device_id: "d2" };
    const given = bridge({
      opened: { outcome: "done", window: WINDOW },
      operations: [found(), found({ host_id: HOST_B, window: null, request: null }), found({ window: { ...WINDOW, ended: "taken" }, request: approved })],
      decisions: [{ host_id: HOST_A, request: approved, device: DEVICE }],
    });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toMatchObject({ step: "open" }); // A first answered for it
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "another_host", operation: OPERATION });
    await recovery.check();
    expect(recovery.snapshot()).toMatchObject({ step: "decided", access: "current" });
  });

  it("A's window shown, B answering now: Close is meant for A, refused where it lands, nothing closed; the window's own operation kept; A back, it is read again", async () => {
    const CLOSE = "Y2xvc2Utb3BlcmF0aW9uLQ";
    const ids = [OPERATION, CLOSE];
    // The native side as B answers it: the close meant for A refused (other_host), A's operation
    // not B's to answer (other_host), then A back.
    const bridged = bridge({ opened: { outcome: "done", window: WINDOW }, closed: { outcome: "refused", code: "other_host" }, operations: [found(), "other_host", found()] });
    // The application reads B once B answers: the Host shown, A, was read when verified.
    const given = { ...bridged, host: jest.fn(async () => (given.host.mock.calls.length > 1 ? { ...HOST_INFO, hostId: HOST_B } : HOST_INFO)) };
    const recovery = new HostRecovery(given, () => ids.shift()!);
    await recovery.verify();
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toMatchObject({ step: "open", operation: OPERATION });
    await recovery.closeWindow();
    expect(given.closeLocal).toHaveBeenCalledWith(CLOSE, HOST_A); // Meant for the window's Host, never whichever answers
    expect(recovery.snapshot()).toEqual({ step: "another_host", operation: OPERATION });
    await recovery.check();
    expect(given.localOperation).toHaveBeenLastCalledWith(OPERATION, HOST_A);
    expect(recovery.snapshot()).toEqual({ step: "another_host", operation: OPERATION }); // B's "no such operation" is not A's
    await recovery.check(); // A answers again
    expect(recovery.snapshot()).toEqual({ step: "open", window: WINDOW, waiting: null, operation: OPERATION, kept: false });
  });

  it("the operation read answered by another Host (its \"no record\"): kept, never taken for its own Host's loss; read again from it", async () => {
    const given = bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), "other_host", found()] });
    const recovery = await verified(given);
    await recovery.allowBrowser();
    await recovery.check();
    expect(recovery.snapshot()).toEqual({ step: "another_host", operation: OPERATION });
    expect(recovery.snapshot().step).not.toBe("untold");
    await recovery.check();
    expect(recovery.snapshot()).toMatchObject({ step: "open", operation: OPERATION });
    // Its own Host answering that it has none: that is said (restarted since).
    const lost = await verified(bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), null] }));
    await lost.allowBrowser();
    await lost.check();
    expect(lost.snapshot()).toEqual({ step: "untold", doing: "open" });
  });

  it("no Host could be read once verified: nothing is opened, sent to none", async () => {
    const given = { ...bridge(), host: jest.fn(async (): Promise<typeof HOST_INFO> => { throw new Error("no service"); }) };
    const recovery = new HostRecovery(given, () => OPERATION);
    await recovery.verify();
    await recovery.allowBrowser();
    expect(recovery.snapshot()).toEqual({ step: "refused", code: "host_unavailable" });
    expect(given.openLocal).not.toHaveBeenCalled();
  });

  it("the device read still under way when the page is left: its answer shows nothing", async () => {
    const approved = { ...REQUEST, state: "approved" as const, decided_at: "2026-12-07T00:02:00Z", device_id: "d2" };
    const reading = held<PairingDecision>();
    const given = { ...bridge({ opened: { outcome: "done", window: WINDOW }, operations: [found(), found({ window: { ...WINDOW, ended: "taken" }, request: approved })] }), decision: jest.fn((_id: string, _sha: string) => reading.promise) };
    const recovery = await verified(given);
    await recovery.allowBrowser();
    const checking = recovery.check();
    await Promise.resolve();
    recovery.leave();
    reading.release({ host_id: HOST_B, request: null, device: null });
    await checking;
    expect(recovery.snapshot()).toEqual({ step: "entry" });
  });

  it("a page left takes no result that arrives after it", async () => {
    const opened = held<LocalChange>();
    const given = { ...bridge(), openLocal: jest.fn((_operation: string, _hostId: string) => opened.promise) };
    const recovery = await verified(given);
    const opening = recovery.allowBrowser();
    recovery.leave();
    opened.release({ outcome: "done", window: WINDOW });
    await opening;
    expect(recovery.snapshot()).toEqual({ step: "entry" });
  });
});

describe("the Host application's own page", () => {
  it("reads the Host and, while its service runs, a request waiting; read again when the native side says so", async () => {
    const given = bridge({ views: [view(WINDOW, REQUEST)] });
    const home = new HostHome(given);
    await home.load();
    expect(home.snapshot()).toEqual({ step: "ready", host: HOST_INFO, waiting: REQUEST, busy: false });
    given.changed();
    await Promise.resolve();
    expect(given.host).toHaveBeenCalledTimes(2);
    home.leave();
    given.changed();
    expect(given.host).toHaveBeenCalledTimes(2);

    const stopped = { ...bridge(), host: jest.fn(async () => ({ ...HOST_INFO, service: { ...HOST_INFO.service, state: "stopped" as const, local: null } })) };
    const idle = new HostHome(stopped);
    await idle.load();
    expect(idle.snapshot()).toMatchObject({ step: "ready", waiting: null });
    expect(stopped.pairing).not.toHaveBeenCalled(); // Nothing to read with no service
  });

  it("starts or stops the management service once at a time", async () => {
    const answer = held<typeof HOST_INFO>();
    const given = { ...bridge(), service: jest.fn((_action: "start" | "stop") => answer.promise) };
    const home = new HostHome(given);
    await home.load();
    const stopping = home.service("stop");
    void home.service("stop");
    expect(home.snapshot()).toMatchObject({ busy: true });
    expect(given.service).toHaveBeenCalledTimes(1);
    answer.release({ ...HOST_INFO, service: { ...HOST_INFO.service, state: "stopped", local: null } });
    await stopping;
    expect(home.snapshot()).toMatchObject({ step: "ready", busy: false, host: { service: { state: "stopped" } } });
  });
});
