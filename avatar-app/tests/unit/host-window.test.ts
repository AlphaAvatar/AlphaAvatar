/**
 * The Host's local authorization window over a stand-in bridge: these tests show the window's
 * protocol and its states only. The bridge's native side (the operating system's
 * authentication, the Host's local socket) is not here, nor is any real window.
 */
import { describe, expect, it, jest } from "@jest/globals";

import type { HostWindowBridge, HostWindowOutcome } from "../../src/platform/host-window";
import type { PairingRequest, PairingView } from "../../src/protocol";
import { HostWindow } from "../../src/services/pairing/host-window";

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
  return { code: null, requests, first_authorization: "open", local_window: null };
}

function bridge(outcome: HostWindowOutcome | Error, views: PairingView[] = [view(REQUEST)]) {
  const read = [...views];
  return {
    pairing: jest.fn(async () => read.length > 1 ? read.shift()! : read[0]!),
    approve: jest.fn(async (_id: string, _shown: unknown) => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
    reject: jest.fn(async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
  } satisfies HostWindowBridge;
}

describe("the Host's local authorization window", () => {
  it("outside the Host's application, has no bridge, and decides nothing", async () => {
    const window = new HostWindow(null);
    await window.load();
    await window.approve();
    expect(window.snapshot()).toEqual({ step: "unavailable" });
  });

  it("reviews the first device's request and approves it as shown, passing no authentication of its own", async () => {
    const given = bridge({ outcome: "approved", deviceId: "d1" });
    const window = new HostWindow(given);
    await window.load();
    expect(window.snapshot()).toEqual({ step: "review", request: REQUEST, canceled: false });
    await window.approve();
    expect(given.approve).toHaveBeenCalledWith(REQUEST.id, { comparisonCode: "714206", credentialSha256: "a".repeat(64), scopes: ["manage", "pair"] });
    expect(window.snapshot()).toMatchObject({ step: "approved", deviceId: "d1" });
  });

  it("decides nothing when the operator cancels the system's authentication, or it fails", async () => {
    const canceled = new HostWindow(bridge({ outcome: "canceled" }));
    await canceled.load();
    await canceled.approve();
    expect(canceled.snapshot()).toEqual({ step: "review", request: REQUEST, canceled: true });

    const failed = new HostWindow(bridge({ outcome: "not_verified" }));
    await failed.load();
    await failed.approve();
    expect(failed.snapshot()).toMatchObject({ step: "not_verified" });
  });

  it("reads the same request again when the result is unknown: approved, still waiting, or ended", async () => {
    for (const [after, step] of [
      [{ ...REQUEST, state: "approved", device_id: "d1" }, "approved"],
      [REQUEST, "review"],
      [{ ...REQUEST, state: "expired" }, "ended"],
    ] as const) {
      const given = bridge(new Error("no answer"), [view(REQUEST), view(after)]);
      const window = new HostWindow(given);
      await window.load();
      await window.approve();
      expect(window.snapshot()).toMatchObject({ step: "unknown" });
      await window.check();
      expect(window.snapshot()).toMatchObject({ step });
      expect(given.approve).toHaveBeenCalledTimes(1); // Never decided again by itself
    }
    const gone = new HostWindow(bridge({ outcome: "unknown" }, [view(REQUEST), view()]));
    await gone.load();
    await gone.approve();
    await gone.check();
    expect(gone.snapshot()).toMatchObject({ step: "ended", state: null }); // The Host restarted
  });

  it("rejects, or says the Host refused a decision on a request changed meanwhile", async () => {
    const rejected = new HostWindow(bridge({ outcome: "rejected" }));
    await rejected.load();
    await rejected.reject();
    expect(rejected.snapshot()).toMatchObject({ step: "rejected" });

    const refused = new HostWindow(bridge({ outcome: "refused", code: "pairing_mismatch" }));
    await refused.load();
    await refused.approve();
    expect(refused.snapshot()).toMatchObject({ step: "refused", code: "pairing_mismatch" });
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
