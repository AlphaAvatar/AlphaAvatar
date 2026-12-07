/**
 * Devices & access against a real Host (`alphaavatar host start` in a temporary home; review of
 * c9637225, items 1 and 2): the App's recovery service over a bridge that calls the Host as the
 * Host application's native side does (its own user, through its local socket, the operator
 * verified already). A fresh Host's open answers its first authorization's window, which a close
 * leaves open (the established contract): the page shows it open, and a browser on this computer
 * can still ask in it. An approval is history: once its device is revoked, by the client itself or
 * by the owner, the page no longer says it has access. Another Host taking the first's place on
 * the socket between two reads (review of 50ea5e3d, item 2): its answers are never combined with
 * the first's. Credentials are synthetic.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import type { HostWindowBridge, LocalChange } from "../../src/platform/desktop";
import { fetchTransport, type HttpTransport } from "../../src/platform/http";
import { DeviceCredential, type LocalOperation, type LocalWindow, type PairingDecision } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host-client";
import { HostRecovery } from "../../src/services/pairing/host-recovery";
import { nativeRest } from "../support/host-bridge";
import { startHost, type RunningHost } from "./support/host";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const newId = () => randomBytes(16).toString("base64url");
const credential = () => new DeviceCredential(randomBytes(32).toString("base64url"));

let host: RunningHost;

// Each test its own fresh Host (one local request waits at a time).
beforeEach(async () => {
  host = await startHost();
}, 120_000);

afterEach(async () => {
  await host?.stop();
});

/** The Host application's native side, as it calls the Host for Devices & access: whichever Host
 * `target` says answers this computer's socket at each call (the one started here, by default). */
function ownerBridge(target: () => RunningHost = () => host): HostWindowBridge {
  const change = async (path: string, operation: string): Promise<LocalChange> => {
    const answer = await target().local("POST", path, { operation });
    if (answer.status !== 200) return { outcome: "refused", code: (answer.json as { error: { code: string } }).error.code };
    return { outcome: "done", window: (answer.json as { window: LocalWindow | null }).window };
  };
  return {
    ...nativeRest(),
    pairing: async () => (await target().local("GET", "/api/pairing")).json as never,
    decision: async (requestId: string, credentialSha256: string) => {
      const answer = await target().local("GET", `/api/pairing/requests/${requestId}/decision?credential_sha256=${credentialSha256}`);
      if (answer.status !== 200) throw new Error(`decision: ${answer.status}`);
      return answer.json as PairingDecision;
    },
    approve: async () => ({ outcome: "unknown" }),
    reject: async () => ({ outcome: "unknown" }),
    close: () => undefined,
    openLocal: (operation: string) => change("/api/pairing/local/open", operation),
    closeLocal: (operation: string) => change("/api/pairing/local/close", operation),
    localOperation: async (operation: string) => {
      const answer = await target().local("GET", `/api/pairing/local/operations/${operation}`);
      if (answer.status === 404) return null;
      if (answer.status !== 200) throw new Error(`operation: ${answer.status}`);
      return answer.json as LocalOperation;
    },
  };
}

/** A browser on this computer, at the Host's local entry, as its page asks: its own origin. */
function browser(): HostClient {
  const origin = new URL(host.localUrl).origin;
  const transport: HttpTransport = {
    seesKeys: false,
    send: (request) => fetchTransport().send({ ...request, headers: { ...request.headers, Origin: origin, "Sec-Fetch-Site": "same-origin" } }),
  };
  return new HostClient({ baseUrl: host.localUrl, transport });
}

async function ask(held: DeviceCredential, scopes: ("manage" | "pair")[]): Promise<string> {
  const id = newId();
  const made = await browser().submitLocal(id, { deviceName: "Family browser", scopes, credentialSha256: sha256(held.reveal()) });
  expect(made.state).toBe("pending");
  return id;
}

async function verified(bridge: HostWindowBridge = ownerBridge()): Promise<HostRecovery> {
  const recovery = new HostRecovery(bridge);
  await recovery.verify();
  expect(recovery.snapshot()).toEqual({ step: "verified" });
  return recovery;
}

describe("Devices & access against a real Host", () => {
  it("a fresh Host: Browser access answers its first authorization's window; Close request window leaves it open, shown open, and a browser can still ask", async () => {
    const recovery = await verified();
    await recovery.allowBrowser();
    const opened = recovery.snapshot();
    expect(opened).toMatchObject({ step: "open", kept: false, waiting: null, window: { reopened: false, ended: null, expires_at: null } });

    await recovery.closeWindow();
    const closing = recovery.snapshot();
    expect(closing).toMatchObject({ step: "open", kept: true, window: { reopened: false, ended: null } });
    expect(closing.step).not.toBe("closed");

    // Still open, as shown: a browser on this computer asks in it, and the page finds that request.
    const held = credential();
    const id = await ask(held, ["manage"]);
    await recovery.check();
    expect(recovery.snapshot()).toMatchObject({ step: "open", waiting: { id, state: "pending" } });
  });

  it("an approval is history: revoked by the client itself, or by the owner, its access is not said to stand", async () => {
    // The first window still open (no device holds pair): a request in it, approved.
    const leaving = credential();
    const recovery = await verified();
    await recovery.allowBrowser();
    const leavingId = await ask(leaving, ["manage"]);
    expect((await host.approve(leavingId)).status).toBe(200);
    await recovery.check();
    expect(recovery.snapshot()).toMatchObject({ step: "decided", request: { id: leavingId, state: "approved" }, access: "current" });

    // The client removes its own access: the approval stays history, its access gone.
    const client = new HostClient({ baseUrl: host.url, transport: fetchTransport() }).withCredential(leaving);
    expect((await client.revokeSelf()).name).toBe("Family browser");
    await recovery.check();
    expect(recovery.snapshot()).toMatchObject({ step: "decided", request: { id: leavingId, state: "approved" }, access: "gone" });

    // Another, approved with pair (the first authorization closes); the owner revokes its device.
    const kept = credential();
    const second = await verified();
    await second.allowBrowser();
    const keptId = await ask(kept, ["manage", "pair"]);
    expect((await host.approve(keptId)).status).toBe(200);
    await second.check();
    const decided = second.snapshot();
    expect(decided).toMatchObject({ step: "decided", request: { id: keptId, state: "approved" }, access: "current" });
    const decision = (await host.local("GET", `/api/pairing/requests/${keptId}/decision?credential_sha256=${sha256(kept.reveal())}`)).json as PairingDecision;
    expect((await host.local("DELETE", `/api/devices/${decision.device!.id}`)).status).toBe(200);
    await second.check();
    expect(second.snapshot()).toMatchObject({ step: "decided", request: { id: keptId, state: "approved" }, access: "gone" });
  });

  it("another Host takes the first's place between the two reads: its empty answers never say the first's approval lost its access", async () => {
    const other = await startHost();
    try {
      let current: RunningHost = host;
      let swapAfterOperation = false;
      const bridge = ownerBridge(() => current);
      const switching: HostWindowBridge = {
        ...bridge,
        localOperation: async (operation: string) => {
          const found = await bridge.localOperation(operation);
          if (swapAfterOperation) current = other; // The instance on the socket changes here
          return found;
        },
      };
      const held = credential();
      const recovery = await verified(switching);
      await recovery.allowBrowser();
      const id = await ask(held, ["manage", "pair"]);
      expect((await host.approve(id)).status).toBe(200);
      await recovery.check();
      expect(recovery.snapshot()).toMatchObject({ step: "decided", request: { id, state: "approved" }, access: "current" });

      // A answers for the operation (approved); B, which knows neither, answers the device read.
      swapAfterOperation = true;
      await recovery.check();
      expect(recovery.snapshot()).toMatchObject({ step: "decided", request: { id, state: "approved" }, access: "other_host" });
      // B answering for the operation too: it knows no such operation; nothing said of A's access.
      swapAfterOperation = false;
      await recovery.check();
      expect(recovery.snapshot()).toEqual({ step: "untold", doing: "open" });

      // A in its place again: its approval, its device still holding the access.
      current = host;
      const again = await verified(ownerBridge(() => current));
      await again.allowBrowser(); // A's window was taken: a new one, another operation
      const decision = (await host.local("GET", `/api/pairing/requests/${id}/decision?credential_sha256=${sha256(held.reveal())}`)).json as PairingDecision;
      expect(decision.device).not.toBeNull();
    } finally {
      await other.stop();
    }
  }, 120_000);
});
